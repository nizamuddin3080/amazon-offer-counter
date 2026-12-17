/**
 * Offline eBay Product Data & UPC Extractor.
 * Zero network requests, zero external dependencies.
 */

import { escapeCsvCell } from './csv-export.js';

export const UPC_STORAGE_KEYS = {
  RESULTS: 'aoc_upc_results',
  SETTINGS: 'aoc_upc_settings'
};

export const DEFAULT_UPC_SETTINGS = {
  removeDuplicates: true,
  permissiveMode: false,
  appendResults: false
};

const CURRENCY_SYM = '(?:(?:C\\s*|US\\s*|AU\\s*)?[$£€¥₹]|USD|GBP|EUR|CAD|AUD)';
const PRICE_VALUE = `${CURRENCY_SYM}\\s*\\d[\\d,]*(?:\\.\\d{2})?(?:\\s*(?:to|-)\\s*(?:${CURRENCY_SYM})?\\s*\\d[\\d,]*(?:\\.\\d{2})?)?`;

const CURRENCY_PRICE_LINE_REGEX = new RegExp(`^(?:Price\\s*:\\s*)?(${PRICE_VALUE})(?:\\s*\\/\\s*ea)?$`, 'i');

const CONDITION_REGEX = /^(?:Brand\s+New|New(?:\s*\(Other\)|\s+with\s+(?:tags|box|defects|imperfections)|\s+without\s+(?:tags|box)|\s*[–-]\s*Open\s+box)?|Open\s+Box|Pre-Owned(?:\s*[–-]\s*(?:Excellent|Good|Fair))?|(?:(?:Certified|Excellent|Very\s+Good|Good|Seller|Manufacturer|eBay)\s*[–-]?\s*)?Refurbished|Used|Like\s+New|Very\s+Good|Good|Acceptable|Parts\s+Only|For\s+parts\s+or\s+not\s+working)(?:\s*[·|•]\s*.+)?$/i;

const FREE_SHIPPING_REGEX = /\bFree\b(?:\s+[\w-]+){0,3}\s+(?:delivery|shipping|postage)\b|\b(?:delivery|shipping|postage)(?:\s+(?:cost|charge|fee))?\s*[:\-]\s*Free\b/i;
const PREFIX_SHIPPING_REGEX = new RegExp(`\\+?\\s*(${PRICE_VALUE})\\s*(?:[\\w-]+\\s+){0,2}(?:delivery|shipping|postage)\\b`, 'i');
const SUFFIX_SHIPPING_REGEX = new RegExp(`\\b(?:delivery|shipping|postage)(?:\\s+(?:cost|charge|fee))?\\s*[:\\-]\\s*\\+?\\s*(${PRICE_VALUE})`, 'i');
const PLUS_SHIPPING_REGEX = new RegExp(`(?:^|Buy\\s+It\\s+Now)\\s*\\+\\s*(${PRICE_VALUE})(?:\\s|$)`, 'i');
const COMBINED_PRICE_SHIPPING_REGEX = new RegExp(
  `^(?:Price\\s*:\\s*)?(${PRICE_VALUE})\\s*(?:\\+\\s*(${PRICE_VALUE})\\s*(?:[\\w-]+\\s+){0,2}(?:delivery|shipping|postage)\\b|(Free\\b(?:\\s+[\\w-]+){0,3}\\s+(?:delivery|shipping|postage)\\b))`,
  'i'
);
const COMPARISON_PRICE_REGEX = new RegExp(`^${PRICE_VALUE}\\s*[-–—]\\s*\\d+(?:\\.\\d+)?\\s*%$`, 'i');
const OTHER_SHIPPING_STATUS_REGEX = /^(?:shipping not specified|freight|calculated shipping|see description for shipping)$/i;
const IMAGE_ALT_SUFFIX_REGEX = /\s+Image\s+\d+\s+of\s+\d+$/i;
const MULTILINE_METADATA_LABEL_REGEX = /^(?:Quantity|Sold|Watchers|Delivery|Shipping|Return|Returns|Brand|MPN|SKU|ISBN|EAN|ASIN|GTIN|Model|Style|Color|Size|Type|Department|Start|Edit|Updated|Ended|Category|Item\s+Number|Condition)\s*:\s*$/i;

/**
 * Clean markdown images/links from a line while preserving readable text.
 * @param {string} line
 * @returns {string}
 */
function cleanMarkdownLine(line) {
  return String(line ?? '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // remove markdown images
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // unwrap markdown links
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Clean eBay copy-paste artifacts from an extracted product title.
 * @param {string} text
 * @returns {string}
 */
function cleanTitleText(text) {
  return String(text ?? '')
    .replace(/^Product\s+title\s*:\s*/i, '')
    .replace(/^New\s+Listing(?:\s+|(?=[A-Z0-9"'\(\[]))/, '')
    .replace(/\s*Opens in a new window or tab\.?$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract standalone price value from a line, or null if not a price line.
 * @param {string} line
 * @returns {string | null}
 */
function extractPriceFromLine(line) {
  const m = line.match(CURRENCY_PRICE_LINE_REGEX);
  return m && m[1] ? m[1].trim() : null;
}

/**
 * Extract shipping cost ("Free", "$9.95", etc.) from a line, or null if not a shipping cost.
 * @param {string} line
 * @returns {string | null}
 */
function extractShippingFromLine(line) {
  if (FREE_SHIPPING_REGEX.test(line)) {
    return 'Free';
  }
  const prefixMatch = line.match(PREFIX_SHIPPING_REGEX);
  if (prefixMatch && prefixMatch[1]) {
    return prefixMatch[1].trim();
  }
  const suffixMatch = line.match(SUFFIX_SHIPPING_REGEX);
  if (suffixMatch && suffixMatch[1]) {
    return suffixMatch[1].trim();
  }
  const plusMatch = line.match(PLUS_SHIPPING_REGEX);
  if (plusMatch && plusMatch[1]) {
    return plusMatch[1].trim();
  }
  return null;
}

function isShippingLine(line) {
  return extractShippingFromLine(line) !== null || OTHER_SHIPPING_STATUS_REGEX.test(line);
}

/**
 * Lines that can appear adjacent to a title (before Condition) and should be skipped
 * without discarding a previously captured title candidate.
 */
function isTitleAdjacentNoise(line) {
  if (!line) return true;
  if (/^(?:Opens in a new window or tab\.?|Sponsored|New Listing|history|\[history\]|eBay|All Listings|Auction|Filter|Filters)$/i.test(line)) return true;
  if (/^(?:Search results?\b|Sort\s*:)/i.test(line)) return true;
  if (/^\d[\d,]*\+?\s+results?\b/i.test(line)) return true;
  if (/^\d+(?:\.\d+)?\s+out\s+of\s+5\s+stars\.?$/i.test(line)) return true;
  if (/^\(\d[\d,]*\)$/.test(line)) return true;
  if (/^\d[\d,]*\s+product\s+ratings?\b/i.test(line)) return true;
  return false;
}

/**
 * Card metadata lines that appear after Condition/Price inside an eBay listing card.
 */
function isCardMetadataLine(line) {
  if (!line) return true;
  if (/^(?:Product title:|Another product block:)$/i.test(line)) return true;
  if (/^(?:Located in |Listed\s+|Search on\s+|Quantity\s*:|Sold\s*:|Watchers\s*:|Delivery\s*:|Return\s*:|Returns\s*:|Brand\s*:|Model\s*:|Style\s*:|Color\s*:|Size\s*:|Type\s*:|Department\s*:|Start\s*:|Edit\s*:|Updated\s*:|Ended\s*:|Category\s*:|Item\s+Number\s*:|Time left\s*:|Was\s*:|Previous price\s*:|List price\s*:|Original price\s*:|Trending at\s*:)/i.test(line)) return true;
  if (/^from\s+[A-Z]/.test(line)) return true; // e.g. "from United States"
  if (/^Was\s*:?\s*(?:(?:C\s*|US\s*|AU\s*)?[$£€¥₹]|USD|GBP|EUR|CAD|AUD)/i.test(line)) return true;
  if (/^(?:Save\s+(?:up to\s+)?\d+\s*%|Extra\s+\d+\s*%\s*off)/i.test(line)) return true;
  if (/^(?:UPC|MPN|SKU|ISBN|EAN|ASIN|GTIN)\s*:/i.test(line)) return true;
  if (/^UPC$/i.test(line)) return true;
  if (/with coupon/i.test(line)) return true;
  if (COMPARISON_PRICE_REGEX.test(line)) return true; // comparison/discount price like "$117.59 - 0%"
  if (/Buy It Now/i.test(line) || isShippingLine(line)) return true;
  if (/^(?:or Best Offer|Top Rated Plus|Top Rated Seller|Authenticity Guarantee|eBay Money Back Guarantee|Free returns|Returns accepted|Direct from brand|Benefits charity|Almost gone|Last one|Save this search|Shop on eBay|Customs services and international tracking provided|submit|Free local pickup|Local pickup|-|—|N\/A)$/i.test(line)) return true;
  if (/^\d+\s+days?\s+returns?$/i.test(line)) return true;
  if (/^\d{4}-\d{2}-\d{2}$/.test(line)) return true;
  if (/\SSubmit$/.test(line)) return true; // e.g. "ECCOSubmit", "271713Submit", "ECCO MargotSubmit"
  if (/^Only\s+\d+\s+left!?$/i.test(line)) return true;
  if (/^\d+\+?\s*(?:sold|watchers?|bids?)$/i.test(line)) return true;
  if (/^\d+[dhm](?:\s+\d+[hm])?\s+left$/i.test(line)) return true;
  if (/^\S+\s+\([\d,]+\)\s+\d+(?:\.\d+)?%$/.test(line)) return true;
  if (/^(?:\S+\s+)?\d+(?:\.\d+)?%\s+positive(?:\s*\([\d.,KMB]+\))?$/i.test(line)) return true;
  return false;
}

function isMetadataOrNoiseLine(line) {
  return isTitleAdjacentNoise(line) || isCardMetadataLine(line);
}

/**
 * Parse copied eBay product page text into structured product records in serial order:
 * SL, UPC, Title, Price, Shipping Cost, Status.
 *
 * @param {string} rawText
 * @param {{ removeDuplicates?: boolean }} [options]
 */
export function extractEbayProductsFromText(rawText, { removeDuplicates = true } = {}) {
  const text = String(rawText ?? '');
  if (!text.trim()) {
    return {
      items: [],
      totalFound: 0,
      successCount: 0,
      incompleteCount: 0,
      duplicateCount: 0
    };
  }

  const rawLines = text.split(/\r?\n/);
  const blocks = [];
  let currentBlock = null;
  let pendingTitleLines = [];

  const flushBlock = () => {
    if (currentBlock) {
      // Discard stray price-only fragments (e.g. sidebar price filter) with no condition, shipping, or UPC
      if (
        currentBlock.condition ||
        currentBlock.upc !== 'Not Available' ||
        currentBlock.shipping !== 'Not Available'
      ) {
        blocks.push(currentBlock);
      }
      currentBlock = null;
    }
  };

  const extractTitleFromPending = (lines) => {
    if (!lines.length) return 'Title Not Found';

    // 1. Prefer the last Markdown product link [Product Title](https://...) if present (ignoring images and [history])
    for (let k = lines.length - 1; k >= 0; k--) {
      const raw = lines[k].trim();
      if (/^!\[/.test(raw)) continue;
      const mdLink = raw.match(/^\[([^\]]+)\]\(https?:\/\/[^)]+\)(?:\s*Opens in a new window or tab\.?)?$/i);
      if (mdLink && mdLink[1] && !/^history$/i.test(mdLink[1].trim())) {
        const cleaned = cleanTitleText(mdLink[1].replace(IMAGE_ALT_SUFFIX_REGEX, ''));
        if (cleaned) return cleaned;
      }
    }

    // 2. Partition into normal title candidates vs gallery "Image X of Y" alt-text candidates
    const normalCandidates = [];
    const imageAltCandidates = [];
    for (const raw of lines) {
      const unwrapped = cleanMarkdownLine(raw);
      if (!unwrapped) continue;
      if (IMAGE_ALT_SUFFIX_REGEX.test(unwrapped)) {
        const stripped = cleanTitleText(unwrapped.replace(IMAGE_ALT_SUFFIX_REGEX, ''));
        if (stripped && !isMetadataOrNoiseLine(stripped)) {
          imageAltCandidates.push(stripped);
        }
        continue;
      }
      const cleaned = cleanTitleText(unwrapped);
      if (cleaned && !isMetadataOrNoiseLine(cleaned)) {
        normalCandidates.push(cleaned);
      }
    }

    if (normalCandidates.length > 0) {
      const last = normalCandidates[normalCandidates.length - 1];
      const prev = normalCandidates.length >= 2 ? normalCandidates[normalCandidates.length - 2] : null;
      const imageAltSet = new Set(imageAltCandidates.map((s) => s.toLowerCase()));

      if (prev) {
        // Strongest signal: prev matches the gallery "Image X of Y" alt text while last is a trailing brand/subtitle line
        if (imageAltSet.has(prev.toLowerCase()) && !imageAltSet.has(last.toLowerCase())) {
          return prev;
        }

        // eBay listings often show a short brand line (e.g. "ECCO", "Nike", "New Balance")
        // directly between the full product title and Condition ("Brand New").
        const prevWords = prev.split(/\s+/).length;
        const lastWords = last.split(/\s+/).length;
        const isTrailingBrandLine =
          prevWords >= 4 &&
          prev.length >= Math.max(last.length + 10, Math.round(last.length * 1.5)) &&
          lastWords <= 3 &&
          last.length <= 30 &&
          (prev.toLowerCase().includes(last.toLowerCase()) || !/\d/.test(last));

        if (isTrailingBrandLine) {
          return prev;
        }
      }

      // If only a short brand line was captured without a standalone title, recover full title from gallery alt text
      if (imageAltCandidates.length > 0) {
        const latestAlt = imageAltCandidates[imageAltCandidates.length - 1];
        if (
          last.split(/\s+/).length <= 3 &&
          latestAlt.length >= Math.max(last.length + 10, Math.round(last.length * 1.5)) &&
          latestAlt.toLowerCase().includes(last.toLowerCase())
        ) {
          return latestAlt;
        }
      }

      return last;
    }

    if (imageAltCandidates.length > 0) {
      return imageAltCandidates[imageAltCandidates.length - 1];
    }

    return 'Title Not Found';
  };

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i].trim();
    const line = cleanMarkdownLine(rawLine);
    if (!line) continue;

    // Explicit section markers
    if (/^(?:Product title:|Another product block:)$/i.test(line)) {
      if (currentBlock && (currentBlock.upc !== 'Not Available' || currentBlock.price !== 'Not Available')) {
        flushBlock();
        pendingTitleLines = [];
      }
      continue;
    }

    // Inline "Product title: Actual Title"
    const inlineTitleMatch = line.match(/^Product\s+title\s*:\s*(.+)$/i);
    if (inlineTitleMatch && inlineTitleMatch[1]) {
      if (currentBlock && (currentBlock.upc !== 'Not Available' || currentBlock.price !== 'Not Available')) {
        flushBlock();
      }
      pendingTitleLines = [inlineTitleMatch[1].trim()];
      continue;
    }

    // Condition line starts a new product block using pendingTitleLines as its title
    if (CONDITION_REGEX.test(line)) {
      flushBlock();
      const title = extractTitleFromPending(pendingTitleLines);
      pendingTitleLines = [];
      currentBlock = {
        title,
        condition: line,
        price: 'Not Available',
        shipping: 'Not Available',
        upc: 'Not Available'
      };
      continue;
    }

    const standalonePrice = extractPriceFromLine(line);
    const combinedMatch = !standalonePrice ? line.match(COMBINED_PRICE_SHIPPING_REGEX) : null;
    const combinedPrice = combinedMatch ? combinedMatch[1].trim() : null;
    const combinedShipping = combinedMatch ? (combinedMatch[3] ? 'Free' : combinedMatch[2].trim()) : null;

    if (!currentBlock) {
      // Support condition-less eBay blocks (Title -> Price -> Shipping -> UPC)
      if (standalonePrice || combinedPrice) {
        const title = extractTitleFromPending(pendingTitleLines);
        pendingTitleLines = [];
        currentBlock = {
          title,
          condition: '',
          price: standalonePrice || combinedPrice,
          shipping: combinedShipping || 'Not Available',
          upc: 'Not Available'
        };
        continue;
      }

      if (!isMetadataOrNoiseLine(line)) {
        pendingTitleLines.push(rawLine);
      }
      continue;
    }

    // Combined price + shipping on one line (e.g. "$99.95 + $9.95 shipping" or "$99.95 Free shipping")
    if (combinedPrice) {
      if (currentBlock.price === 'Not Available') {
        currentBlock.price = combinedPrice;
        if (currentBlock.shipping === 'Not Available' && combinedShipping) {
          currentBlock.shipping = combinedShipping;
        }
        pendingTitleLines = [];
        continue;
      }
      if (pendingTitleLines.length > 0) {
        flushBlock();
        const title = extractTitleFromPending(pendingTitleLines);
        pendingTitleLines = [];
        currentBlock = {
          title,
          condition: '',
          price: combinedPrice,
          shipping: combinedShipping || 'Not Available',
          upc: 'Not Available'
        };
        continue;
      }
      continue;
    }

    // Main listing price: first standalone currency price after condition, before coupon/comparison
    if (standalonePrice) {
      if (currentBlock.price === 'Not Available') {
        currentBlock.price = standalonePrice;
        pendingTitleLines = [];
        continue;
      }
      // If current block already has a price AND we collected a title candidate for the next item,
      // this price starts the next (condition-less) product block.
      if (pendingTitleLines.length > 0) {
        flushBlock();
        const title = extractTitleFromPending(pendingTitleLines);
        pendingTitleLines = [];
        currentBlock = {
          title,
          condition: '',
          price: standalonePrice,
          shipping: 'Not Available',
          upc: 'Not Available'
        };
        continue;
      }
      continue;
    }

    // Shipping cost extraction
    if (/Buy It Now/i.test(line) || isShippingLine(line)) {
      if (currentBlock.shipping === 'Not Available') {
        const parsedShipping = extractShippingFromLine(line);
        if (parsedShipping) {
          currentBlock.shipping = parsedShipping;
        }
      }
      pendingTitleLines = [];
      continue;
    }

    // UPC extraction (strict numeric boundary so "submit" is never captured)
    // Supports same-line (UPC: 123456) and next-line (UPC:\n123456 or UPC\n123456789012)
    const upcMatch = line.match(/(?:^|[^A-Za-z])UPC\s*:\s*(\d+)/i);
    if (upcMatch && upcMatch[1]) {
      currentBlock.upc = upcMatch[1];
      pendingTitleLines = [];
      continue;
    }
    if (/^UPC\s*:\s*$/i.test(line) || /^UPC$/i.test(line)) {
      const requireStandardLen = !line.includes(':');
      for (let j = i + 1; j < rawLines.length; j++) {
        const nextLine = cleanMarkdownLine(rawLines[j]);
        if (!nextLine) continue;
        const nextDigits = requireStandardLen ? nextLine.match(/^(\d{8,14})\b/) : nextLine.match(/^(\d+)/);
        if (nextDigits && nextDigits[1]) {
          currentBlock.upc = nextDigits[1];
          i = j;
        }
        break;
      }
      pendingTitleLines = [];
      continue;
    }

    // Multi-line card metadata labels (e.g. "Brand:\nECCOSubmit", "Model:\nECCO MargotSubmit", "Delivery:\nMon, Dec 21...")
    if (MULTILINE_METADATA_LABEL_REGEX.test(line)) {
      const isShippingLabel = /^(?:Delivery|Shipping)\s*:\s*$/i.test(line);
      for (let j = i + 1; j < rawLines.length; j++) {
        const nextLine = cleanMarkdownLine(rawLines[j]);
        if (!nextLine) continue;
        const nextIsBoundary =
          /^UPC\s*:?\s*$/i.test(nextLine) ||
          /(?:^|[^A-Za-z])UPC\s*:\s*\d+/i.test(nextLine) ||
          MULTILINE_METADATA_LABEL_REGEX.test(nextLine) ||
          CONDITION_REGEX.test(nextLine) ||
          IMAGE_ALT_SUFFIX_REGEX.test(nextLine);
        if (!nextIsBoundary) {
          if (isShippingLabel && currentBlock.shipping === 'Not Available') {
            const nextShip = extractShippingFromLine(`${line} ${nextLine}`);
            if (nextShip) currentBlock.shipping = nextShip;
          }
          i = j;
        }
        break;
      }
      pendingTitleLines = [];
      continue;
    }

    // Card metadata belongs to the open block, so clear any tentative next-title candidate
    if (isCardMetadataLine(line)) {
      pendingTitleLines = [];
      continue;
    }

    // Title-adjacent noise (e.g. "Opens in a new window or tab", "Sponsored", ratings) is ignored
    if (isTitleAdjacentNoise(line)) {
      continue;
    }

    // Non-metadata line after UPC starts the next listing's title
    if (currentBlock.upc !== 'Not Available') {
      flushBlock();
      pendingTitleLines = [rawLine];
      continue;
    }

    // If the open block already has a price (and no UPC yet), tentatively collect this line
    // as a next-block title candidate so a block without UPC doesn't swallow the next item's title.
    if (currentBlock.price !== 'Not Available') {
      pendingTitleLines.push(rawLine);
    }
  }

  flushBlock();

  // Fallback: if no structured blocks were found, extract any standalone UPCs
  if (blocks.length === 0) {
    const fallback = extractUpcsFromText(text, { removeDuplicates });
    const items = fallback.items.map((u, idx) => ({
      sl: idx + 1,
      upc: u.upc,
      title: 'Title Not Found',
      price: 'Not Available',
      shipping: 'Not Available',
      status: 'Incomplete'
    }));
    return {
      items,
      totalFound: fallback.totalFound,
      successCount: 0,
      incompleteCount: items.length,
      duplicateCount: fallback.duplicateCount
    };
  }

  const seenUpcs = new Set();
  const items = [];
  let duplicateCount = 0;
  let successCount = 0;
  let incompleteCount = 0;

  for (const b of blocks) {
    if (b.upc !== 'Not Available') {
      if (seenUpcs.has(b.upc)) {
        duplicateCount++;
        if (removeDuplicates) continue;
      } else {
        seenUpcs.add(b.upc);
      }
    }

    const isComplete =
      b.upc !== 'Not Available' &&
      b.title !== 'Title Not Found' &&
      b.price !== 'Not Available';
    const status = isComplete ? 'SUCCESS' : 'Incomplete';
    if (isComplete) successCount++;
    else incompleteCount++;

    items.push({
      sl: items.length + 1,
      upc: b.upc,
      title: b.title,
      price: b.price,
      shipping: b.shipping,
      status
    });
  }

  return {
    items,
    totalFound: blocks.length,
    successCount,
    incompleteCount,
    duplicateCount
  };
}

/**
 * Extract all explicitly labelled "UPC:" values from raw pasted text.
 * @param {string} rawText
 * @param {{ removeDuplicates?: boolean, permissiveMode?: boolean }} [options]
 */
export function extractUpcsFromText(rawText, { removeDuplicates = true, permissiveMode = false } = {}) {
  const text = String(rawText ?? '');
  if (!text.trim()) {
    return {
      items: [],
      totalFound: 0,
      validCount: 0,
      invalidCount: 0,
      duplicateCount: 0
    };
  }

  const regex = /(?:^|[^A-Za-z])UPC\s*:\s*(\d+)/gi;
  const seen = new Set();
  const items = [];
  let totalFound = 0;
  let duplicateCount = 0;
  let validCount = 0;
  let invalidCount = 0;

  let match;
  while ((match = regex.exec(text)) !== null) {
    const rawValue = match[1].trim();
    if (!rawValue) continue;

    totalFound++;

    if (seen.has(rawValue)) {
      duplicateCount++;
      if (removeDuplicates) continue;
    } else {
      seen.add(rawValue);
    }

    const status = validateUpcValue(rawValue, permissiveMode);
    if (status === 'Valid') validCount++;
    else invalidCount++;

    items.push({
      sl: items.length + 1,
      upc: rawValue,
      status
    });
  }

  return {
    items,
    totalFound,
    validCount,
    invalidCount,
    duplicateCount
  };
}

export function validateUpcValue(value, permissiveMode = false) {
  if (!/^\d+$/.test(value)) return 'Invalid / Review';
  if (value.length === 12 || value.length === 8) return 'Valid';
  if (permissiveMode && value.length >= 6 && value.length <= 14) return 'Valid';
  return 'Invalid / Review';
}

export function generateUpcTxt(items) {
  return items
    .map((i) => i.upc)
    .filter((u) => u && u !== 'Not Available' && u !== 'UPC Not Found')
    .join('\r\n');
}

export function generateUpcCsv(items) {
  const headers = ['SL', 'UPC', 'Validation Status'];
  const rows = [headers.map(escapeCsvCell).join(',')];
  items.forEach((item, idx) => {
    rows.push([item.sl ?? idx + 1, item.upc, item.status].map(escapeCsvCell).join(','));
  });
  return '\uFEFF' + rows.join('\r\n');
}

/**
 * Format items serially as tab-separated values for spreadsheet paste:
 * UPC <TAB> Title <TAB> Price <TAB> Shipping Cost
 * @param {Array<object>} items
 * @returns {string}
 */
export function formatEbayProductsTsv(items) {
  const cleanCell = (val, fallback) =>
    String(val || fallback)
      .replace(/[\t\r\n]+/g, ' ')
      .trim();

  return items
    .map((item) =>
      [
        cleanCell(item.upc, 'Not Available'),
        cleanCell(item.title, 'Title Not Found'),
        cleanCell(item.price, 'Not Available'),
        cleanCell(item.shipping, 'Not Available')
      ].join('\t')
    )
    .join('\n');
}

export function generateEbayProductsCsv(items) {
  const headers = ['SL', 'UPC', 'Title', 'Price', 'Shipping Cost', 'Status'];
  const rows = [headers.map(escapeCsvCell).join(',')];
  items.forEach((item, idx) => {
    rows.push([
      item.sl ?? idx + 1,
      item.upc ?? 'Not Available',
      item.title ?? 'Title Not Found',
      item.price ?? 'Not Available',
      item.shipping ?? 'Not Available',
      item.status ?? ''
    ].map(escapeCsvCell).join(','));
  });
  return '\uFEFF' + rows.join('\r\n');
}
