import assert from 'node:assert/strict';
import {
  normalizeUpc,
  parsePriceCell,
  parseShippingCell,
  parseEbayDataset,
  parseAmazonDataset,
  computeProfitMetrics,
  calculateProfitsFromTexts,
  filterAndSortProfitRows,
  formatCurrency,
  generateProfitCalculatorCsv,
  formatProfitCalculatorTsv
} from '../scripts/profit-calculator.js';
import {
  extractEbayProductsFromText,
  formatEbayProductsTsv,
  generateEbayProductsCsv
} from '../scripts/upc-extractor.js';
import { generateCsvContent } from '../scripts/csv-export.js';

// ============================================================================
// 1. EXACT PROFIT FORMULA VERIFICATION (NO EXTRA FIXED $10 COST)
// ============================================================================
const exact = computeProfitMetrics(65, 5, 100, 10);
assert.deepEqual(exact, {
  ebayTotal: 70,
  amazonFee: 15,
  currentProfit: 15,
  targetPrice: 90,
  targetProfit: 5
});

// Verify changing Minimum Price Gap changes Target Price & Target Profit ONLY,
// while Amazon 15% Fee STILL comes from original Amazon Lowest Price ($100 -> $15)
const gapZero = computeProfitMetrics(65, 5, 100, 0);
assert.equal(gapZero.amazonFee, 15);
assert.equal(gapZero.currentProfit, 15);
assert.equal(gapZero.targetPrice, 100);
assert.equal(gapZero.targetProfit, 15);

const gap20 = computeProfitMetrics(65, 5, 100, 20);
assert.equal(gap20.amazonFee, 15); // Still 15% of $100, NOT 15% of $80!
assert.equal(gap20.targetPrice, 80);
assert.equal(gap20.targetProfit, -5); // 80 - 15 - 65 - 5 = -5.00

// Verify zero eBay price ($0.00) + Free shipping ($0.00) works (never treated as missing)
const zeroEbay = computeProfitMetrics(0, 0, 100, 10);
assert.deepEqual(zeroEbay, {
  ebayTotal: 0,
  amazonFee: 15,
  currentProfit: 85,
  targetPrice: 90,
  targetProfit: 75
});

// Verify break-even ($0.00) profit formatting (never "-$0.00")
const breakEven = computeProfitMetrics(80, 5, 100, 10);
assert.equal(breakEven.currentProfit, 0);
assert.equal(formatCurrency(breakEven.currentProfit), '$0.00');
assert.equal(formatCurrency(-0), '$0.00');
assert.equal(formatCurrency(-29.25), '-$29.25');
assert.equal(formatCurrency(null), 'Not Available');

// ============================================================================
// 2. PROMPT WORKED SPACE-ALIGNED TABLE EXAMPLE
// ============================================================================
const promptEbay = `
UPC       Price       Shipping
123456    $65.00      $5.00
789012    $80.00      Free
456789    $100.00     $10.00
`;

const promptAmazon = `
UPC       Lowest Price
123456    $100.00
789012    $120.00
456789    $95.00
`;

const promptRes = calculateProfitsFromTexts(promptEbay, promptAmazon, { minPriceGap: 10 });
assert.equal(promptRes.summary.totalEbayRecords, 3);
assert.equal(promptRes.summary.totalAmazonRecords, 3);
assert.equal(promptRes.summary.matchedUpcs, 3);
assert.equal(promptRes.summary.unmatchedUpcs, 0);
assert.equal(promptRes.summary.profitableProducts, 2);
assert.equal(promptRes.summary.lossMakingProducts, 1);

const r123 = promptRes.rows.find((r) => r.upc === '123456');
assert.equal(r123.ebayPrice, 65);
assert.equal(r123.shipping, 5);
assert.equal(r123.ebayTotal, 70);
assert.equal(r123.amazonLowestPrice, 100);
assert.equal(r123.amazonFee, 15);
assert.equal(r123.currentProfit, 15);
assert.equal(r123.targetPrice, 90);
assert.equal(r123.targetProfit, 5);

const r789 = promptRes.rows.find((r) => r.upc === '789012');
assert.equal(r789.shipping, 0);
assert.equal(r789.shippingFree, true);
assert.equal(r789.ebayTotal, 80);
assert.equal(r789.amazonFee, 18);
assert.equal(r789.currentProfit, 22); // 120 - 18 - 80 = 22
assert.equal(r789.targetPrice, 110);
assert.equal(r789.targetProfit, 12); // 110 - 18 - 80 = 12

const r456 = promptRes.rows.find((r) => r.upc === '456789');
assert.equal(r456.amazonFee, 14.25); // 95 * 0.15 = 14.25
assert.equal(r456.ebayTotal, 110);
assert.equal(r456.currentProfit, -29.25); // 95 - 14.25 - 110 = -29.25
assert.equal(r456.targetPrice, 85);
assert.equal(r456.targetProfit, -39.25); // 85 - 14.25 - 110 = -39.25

assert.equal(promptRes.summary.totalCurrentProfit, 7.75); // 15 + 22 - 29.25 = 7.75

// ============================================================================
// 3. END-TO-END INTEGRATION WITH REAL EXISTING EXTENSION OUTPUTS
// ============================================================================
// 3a. Existing eBay Extractor Copy All TSV + Existing Amazon Copy All TSV (with offers count & URLs)
const extractedEbay = extractEbayProductsFromText(`
ECCO Shoe One
Brand New
$51.95
+$9.95 delivery
UPC: 001948917198

Nike Air Max
Pre-Owned
$45.00
Free delivery
UPC: 001112223334
`);
const ebayCopyAllTsv = formatEbayProductsTsv(extractedEbay.items);

// Real Amazon Copy All format: input \t status \t lowestPrice \t offersText \t productUrl
const amazonCopyAllTsv = [
  '001948917198\tsuccess\t$100.00\t15 Used & New Offers\thttps://www.amazon.com/dp/B001',
  '001112223334\tsuccess\t--\t0 Used & New Offers\thttps://www.amazon.com/dp/B002'
].join('\n');

const tsvIntegration = calculateProfitsFromTexts(ebayCopyAllTsv, amazonCopyAllTsv, { minPriceGap: 10 });
assert.equal(tsvIntegration.rows.length, 2);

const eccoRow = tsvIntegration.rows.find((r) => r.upc === '001948917198');
assert.equal(eccoRow.upc, '001948917198'); // Leading zeros preserved!
assert.equal(eccoRow.ebayTotal, 61.9);
assert.equal(eccoRow.amazonLowestPrice, 100);
assert.equal(eccoRow.amazonFee, 15);
assert.equal(eccoRow.currentProfit, 23.1); // 100 - 15 - 61.90 = 23.10
assert.equal(eccoRow.targetProfit, 13.1);

const nikeDashRow = tsvIntegration.rows.find((r) => r.upc === '001112223334');
assert.equal(nikeDashRow.amazonLowestPrice, null); // "--" treated as unavailable, NOT 0!
assert.equal(nikeDashRow.amazonPriceIsDash, true);
assert.equal(nikeDashRow.currentProfit, null);
assert.equal(nikeDashRow.targetProfit, null);
assert.equal(nikeDashRow.statusKind, 'incomplete');

// 3b. Existing eBay Export CSV + Existing Amazon Export CSV (with quoted commas & UTF-8 BOM)
const ebayCsv = generateEbayProductsCsv([
  { sl: 1, upc: '001234567890', title: 'Shoe, Special Edition "Pro"', price: '$65.00', shipping: '$5.00', status: 'SUCCESS' }
]);
const amazonCsv = generateCsvContent([
  { sl: 1, input: '001234567890', status: 'success', lowestPrice: '$100.00', offersText: '25 Used & New Offers', productUrl: 'https://www.amazon.com/dp/B001', error: '' }
]);
const csvIntegration = calculateProfitsFromTexts(ebayCsv, amazonCsv, { minPriceGap: 10 });
assert.equal(csvIntegration.rows.length, 1);
assert.equal(csvIntegration.rows[0].upc, '001234567890');
assert.equal(csvIntegration.rows[0].currentProfit, 15);

// 3c. Copied HTML table rows directly from browser UI (leading empty checkbox cell)
const htmlEbayCopy = '\tSL\tUPC\tTitle\tPrice\tShipping Cost\tStatus\r\n\t1\t012-345-678905\tTest Item\t$50.00\tFree\tSUCCESS';
const htmlAmazonCopy = '\tSL\tOriginal Input\tStatus\tLowest Price\tUsed & New Offers\tOpen Link\tError / Details\r\n\t1\t 012 345 678905 \tsuccess\t$90.00\t12 Used & New Offers\tOpen\t—';
const htmlIntegration = calculateProfitsFromTexts(htmlEbayCopy, htmlAmazonCopy, { minPriceGap: 10 });
assert.equal(htmlIntegration.rows.length, 1);
assert.equal(htmlIntegration.rows[0].upc, '012345678905'); // Hyphens & spaces normalized, leading zero preserved!
assert.equal(htmlIntegration.rows[0].currentProfit, 26.5); // 90 - 13.50 - 50 - 0 = 26.50

// ============================================================================
// 4. EDGE CASES: MISSING SHIPPING, INVALID PRICES, OFFERS REJECTION, NEVER MATCH BY ROW ORDER
// ============================================================================
// Missing shipping MUST NOT default to $0 -> prevents profit calculation!
const missingShipRes = calculateProfitsFromTexts(
  'UPC\tPrice\tShipping\n111222333444\t$50.00\tNot Available\n222333444555\t$40.00\t',
  'UPC\tLowest Price\n111222333444\t$100.00\n222333444555\t$100.00'
);
assert.equal(missingShipRes.rows.length, 2);
assert.equal(missingShipRes.rows[0].shipping, null);
assert.equal(missingShipRes.rows[0].ebayTotal, null);
assert.equal(missingShipRes.rows[0].currentProfit, null);
assert.equal(missingShipRes.rows[0].statusKind, 'incomplete');
assert.equal(missingShipRes.rows[1].shipping, null);
assert.equal(missingShipRes.rows[1].currentProfit, null);
assert.equal(missingShipRes.summary.incompleteRecords, 2);

// Never mistake UPC digits or Amazon offer counts for prices!
assert.equal(parsePriceCell('123456', { allowBareNumber: true }).valid, false);
assert.equal(parsePriceCell('001234', { allowBareNumber: true }).valid, false);
assert.equal(parsePriceCell('15 Used & New Offers', { allowBareNumber: true }).valid, false);
assert.equal(parsePriceCell('-$5.00', { allowBareNumber: true }).valid, false);
assert.equal(parsePriceCell('$50.00 to $80.00', { allowBareNumber: true }).valid, false);
assert.equal(parsePriceCell('--', { allowBareNumber: true }).isDash, true);
assert.equal(parsePriceCell('$0.00').value, 0);
assert.equal(parseShippingCell('Free').value, 0);
assert.equal(parseShippingCell('').valid, false);
assert.equal(parseShippingCell('Not Available').valid, false);

// Amazon row with missing Lowest Price but valid "25 Used & New Offers" MUST NOT substitute 25!
const offersGuardRes = calculateProfitsFromTexts(
  '123456\t$10.00\t$2.00',
  '123456\tsuccess\tNot Available\t25 Used & New Offers\thttps://amazon.com/dp/X'
);
assert.equal(offersGuardRes.rows[0].amazonLowestPrice, null);
assert.equal(offersGuardRes.rows[0].currentProfit, null);

// Never match by row position when UPCs differ!
const unmatchedRes = calculateProfitsFromTexts(
  '111111\t$50.00\t$5.00',
  '222222\t$100.00'
);
assert.equal(unmatchedRes.summary.matchedUpcs, 0);
assert.equal(unmatchedRes.summary.unmatchedUpcs, 2);
assert.equal(unmatchedRes.rows.length, 2);
assert.ok(unmatchedRes.rows[0].status.includes('Not Matched'));
assert.ok(unmatchedRes.rows[1].status.includes('Not Matched'));

// ============================================================================
// 5. DUPLICATE UPC TRANSPARENT HANDLING
// ============================================================================
// 5a. Two eBay listings for the same UPC + one Amazon price -> both shown & clearly flagged
const dupEbayRes = calculateProfitsFromTexts(
  '123456\t$60.00\t$5.00\n123456\t$70.00\t$5.00',
  '123456\t$100.00',
  { minPriceGap: 10 }
);
assert.equal(dupEbayRes.rows.length, 2);
assert.equal(dupEbayRes.summary.duplicateUpcs, 1);
assert.equal(dupEbayRes.rows[0].isDuplicate, true);
assert.equal(dupEbayRes.rows[1].isDuplicate, true);
assert.equal(dupEbayRes.rows[0].currentProfit, 20); // 100 - 15 - 65
assert.equal(dupEbayRes.rows[1].currentProfit, 10); // 100 - 15 - 75

// 5b. Two Amazon prices for the same UPC -> NEVER arbitrarily pick one price; list transparently without fake profit
const dupAmazonRes = calculateProfitsFromTexts(
  '123456\t$60.00\t$5.00',
  '123456\t$100.00\n123456\t$130.00'
);
assert.equal(dupAmazonRes.rows.length, 3); // 1 eBay + 2 Amazon listed transparently
assert.equal(dupAmazonRes.summary.duplicateUpcs, 1);
assert.ok(dupAmazonRes.rows.every((r) => r.isDuplicate && r.currentProfit === null));

// ============================================================================
// 6. LINE-SEPARATED KEY-VALUE PARSING & LEADING ZEROS
// ============================================================================
const kvRes = calculateProfitsFromTexts(
  'UPC: 000999888777\nPrice: $30.00\nShipping: $5.00\n',
  'UPC: 000999888777\nUsed & New Offers: 18 Used & New Offers\nLowest Price: $60.00\n',
  { minPriceGap: 10 }
);
assert.equal(kvRes.rows.length, 1);
assert.equal(kvRes.rows[0].upc, '000999888777');
assert.equal(kvRes.rows[0].amazonLowestPrice, 60);
assert.equal(kvRes.rows[0].amazonFee, 9);
assert.equal(kvRes.rows[0].currentProfit, 16); // 60 - 9 - 35 = 16
assert.equal(kvRes.rows[0].targetProfit, 6); // 50 - 9 - 35 = 6

// ============================================================================
// 7. FILTERING, SORTING, CSV EXPORT & TSV COPY
// ============================================================================
const profOnly = filterAndSortProfitRows(promptRes.rows, { filter: 'profitable', sort: 'current_profit_desc' });
assert.deepEqual(profOnly.map((r) => r.upc), ['789012', '123456']);

const lossOnly = filterAndSortProfitRows(promptRes.rows, { filter: 'loss', sort: 'current_profit_asc' });
assert.deepEqual(lossOnly.map((r) => r.upc), ['456789']);

const upcAsc = filterAndSortProfitRows(promptRes.rows, { sort: 'upc_asc' });
assert.deepEqual(upcAsc.map((r) => r.upc), ['123456', '456789', '789012']);

const upcDesc = filterAndSortProfitRows(promptRes.rows, { sort: 'upc_desc' });
assert.deepEqual(upcDesc.map((r) => r.upc), ['789012', '456789', '123456']);

const tgtDesc = filterAndSortProfitRows(promptRes.rows, { sort: 'target_profit_desc' });
assert.deepEqual(tgtDesc.map((r) => r.upc), ['789012', '123456', '456789']);

const tgtAsc = filterAndSortProfitRows(promptRes.rows, { sort: 'target_profit_asc' });
assert.deepEqual(tgtAsc.map((r) => r.upc), ['456789', '123456', '789012']);

const exportCsv = generateProfitCalculatorCsv([r123]);
assert.ok(
  exportCsv.startsWith(
    '\uFEFFUPC,eBay Price,Shipping,eBay Total,Amazon Lowest Price,Amazon 15% Fee,Current Profit,Target Price,Target Profit,Status'
  )
);
assert.ok(exportCsv.includes('123456,$65.00,$5.00,$70.00,$100.00,$15.00,$15.00,$90.00,$5.00,Matched'));

const exportTsv = formatProfitCalculatorTsv([r123]);
assert.ok(exportTsv.includes('123456\t$65.00\t$5.00\t$70.00\t$100.00\t$15.00\t$15.00\t$90.00\t$5.00\tMatched'));

// ============================================================================
// 8. LARGE DATASET PERFORMANCE TEST (2,000 RECORDS)
// ============================================================================
const bigEbayLines = ['UPC\tTitle\tPrice\tShipping Cost'];
const bigAmazonLines = ['UPC\tLowest Price'];
for (let i = 0; i < 2000; i++) {
  const upc = String(i + 1).padStart(12, '0');
  bigEbayLines.push(`${upc}\tProduct ${i}\t$40.00\t$5.00`);
  bigAmazonLines.push(`${upc}\t$80.00`);
}
const t0 = Date.now();
const bigRes = calculateProfitsFromTexts(bigEbayLines.join('\n'), bigAmazonLines.join('\n'), { minPriceGap: 10 });
const elapsedMs = Date.now() - t0;
assert.equal(bigRes.rows.length, 2000);
assert.equal(bigRes.summary.matchedUpcs, 2000);
assert.equal(bigRes.summary.profitableProducts, 2000);
assert.equal(bigRes.rows[0].upc, '000000000001');
assert.equal(bigRes.rows[0].currentProfit, 23); // 80 - 12 - 45 = 23
assert.ok(elapsedMs < 2000, `Expected <2000ms for 2000 rows, got ${elapsedMs}ms`);

// Normalize UPC sanity
assert.deepEqual(normalizeUpc(' 001-234 567-890 '), { key: '001234567890', display: '001234567890' });
assert.equal(normalizeUpc('Not Available'), null);
assert.equal(normalizeUpc('$100.00'), null);

console.log(`profit-calculator-tests.js: ALL PASSED (2,000-row benchmark: ${elapsedMs}ms)`);
