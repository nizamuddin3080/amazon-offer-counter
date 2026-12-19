/**
 * Isolated eBay vs Amazon Profit Calculator Engine.
 * 100% local, zero external dependencies, zero side effects on existing extension modules.
 *
 * Exact Formulas:
 *   Amazon Fee       = Amazon Lowest Price * 0.15
 *   eBay Total Cost  = eBay Item Price + eBay Shipping
 *   Current Profit   = Amazon Lowest Price - Amazon Fee - eBay Total Cost
 *   Target Price     = Amazon Lowest Price - Minimum Price Gap
 *   Target Profit    = Target Price - Amazon Fee - eBay Total Cost
 *
 * IMPORTANT: No additional fixed $10 cost is ever deducted.
 */

import { escapeCsvCell } from './csv-export.js';

export const PROFIT_STORAGE_KEYS = Object.freeze({
  STATE: 'aoc_profit_calc_state',
  SETTINGS: 'aoc_profit_calc_settings'
});

export const DEFAULT_PROFIT_SETTINGS = Object.freeze({
  minPriceGap: 10
});

export const AMAZON_FEE_RATE = 0.15;

/**
 * Round to 2 decimal places safely, avoiding floating-point artifacts and -0.
 * @param {number} n
 * @returns {number}
 */
export function roundMoney(n) {
  if (!Number.isFinite(n)) return 0;
  const rounded = Math.round((n + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) || Math.abs(rounded) < 0.005 ? 0 : rounded;
}

/**
 * Format a numeric dollar amount consistently with 2 decimal places (e.g. "$15.00", "-$5.00", "$0.00").
 * Returns "Not Available" when null/invalid.
 * @param {number | null | undefined} value
 * @returns {string}
 */
export function formatCurrency(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'Not Available';
  }
  const normalized = roundMoney(value);
  const sign = normalized < 0 ? '-' : '';
  return `${sign}$${Math.abs(normalized).toFixed(2)}`;
}

/**
 * Normalize a UPC string for exact matching while preserving all original digits and leading zeros.
 * Strips surrounding spaces, optional "UPC:" prefix, internal spaces, and hyphens.
 * Returns null if the value is missing/unavailable or not a valid UPC.
 *
 * @param {unknown} raw
 * @param {{ strictLength?: boolean }} [options]
 * @returns {{ key: string, display: string } | null}
 */
export function normalizeUpc(raw, { strictLength = false } = {}) {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/^UPC\s*:\s*/i, '')
    .trim();

  if (!cleaned) return null;
  if (/^(?:not\s+available|upc\s+not\s+found|n\/a|na|none|--|—|-)$/i.test(cleaned)) {
    return null;
  }

  // Must not contain currency symbols or URLs
  if (/[$£€¥₹]|https?:\/\//i.test(cleaned)) return null;

  // Numeric UPC (allows spaces and hyphens as formatting separators; preserves leading zeros)
  if (/^[\d\s-]+$/.test(cleaned)) {
    const digits = cleaned.replace(/[\s-]+/g, '');
    if (!digits) return null;
    if (strictLength && (digits.length < 5 || digits.length > 18)) {
      return null;
    }
    if (!strictLength && digits.length < 4) {
      return null;
    }
    return { key: digits, display: digits };
  }

  return null;
}

/**
 * Parse a monetary price cell.
 * Rejects "--", "Not Available", offer counts ("15 Used & New Offers"), URLs, ranges, negative prices, and UPC digits.
 * Zero ($0.00 / 0) IS accepted as a valid numeric price.
 *
 * @param {unknown} raw
 * @param {{ allowBareNumber?: boolean }} [options]
 * @returns {{ valid: boolean, value: number | null, isDash: boolean, isUnavailable: boolean, raw: string }}
 */
export function parsePriceCell(raw, { allowBareNumber = false } = {}) {
  const s = String(raw ?? '').trim();
  if (!s) {
    return { valid: false, value: null, isDash: false, isUnavailable: true, raw: s };
  }

  if (/^(?:--|—|-|n\/a|na|not\s+available|none|null|undefined)$/i.test(s)) {
    return {
      valid: false,
      value: null,
      isDash: s === '--' || s === '—',
      isUnavailable: true,
      raw: s
    };
  }

  // Never confuse Amazon offer counts, URLs, or statuses with prices
  if (
    /offers?|used\s*(?:&|and)\s*new|new\s*(?:&|and)\s*used|https?:\/\/|^(?:success|failed|pending|processing|incomplete|open)$/i.test(
      s
    )
  ) {
    return { valid: false, value: null, isDash: false, isUnavailable: false, raw: s };
  }

  // Reject price ranges ("$50.00 to $80.00", "$50 - $80") and negative input prices
  if (/\bto\b/i.test(s) || /\d\s*[-–—]\s*(?:[$£€¥₹]|\d)/.test(s)) {
    return { valid: false, value: null, isDash: false, isUnavailable: false, raw: s };
  }
  if (/^-\s*[$£€¥₹\d]/.test(s) || /^[$£€¥₹]\s*-/.test(s)) {
    return { valid: false, value: null, isDash: false, isUnavailable: false, raw: s };
  }

  // Currency-prefixed amount (e.g. "$65.00", "US $100", "+$9.95", "£45.00", "USD 120.50")
  const currMatch = s.match(
    /^(?:\+\s*)?(?:(?:C|US|AU|UK)\s*)?(?:[$£€¥₹]|USD|GBP|EUR|CAD|AUD)\s*(\d[\d,]*(?:\.\d{1,2})?)$/i
  );
  if (currMatch) {
    const num = Number(currMatch[1].replace(/,/g, ''));
    if (Number.isFinite(num) && num >= 0) {
      return { valid: true, value: roundMoney(num), isDash: false, isUnavailable: false, raw: s };
    }
    return { valid: false, value: null, isDash: false, isUnavailable: false, raw: s };
  }

  // Bare numeric price (only when column context allows it; strictly refuses UPC-like digit strings)
  if (allowBareNumber) {
    // Reject leading-zero multi-digit integers ("012345") or 6+ bare digits without decimals ("123456")
    if (/^0\d+$/.test(s) || /^\d{6,}$/.test(s)) {
      return { valid: false, value: null, isDash: false, isUnavailable: false, raw: s };
    }
    const bareMatch = s.match(/^(?:\+\s*)?(\d{1,5}(?:,\d{3})*(?:\.\d{1,2})?)$/);
    if (bareMatch) {
      const num = Number(bareMatch[1].replace(/,/g, ''));
      if (Number.isFinite(num) && num >= 0) {
        return { valid: true, value: roundMoney(num), isDash: false, isUnavailable: false, raw: s };
      }
    }
  }

  return { valid: false, value: null, isDash: false, isUnavailable: false, raw: s };
}

/**
 * Parse an eBay shipping cell.
 * - Explicitly "Free" (e.g. "Free", "Free shipping", "Free delivery") -> $0.00
 * - Valid numerical amount -> numeric value
 * - Missing / "Not Available" / "--" / unidentifiable -> invalid (NEVER silently defaults to $0)
 *
 * @param {unknown} raw
 * @param {{ allowBareNumber?: boolean }} [options]
 * @returns {{ valid: boolean, value: number | null, isFree: boolean, isMissing: boolean, raw: string }}
 */
export function parseShippingCell(raw, { allowBareNumber = false } = {}) {
  const s = String(raw ?? '').trim();
  if (!s) {
    return { valid: false, value: null, isFree: false, isMissing: true, raw: s };
  }

  if (/^free(?:\s+[\w-]+){0,3}(?:\s+(?:shipping|delivery|postage))?$/i.test(s)) {
    return { valid: true, value: 0, isFree: true, isMissing: false, raw: s };
  }

  // Support embedded shipping text like "+$9.95 delivery" or "+$5.00 shipping"
  const deliveryTrimmed = s.replace(/\s+(?:shipping|delivery|postage)(?:\s+estimate)?$/i, '').trim();
  const parsed = parsePriceCell(deliveryTrimmed, { allowBareNumber });
  if (parsed.valid) {
    return { valid: true, value: parsed.value, isFree: false, isMissing: false, raw: s };
  }

  return {
    valid: false,
    value: null,
    isFree: false,
    isMissing: parsed.isUnavailable || /^(?:calculated|shipping\s+not\s+specified|freight)/i.test(s),
    raw: s
  };
}

/**
 * RFC 4180 CSV parser supporting quoted fields containing commas and escaped quotes.
 * @param {string} text
 * @returns {string[][]}
 */
function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

/**
 * Split raw text into rows of cells, automatically detecting TSV, CSV, or multi-space tables.
 * @param {string} rawText
 * @returns {{ mode: 'tsv' | 'csv' | 'spaces' | 'lines', rows: string[][] }}
 */
function tokenizeTableText(rawText) {
  const cleanText = String(rawText ?? '').replace(/^\uFEFF/, '');
  const lines = cleanText
    .split(/\r?\n/)
    .map((l) => l.replace(/\r$/, ''))
    .filter((l) => l.trim() !== '');

  if (lines.length === 0) {
    return { mode: 'lines', rows: [] };
  }

  const tabLines = lines.filter((l) => l.includes('\t')).length;
  if (tabLines > 0 && tabLines >= Math.ceil(lines.length * 0.4)) {
    return {
      mode: 'tsv',
      rows: lines.map((l) => l.split('\t').map((c) => c.trim()))
    };
  }

  // Check if CSV (comma-separated, at least 2 columns across most non-empty lines)
  const csvCandidateRows = parseCsvRows(cleanText);
  const multiColCsv = csvCandidateRows.filter((r) => r.length >= 2).length;
  if (multiColCsv > 0 && multiColCsv >= Math.ceil(csvCandidateRows.length * 0.5)) {
    // Guard against prose/titles with one stray comma when there's actually multi-space alignment
    const multiSpaceLines = lines.filter((l) => l.trim().split(/\s{2,}/).length >= 2).length;
    const firstHasHeaderComma = /(?:upc|price|shipping|original\s*input|lowest\s*price)/i.test(lines[0]) && lines[0].includes(',');
    if (firstHasHeaderComma || multiSpaceLines < multiColCsv) {
      return { mode: 'csv', rows: csvCandidateRows };
    }
  }

  // Check multi-space separated columns (e.g. "123456    $65.00      $5.00")
  const spaceRows = lines.map((l) => l.trim().split(/\s{2,}/).map((c) => c.trim()));
  const multiSpace = spaceRows.filter((r) => r.length >= 2).length;
  if (multiSpace > 0 && multiSpace >= Math.ceil(lines.length * 0.4)) {
    return { mode: 'spaces', rows: spaceRows };
  }

  // Check single-space separated compact rows (e.g. "123456 $100.00" or "123456 $65.00 $5.00")
  const singleSpaceRows = lines.map((l) => l.trim().split(/\s+/));
  const looksCompactRows = singleSpaceRows.filter((r) => {
    if (r.length < 2 || r.length > 5) return false;
    return Boolean(normalizeUpc(r[0], { strictLength: true }));
  }).length;
  if (looksCompactRows > 0 && looksCompactRows >= Math.ceil(lines.length * 0.4)) {
    return { mode: 'spaces', rows: singleSpaceRows };
  }

  return { mode: 'lines', rows: lines.map((l) => [l.trim()]) };
}

function isStatusCell(cell) {
  return /^(?:success|failed|pending|processing|incomplete|valid|invalid\s*\/\s*review)$/i.test(
    String(cell ?? '').trim()
  );
}

function isSmallSerialCell(cell) {
  return /^\d{1,4}$/.test(String(cell ?? '').trim());
}

/**
 * Detect header column indices for eBay extracted data.
 */
function detectEbayHeader(row) {
  const map = { upc: -1, title: -1, price: -1, shipping: -1, status: -1, sl: -1 };
  row.forEach((rawCell, idx) => {
    const c = rawCell.trim().toLowerCase();
    if (!c) return;
    if (map.upc === -1 && /^(?:upc|upc\s*code|barcode|gtin|ean)$/.test(c)) map.upc = idx;
    else if (map.price === -1 && /^(?:price|ebay\s*price|item\s*price|ebay\s*item\s*price)$/.test(c)) map.price = idx;
    else if (
      map.shipping === -1 &&
      /^(?:shipping|shipping\s*cost|shipping\s*charge|ebay\s*shipping|delivery|postage)$/.test(c)
    ) {
      map.shipping = idx;
    } else if (map.title === -1 && /^(?:title|product\s*title|item\s*title|name)$/.test(c)) map.title = idx;
    else if (map.status === -1 && /^(?:status|state)$/.test(c)) map.status = idx;
    else if (map.sl === -1 && /^(?:sl|#|no\.?|serial)$/.test(c)) map.sl = idx;
  });

  if (map.upc !== -1 && (map.price !== -1 || map.shipping !== -1)) {
    return map;
  }
  return null;
}

/**
 * Parse a single headerless eBay row into a normalized record.
 */
function parseHeaderlessEbayRow(rawCells, rowIndex) {
  // Trim leading empty cell (from HTML table checkbox column)
  const cells = [...rawCells];
  while (cells.length > 0 && cells[0] === '') cells.shift();
  if (cells.length === 0) return null;

  // Strip optional leading SL column if remaining cells still contain UPC + prices
  if (cells.length >= 4 && isSmallSerialCell(cells[0])) {
    const secondIsUpc = Boolean(normalizeUpc(cells[1], { strictLength: true }));
    const secondIsPrice = parsePriceCell(cells[1]).valid;
    if (secondIsUpc || secondIsPrice) {
      cells.shift();
    }
  }

  // Strip trailing Status column if present
  if (cells.length >= 3 && isStatusCell(cells[cells.length - 1])) {
    cells.pop();
  }

  // Pattern 1 (Current eBay Extractor Copy All): [UPC, Title, Price, Shipping]
  if (cells.length === 4) {
    const upc0 = normalizeUpc(cells[0], { strictLength: false });
    if (upc0) {
      const priceParsed = parsePriceCell(cells[2], { allowBareNumber: true });
      const shipParsed = parseShippingCell(cells[3], { allowBareNumber: true });
      return {
        rowIndex,
        upcKey: upc0.key,
        upcDisplay: upc0.display,
        title: cells[1] || '',
        price: priceParsed.valid ? priceParsed.value : null,
        priceRaw: cells[2],
        shipping: shipParsed.valid ? shipParsed.value : null,
        shippingRaw: cells[3],
        shippingFree: shipParsed.isFree
      };
    }
  }

  // Pattern 2 (Standard 3-col): [UPC, Price, Shipping]
  if (cells.length === 3) {
    const upc0 = normalizeUpc(cells[0], { strictLength: false });
    if (upc0) {
      const priceParsed = parsePriceCell(cells[1], { allowBareNumber: true });
      const shipParsed = parseShippingCell(cells[2], { allowBareNumber: true });
      return {
        rowIndex,
        upcKey: upc0.key,
        upcDisplay: upc0.display,
        title: '',
        price: priceParsed.valid ? priceParsed.value : null,
        priceRaw: cells[1],
        shipping: shipParsed.valid ? shipParsed.value : null,
        shippingRaw: cells[2],
        shippingFree: shipParsed.isFree
      };
    }

    // Legacy 3-col (after stripping Status): [Price, Shipping, UPC]
    const upc2 = normalizeUpc(cells[2], { strictLength: true });
    if (upc2) {
      const priceParsed = parsePriceCell(cells[0], { allowBareNumber: true });
      const shipParsed = parseShippingCell(cells[1], { allowBareNumber: true });
      return {
        rowIndex,
        upcKey: upc2.key,
        upcDisplay: upc2.display,
        title: '',
        price: priceParsed.valid ? priceParsed.value : null,
        priceRaw: cells[0],
        shipping: shipParsed.valid ? shipParsed.value : null,
        shippingRaw: cells[1],
        shippingFree: shipParsed.isFree
      };
    }
  }

  // Pattern 3 (2-col with missing shipping): [UPC, Price]
  if (cells.length === 2) {
    const upc0 = normalizeUpc(cells[0], { strictLength: true });
    if (upc0) {
      const priceParsed = parsePriceCell(cells[1], { allowBareNumber: true });
      return {
        rowIndex,
        upcKey: upc0.key,
        upcDisplay: upc0.display,
        title: '',
        price: priceParsed.valid ? priceParsed.value : null,
        priceRaw: cells[1],
        shipping: null,
        shippingRaw: '',
        shippingFree: false
      };
    }
  }

  // Pattern 4 (General fallback): find UPC cell, then price and shipping from remaining cells on the same row
  let upcIdx = -1;
  let upcObj = null;
  for (let i = 0; i < cells.length; i++) {
    const candidate = normalizeUpc(cells[i], { strictLength: true });
    if (candidate) {
      upcIdx = i;
      upcObj = candidate;
      break;
    }
  }
  if (!upcObj) return null;

  let priceParsed = { valid: false, value: null, raw: '' };
  let shipParsed = { valid: false, value: null, isFree: false, raw: '' };
  let priceIdx = -1;

  for (let i = 0; i < cells.length; i++) {
    if (i === upcIdx) continue;
    const p = parsePriceCell(cells[i], { allowBareNumber: false });
    if (p.valid) {
      priceParsed = p;
      priceIdx = i;
      break;
    }
  }

  for (let i = priceIdx + 1; i < cells.length; i++) {
    if (i === upcIdx || i === priceIdx) continue;
    const sh = parseShippingCell(cells[i], { allowBareNumber: false });
    if (sh.valid || sh.isMissing) {
      shipParsed = sh;
      break;
    }
  }

  return {
    rowIndex,
    upcKey: upcObj.key,
    upcDisplay: upcObj.display,
    title: '',
    price: priceParsed.valid ? priceParsed.value : null,
    priceRaw: priceParsed.raw,
    shipping: shipParsed.valid ? shipParsed.value : null,
    shippingRaw: shipParsed.raw,
    shippingFree: shipParsed.isFree
  };
}

/**
 * Parse key-value / line-separated eBay data as a fallback when input isn't tabular.
 */
function parseLineSeparatedEbay(lines) {
  const records = [];
  let current = null;

  const flush = () => {
    if (current && current.upcKey) {
      records.push(current);
    }
    current = null;
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx].trim();
    if (!line) continue;

    const upcLabelMatch = line.match(/^UPC\s*:\s*(.+)$/i);
    if (upcLabelMatch) {
      flush();
      const upcObj = normalizeUpc(upcLabelMatch[1], { strictLength: false });
      if (upcObj) {
        current = {
          rowIndex: records.length + 1,
          upcKey: upcObj.key,
          upcDisplay: upcObj.display,
          title: '',
          price: null,
          priceRaw: '',
          shipping: null,
          shippingRaw: '',
          shippingFree: false
        };
      }
      continue;
    }

    const priceLabelMatch = line.match(/^(?:eBay\s*)?Price\s*:\s*(.+)$/i);
    if (priceLabelMatch && current) {
      const p = parsePriceCell(priceLabelMatch[1], { allowBareNumber: true });
      current.price = p.valid ? p.value : null;
      current.priceRaw = priceLabelMatch[1].trim();
      continue;
    }

    const shipLabelMatch = line.match(/^(?:eBay\s*)?(?:Shipping(?:\s*(?:Cost|Charge))?|Delivery)\s*:\s*(.+)$/i);
    if (shipLabelMatch && current) {
      const sh = parseShippingCell(shipLabelMatch[1], { allowBareNumber: true });
      current.shipping = sh.valid ? sh.value : null;
      current.shippingRaw = shipLabelMatch[1].trim();
      current.shippingFree = sh.isFree;
      continue;
    }

    // Standalone UPC line starts a new record
    const standaloneUpc = normalizeUpc(line, { strictLength: true });
    if (standaloneUpc) {
      flush();
      current = {
        rowIndex: records.length + 1,
        upcKey: standaloneUpc.key,
        upcDisplay: standaloneUpc.display,
        title: '',
        price: null,
        priceRaw: '',
        shipping: null,
        shippingRaw: '',
        shippingFree: false
      };
      continue;
    }

    if (current) {
      if (current.price === null && current.priceRaw === '') {
        const p = parsePriceCell(line, { allowBareNumber: false });
        if (p.valid) {
          current.price = p.value;
          current.priceRaw = line;
          continue;
        }
      }
      if (current.shipping === null && current.shippingRaw === '') {
        const sh = parseShippingCell(line, { allowBareNumber: false });
        if (sh.valid) {
          current.shipping = sh.value;
          current.shippingRaw = line;
          current.shippingFree = sh.isFree;
        }
      }
    }
  }

  flush();
  return records;
}

/**
 * Parse pasted eBay extracted data into structured records.
 * @param {string} rawText
 * @returns {Array<object>}
 */
export function parseEbayDataset(rawText) {
  const { mode, rows } = tokenizeTableText(rawText);
  if (rows.length === 0) return [];

  if (mode === 'lines') {
    return parseLineSeparatedEbay(rows.map((r) => r[0]));
  }

  const records = [];
  let startIdx = 0;
  const headerMap = detectEbayHeader(rows[0]);
  if (headerMap) {
    startIdx = 1;
  }

  for (let i = startIdx; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.every((c) => !c)) continue;

    // Skip repeated header lines if user pasted multiple batches together
    if (detectEbayHeader(row)) continue;

    if (headerMap) {
      const upcRaw = row[headerMap.upc] ?? '';
      const upcObj = normalizeUpc(upcRaw, { strictLength: false });
      if (!upcObj) continue;

      const priceRaw = headerMap.price !== -1 ? (row[headerMap.price] ?? '') : '';
      const shipRaw = headerMap.shipping !== -1 ? (row[headerMap.shipping] ?? '') : '';
      const title = headerMap.title !== -1 ? (row[headerMap.title] ?? '') : '';

      const priceParsed = parsePriceCell(priceRaw, { allowBareNumber: true });
      const shipParsed = parseShippingCell(shipRaw, { allowBareNumber: true });

      records.push({
        rowIndex: records.length + 1,
        upcKey: upcObj.key,
        upcDisplay: upcObj.display,
        title,
        price: priceParsed.valid ? priceParsed.value : null,
        priceRaw,
        shipping: shipParsed.valid ? shipParsed.value : null,
        shippingRaw: shipRaw,
        shippingFree: shipParsed.isFree
      });
    } else {
      const rec = parseHeaderlessEbayRow(row, records.length + 1);
      if (rec) records.push(rec);
    }
  }

  return records;
}

/**
 * Detect header column indices for Amazon extracted data.
 * Strictly maps Lowest Price and NEVER maps Used & New Offers count as price.
 */
function detectAmazonHeader(row) {
  const map = { upc: -1, lowestPrice: -1, status: -1, sl: -1 };
  row.forEach((rawCell, idx) => {
    const c = rawCell.trim().toLowerCase();
    if (!c) return;
    if (
      map.upc === -1 &&
      /^(?:upc|original\s*input|input|barcode|gtin|ean|asin\s*\/\s*upc)$/.test(c)
    ) {
      map.upc = idx;
    } else if (
      map.lowestPrice === -1 &&
      /^(?:lowest\s*price|amazon\s*lowest\s*price|amazon\s*price|price)$/.test(c)
    ) {
      map.lowestPrice = idx;
    } else if (map.status === -1 && /^(?:status|state)$/.test(c)) {
      map.status = idx;
    } else if (map.sl === -1 && /^(?:sl|#|no\.?|serial)$/.test(c)) {
      map.sl = idx;
    }
  });

  if (map.upc !== -1 && map.lowestPrice !== -1) {
    return map;
  }
  return null;
}

/**
 * Parse a single headerless Amazon row into a normalized record.
 * Strictly reads ONLY the Lowest Price field — never Used & New Offers count or URLs.
 */
function parseHeaderlessAmazonRow(rawCells, rowIndex) {
  const cells = [...rawCells];
  while (cells.length > 0 && cells[0] === '') cells.shift();
  if (cells.length === 0) return null;

  // Pattern 1 (Extension Copy All / Export CSV / Copied HTML table):
  //   Copy All:      [input, status, lowestPrice, offersText, productUrl]
  //   CSV/HTML row:  [SL, input, status, lowestPrice, offersText, productUrl/Open, error]
  // Notice invariant: `status` is ALWAYS immediately after `input` and immediately before `lowestPrice`!
  let statusIdx = -1;
  for (let i = 1; i <= Math.min(2, cells.length - 1); i++) {
    if (/^(?:success|failed|pending|processing)$/i.test(cells[i])) {
      statusIdx = i;
      break;
    }
  }

  if (statusIdx !== -1) {
    const upcRaw = cells[statusIdx - 1];
    const upcObj = normalizeUpc(upcRaw, { strictLength: false });
    if (!upcObj) return null;

    const lowestPriceRaw = cells[statusIdx + 1] ?? '';
    const priceParsed = parsePriceCell(lowestPriceRaw, { allowBareNumber: true });
    return {
      rowIndex,
      upcKey: upcObj.key,
      upcDisplay: upcObj.display,
      lowestPrice: priceParsed.valid ? priceParsed.value : null,
      lowestPriceRaw,
      isDash: priceParsed.isDash,
      sourceStatus: cells[statusIdx]
    };
  }

  // Pattern 2 (3-col): [SL, UPC, Lowest Price]
  if (cells.length === 3 && isSmallSerialCell(cells[0])) {
    const upc1 = normalizeUpc(cells[1], { strictLength: true });
    if (upc1) {
      const priceParsed = parsePriceCell(cells[2], { allowBareNumber: true });
      return {
        rowIndex,
        upcKey: upc1.key,
        upcDisplay: upc1.display,
        lowestPrice: priceParsed.valid ? priceParsed.value : null,
        lowestPriceRaw: cells[2],
        isDash: priceParsed.isDash,
        sourceStatus: ''
      };
    }
  }

  // Pattern 3 (2-col): [UPC, Lowest Price]
  if (cells.length >= 2) {
    const upc0 = normalizeUpc(cells[0], { strictLength: false });
    if (upc0) {
      const lowestPriceRaw = cells[1];
      const priceParsed = parsePriceCell(lowestPriceRaw, { allowBareNumber: true });
      return {
        rowIndex,
        upcKey: upc0.key,
        upcDisplay: upc0.display,
        lowestPrice: priceParsed.valid ? priceParsed.value : null,
        lowestPriceRaw,
        isDash: priceParsed.isDash,
        sourceStatus: ''
      };
    }
  }

  return null;
}

/**
 * Parse key-value / line-separated Amazon data as a fallback when input isn't tabular.
 * Strictly ignores "Used & New Offers" lines.
 */
function parseLineSeparatedAmazon(lines) {
  const records = [];
  let current = null;

  const flush = () => {
    if (current && current.upcKey) {
      records.push(current);
    }
    current = null;
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx].trim();
    if (!line) continue;

    // Explicitly skip offers lines so they can never be mistaken for prices
    if (/used\s*(?:&|and)\s*new|new\s*(?:&|and)\s*used|\boffers?\b/i.test(line)) {
      continue;
    }

    const upcLabelMatch = line.match(/^(?:UPC|Original\s*Input)\s*:\s*(.+)$/i);
    if (upcLabelMatch) {
      flush();
      const upcObj = normalizeUpc(upcLabelMatch[1], { strictLength: false });
      if (upcObj) {
        current = {
          rowIndex: records.length + 1,
          upcKey: upcObj.key,
          upcDisplay: upcObj.display,
          lowestPrice: null,
          lowestPriceRaw: '',
          isDash: false,
          sourceStatus: ''
        };
      }
      continue;
    }

    const lpMatch = line.match(/^(?:Amazon\s*)?Lowest\s*Price\s*:\s*(.+)$/i);
    if (lpMatch && current) {
      const p = parsePriceCell(lpMatch[1], { allowBareNumber: true });
      current.lowestPrice = p.valid ? p.value : null;
      current.lowestPriceRaw = lpMatch[1].trim();
      current.isDash = p.isDash;
      continue;
    }

    const standaloneUpc = normalizeUpc(line, { strictLength: true });
    if (standaloneUpc) {
      flush();
      current = {
        rowIndex: records.length + 1,
        upcKey: standaloneUpc.key,
        upcDisplay: standaloneUpc.display,
        lowestPrice: null,
        lowestPriceRaw: '',
        isDash: false,
        sourceStatus: ''
      };
      continue;
    }

    if (current && current.lowestPrice === null && current.lowestPriceRaw === '') {
      const p = parsePriceCell(line, { allowBareNumber: false });
      if (p.valid || p.isDash || p.isUnavailable) {
        current.lowestPrice = p.valid ? p.value : null;
        current.lowestPriceRaw = line;
        current.isDash = p.isDash;
      }
    }
  }

  flush();
  return records;
}

/**
 * Parse pasted Amazon extracted data into structured records using ONLY Lowest Price.
 * @param {string} rawText
 * @returns {Array<object>}
 */
export function parseAmazonDataset(rawText) {
  const { mode, rows } = tokenizeTableText(rawText);
  if (rows.length === 0) return [];

  if (mode === 'lines') {
    return parseLineSeparatedAmazon(rows.map((r) => r[0]));
  }

  const records = [];
  let startIdx = 0;
  const headerMap = detectAmazonHeader(rows[0]);
  if (headerMap) {
    startIdx = 1;
  }

  for (let i = startIdx; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.every((c) => !c)) continue;

    // Skip repeated header rows
    if (detectAmazonHeader(row)) continue;

    if (headerMap) {
      const upcRaw = row[headerMap.upc] ?? '';
      const upcObj = normalizeUpc(upcRaw, { strictLength: false });
      if (!upcObj) continue;

      const lowestPriceRaw = row[headerMap.lowestPrice] ?? '';
      const priceParsed = parsePriceCell(lowestPriceRaw, { allowBareNumber: true });
      const sourceStatus = headerMap.status !== -1 ? (row[headerMap.status] ?? '') : '';

      records.push({
        rowIndex: records.length + 1,
        upcKey: upcObj.key,
        upcDisplay: upcObj.display,
        lowestPrice: priceParsed.valid ? priceParsed.value : null,
        lowestPriceRaw,
        isDash: priceParsed.isDash,
        sourceStatus
      });
    } else {
      const rec = parseHeaderlessAmazonRow(row, records.length + 1);
      if (rec) records.push(rec);
    }
  }

  return records;
}

/**
 * Compute exact profit metrics for a single matched (eBay, Amazon) pair.
 * Formula:
 *   Amazon Fee      = Amazon Price * 0.15
 *   eBay Total      = eBay Price + Shipping
 *   Current Profit  = Amazon Price - Amazon Fee - eBay Total
 *   Target Price    = Amazon Price - Minimum Price Gap
 *   Target Profit   = Target Price - Amazon Fee - eBay Total
 * (NO extra fixed $10 cost.)
 */
export function computeProfitMetrics(ebayPrice, shipping, amazonPrice, minPriceGap = 10) {
  const gap = Number.isFinite(Number(minPriceGap)) ? Math.max(0, Number(minPriceGap)) : 10;

  const hasEbayPrice = ebayPrice !== null && ebayPrice !== undefined && Number.isFinite(ebayPrice);
  const hasShipping = shipping !== null && shipping !== undefined && Number.isFinite(shipping);
  const hasAmazonPrice = amazonPrice !== null && amazonPrice !== undefined && Number.isFinite(amazonPrice);

  const ebayTotal = hasEbayPrice && hasShipping ? roundMoney(ebayPrice + shipping) : null;
  const amazonFee = hasAmazonPrice ? roundMoney(amazonPrice * AMAZON_FEE_RATE) : null;
  const targetPrice = hasAmazonPrice ? roundMoney(amazonPrice - gap) : null;

  let currentProfit = null;
  let targetProfit = null;

  if (ebayTotal !== null && hasAmazonPrice && amazonFee !== null && targetPrice !== null) {
    currentProfit = roundMoney(amazonPrice - amazonFee - ebayTotal);
    targetProfit = roundMoney(targetPrice - amazonFee - ebayTotal);
  }

  return {
    ebayTotal,
    amazonFee,
    currentProfit,
    targetPrice,
    targetProfit
  };
}

/**
 * Match eBay and Amazon datasets strictly by normalized UPC and calculate profits.
 * Transparently identifies duplicate UPCs and unmatched UPCs without silently merging or guessing.
 *
 * @param {string} ebayRawText
 * @param {string} amazonRawText
 * @param {{ minPriceGap?: number }} [options]
 */
export function calculateProfitsFromTexts(ebayRawText, amazonRawText, { minPriceGap = 10 } = {}) {
  const gap = Number.isFinite(Number(minPriceGap)) ? Math.max(0, Number(minPriceGap)) : 10;
  const ebayRecords = parseEbayDataset(ebayRawText);
  const amazonRecords = parseAmazonDataset(amazonRawText);

  const ebayByUpc = new Map();
  const orderedUpcs = [];
  const seenOrder = new Set();

  for (const rec of ebayRecords) {
    if (!ebayByUpc.has(rec.upcKey)) ebayByUpc.set(rec.upcKey, []);
    ebayByUpc.get(rec.upcKey).push(rec);
    if (!seenOrder.has(rec.upcKey)) {
      seenOrder.add(rec.upcKey);
      orderedUpcs.push(rec.upcKey);
    }
  }

  const amazonByUpc = new Map();
  for (const rec of amazonRecords) {
    if (!amazonByUpc.has(rec.upcKey)) amazonByUpc.set(rec.upcKey, []);
    amazonByUpc.get(rec.upcKey).push(rec);
    if (!seenOrder.has(rec.upcKey)) {
      seenOrder.add(rec.upcKey);
      orderedUpcs.push(rec.upcKey);
    }
  }

  const rows = [];
  let matchedUpcCount = 0;
  let unmatchedUpcCount = 0;
  let duplicateUpcCount = 0;
  let profitableCount = 0;
  let lossMakingCount = 0;
  let breakEvenCount = 0;
  let incompleteCount = 0;
  let totalCurrentProfit = 0;

  const pushCalculatedRow = ({
    upcKey,
    upcDisplay,
    ebayRec,
    amazonRec,
    matchType,
    isDuplicate,
    duplicateNote,
    allowProfitCalc
  }) => {
    const ebayPrice = ebayRec ? ebayRec.price : null;
    const shipping = ebayRec ? ebayRec.shipping : null;
    const amazonLowestPrice = amazonRec ? amazonRec.lowestPrice : null;

    const metrics = allowProfitCalc
      ? computeProfitMetrics(ebayPrice, shipping, amazonLowestPrice, gap)
      : {
          ebayTotal:
            ebayPrice !== null && shipping !== null ? roundMoney(ebayPrice + shipping) : null,
          amazonFee:
            amazonLowestPrice !== null ? roundMoney(amazonLowestPrice * AMAZON_FEE_RATE) : null,
          currentProfit: null,
          targetPrice: amazonLowestPrice !== null ? roundMoney(amazonLowestPrice - gap) : null,
          targetProfit: null
        };

    let status = 'Matched';
    let statusKind = 'matched';

    if (matchType === 'unmatched_ebay') {
      status = isDuplicate ? `Not Matched (${duplicateNote})` : 'Not Matched (eBay Only)';
      statusKind = 'unmatched';
    } else if (matchType === 'unmatched_amazon') {
      status = isDuplicate ? `Not Matched (${duplicateNote})` : 'Not Matched (Amazon Only)';
      statusKind = 'unmatched';
    } else if (!allowProfitCalc && isDuplicate) {
      status = `Duplicate UPC (${duplicateNote})`;
      statusKind = 'duplicate';
    } else if (metrics.currentProfit === null) {
      const reasons = [];
      if (ebayPrice === null) reasons.push('Missing eBay Price');
      if (shipping === null) reasons.push('Missing Shipping');
      if (amazonLowestPrice === null) {
        reasons.push(amazonRec?.isDash ? 'Amazon Price --' : 'Missing Amazon Price');
      }
      const prefix = isDuplicate ? `${duplicateNote} · ` : '';
      status = `${prefix}Incomplete (${reasons.join(', ')})`;
      statusKind = 'incomplete';
      incompleteCount++;
    } else {
      if (isDuplicate) {
        status = `Matched (${duplicateNote})`;
      } else {
        status = 'Matched';
      }
      statusKind = isDuplicate ? 'duplicate' : 'matched';
    }

    if (metrics.currentProfit !== null) {
      if (metrics.currentProfit > 0) profitableCount++;
      else if (metrics.currentProfit < 0) lossMakingCount++;
      else breakEvenCount++;
      totalCurrentProfit = roundMoney(totalCurrentProfit + metrics.currentProfit);
    }

    rows.push({
      index: rows.length,
      upc: upcDisplay || upcKey,
      upcKey,
      ebayPrice,
      shipping,
      shippingFree: Boolean(ebayRec?.shippingFree),
      ebayTotal: metrics.ebayTotal,
      amazonLowestPrice,
      amazonPriceIsDash: Boolean(amazonRec?.isDash),
      amazonFee: metrics.amazonFee,
      currentProfit: metrics.currentProfit,
      targetPrice: metrics.targetPrice,
      targetProfit: metrics.targetProfit,
      status,
      statusKind,
      isMatched: matchType === 'matched',
      isDuplicate
    });
  };

  for (const upcKey of orderedUpcs) {
    const eList = ebayByUpc.get(upcKey) || [];
    const aList = amazonByUpc.get(upcKey) || [];
    const hasEbayDupes = eList.length > 1;
    const hasAmazonDupes = aList.length > 1;

    if (hasEbayDupes || hasAmazonDupes) {
      duplicateUpcCount++;
    }

    if (eList.length > 0 && aList.length > 0) {
      matchedUpcCount++;

      if (eList.length === 1 && aList.length === 1) {
        // Clean 1-to-1 match
        pushCalculatedRow({
          upcKey,
          upcDisplay: eList[0].upcDisplay,
          ebayRec: eList[0],
          amazonRec: aList[0],
          matchType: 'matched',
          isDuplicate: false,
          duplicateNote: '',
          allowProfitCalc: true
        });
      } else if (eList.length > 1 && aList.length === 1) {
        // Multiple eBay listings for one unique Amazon price:
        // Show each eBay listing transparently with duplicate label, never silently merge or drop.
        eList.forEach((eRec, idx) => {
          pushCalculatedRow({
            upcKey,
            upcDisplay: eRec.upcDisplay,
            ebayRec: eRec,
            amazonRec: aList[0],
            matchType: 'matched',
            isDuplicate: true,
            duplicateNote: `Duplicate eBay ${idx + 1}/${eList.length}`,
            allowProfitCalc: true
          });
        });
      } else {
        // Multiple Amazon records for the same UPC (with 1 or more eBay records):
        // Do NOT arbitrarily pick an Amazon price; display every duplicate record transparently.
        eList.forEach((eRec, idx) => {
          pushCalculatedRow({
            upcKey,
            upcDisplay: eRec.upcDisplay,
            ebayRec: eRec,
            amazonRec: null,
            matchType: 'matched',
            isDuplicate: true,
            duplicateNote:
              eList.length > 1
                ? `eBay ${idx + 1}/${eList.length} · ${aList.length} Amazon Duplicates`
                : `Ambiguous: ${aList.length} Amazon Records`,
            allowProfitCalc: false
          });
        });
        aList.forEach((aRec, idx) => {
          pushCalculatedRow({
            upcKey,
            upcDisplay: aRec.upcDisplay,
            ebayRec: null,
            amazonRec: aRec,
            matchType: 'matched',
            isDuplicate: true,
            duplicateNote: `Amazon ${idx + 1}/${aList.length}`,
            allowProfitCalc: false
          });
        });
      }
    } else if (eList.length > 0) {
      unmatchedUpcCount++;
      eList.forEach((eRec, idx) => {
        pushCalculatedRow({
          upcKey,
          upcDisplay: eRec.upcDisplay,
          ebayRec: eRec,
          amazonRec: null,
          matchType: 'unmatched_ebay',
          isDuplicate: hasEbayDupes,
          duplicateNote: hasEbayDupes ? `Duplicate eBay ${idx + 1}/${eList.length}` : '',
          allowProfitCalc: false
        });
      });
    } else if (aList.length > 0) {
      unmatchedUpcCount++;
      aList.forEach((aRec, idx) => {
        pushCalculatedRow({
          upcKey,
          upcDisplay: aRec.upcDisplay,
          ebayRec: null,
          amazonRec: aRec,
          matchType: 'unmatched_amazon',
          isDuplicate: hasAmazonDupes,
          duplicateNote: hasAmazonDupes ? `Duplicate Amazon ${idx + 1}/${aList.length}` : '',
          allowProfitCalc: false
        });
      });
    }
  }

  return {
    rows,
    minPriceGap: gap,
    summary: {
      totalEbayRecords: ebayRecords.length,
      totalAmazonRecords: amazonRecords.length,
      matchedUpcs: matchedUpcCount,
      unmatchedUpcs: unmatchedUpcCount,
      duplicateUpcs: duplicateUpcCount,
      profitableProducts: profitableCount,
      lossMakingProducts: lossMakingCount,
      breakEvenProducts: breakEvenCount,
      incompleteRecords: incompleteCount,
      totalCurrentProfit: roundMoney(totalCurrentProfit)
    }
  };
}

/**
 * Filter and sort Profit Calculator rows without mutating the source array.
 */
export function filterAndSortProfitRows(rows, { search = '', filter = 'all', sort = 'current_profit_desc' } = {}) {
  const q = String(search ?? '').trim().toLowerCase();

  const filtered = rows.filter((r) => {
    if (filter === 'profitable' && !(r.currentProfit !== null && r.currentProfit > 0)) return false;
    if (filter === 'loss' && !(r.currentProfit !== null && r.currentProfit < 0)) return false;
    if (filter === 'breakeven' && !(r.currentProfit !== null && r.currentProfit === 0)) return false;
    if (filter === 'matched' && !r.isMatched) return false;
    if (filter === 'unmatched' && r.isMatched) return false;
    if (filter === 'incomplete' && r.statusKind !== 'incomplete') return false;
    if (filter === 'duplicate' && !r.isDuplicate) return false;

    if (q) {
      const hay = `${r.upc} ${r.status}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const numSortDesc = (a, b, field) => {
    const av = a[field];
    const bv = b[field];
    if (av === null && bv === null) return a.index - b.index;
    if (av === null) return 1;
    if (bv === null) return -1;
    if (bv !== av) return bv - av;
    return a.index - b.index;
  };

  const numSortAsc = (a, b, field) => {
    const av = a[field];
    const bv = b[field];
    if (av === null && bv === null) return a.index - b.index;
    if (av === null) return 1;
    if (bv === null) return -1;
    if (av !== bv) return av - bv;
    return a.index - b.index;
  };

  if (sort === 'current_profit_desc') {
    filtered.sort((a, b) => numSortDesc(a, b, 'currentProfit'));
  } else if (sort === 'current_profit_asc') {
    filtered.sort((a, b) => numSortAsc(a, b, 'currentProfit'));
  } else if (sort === 'target_profit_desc') {
    filtered.sort((a, b) => numSortDesc(a, b, 'targetProfit'));
  } else if (sort === 'target_profit_asc') {
    filtered.sort((a, b) => numSortAsc(a, b, 'targetProfit'));
  } else if (sort === 'upc_asc') {
    filtered.sort((a, b) => a.upc.localeCompare(b.upc));
  } else if (sort === 'upc_desc') {
    filtered.sort((a, b) => b.upc.localeCompare(a.upc));
  } else {
    filtered.sort((a, b) => a.index - b.index);
  }

  return filtered;
}

const EXPORT_HEADERS = [
  'UPC',
  'eBay Price',
  'Shipping',
  'eBay Total',
  'Amazon Lowest Price',
  'Amazon 15% Fee',
  'Current Profit',
  'Target Price',
  'Target Profit',
  'Status'
];

function rowToExportCells(r) {
  return [
    r.upc,
    formatCurrency(r.ebayPrice),
    formatCurrency(r.shipping),
    formatCurrency(r.ebayTotal),
    formatCurrency(r.amazonLowestPrice),
    formatCurrency(r.amazonFee),
    formatCurrency(r.currentProfit),
    formatCurrency(r.targetPrice),
    formatCurrency(r.targetProfit),
    r.status
  ];
}

/**
 * Generate RFC 4180 UTF-8 BOM CSV for Profit Calculator results.
 * @param {Array<object>} rows
 * @returns {string}
 */
export function generateProfitCalculatorCsv(rows) {
  const lines = [EXPORT_HEADERS.map(escapeCsvCell).join(',')];
  for (const r of rows) {
    lines.push(rowToExportCells(r).map(escapeCsvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

/**
 * Generate spreadsheet-friendly TSV for "Copy All Results".
 * @param {Array<object>} rows
 * @returns {string}
 */
export function formatProfitCalculatorTsv(rows) {
  const clean = (v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  const lines = [EXPORT_HEADERS.join('\t')];
  for (const r of rows) {
    lines.push(rowToExportCells(r).map(clean).join('\t'));
  }
  return lines.join('\n');
}
