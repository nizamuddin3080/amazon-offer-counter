import assert from 'node:assert/strict';
import { buildSearchUrl, parseInputLines, parseOfferCount, validateAndResolveProductUrl } from '../scripts/utils.js';
import { escapeCsvCell, generateCsvContent } from '../scripts/csv-export.js';
import { buildQueueItems, getNextPendingItem, computeQueueStats } from '../background/queue-manager.js';

// 1. URL encoding
assert.equal(
  buildSearchUrl('B09K1MDQYF'),
  'https://sellercentral.amazon.com/product-search/keywords/search?q=B09K1MDQYF'
);
assert.equal(
  buildSearchUrl('test item & more'),
  'https://sellercentral.amazon.com/product-search/keywords/search?q=test%20item%20%26%20more'
);

// 2. Input parsing & duplicate handling
const raw = '  B09K1MDQYF \n\n194892083347\nB09K1MDQYF\n  ';
const kept = parseInputLines(raw, { removeDuplicates: false });
assert.deepEqual(kept.inputs, ['B09K1MDQYF', '194892083347', 'B09K1MDQYF']);
assert.equal(kept.duplicateCount, 1);

const deduped = parseInputLines(raw, { removeDuplicates: true });
assert.deepEqual(deduped.inputs, ['B09K1MDQYF', '194892083347']);
assert.equal(deduped.duplicateCount, 1);

// 3. Offer count parsing
assert.equal(parseOfferCount('0 Used & New Offers'), 0);
assert.equal(parseOfferCount('1 Used & New Offer'), 1);
assert.equal(parseOfferCount('1,234 Used & New Offers'), 1234);
assert.equal(parseOfferCount('No offers'), null);

// 4. Product URL validation
assert.equal(
  validateAndResolveProductUrl('/dp/B09K1MDQYF?aod=1'),
  'https://www.amazon.com/dp/B09K1MDQYF?aod=1'
);
assert.equal(validateAndResolveProductUrl('javascript:void(0)'), '');

// 5. Queue building & stats
const { items } = buildQueueItems('A1\nA2\nA3');
assert.equal(items.length, 3);
assert.equal(items[0].sl, 1);
assert.equal(getNextPendingItem(items).input, 'A1');

items[0].status = 'success';
items[0].offerCount = 5;
items[1].status = 'failed';
const stats = computeQueueStats(items);
assert.deepEqual(stats, {
  total: 3,
  pending: 1,
  processing: 0,
  success: 1,
  failed: 1,
  completed: 2,
  percentage: 67,
  totalOffers: 5
});

// 6. CSV escaping & UTF-8 BOM
assert.equal(escapeCsvCell('hello, "world"'), '"hello, ""world"""');
const csv = generateCsvContent([{ sl: 1, input: 'B09K1MDQYF', status: 'success', offersText: '15 Used & New Offers', offerCount: 15, productUrl: 'https://amazon.com/dp/B09K1MDQYF?aod=1', error: '' }]);
assert.ok(csv.startsWith('\uFEFFSL,Original Input'));
assert.ok(csv.includes('15 Used & New Offers'));

console.log('queue-tests.js: ALL PASSED');
