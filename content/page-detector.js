/**
 * Page Detector for Amazon Seller Central Product Search.
 * Detects login walls, CAPTCHAs, not-found states, errors, and extracts Used & New Offers
 * and Lowest Price across regular DOM, open Shadow DOM, and slotted web components.
 * Pure DOM inspection, zero external dependencies.
 */
(function (globalScope) {
  'use strict';

  const OFFERS_REGEX = /(\d[\d,]*)\s+(?:Used\s*(?:&|and)\s*New|New\s*(?:&|and)\s*Used)\s+Offers?/i;
  const LOWEST_PRICE_INLINE_REGEX = /Lowest\s*Price(?:\s*\([^)]*\))?\s*:?\s*((?:(?:US|CA|AU|UK)?\s*[$£€¥₹]\s*\d[\d,]*(?:\.\d{2})?(?:\s*\+\s*(?:(?:US|CA|AU|UK)?\s*[$£€¥₹]\s*\d[\d,]*(?:\.\d{2})?|Free)\s*(?:shipping|delivery)?)?)|--|—)/i;

  function getPageText(doc) {
    if (!doc || !doc.body) return '';
    // IMPORTANT: In a real browser, ALWAYS use innerText (even when empty string "")
    // so <script>, <style>, and hidden i18n JSON bundles in <body> are NEVER matched
    // as visible error/CAPTCHA text. Fall back to textContent only if innerText is absent.
    if (typeof doc.body.innerText === 'string') {
      return doc.body.innerText;
    }
    return doc.body.textContent || '';
  }

  function detectSecurityOrLogin(doc, url, lowerText) {
    const href = (url || doc.location?.href || '').toLowerCase();
    let pathname = href;
    try {
      if (href.startsWith('http://') || href.startsWith('https://')) {
        pathname = new URL(href).pathname.toLowerCase();
      }
    } catch {
      // Keep raw href fallback
    }

    const text = lowerText !== undefined ? lowerText : getPageText(doc).toLowerCase();

    if (
      pathname.includes('/ap/signin') ||
      pathname.includes('/ap/mfa') ||
      doc.querySelector('input[type="password"][name="password"]') ||
      (text.includes('sign in') && text.includes('seller central') && doc.querySelector('form[name="signIn"]'))
    ) {
      return { blocked: true, error: 'Amazon Login Required' };
    }

    if (
      pathname.includes('/errors/validatecaptcha') ||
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
      text.includes("we didn't find any products") ||
      text.includes('no products found') ||
      text.includes('no matching products found') ||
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

  function getParentOrShadowHost(node) {
    if (!node) return null;
    if (node.parentElement) return node.parentElement;
    if (typeof node.getRootNode === 'function') {
      const root = node.getRootNode();
      if (root && root.host) return root.host;
    }
    return null;
  }

  function getRenderedElementText(el) {
    if (!el) return '';
    let text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text && typeof el.getAttribute === 'function') {
      text = (el.getAttribute('label') || '').replace(/\s+/g, ' ').trim();
    }
    // Support slotted light-DOM text inside Shadow DOM anchors (e.g. <kat-link> -> <a><slot></slot></a>)
    if (!text && typeof el.querySelectorAll === 'function') {
      const slots = el.querySelectorAll('slot');
      const parts = [];
      for (const slot of slots) {
        if (typeof slot.assignedNodes === 'function') {
          for (const node of slot.assignedNodes({ flatten: true })) {
            const t = (node.textContent || '').replace(/\s+/g, ' ').trim();
            if (t) parts.push(t);
          }
        }
      }
      text = parts.join(' ').trim();
    }
    return text;
  }

  function getHrefFromAnchorOrHost(el) {
    if (!el) return '';
    const direct = (typeof el.getAttribute === 'function' ? el.getAttribute('href') : '') || el.href || '';
    if (resolveProductUrl(direct)) return direct;

    // If anchor is inside a custom element's shadowRoot (e.g. <kat-link href="...">), check the host
    let current = el;
    for (let depth = 0; depth < 3 && current; depth++) {
      if (typeof current.getRootNode === 'function') {
        const root = current.getRootNode();
        const host = root && root.host;
        if (host) {
          const hostHref = (typeof host.getAttribute === 'function' ? host.getAttribute('href') : '') || host.href || '';
          if (resolveProductUrl(hostHref)) return hostHref;
          current = host;
          continue;
        }
      }
      break;
    }

    return direct;
  }

  /**
   * Search the DOM (including open shadow roots and kat-link components) for the Used & New Offers anchor.
   */
  function findOffersAnchor(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return null;

    const anchors = Array.from(root.querySelectorAll('a'));
    for (const a of anchors) {
      const text = getRenderedElementText(a);
      if (OFFERS_REGEX.test(text)) {
        return { anchor: a, text };
      }
    }

    // Check Amazon Kat web component links (e.g. <kat-link href="..." label="15 Used & New Offers">)
    const katLinks = Array.from(root.querySelectorAll('kat-link, [href]'));
    for (const el of katLinks) {
      if (el.tagName && el.tagName.toLowerCase() === 'a') continue;
      const text = getRenderedElementText(el);
      if (OFFERS_REGEX.test(text)) {
        return { anchor: el, text };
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
    if (!cleaned) return '';

    if (isOffersText(cleaned)) {
      // If container holds both "Lowest Price: $20.00" and "15 Used & New Offers", extract the price value cleanly
      const inline = cleaned.match(LOWEST_PRICE_INLINE_REGEX);
      return inline && inline[1] ? inline[1].trim() : '';
    }

    return cleaned.replace(/^Lowest\s*Price(?:\s*\([^)]*\))?\s*:?\s*/i, '').trim();
  }

  /**
   * Extract the Lowest Price value (`--`, `$20.00`, etc.) from the same product information
   * section as the Used & New Offers anchor, using a label-based DOM + Shadow DOM search.
   */
  function findLowestPriceForOffersAnchor(anchor) {
    if (!anchor) return 'Not Available';
    const isOffersText = (txt) => OFFERS_REGEX.test(txt);

    // Scope search to the product-info container around the anchor (crossing shadow boundaries if needed)
    let container = getParentOrShadowHost(anchor);
    for (let depth = 0; depth < 10 && container; depth++) {
      const textNode = findLowestPriceTextNode(container);
      if (textNode) {
        const el = textNode.parentElement;
        if (el) {
          // Case 1: Label and value are in the same element (e.g. "Lowest Price: --" or "Lowest Price: $20.00")
          const sameElVal = cleanLowestPriceValue(el.textContent, isOffersText);
          if (sameElVal) return sameElVal;

          // Case 2: Label is in `el`, value is in `el.nextElementSibling` or `el.nextSibling` text node
          if (el.nextElementSibling) {
            const sibVal = cleanLowestPriceValue(el.nextElementSibling.textContent, isOffersText);
            if (sibVal) return sibVal;
          }
          if (el.nextSibling && el.nextSibling.nodeType === 3) {
            const textSibVal = cleanLowestPriceValue(el.nextSibling.nodeValue, isOffersText);
            if (textSibVal) return textSibVal;
          }

          // Case 3: Label is wrapped in a span/div or shadow host (e.g. <kat-label>), value is in parent/host's nextElementSibling
          const parent = getParentOrShadowHost(el);
          if (parent && parent.nextElementSibling) {
            const parentSibVal = cleanLowestPriceValue(parent.nextElementSibling.textContent, isOffersText);
            if (parentSibVal) return parentSibVal;
          }

          // Case 4: Value lives in parent/grandparent container text right after "Lowest Price:"
          if (parent) {
            const parentVal = cleanLowestPriceValue(parent.textContent, isOffersText);
            if (parentVal) return parentVal;

            const grandParent = getParentOrShadowHost(parent);
            if (grandParent && grandParent.nextElementSibling) {
              const gpSibVal = cleanLowestPriceValue(grandParent.nextElementSibling.textContent, isOffersText);
              if (gpSibVal) return gpSibVal;
            }
          }
        }
      }
      container = getParentOrShadowHost(container);
    }

    return 'Not Available';
  }

  /**
   * Attempt to extract Used & New Offers text, Lowest Price, and product link from the document.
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
      const rawHref = getHrefFromAnchorOrHost(match.anchor);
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
