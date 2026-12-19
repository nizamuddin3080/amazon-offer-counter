import {
  PROFIT_STORAGE_KEYS,
  DEFAULT_PROFIT_SETTINGS,
  calculateProfitsFromTexts,
  filterAndSortProfitRows,
  formatCurrency,
  generateProfitCalculatorCsv,
  formatProfitCalculatorTsv
} from '../scripts/profit-calculator.js';
import { downloadCsv } from '../scripts/csv-export.js';
import { escapeHtml, debounce } from '../scripts/utils.js';

const pcEl = {
  ebayInput: document.getElementById('pcEbayInput'),
  amazonInput: document.getElementById('pcAmazonInput'),
  btnClearEbay: document.getElementById('pcBtnClearEbay'),
  btnClearAmazon: document.getElementById('pcBtnClearAmazon'),
  minPriceGap: document.getElementById('pcMinPriceGap'),
  btnCalculate: document.getElementById('pcBtnCalculate'),
  btnClearResults: document.getElementById('pcBtnClearResults'),

  statEbayTotal: document.getElementById('pcStatEbayTotal'),
  statAmazonTotal: document.getElementById('pcStatAmazonTotal'),
  statMatched: document.getElementById('pcStatMatched'),
  statUnmatched: document.getElementById('pcStatUnmatched'),
  statProfitable: document.getElementById('pcStatProfitable'),
  statLoss: document.getElementById('pcStatLoss'),
  statTotalProfit: document.getElementById('pcStatTotalProfit'),
  noticeBar: document.getElementById('pcNoticeBar'),

  search: document.getElementById('pcSearch'),
  filter: document.getElementById('pcFilter'),
  sort: document.getElementById('pcSort'),
  btnCopyAll: document.getElementById('pcBtnCopyAll'),
  btnExportCsv: document.getElementById('pcBtnExportCsv'),
  resultsBody: document.getElementById('pcResultsBody')
};

const EMPTY_SUMMARY = Object.freeze({
  totalEbayRecords: 0,
  totalAmazonRecords: 0,
  matchedUpcs: 0,
  unmatchedUpcs: 0,
  duplicateUpcs: 0,
  profitableProducts: 0,
  lossMakingProducts: 0,
  breakEvenProducts: 0,
  incompleteRecords: 0,
  totalCurrentProfit: 0
});

let calcRows = [];
let calcSummary = { ...EMPTY_SUMMARY };
let hasCalculated = false;

function getMinPriceGap() {
  const raw = Number(pcEl.minPriceGap.value);
  if (!Number.isFinite(raw) || raw < 0) return DEFAULT_PROFIT_SETTINGS.minPriceGap;
  return raw;
}

async function loadProfitCalculatorState() {
  const res = await chrome.storage.local.get([
    PROFIT_STORAGE_KEYS.SETTINGS,
    PROFIT_STORAGE_KEYS.STATE
  ]);

  const savedSettings = {
    ...DEFAULT_PROFIT_SETTINGS,
    ...(res[PROFIT_STORAGE_KEYS.SETTINGS] || {})
  };
  pcEl.minPriceGap.value = String(savedSettings.minPriceGap);

  const savedState = res[PROFIT_STORAGE_KEYS.STATE];
  if (savedState && typeof savedState === 'object') {
    if (typeof savedState.ebayInput === 'string') pcEl.ebayInput.value = savedState.ebayInput;
    if (typeof savedState.amazonInput === 'string') pcEl.amazonInput.value = savedState.amazonInput;
    if (Array.isArray(savedState.rows) && savedState.hasCalculated) {
      calcRows = savedState.rows;
      calcSummary = { ...EMPTY_SUMMARY, ...(savedState.summary || {}) };
      hasCalculated = true;
    }
  }

  renderProfitCalculator();
}

async function saveSettingsOnly() {
  try {
    await chrome.storage.local.set({
      [PROFIT_STORAGE_KEYS.SETTINGS]: {
        minPriceGap: getMinPriceGap()
      }
    });
  } catch {
    // Ignore local storage quota errors
  }
}

async function saveCalculatorState() {
  try {
    await chrome.storage.local.set({
      [PROFIT_STORAGE_KEYS.SETTINGS]: {
        minPriceGap: getMinPriceGap()
      },
      [PROFIT_STORAGE_KEYS.STATE]: {
        ebayInput: pcEl.ebayInput.value,
        amazonInput: pcEl.amazonInput.value,
        rows: calcRows,
        summary: calcSummary,
        hasCalculated
      }
    });
  } catch {
    // If dataset exceeds storage quota, still persist settings without blocking calculation
    await saveSettingsOnly();
  }
}

function getProfitClass(val) {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'pc-muted';
  if (val > 0) return 'pc-profit-pos';
  if (val < 0) return 'pc-profit-neg';
  return 'pc-profit-zero';
}

function getStatusBadgeClass(row) {
  if (row.statusKind === 'matched') return 'status-success';
  if (row.statusKind === 'unmatched') return 'status-pending';
  if (row.statusKind === 'duplicate') return 'status-processing';
  return 'status-failed';
}

function getDisplayedRows() {
  return filterAndSortProfitRows(calcRows, {
    search: pcEl.search.value,
    filter: pcEl.filter.value,
    sort: pcEl.sort.value
  });
}

function renderProfitCalculator() {
  pcEl.statEbayTotal.textContent = calcSummary.totalEbayRecords;
  pcEl.statAmazonTotal.textContent = calcSummary.totalAmazonRecords;
  pcEl.statMatched.textContent = calcSummary.matchedUpcs;
  pcEl.statUnmatched.textContent = calcSummary.unmatchedUpcs;
  pcEl.statProfitable.textContent = calcSummary.profitableProducts;
  pcEl.statLoss.textContent = calcSummary.lossMakingProducts;

  const totalProfitText = hasCalculated ? formatCurrency(calcSummary.totalCurrentProfit) : '$0.00';
  pcEl.statTotalProfit.textContent = totalProfitText;
  pcEl.statTotalProfit.className = `card-val ${
    hasCalculated && calcSummary.totalCurrentProfit > 0
      ? 'text-success'
      : hasCalculated && calcSummary.totalCurrentProfit < 0
      ? 'text-danger'
      : ''
  }`;

  // Transparent notice for duplicates / incomplete rows
  const notes = [];
  if (calcSummary.duplicateUpcs > 0) {
    notes.push(`${calcSummary.duplicateUpcs} duplicate UPC group(s) detected and listed transparently.`);
  }
  if (calcSummary.incompleteRecords > 0) {
    notes.push(`${calcSummary.incompleteRecords} incomplete record(s) skipped from profit calculation (missing shipping or unavailable price).`);
  }
  if (calcSummary.breakEvenProducts > 0) {
    notes.push(`${calcSummary.breakEvenProducts} break-even ($0.00) product(s).`);
  }
  if (notes.length > 0) {
    pcEl.noticeBar.textContent = notes.join(' ');
    pcEl.noticeBar.classList.remove('hidden');
  } else {
    pcEl.noticeBar.textContent = '';
    pcEl.noticeBar.classList.add('hidden');
  }

  const displayed = getDisplayedRows();
  if (displayed.length === 0) {
    const msg = hasCalculated
      ? 'No records match the current filter.'
      : 'Paste eBay and Amazon extracted data above, then click Calculate / Recalculate.';
    pcEl.resultsBody.innerHTML = `<tr><td colspan="10" class="empty-state">${escapeHtml(msg)}</td></tr>`;
    return;
  }

  pcEl.resultsBody.innerHTML = displayed
    .map((r) => {
      const shipDisplay = r.shippingFree ? '$0.00 (Free)' : formatCurrency(r.shipping);
      const amazonDisplay = r.amazonPriceIsDash ? 'Not Available (--)' : formatCurrency(r.amazonLowestPrice);
      const curClass = getProfitClass(r.currentProfit);
      const tgtClass = getProfitClass(r.targetProfit);
      const badgeClass = getStatusBadgeClass(r);

      return `
        <tr>
          <td class="nowrap-cell"><code>${escapeHtml(r.upc)}</code></td>
          <td class="nowrap-cell">${escapeHtml(formatCurrency(r.ebayPrice))}</td>
          <td class="nowrap-cell">${escapeHtml(shipDisplay)}</td>
          <td class="nowrap-cell">${escapeHtml(formatCurrency(r.ebayTotal))}</td>
          <td class="nowrap-cell">${escapeHtml(amazonDisplay)}</td>
          <td class="nowrap-cell">${escapeHtml(formatCurrency(r.amazonFee))}</td>
          <td class="nowrap-cell ${curClass}">${escapeHtml(formatCurrency(r.currentProfit))}</td>
          <td class="nowrap-cell">${escapeHtml(formatCurrency(r.targetPrice))}</td>
          <td class="nowrap-cell ${tgtClass}">${escapeHtml(formatCurrency(r.targetProfit))}</td>
          <td><span class="status-badge ${badgeClass}">${escapeHtml(r.status)}</span></td>
        </tr>
      `;
    })
    .join('');
}

async function runCalculation() {
  const ebayText = pcEl.ebayInput.value;
  const amazonText = pcEl.amazonInput.value;
  const gap = getMinPriceGap();

  if (!ebayText.trim() && !amazonText.trim()) {
    calcRows = [];
    calcSummary = { ...EMPTY_SUMMARY };
    hasCalculated = false;
    await saveCalculatorState();
    renderProfitCalculator();
    return;
  }

  const result = calculateProfitsFromTexts(ebayText, amazonText, { minPriceGap: gap });
  calcRows = result.rows;
  calcSummary = result.summary;
  hasCalculated = true;
  await saveCalculatorState();
  renderProfitCalculator();
}

function flashButton(btn, label = 'Copied!') {
  if (!btn) return;
  const original = btn.dataset.origLabel || btn.textContent;
  btn.dataset.origLabel = original;
  btn.textContent = label;
  clearTimeout(btn._flashTimer);
  btn._flashTimer = setTimeout(() => {
    btn.textContent = original;
  }, 1400);
}

pcEl.btnCalculate.addEventListener('click', runCalculation);

// Live-update Target Price and Target Profit whenever Minimum Price Gap ($) changes
const handleGapChange = debounce(async () => {
  await saveSettingsOnly();
  if (hasCalculated || pcEl.ebayInput.value.trim() || pcEl.amazonInput.value.trim()) {
    await runCalculation();
  }
}, 150);

pcEl.minPriceGap.addEventListener('input', handleGapChange);
pcEl.minPriceGap.addEventListener('change', handleGapChange);

pcEl.btnClearEbay.addEventListener('click', async () => {
  if (!pcEl.ebayInput.value) return;
  pcEl.ebayInput.value = '';
  await saveCalculatorState();
});

pcEl.btnClearAmazon.addEventListener('click', async () => {
  if (!pcEl.amazonInput.value) return;
  pcEl.amazonInput.value = '';
  await saveCalculatorState();
});

pcEl.btnClearResults.addEventListener('click', async () => {
  if (!hasCalculated && calcRows.length === 0) return;
  calcRows = [];
  calcSummary = { ...EMPTY_SUMMARY };
  hasCalculated = false;
  pcEl.search.value = '';
  pcEl.filter.value = 'all';
  await saveCalculatorState();
  renderProfitCalculator();
});

pcEl.search.addEventListener('input', debounce(renderProfitCalculator, 150));
pcEl.filter.addEventListener('change', renderProfitCalculator);
pcEl.sort.addEventListener('change', renderProfitCalculator);

pcEl.btnCopyAll.addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const displayed = getDisplayedRows();
  if (!displayed.length) return;
  await navigator.clipboard.writeText(formatProfitCalculatorTsv(displayed));
  flashButton(btn);
});

pcEl.btnExportCsv.addEventListener('click', () => {
  const displayed = getDisplayedRows();
  if (!displayed.length) return;
  downloadCsv(generateProfitCalculatorCsv(displayed), 'profit-calculator-results.csv');
});

loadProfitCalculatorState();
