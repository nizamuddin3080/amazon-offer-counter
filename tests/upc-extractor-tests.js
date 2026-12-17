import assert from 'node:assert/strict';
import {
  extractUpcsFromText,
  extractEbayProductsFromText,
  validateUpcValue,
  generateUpcTxt,
  generateUpcCsv,
  formatEbayProductsTsv,
  generateEbayProductsCsv
} from '../scripts/upc-extractor.js';

// 1. Exact two-block eBay product data sample -> UPC, Title, Price, Shipping Cost serially
const twoBlocksSample = `
Product title:
ECCO Biom Golf Hybrid Waterproof Shoes White Red EU 41 Women's 10 - 10.5 US

Brand New

$99.95

$117.59 - 0%
$152.86 - 30%
$176.38 - 50%
$235.18 - 100%

$94.95 with coupon

Buy It Now+$9.95 delivery

Located in United States
Listed Jun 17

Quantity:1

Sold:-[history]

UPC:194891113359

Another product block:

ECCO Biom Golf Hybrid Waterproof Shoes White Red EU 41 Women's 10 - 10.5 US

Brand New

$99.95

$117.59 - 0%
$152.86 - 30%
$176.38 - 50%
$235.18 - 100%

$94.95 with coupon

Buy It Now+$9.95 delivery

Located in United States
Listed Jun 17

Quantity:2

UPC:194891113342
`;

const parsed = extractEbayProductsFromText(twoBlocksSample, { removeDuplicates: true });
assert.equal(parsed.totalFound, 2);
assert.equal(parsed.successCount, 2);
assert.equal(parsed.incompleteCount, 0);
assert.equal(parsed.duplicateCount, 0);

assert.deepEqual(parsed.items[0], {
  sl: 1,
  upc: '194891113359',
  title: "ECCO Biom Golf Hybrid Waterproof Shoes White Red EU 41 Women's 10 - 10.5 US",
  price: '$99.95',
  shipping: '$9.95',
  status: 'SUCCESS'
});

assert.deepEqual(parsed.items[1], {
  sl: 2,
  upc: '194891113342',
  title: "ECCO Biom Golf Hybrid Waterproof Shoes White Red EU 41 Women's 10 - 10.5 US",
  price: '$99.95',
  shipping: '$9.95',
  status: 'SUCCESS'
});

// 2. Free shipping, missing shipping, missing UPC, missing title, markdown links/images
const edgeCasesSample = `
![shoe](https://example.com/img.jpg)
[Nike Air Max 90](https://ebay.com/itm/123)
Pre-Owned
£45.00
Free delivery
UPC: 111222333444

Adidas Ultraboost
Open Box
$120.00
Located in United States
UPC: 555666777888

Puma Running
Brand New
$50.00
Buy It Now + $5.99 delivery

Brand New
$30.00
UPC: 999888777666
`;

const edgeRes = extractEbayProductsFromText(edgeCasesSample);
assert.equal(edgeRes.items.length, 4);

assert.deepEqual(edgeRes.items[0], {
  sl: 1,
  upc: '111222333444',
  title: 'Nike Air Max 90',
  price: '£45.00',
  shipping: 'Free',
  status: 'SUCCESS'
});

assert.deepEqual(edgeRes.items[1], {
  sl: 2,
  upc: '555666777888',
  title: 'Adidas Ultraboost',
  price: '$120.00',
  shipping: 'Not Available',
  status: 'SUCCESS'
});

assert.deepEqual(edgeRes.items[2], {
  sl: 3,
  upc: 'Not Available',
  title: 'Puma Running',
  price: '$50.00',
  shipping: '$5.99',
  status: 'Incomplete'
});

assert.deepEqual(edgeRes.items[3], {
  sl: 4,
  upc: '999888777666',
  title: 'Title Not Found',
  price: '$30.00',
  shipping: 'Not Available',
  status: 'Incomplete'
});

// 2b. UPC on next line + Title preserved
const multilineSample = `
Asics Gel-Kayano 30
Brand New
$99.95
Buy It Now+$9.95 delivery
UPC:
194891113359
`;
const multilineRes = extractEbayProductsFromText(multilineSample);
assert.equal(multilineRes.items.length, 1);
assert.deepEqual(multilineRes.items[0], {
  sl: 1,
  upc: '194891113359',
  title: 'Asics Gel-Kayano 30',
  price: '$99.95',
  shipping: '$9.95',
  status: 'SUCCESS'
});

// 2c. Block without UPC followed by next item WITH title (title must NOT be swallowed)
const noUpcFollowedByTitledSample = `
Puma Running Shoes Size 9
Brand New
$50.00
Buy It Now + $5.99 delivery
Located in United States

Reebok Classic Leather Shoes
Opens in a new window or tab
Brand New · Reebok
$40.00
Free international shipping
UPC: 888777666555
`;
const noUpcNextRes = extractEbayProductsFromText(noUpcFollowedByTitledSample);
assert.equal(noUpcNextRes.items.length, 2);
assert.deepEqual(noUpcNextRes.items[0], {
  sl: 1,
  upc: 'Not Available',
  title: 'Puma Running Shoes Size 9',
  price: '$50.00',
  shipping: '$5.99',
  status: 'Incomplete'
});
assert.deepEqual(noUpcNextRes.items[1], {
  sl: 2,
  upc: '888777666555',
  title: 'Reebok Classic Leather Shoes',
  price: '$40.00',
  shipping: 'Free',
  status: 'SUCCESS'
});

// 2d. Real-world Chrome eBay copy-paste: page header junk, New Listing prefix, "Opens in a new window or tab",
// condition with brand separator, ratings, Free returns, seller badge, shipping estimate, and "Shipping" in title
const realChromeCopySample = `
eBay
Search results for shoes
142 results
Sort: Best Match

New ListingNew Balance 574 Core Grey Sneakers Men's 10Opens in a new window or tab
New with box · New Balance
4.5 out of 5 stars.
(23)
$84.99
Was: $99.99
Buy It Now
+$12.50 shipping estimate
Free returns
15+ sold
Top Rated Plus
sneaker_store (12,450) 99.8%
from United States
UPC: 196652112233submit

Shipping Labels 4x6 Thermal Direct 500 Pack
Brand New · Generic
$18.95
Free 2-4 day delivery
UPC: 711223344556
`;
const realChromeRes = extractEbayProductsFromText(realChromeCopySample);
assert.equal(realChromeRes.items.length, 2);
assert.deepEqual(realChromeRes.items[0], {
  sl: 1,
  upc: '196652112233',
  title: "New Balance 574 Core Grey Sneakers Men's 10",
  price: '$84.99',
  shipping: '$12.50',
  status: 'SUCCESS'
});
assert.deepEqual(realChromeRes.items[1], {
  sl: 2,
  upc: '711223344556',
  title: 'Shipping Labels 4x6 Thermal Direct 500 Pack',
  price: '$18.95',
  shipping: 'Free',
  status: 'SUCCESS'
});

// 2e. Condition-less blocks + Shipping: $X.XX format + keeping duplicates serially when removeDuplicates=false
const conditionlessSample = `
Sony WH-1000XM5 Wireless Headphones Black
$299.99
Free shipping
UPC: 027242923232

Bose QuietComfort Ultra Headphones
$349.00
Shipping: $9.95
UPC: 017817846172

Sony WH-1000XM5 Wireless Headphones Silver
$289.99
+$6.50 delivery
UPC: 027242923232
`;
const allSeriallyRes = extractEbayProductsFromText(conditionlessSample, { removeDuplicates: false });
assert.equal(allSeriallyRes.items.length, 3);
assert.equal(allSeriallyRes.duplicateCount, 1);
assert.deepEqual(allSeriallyRes.items[0], {
  sl: 1,
  upc: '027242923232',
  title: 'Sony WH-1000XM5 Wireless Headphones Black',
  price: '$299.99',
  shipping: 'Free',
  status: 'SUCCESS'
});
assert.deepEqual(allSeriallyRes.items[1], {
  sl: 2,
  upc: '017817846172',
  title: 'Bose QuietComfort Ultra Headphones',
  price: '$349.00',
  shipping: '$9.95',
  status: 'SUCCESS'
});
assert.deepEqual(allSeriallyRes.items[2], {
  sl: 3,
  upc: '027242923232',
  title: 'Sony WH-1000XM5 Wireless Headphones Silver',
  price: '$289.99',
  shipping: '$6.50',
  status: 'SUCCESS'
});

// 2f. Combined price + shipping on a single line & glued Sold:-[history]UPC:...
const combinedLineSample = `
Apple AirPods Pro 2nd Gen
Brand New
$189.99 + $7.99 shipping
Sold:-[history]UPC:194253397168

Samsung Galaxy Buds2 Pro
$129.00 Free shipping
UPC:887276661117
`;
const combinedRes = extractEbayProductsFromText(combinedLineSample);
assert.equal(combinedRes.items.length, 2);
assert.deepEqual(combinedRes.items[0], {
  sl: 1,
  upc: '194253397168',
  title: 'Apple AirPods Pro 2nd Gen',
  price: '$189.99',
  shipping: '$7.99',
  status: 'SUCCESS'
});
assert.deepEqual(combinedRes.items[1], {
  sl: 2,
  upc: '887276661117',
  title: 'Samsung Galaxy Buds2 Pro',
  price: '$129.00',
  shipping: 'Free',
  status: 'SUCCESS'
});

// 2g. Full 14-item real eBay copy-paste with gallery "Image X of Y" lines, standalone Brand line ("ECCO"),
// multi-line footer metadata (Quantity/Sold/Delivery/Return/Brand/MPN/UPC/Model/Start/Edit), and seller line
const realEcco14Sample = `
ECCO Touch Ballerina 2.0 Margot Ballet Flat Nude Bow EU 41 Women's 10 - 10.5 US Image 1 of 4
ECCO Touch Ballerina 2.0 Margot Ballet Flat Nude Bow EU 41 Women's 10 - 10.5 US Image 2 of 4
ECCO Touch Ballerina 2.0 Margot Ballet Flat Nude Bow EU 41 Women's 10 - 10.5 US Image 3 of 4
ECCO Touch Ballerina 2.0 Margot Ballet Flat Nude Bow EU 41 Women's 10 - 10.5 US Image 4 of 4

ECCO Touch Ballerina 2.0 Margot Ballet Flat Nude Bow EU 41 Women's 10 - 10.5 US
ECCO
Brand New
$51.95
$ 61.12 - 0%
$ 79.45 - 30%
$ 91.68 - 50%
$ 122.24 - 100%
$49.35 with coupon
Buy It Now
+$9.95 delivery
Located in United States
Listed 20h ago
Search on Amazon
Search on Walmart
Search on AliExpress
Quantity:
1
Sold:
-
[history]
Delivery:
Mon, Dec 21 and Mon, Dec 28
Return:
30 days returns
Brand:
ECCOSubmit
MPN:
271713Submit
UPC:
194891719834Submit
Model:
ECCO MargotSubmit
Start:
2026-12-16
urashoein29 99.9% positive (6K)
ECCO Touch Ballerina 2.0 Ballet Flat Pure Cashmere Bow EU 40 Women's 9 - 9.5  Image 1 of 4

ECCO Touch Ballerina 2.0 Ballet Flat Pure Cashmere Bow EU 40 Women's 9 - 9.5
ECCO
Brand New
$54.95
$ 64.65 - 0%
$ 84.04 - 30%
$ 96.97 - 50%
$ 129.29 - 100%
$52.20 with coupon
Buy It Now
+$9.95 delivery
Located in United States
Listed 20h ago
Search on Amazon
Search on Walmart
Search on AliExpress
Quantity:
1
Sold:
-
[history]
Delivery:
Mon, Dec 21 and Mon, Dec 28
Return:
30 days returns
Brand:
ECCOSubmit
MPN:
271713Submit
UPC:
194892179392Submit
Model:
ECCO MargotSubmit
Start:
2026-12-16
urashoein29 99.9% positive (6K)
ECCO Touch Ballerina 2.0 Margot Ballet Flat Dark Clay Bow EU 40 Women's 9 - 9.5  Image 1 of 4

ECCO Touch Ballerina 2.0 Margot Ballet Flat Dark Clay Bow EU 40 Women's 9 - 9.5
ECCO
Brand New
$64.95
$ 76.41 - 0%
$ 99.34 - 30%
$ 114.62 - 50%
$ 152.82 - 100%
$61.70 with coupon
Buy It Now
+$9.95 delivery
Located in United States
Listed 20h ago
Search on Amazon
Search on Walmart
Search on AliExpress
Quantity:
1
Sold:
-
[history]
Delivery:
Mon, Dec 21 and Mon, Dec 28
Return:
30 days returns
Brand:
ECCOSubmit
MPN:
271713Submit
UPC:
194892037845Submit
Model:
ECCO MargotSubmit
Start:
2026-12-16
urashoein29 99.9% positive (6K)
ECCO Touch Ballerina 2.0 Margot Ballet Flat Night Sky Bow EU 39 Women's 8 - 8.5 Image 1 of 4

ECCO Touch Ballerina 2.0 Margot Ballet Flat Night Sky Bow EU 39 Women's 8 - 8.5
ECCO
Brand New
$58.95
$ 69.35 - 0%
$ 90.16 - 30%
$ 104.03 - 50%
$ 138.71 - 100%
$56.00 with coupon
Buy It Now
+$9.95 delivery
Located in United States
Listed 20h ago
Search on Amazon
Search on Walmart
Search on AliExpress
Quantity:
2
Sold:
-
[history]
Delivery:
Mon, Dec 21 and Mon, Dec 28
Return:
30 days returns
Brand:
ECCOSubmit
MPN:
271713Submit
UPC:
825840853131Submit
Model:
ECCO MargotSubmit
Start:
2026-12-16
urashoein29 99.9% positive (6K)
ECCO Touch Ballerina 2.0 Margot Ballet Flat Night Sky Bow EU 41 Womens 10 - 10.5 Image 1 of 4

ECCO Touch Ballerina 2.0 Margot Ballet Flat Night Sky Bow EU 41 Womens 10 - 10.5
ECCO
Brand New
$58.95
$ 69.35 - 0%
$ 90.16 - 30%
$ 104.03 - 50%
$ 138.71 - 100%
$56.00 with coupon
Buy It Now
+$9.95 delivery
Located in United States
Listed 21h ago
Search on Amazon
Search on Walmart
Search on AliExpress
Quantity:
1
Sold:
-
[history]
Delivery:
Mon, Dec 21 and Mon, Dec 28
Return:
30 days returns
Brand:
ECCOSubmit
MPN:
271713Submit
UPC:
825840853155Submit
Model:
ECCO MargotSubmit
Start:
2026-12-16
urashoein29 99.9% positive (6K)
ECCO Touch Ballerina 2.0 Margot Ballet Flat Marine Blue EU 41 Women's 10 - 10.5 Image 1 of 4

ECCO Touch Ballerina 2.0 Margot Ballet Flat Marine Blue EU 41 Women's 10 - 10.5
ECCO
Brand New
$58.95
$ 69.35 - 0%
$ 90.16 - 30%
$ 104.03 - 50%
$ 138.71 - 100%
$56.00 with coupon
Buy It Now
+$9.95 delivery
Located in United States
Listed 21h ago
Search on Amazon
Search on Walmart
Search on AliExpress
Quantity:
1
Sold:
-
[history]
Delivery:
Mon, Dec 21 and Mon, Dec 28
Return:
30 days returns
Brand:
ECCOSubmit
MPN:
271713Submit
UPC:
194891839372Submit
Model:
ECCO MargotSubmit
Start:
2026-12-16
urashoein29 99.9% positive (6K)
ECCO Touch Ballerina 2.0 Margot Ballet Flat Marine Blue EU 40 Women's 9 - 9.5 US Image 1 of 4

ECCO Touch Ballerina 2.0 Margot Ballet Flat Marine Blue EU 40 Women's 9 - 9.5 US
ECCO
Brand New
$58.95
$ 69.35 - 0%
$ 90.16 - 30%
$ 104.03 - 50%
$ 138.71 - 100%
$56.00 with coupon
Buy It Now
+$9.95 delivery
Located in United States
Listed 21h ago
Search on Amazon
Search on Walmart
Search on AliExpress
Quantity:
3
Sold:
-
[history]
Delivery:
Mon, Dec 21 and Mon, Dec 28
Return:
30 days returns
Brand:
ECCOSubmit
MPN:
271713Submit
UPC:
194891839365Submit
Model:
ECCO MargotSubmit
Start:
2026-12-16
Edit:
2026-12-16
urashoein29 99.9% positive (6K)
ECCO Touch Ballerina 2.0 Margot Ballet Flat Camel Tan Bow EU 42 Womens 11 - 11.5 Image 1 of 4

ECCO Touch Ballerina 2.0 Margot Ballet Flat Camel Tan Bow EU 42 Womens 11 - 11.5
ECCO
Brand New
$54.95
$ 64.65 - 0%
$ 84.04 - 30%
$ 96.97 - 50%
$ 129.29 - 100%
$52.20 with coupon
Buy It Now
+$9.95 delivery
Located in United States
Listed 22h ago
Search on Amazon
Search on Walmart
Search on AliExpress
Quantity:
1
Sold:
-
[history]
Delivery:
Mon, Dec 21 and Mon, Dec 28
Return:
30 days returns
Brand:
ECCOSubmit
MPN:
271713Submit
UPC:
194892038026Submit
Model:
ECCO MargotSubmit
Start:
2026-12-16
urashoein29 99.9% positive (6K)
ECCO Touch Ballerina 2.0 Margot Ballet Flat Camel Brown Bow EU 39 Womens 8 - 8.5 Image 1 of 4

ECCO Touch Ballerina 2.0 Margot Ballet Flat Camel Brown Bow EU 39 Womens 8 - 8.5
ECCO
Brand New
$54.95
$ 64.65 - 0%
$ 84.04 - 30%
$ 96.97 - 50%
$ 129.29 - 100%
$52.20 with coupon
Buy It Now
+$9.95 delivery
Located in United States
Listed 22h ago
Search on Amazon
Search on Walmart
Search on AliExpress
Quantity:
3
Sold:
-
[history]
Delivery:
Mon, Dec 21 and Mon, Dec 28
Return:
30 days returns
Brand:
ECCOSubmit
MPN:
271713Submit
UPC:
194892037999Submit
Model:
ECCO MargotSubmit
Start:
2026-12-16
Edit:
2026-12-16
urashoein29 99.9% positive (6K)
ECCO Touch Ballerina 2.0 Margot Ballet Flat Camel Brown Bow EU 36 Womens 5 - 5.5 Image 1 of 4

ECCO Touch Ballerina 2.0 Margot Ballet Flat Camel Brown Bow EU 36 Womens 5 - 5.5
ECCO
Brand New
$54.95
$ 64.65 - 0%
$ 84.04 - 30%
$ 96.97 - 50%
$ 129.29 - 100%
$52.20 with coupon
Buy It Now
+$9.95 delivery
Located in United States
Listed 22h ago
Search on Amazon
Search on Walmart
Search on AliExpress
Quantity:
2
Sold:
-
[history]
Delivery:
Mon, Dec 21 and Mon, Dec 28
Return:
30 days returns
Brand:
ECCOSubmit
MPN:
271713Submit
UPC:
194892037968Submit
Model:
ECCO MargotSubmit
Start:
2026-12-16
urashoein29 99.9% positive (6K)
ECCO Touch Ballerina 2.0 Margot Ballet Flat Camel Brown Bow EU 40 Womens 9 - 9.5 Image 1 of 4

ECCO Touch Ballerina 2.0 Margot Ballet Flat Camel Brown Bow EU 40 Womens 9 - 9.5
ECCO
Brand New
$54.95
$ 64.65 - 0%
$ 84.04 - 30%
$ 96.97 - 50%
$ 129.29 - 100%
$52.20 with coupon
Buy It Now
+$9.95 delivery
Located in United States
Listed 22h ago
Search on Amazon
Search on Walmart
Search on AliExpress
Quantity:
2
Sold:
-
[history]
Delivery:
Mon, Dec 21 and Mon, Dec 28
Return:
30 days returns
Brand:
ECCOSubmit
MPN:
271713Submit
UPC:
194892038002Submit
Model:
ECCO MargotSubmit
Start:
2026-12-16
Edit:
2026-12-16
urashoein29 99.9% positive (6K)
ECCO Touch Ballerina 2.0 Margot Ballet Flat Black Bow EU 38 Women's  7 - 7.5 US Image 1 of 4

ECCO Touch Ballerina 2.0 Margot Ballet Flat Black Bow EU 38 Women's 7 - 7.5 US
ECCO
Brand New
$58.95
$ 69.35 - 0%
$ 90.16 - 30%
$ 104.03 - 50%
$ 138.71 - 100%
$56.00 with coupon
Buy It Now
+$9.95 delivery
Located in United States
Listed 22h ago
Search on Amazon
Search on Walmart
Search on AliExpress
Quantity:
1
Sold:
-
[history]
Delivery:
Mon, Dec 21 and Mon, Dec 28
Return:
30 days returns
Brand:
ECCOSubmit
MPN:
271713Submit
UPC:
194892038149Submit
Model:
ECCO MargotSubmit
Start:
2026-12-16
urashoein29 99.9% positive (6K)
ECCO Touch Ballerina 2.0 Margot Ballet Flat Black Bow EU 42 Women's 11 - 11.5 US Image 1 of 4

ECCO Touch Ballerina 2.0 Margot Ballet Flat Black Bow EU 42 Women's 11 - 11.5 US
ECCO
Brand New
$58.95
$ 69.35 - 0%
$ 90.16 - 30%
$ 104.03 - 50%
$ 138.71 - 100%
$56.00 with coupon
Buy It Now
+$9.95 delivery
Located in United States
Listed 22h ago
Search on Amazon
Search on Walmart
Search on AliExpress
Quantity:
1
Sold:
-
[history]
Delivery:
Mon, Dec 21 and Mon, Dec 28
Return:
30 days returns
Brand:
ECCOSubmit
MPN:
271713Submit
UPC:
194892038187Submit
Model:
ECCO MargotSubmit
Start:
2026-12-16
urashoein29 99.9% positive (6K)
ECCO Touch Ballerina 2.0 Margot Ballet Flat Black Bow EU 41 Women's 10 - 10.5 US Image 1 of 4

ECCO Touch Ballerina 2.0 Margot Ballet Flat Black Bow EU 41 Women's 10 - 10.5 US
ECCO
Brand New
$58.95
$ 69.35 - 0%
$ 90.16 - 30%
$ 104.03 - 50%
$ 138.71 - 100%
$56.00 with coupon
Buy It Now
+$9.95 delivery
Located in United States
Listed 23h ago
Search on Amazon
Search on Walmart
Search on AliExpress
Quantity:
4
Sold:
-
[history]
Delivery:
Mon, Dec 21 and Mon, Dec 28
Return:
30 days returns
Brand:
ECCOSubmit
MPN:
271713Submit
UPC:
825840503210Submit
Model:
ECCO MargotSubmit
Start:
2026-12-16
urashoein29 99.9% positive (6K)
`;

const eccoRes = extractEbayProductsFromText(realEcco14Sample);
assert.equal(eccoRes.items.length, 14);
assert.equal(eccoRes.successCount, 14);
assert.equal(eccoRes.incompleteCount, 0);
assert.deepEqual(eccoRes.items[0], {
  sl: 1,
  upc: '194891719834',
  title: "ECCO Touch Ballerina 2.0 Margot Ballet Flat Nude Bow EU 41 Women's 10 - 10.5 US",
  price: '$51.95',
  shipping: '$9.95',
  status: 'SUCCESS'
});
assert.deepEqual(eccoRes.items[12], {
  sl: 13,
  upc: '194892038187',
  title: "ECCO Touch Ballerina 2.0 Margot Ballet Flat Black Bow EU 42 Women's 11 - 11.5 US",
  price: '$58.95',
  shipping: '$9.95',
  status: 'SUCCESS'
});
assert.deepEqual(eccoRes.items[13], {
  sl: 14,
  upc: '825840503210',
  title: "ECCO Touch Ballerina 2.0 Margot Ballet Flat Black Bow EU 41 Women's 10 - 10.5 US",
  price: '$58.95',
  shipping: '$9.95',
  status: 'SUCCESS'
});

// 2h. Brand line without gallery Image alt lines & empty MPN before UPC
const brandLineNoImageSample = `
Air Jordan 1 Retro High OG Chicago Men's Size 10
Nike
Brand New
$249.99
+$14.95 delivery
MPN:
UPC:
194500123456Submit
`;
const brandNoImgRes = extractEbayProductsFromText(brandLineNoImageSample);
assert.equal(brandNoImgRes.items.length, 1);
assert.deepEqual(brandNoImgRes.items[0], {
  sl: 1,
  upc: '194500123456',
  title: "Air Jordan 1 Retro High OG Chicago Men's Size 10",
  price: '$249.99',
  shipping: '$14.95',
  status: 'SUCCESS'
});

// 3. CSV & TSV export format (SL, UPC, Title, Price, Shipping Cost, Status)
const ebayCsv = generateEbayProductsCsv(parsed.items);
assert.ok(ebayCsv.startsWith('\uFEFFSL,UPC,Title,Price,Shipping Cost,Status'));
assert.ok(
  ebayCsv.includes(
    "1,194891113359,ECCO Biom Golf Hybrid Waterproof Shoes White Red EU 41 Women's 10 - 10.5 US,$99.95,$9.95,SUCCESS"
  )
);

const ebayTsv = formatEbayProductsTsv(parsed.items);
assert.equal(
  ebayTsv,
  [
    "194891113359\tECCO Biom Golf Hybrid Waterproof Shoes White Red EU 41 Women's 10 - 10.5 US\t$99.95\t$9.95",
    "194891113342\tECCO Biom Golf Hybrid Waterproof Shoes White Red EU 41 Women's 10 - 10.5 US\t$99.95\t$9.95"
  ].join('\n')
);

// 4. "submit" boundary & UPC-only helpers
const submitRes = extractUpcsFromText('UPC: 123456789012submit\nUPC: 987654321098 submit');
assert.deepEqual(submitRes.items.map((i) => i.upc), ['123456789012', '987654321098']);
assert.equal(validateUpcValue('123456789', true), 'Valid');
assert.equal(generateUpcTxt(parsed.items), '194891113359\r\n194891113342');
assert.ok(generateUpcCsv(submitRes.items).startsWith('\uFEFFSL,UPC,Validation Status'));

console.log('upc-extractor-tests.js: ALL PASSED');
