import {
  UPC_STORAGE_KEYS,
  DEFAULT_UPC_SETTINGS,
  extractEbayProductsFromText,
  generateUpcTxt,
  formatEbayProductsTsv,
  generateEbayProductsCsv
} from '../scripts/upc-extractor.js';
import { downloadCsv, downloadTextFile } from '../scripts/csv-export.js';
import { escapeHtml, debounce } from '../scripts/utils.js';

const el = {
  inputArea: document.getElementById('upcInputArea'),
  btnPaste: document.getElementById('upcBtnPaste'),
  txtFileInput: document.getElementById('upcTxtFileInput'),
  btnClearInput: document.getElementById('upcBtnClearInput'),
  chkRemoveDuplicates: document.getElementById('upcChkRemoveDuplicates'),
  chkAppendResults: document.getElementById('upcChkAppendResults'),
  btnExtract: document.getElementById('upcBtnExtract'),

  statTotal: document.getElementById('upcStatTotal'),
  statValid: document.getElementById('upcStatValid'),
  statInvalid: document.getElementById('upcStatInvalid'),
  statDuplicates: document.getElementById('upcStatDuplicates'),

  search: document.getElementById('upcSearch'),
  filter: document.getElementById('upcFilter'),
  sort: document.getElementById('upcSort'),
  btnCopyAll: document.getElementById('upcBtnCopyAll'),
  btnCopySelected: document.getElementById('upcBtnCopySelected'),
  btnCopyUpcsOnly: document.getElementById('upcBtnCopyUpcsOnly'),
  btnExportTxt: document.getElementById('upcBtnExportTxt'),
  btnExportCsv: document.getElementById('upcBtnExportCsv'),
  btnClearResults: document.getElementById('upcBtnClearResults'),
  chkSelectAll: document.getElementById('upcChkSelectAll'),
  resultsBody: document.getElementById('upcResultsBody')
};

let currentResults = [];
let currentStats = { totalFound: 0, successCount: 0, incompleteCount: 0, duplicateCount: 0 };
let selectedIndices = new Set();

async function loadState() {
  const res = await chrome.storage.local.get([UPC_STORAGE_KEYS.RESULTS, UPC_STORAGE_KEYS.SETTINGS]);
  const savedSettings = { ...DEFAULT_UPC_SETTINGS, ...(res[UPC_STORAGE_KEYS.SETTINGS] || {}) };
  el.chkRemoveDuplicates.checked = savedSettings.removeDuplicates;
  el.chkAppendResults.checked = savedSettings.appendResults;

  const savedData = res[UPC_STORAGE_KEYS.RESULTS];
  if (savedData && Array.isArray(savedData.items)) {
    currentResults = savedData.items;
    currentStats = savedData.stats || computeStatsFromItems(currentResults, 0);
  }
  render();
}

async function saveSettings() {
  await chrome.storage.local.set({
    [UPC_STORAGE_KEYS.SETTINGS]: {
      removeDuplicates: el.chkRemoveDuplicates.checked,
      appendResults: el.chkAppendResults.checked
    }
  });
}

async function saveResults() {
  await chrome.storage.local.set({
    [UPC_STORAGE_KEYS.RESULTS]: {
      items: currentResults,
      stats: currentStats
    }
  });
}

function computeStatsFromItems(items, duplicateCount = 0) {
  let successCount = 0;
  let incompleteCount = 0;
  for (const item of items) {
    if (item.status === 'SUCCESS') successCount++;
    else incompleteCount++;
  }
  return {
    totalFound: items.length + duplicateCount,
    successCount,
    incompleteCount,
    duplicateCount
  };
}

function parsePriceNumber(priceStr) {
  const m = String(priceStr || '').match(/\d[\d,]*(?:\.\d{2})?/);
  return m ? parseFloat(m[0].replace(/,/g, '')) : Number.MAX_SAFE_INTEGER;
}

function getFilteredSortedResults() {
  const q = el.search.value.trim().toLowerCase();
  const filter = el.filter.value;
  const sort = el.sort.value;

  const list = currentResults.filter((item) => {
    if (filter !== 'all' && item.status !== filter) return false;
    if (q) {
      const hay = `${item.upc || ''} ${item.title || ''} ${item.price || ''} ${item.shipping || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (sort === 'price_asc') {
    list.sort((a, b) => parsePriceNumber(a.price) - parsePriceNumber(b.price));
  } else if (sort === 'title_asc') {
    list.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
  } else {
    list.sort((a, b) => (a.sl ?? 0) - (b.sl ?? 0));
  }

  return list;
}

function render() {
  el.statTotal.textContent = currentStats.totalFound;
  el.statValid.textContent = currentStats.successCount;
  el.statInvalid.textContent = currentStats.incompleteCount;
  el.statDuplicates.textContent = currentStats.duplicateCount;

  const filtered = getFilteredSortedResults();
  if (filtered.length === 0) {
    el.resultsBody.innerHTML = '<tr><td colspan="7" class="empty-state">No product data extracted yet.</td></tr>';
    el.chkSelectAll.checked = false;
    return;
  }

  el.resultsBody.innerHTML = filtered
    .map((item) => {
      const idx = item.sl - 1;
      const checked = selectedIndices.has(idx) ? 'checked' : '';
      const badgeClass = item.status === 'SUCCESS' ? 'status-success' : 'status-failed';
      return `
        <tr>
          <td><input type="checkbox" class="upc-row-chk" data-idx="${idx}" ${checked}></td>
          <td>${item.sl}</td>
          <td class="nowrap-cell"><code>${escapeHtml(item.upc || 'Not Available')}</code></td>
          <td class="title-cell">${escapeHtml(item.title || 'Title Not Found')}</td>
          <td class="nowrap-cell">${escapeHtml(item.price || 'Not Available')}</td>
          <td class="nowrap-cell">${escapeHtml(item.shipping || 'Not Available')}</td>
          <td><span class="status-badge ${badgeClass}">${escapeHtml(item.status || 'Incomplete')}</span></td>
        </tr>
      `;
    })
    .join('');

  el.chkSelectAll.checked = filtered.every((item) => selectedIndices.has(item.sl - 1));
}

// Event delegation for row checkboxes
el.resultsBody.addEventListener('change', (e) => {
  if (!e.target.classList.contains('upc-row-chk')) return;
  const idx = Number(e.target.dataset.idx);
  if (e.target.checked) selectedIndices.add(idx);
  else selectedIndices.delete(idx);

  const filtered = getFilteredSortedResults();
  el.chkSelectAll.checked = filtered.length > 0 && filtered.every((item) => selectedIndices.has(item.sl - 1));
});

el.btnPaste.addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      el.inputArea.value = el.inputArea.value ? `${el.inputArea.value}\n${text}` : text;
    }
  } catch {
    alert('Clipboard access was denied. Please paste directly into the textarea (Ctrl+V).');
  }
});

el.txtFileInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    el.inputArea.value = el.inputArea.value ? `${el.inputArea.value}\n${reader.result}` : String(reader.result || '');
  };
  reader.readAsText(file);
  e.target.value = '';
});

el.btnClearInput.addEventListener('click', () => {
  if (!el.inputArea.value) return;
  if (!confirm('Clear the eBay Product Data Extractor input textarea?')) return;
  el.inputArea.value = '';
});

[el.chkRemoveDuplicates, el.chkAppendResults].forEach((chk) => {
  chk.addEventListener('change', saveSettings);
});

el.btnExtract.addEventListener('click', async () => {
  const rawText = el.inputArea.value;
  if (!rawText.trim()) return;

  const removeDuplicates = el.chkRemoveDuplicates.checked;
  const append = el.chkAppendResults.checked;

  const extracted = extractEbayProductsFromText(rawText, { removeDuplicates });

  if (append && currentResults.length > 0) {
    const combined = [...currentResults];
    const hasValidUpc = (u) => Boolean(u && u !== 'Not Available' && u !== 'UPC Not Found');
    const seen = new Set(combined.map((i) => i.upc).filter(hasValidUpc));
    let addedDupes = 0;

    for (const item of extracted.items) {
      if (removeDuplicates && hasValidUpc(item.upc) && seen.has(item.upc)) {
        addedDupes++;
        continue;
      }
      if (hasValidUpc(item.upc)) seen.add(item.upc);
      combined.push({
        ...item,
        sl: combined.length + 1
      });
    }
    currentResults = combined;
    const totalDupes = currentStats.duplicateCount + extracted.duplicateCount + addedDupes;
    currentStats = computeStatsFromItems(currentResults, totalDupes);
  } else {
    selectedIndices.clear();
    el.chkSelectAll.checked = false;
    currentResults = extracted.items;
    currentStats = {
      totalFound: extracted.totalFound,
      successCount: extracted.successCount,
      incompleteCount: extracted.incompleteCount,
      duplicateCount: extracted.duplicateCount
    };
  }

  await saveResults();
  render();
});

el.search.addEventListener('input', debounce(render, 150));
el.filter.addEventListener('change', render);
el.sort.addEventListener('change', render);

el.chkSelectAll.addEventListener('change', (e) => {
  const filtered = getFilteredSortedResults();
  if (e.target.checked) {
    filtered.forEach((item) => selectedIndices.add(item.sl - 1));
  } else {
    filtered.forEach((item) => selectedIndices.delete(item.sl - 1));
  }
  render();
});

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

el.btnCopyAll.addEventListener('click', async () => {
  if (!currentResults.length) return;
  const text = formatEbayProductsTsv(currentResults);
  await navigator.clipboard.writeText(text);
  flashButton(el.btnCopyAll);
});

el.btnCopySelected.addEventListener('click', async () => {
  const selected = currentResults.filter((item) => selectedIndices.has(item.sl - 1));
  if (!selected.length) return;
  const text = formatEbayProductsTsv(selected);
  await navigator.clipboard.writeText(text);
  flashButton(el.btnCopySelected);
});

el.btnCopyUpcsOnly.addEventListener('click', async () => {
  if (!currentResults.length) return;
  await navigator.clipboard.writeText(generateUpcTxt(currentResults));
  flashButton(el.btnCopyUpcsOnly);
});

el.btnExportTxt.addEventListener('click', () => {
  if (!currentResults.length) return;
  downloadTextFile(generateUpcTxt(currentResults), 'extracted-upcs.txt', 'text/plain;charset=utf-8;');
});

el.btnExportCsv.addEventListener('click', () => {
  if (!currentResults.length) return;
  downloadCsv(generateEbayProductsCsv(currentResults), 'ebay-product-data.csv');
});

el.btnClearResults.addEventListener('click', async () => {
  if (!currentResults.length) return;
  if (!confirm('Clear all extracted eBay product results?')) return;
  currentResults = [];
  currentStats = { totalFound: 0, successCount: 0, incompleteCount: 0, duplicateCount: 0 };
  selectedIndices.clear();
  el.chkSelectAll.checked = false;
  await saveResults();
  render();
});

loadState();
