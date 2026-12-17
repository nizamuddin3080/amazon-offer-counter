/**
 * Page Detector for Amazon Seller Central Product Search.
 * Detects login walls, CAPTCHAs, not-found states, errors, and extracts Used & New Offers.
 * Pure DOM inspection, zero external dependencies.
 */
(function (globalScope) {
  'use strict';

  const OFFERS_REGEX = /(\d[\d,]*)\s+Used\s*&\s*New\s*Offers?/i;

  function getPageText(doc) {
    // Prefer textContent over innerText to avoid forcing synchronous layout reflows
    return (doc.body && (doc.body.textContent || doc.body.innerText)) || '';
  }

  function detectSecurityOrLogin(doc, url, lowerText) {
    const href = (url || doc.location?.href || '').toLowerCase();
    const text = lowerText !== undefined ? lowerText : getPageText(doc).toLowerCase();

    if (
      href.includes('/ap/signin') ||
      href.includes('/ap/mfa') ||
      doc.querySelector('input[type="password"][name="password"]') ||
      (text.includes('sign in') && text.includes('seller central') && doc.querySelector('form[name="signIn"]'))
    ) {
      return { blocked: true, error: 'Amazon Login Required' };
    }

    if (
      doc.querySelector('input#captchacharacters') ||
      doc.querySelector('form[action*="/errors/validateCaptcha"]') ||
      text.includes('enter the characters you see below') ||
      text.includes('type the characters you see in this image')
    ) {
      return { blocked: true, error: 'CAPTCHA Detected' };
    }

    return { blocked: false };
  }

  function detectPageErrorOrNotFound(doc, lowerText) {
    const text = lowerText !== undefined ? lowerText : getPageText(doc).toLowerCase();

    if (
      text.includes('no results found') ||
      text.includes("we couldn't find any products") ||
      text.includes('no products found') ||
      text.includes('0 results for')
    ) {
      return { found: false, error: 'Product Not Found', permanent: true };
    }

    if (
      text.includes('something went wrong') ||
      text.includes('service unavailable') ||
      text.includes('an internal error occurred')
    ) {
      return { found: false, error: 'Search Page Error', permanent: false };
    }

    return { found: true };
  }

  function resolveProductUrl(href) {
    if (!href || typeof href !== 'string') return '';
    const trimmed = href.trim();
    if (!trimmed || trimmed.startsWith('javascript:') || trimmed === '#') return '';
    try {
      const base = trimmed.startsWith('http') ? undefined : 'https://www.amazon.com';
      const resolved = new URL(trimmed, base);
      if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') return '';
      return resolved.href;
    } catch {
      return '';
    }
  }

  /**
   * Search the DOM (including open shadow roots if any) for the Used & New Offers anchor.
   */
  function findOffersAnchor(root) {
    const anchors = Array.from(root.querySelectorAll('a'));
    for (const a of anchors) {
      const text = (a.textContent || '').replace(/\s+/g, ' ').trim();
      if (OFFERS_REGEX.test(text)) {
        return { anchor: a, text };
      }
    }

    // Check open shadow roots in case Seller Central uses kat-* web components
    const allElements = root.querySelectorAll('*');
    for (const el of allElements) {
      if (el.shadowRoot) {
        const found = findOffersAnchor(el.shadowRoot);
        if (found) return found;
      }
    }

    return null;
  }

  /**
   * Find the first text node matching `Lowest Price` inside `root` (including open shadowRoots).
   */
  function findLowestPriceTextNode(root) {
    if (!root) return null;
    const doc = root.ownerDocument || (root.nodeType === 9 ? root : (typeof document !== 'undefined' ? document : null));
    if (doc && typeof doc.createTreeWalker === 'function') {
      const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
      let node;
      while ((node = walker.nextNode())) {
        if (/Lowest\s*Price/i.test(node.nodeValue || '')) {
          return node;
        }
      }
    }
    // Recurse into open shadow roots if any
    if (root.querySelectorAll) {
      const els = root.querySelectorAll('*');
      for (const el of els) {
        if (el.shadowRoot) {
          const found = findLowestPriceTextNode(el.shadowRoot);
          if (found) return found;
        }
      }
    }
    return null;
  }

  function cleanLowestPriceValue(raw, isOffersText) {
    if (!raw) return '';
    const cleaned = raw.replace(/\s+/g, ' ').trim();
    if (!cleaned || isOffersText(cleaned)) return '';
    return cleaned.replace(/^Lowest\s*Price\s*:?\s*/i, '').trim();
  }

  function getParentOrShadowHost(node) {
    if (!node) return null;
    if (node.parentElement) return node.parentElement;
    if (typeof node.getRootNode === 'function') {
      const root = node.getRootNode();
      if (root && root.host) return root.host;
    }
    return null;
  }

  /**
   * Extract the Lowest Price value (`--`, `$20.00`, etc.) from the same product information
   * section as the Used & New Offers anchor, using a label-based DOM text-node search.
   */
  function findLowestPriceForOffersAnchor(anchor) {
    if (!anchor) return 'Not Available';
    const isOffersText = (txt) => OFFERS_REGEX.test(txt);

    // Scope search to the product-info container around the anchor (crossing shadow boundaries if needed)
    let container = getParentOrShadowHost(anchor);
    for (let depth = 0; depth < 6 && container; depth++) {
      const textNode = findLowestPriceTextNode(container);
      if (textNode) {
        const el = textNode.parentElement;
        if (el) {
          // Case 1: Label and value are in the same element (e.g. "Lowest Price: --" or "Lowest Price: $20.00")
          const sameElVal = cleanLowestPriceValue(el.textContent, isOffersText);
          if (sameElVal) return sameElVal;

          // Case 2: Label is in `el`, value is in `el.nextElementSibling`
          if (el.nextElementSibling) {
            const sibVal = cleanLowestPriceValue(el.nextElementSibling.textContent, isOffersText);
            if (sibVal) return sibVal;
          }

          // Case 3: Label is wrapped in a span/div, value is in parent's nextElementSibling
          if (el.parentElement && el.parentElement.nextElementSibling) {
            const parentSibVal = cleanLowestPriceValue(el.parentElement.nextElementSibling.textContent, isOffersText);
            if (parentSibVal) return parentSibVal;
          }
        }
      }
      container = getParentOrShadowHost(container);
    }

    return 'Not Available';
  }

  /**
   * Attempt to extract Used & New Offers text and product link from the document.
   */
  function extractOffersFromDocument(doc, url) {
    const lowerText = getPageText(doc).toLowerCase();

    const security = detectSecurityOrLogin(doc, url, lowerText);
    if (security.blocked) {
      return { status: 'BLOCKED', error: security.error, permanent: true };
    }

    const match = findOffersAnchor(doc);
    if (match) {
      const offersText = match.text;
      const numMatch = offersText.match(OFFERS_REGEX);
      const offerCount = numMatch ? parseInt(numMatch[1].replace(/,/g, ''), 10) : null;
      const rawHref = match.anchor.getAttribute('href') || match.anchor.href || '';
      const productUrl = resolveProductUrl(rawHref);

      if (offerCount === null || Number.isNaN(offerCount)) {
        return {
          status: 'FAILED',
          error: 'Offer Information Not Available',
          permanent: false
        };
      }

      if (!productUrl) {
        return {
          status: 'FAILED',
          error: 'Product Link Missing',
          permanent: false
        };
      }

      const lowestPrice = findLowestPriceForOffersAnchor(match.anchor);

      return {
        status: 'SUCCESS',
        lowestPrice,
        offersText,
        offerCount,
        productUrl
      };
    }

    const pageCheck = detectPageErrorOrNotFound(doc, lowerText);
    if (!pageCheck.found) {
      return {
        status: 'FAILED',
        error: pageCheck.error,
        permanent: pageCheck.permanent
      };
    }

    return { status: 'PENDING' };
  }

  const api = {
    OFFERS_REGEX,
    detectSecurityOrLogin,
    detectPageErrorOrNotFound,
    resolveProductUrl,
    findOffersAnchor,
    findLowestPriceForOffersAnchor,
    extractOffersFromDocument
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    globalScope.AOCPageDetector = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
