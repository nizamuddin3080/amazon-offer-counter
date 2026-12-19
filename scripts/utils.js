/**
 * Shared utility functions for Amazon Offer Counter.
 */

export const SELLER_CENTRAL_SEARCH_BASE = 'https://sellercentral.amazon.com/product-search/keywords/search?q=';

/**
 * Build the Seller Central product search URL for a given input string.
 * @param {string} input
 * @returns {string}
 */
export function buildSearchUrl(input) {
  return `${SELLER_CENTRAL_SEARCH_BASE}${encodeURIComponent(String(input ?? '').trim())}`;
}

let itemSeq = 0;

/**
 * Generate a stable unique ID for a queue item.
 * @param {number} index
 * @returns {string}
 */
export function createItemId(index) {
  itemSeq = (itemSeq + 1) % 1000000;
  const rand = Math.random().toString(36).slice(2, 8);
  return `item_${Date.now()}_${index}_${itemSeq}_${rand}`;
}

/**
 * Parse raw multiline text into cleaned inputs, preserving order and optionally removing duplicates.
 * @param {string} rawText
 * @param {{ removeDuplicates?: boolean }} [options]
 * @returns {{ inputs: string[], totalRawLines: number, duplicateCount: number }}
 */
export function parseInputLines(rawText, { removeDuplicates = false } = {}) {
  const lines = String(rawText ?? '').split(/\r?\n/);
  const cleaned = [];
  const seen = new Set();
  let duplicateCount = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (seen.has(trimmed)) {
      duplicateCount++;
      if (removeDuplicates) continue;
    } else {
      seen.add(trimmed);
    }
    cleaned.push(trimmed);
  }

  return {
    inputs: cleaned,
    totalRawLines: lines.length,
    duplicateCount
  };
}

/**
 * Extract numeric offer count from a "Used & New Offers" string.
 * Returns null if no number is found.
 * @param {string} offersText
 * @returns {number | null}
 */
export function parseOfferCount(offersText) {
  if (!offersText || typeof offersText !== 'string') return null;
  const match = offersText.match(/(\d[\d,]*)\s+(?:Used\s*(?:&|and)\s*New|New\s*(?:&|and)\s*Used)\s+Offers?/i);
  if (!match) return null;
  const num = parseInt(match[1].replace(/,/g, ''), 10);
  return Number.isNaN(num) ? null : num;
}

/**
 * Validate and resolve an extracted product URL.
 * @param {string} href
 * @param {string} [baseOrigin='https://www.amazon.com']
 * @returns {string}
 */
export function validateAndResolveProductUrl(href, baseOrigin = 'https://www.amazon.com') {
  if (!href || typeof href !== 'string') return '';
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('javascript:') || trimmed === '#') return '';
  try {
    const url = new URL(trimmed, baseOrigin);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    return url.href;
  } catch {
    return '';
  }
}

/**
 * Format a timestamp into HH:MM:SS.
 * @param {number} [ts=Date.now()]
 * @returns {string}
 */
export function formatTime(ts = Date.now()) {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/**
 * Escape HTML special characters for safe rendering.
 * @param {string} str
 * @returns {string}
 */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Debounce a function so rapid calls coalesce into a single invocation.
 * @template {(...args: any[]) => any} F
 * @param {F} fn
 * @param {number} [delayMs=120]
 * @returns {(...args: Parameters<F>) => void}
 */
export function debounce(fn, delayMs = 120) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delayMs);
  };
}
