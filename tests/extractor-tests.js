import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const detector = require('../content/page-detector.js');

function createMockDoc({ bodyText = '', anchors = [], selectors = {} } = {}) {
  return {
    body: { innerText: bodyText, textContent: bodyText },
    location: { href: 'https://sellercentral.amazon.com/product-search/keywords/search?q=test' },
    querySelector(sel) {
      return selectors[sel] || null;
    },
    querySelectorAll(sel) {
      if (sel === 'a') {
        return anchors.map((a) => ({
          textContent: a.text,
          href: a.href,
          parentElement: a.parentElement || null,
          getAttribute(attr) {
            return attr === 'href' ? a.href : null;
          }
        }));
      }
      return [];
    }
  };
}

// 1. Zero offers -> SUCCESS
const zeroDoc = createMockDoc({
  anchors: [{ text: '  0 Used & New Offers ', href: 'https://amazon.com/dp/194892083347?aod=1' }]
});
const zeroRes = detector.extractOffersFromDocument(zeroDoc);
assert.equal(zeroRes.status, 'SUCCESS');
assert.equal(zeroRes.lowestPrice, 'Not Available');
assert.equal(zeroRes.offersText, '0 Used & New Offers');
assert.equal(zeroRes.offerCount, 0);
assert.equal(zeroRes.productUrl, 'https://amazon.com/dp/194892083347?aod=1');

// 2. Multiple offers with relative href + Lowest Price -> SUCCESS
const multiDoc = createMockDoc({
  anchors: [{
    text: '15 Used & New Offers',
    href: '/dp/B09K1MDQYF?aod=1',
    parentElement: {
      ownerDocument: {
        createTreeWalker: () => {
          let done = false;
          return {
            nextNode: () => {
              if (done) return null;
              done = true;
              return {
                nodeValue: 'Lowest Price: $12.99',
                parentElement: { textContent: 'Lowest Price: $12.99' }
              };
            }
          };
        }
      },
      parentElement: null
    }
  }]
});
const multiRes = detector.extractOffersFromDocument(multiDoc);
assert.equal(multiRes.status, 'SUCCESS');
assert.equal(multiRes.lowestPrice, '$12.99');
assert.equal(multiRes.offerCount, 15);
assert.equal(multiRes.productUrl, 'https://www.amazon.com/dp/B09K1MDQYF?aod=1');

// 2b. Lowest Price: -- with 0 Used & New Offers
const dashZeroDoc = createMockDoc({
  anchors: [{
    text: '0 Used & New Offers',
    href: '/dp/B000000001?aod=1',
    parentElement: {
      ownerDocument: {
        createTreeWalker: () => {
          let done = false;
          return {
            nextNode: () => {
              if (done) return null;
              done = true;
              return {
                nodeValue: 'Lowest Price:',
                parentElement: {
                  textContent: 'Lowest Price:',
                  nextElementSibling: { textContent: '--' }
                }
              };
            }
          };
        }
      },
      parentElement: null
    }
  }]
});
const dashZeroRes = detector.extractOffersFromDocument(dashZeroDoc);
assert.equal(dashZeroRes.status, 'SUCCESS');
assert.equal(dashZeroRes.lowestPrice, '--');
assert.equal(dashZeroRes.offerCount, 0);

// 3. Login required -> BLOCKED
const loginDoc = createMockDoc({
  selectors: { 'input[type="password"][name="password"]': {} }
});
const loginRes = detector.extractOffersFromDocument(loginDoc, 'https://sellercentral.amazon.com/ap/signin');
assert.equal(loginRes.status, 'BLOCKED');
assert.equal(loginRes.error, 'Amazon Login Required');

// 4. CAPTCHA -> BLOCKED
const captchaDoc = createMockDoc({
  selectors: { 'input#captchacharacters': {} }
});
const captchaRes = detector.extractOffersFromDocument(captchaDoc);
assert.equal(captchaRes.status, 'BLOCKED');
assert.equal(captchaRes.error, 'CAPTCHA Detected');

// 5. Product Not Found -> FAILED (permanent)
const notFoundDoc = createMockDoc({
  bodyText: 'No results found for your search.'
});
const notFoundRes = detector.extractOffersFromDocument(notFoundDoc);
assert.equal(notFoundRes.status, 'FAILED');
assert.equal(notFoundRes.error, 'Product Not Found');
assert.equal(notFoundRes.permanent, true);

// 6. Shadow DOM host traversal for Lowest Price
const shadowHost = {
  ownerDocument: {
    createTreeWalker: () => {
      let done = false;
      return {
        nextNode: () => {
          if (done) return null;
          done = true;
          return {
            nodeValue: 'Lowest Price: $34.50',
            parentElement: { textContent: 'Lowest Price: $34.50' }
          };
        }
      };
    }
  },
  parentElement: null
};
const shadowAnchor = {
  parentElement: null,
  getRootNode: () => ({ host: shadowHost })
};
assert.equal(detector.findLowestPriceForOffersAnchor(shadowAnchor), '$34.50');

// 7. Blank innerText with <script> error/CAPTCHA strings in textContent MUST return PENDING (never false BLOCKED/FAILED)
const hydratingDoc = {
  body: {
    innerText: '',
    textContent: 'window.__i18n = {"err":"Something went wrong","empty":"No results found","cap":"Enter the characters you see below"};'
  },
  location: { href: 'https://sellercentral.amazon.com/product-search/keywords/search?q=B09K1MDQYF' },
  querySelector: () => null,
  querySelectorAll: () => []
};
const hydratingRes = detector.extractOffersFromDocument(hydratingDoc);
assert.equal(hydratingRes.status, 'PENDING');

// 8. <kat-link label="12 Used & New Offers" href="..."> + Shadow-hosted <kat-label> Lowest Price
const katPriceHost = {
  nextElementSibling: { textContent: '$24.99' },
  parentElement: null
};
const katLabelInner = {
  textContent: 'Lowest Price',
  parentElement: null,
  getRootNode: () => ({ host: katPriceHost })
};
const katCard = {
  ownerDocument: {
    createTreeWalker: () => {
      let done = false;
      return {
        nextNode: () => {
          if (done) return null;
          done = true;
          return { nodeValue: 'Lowest Price', parentElement: katLabelInner };
        }
      };
    }
  },
  parentElement: null
};
const katLinkEl = {
  tagName: 'KAT-LINK',
  textContent: '',
  parentElement: katCard,
  getAttribute(attr) {
    if (attr === 'label') return '12 Used & New Offers';
    if (attr === 'href') return 'https://www.amazon.com/dp/B09K1MDQYF?aod=1';
    return null;
  }
};
const katDoc = {
  body: { innerText: 'Product info Lowest Price $24.99 12 Used & New Offers', textContent: '' },
  location: { href: 'https://sellercentral.amazon.com/product-search/keywords/search?q=B09K1MDQYF' },
  querySelector: () => null,
  querySelectorAll(sel) {
    if (sel === 'kat-link, [href]') return [katLinkEl];
    return [];
  }
};
const katRes = detector.extractOffersFromDocument(katDoc);
assert.equal(katRes.status, 'SUCCESS');
assert.equal(katRes.offerCount, 12);
assert.equal(katRes.lowestPrice, '$24.99');
assert.equal(katRes.productUrl, 'https://www.amazon.com/dp/B09K1MDQYF?aod=1');

console.log('extractor-tests.js: ALL PASSED');
