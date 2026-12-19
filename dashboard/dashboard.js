import {
  STORAGE_KEYS,
  getQueue,
  getSettings,
  getProcessingState,
  getLogs,
  getTheme,
  saveTheme
} from '../scripts/storage.js';
import { computeQueueStats } from '../background/queue-manager.js';
import { parseInputLines, formatTime, escapeHtml, debounce } from '../scripts/utils.js';
import { generateCsvContent, downloadCsv } from '../scripts/csv-export.js';

let currentPage = 1;
const PAGE_SIZE = 100;
let selectedIds = new Set();
let cachedQueue = [];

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

function cleanTsvCell(value) {
  return String(value ?? '')
    .replace(/[\t\r\n]+/g, ' ')
    .trim();
}

// Navigation
document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.section').forEach((s) => s.classList.remove('active'));
    btn.classList.add('active');
    const sec = btn.dataset.section;
    document.getElementById(`sec-${sec}`).classList.add('active');
    document.getElementById('pageTitle').textContent = btn.textContent;
  });
});

// Theme Toggle
async function initTheme() {
  const theme = await getTheme();
  document.documentElement.setAttribute('data-theme', theme);
}

document.getElementById('themeToggle').addEventListener('click', async () => {
  const current = document.documentElement.getAttribute('data-theme');
  const next = current === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  await saveTheme(next);
});

// Input Manager
const bulkInputArea = document.getElementById('bulkInputArea');
const chkRemoveDuplicates = document.getElementById('chkRemoveDuplicates');

function updateInputMeta() {
  const { inputs, duplicateCount } = parseInputLines(bulkInputArea.value, {
    removeDuplicates: chkRemoveDuplicates.checked
  });
  document.getElementById('metaValidCount').textContent = inputs.length;
  document.getElementById('metaDupCount').textContent = duplicateCount;
}

bulkInputArea.addEventListener('input', debounce(updateInputMeta, 120));
chkRemoveDuplicates.addEventListener('change', updateInputMeta);

document.getElementById('txtFileInput').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    bulkInputArea.value = (bulkInputArea.value ? bulkInputArea.value + '\n' : '') + reader.result;
    updateInputMeta();
  };
  reader.readAsText(file);
  e.target.value = '';
});

document.getElementById('btnClearInputArea').addEventListener('click', () => {
  bulkInputArea.value = '';
  updateInputMeta();
});

document.getElementById('btnAddToQueue').addEventListener('click', () => {
  if (!bulkInputArea.value.trim()) return;
  chrome.runtime.sendMessage(
    {
      type: 'AOC_ADD_INPUTS',
      rawText: bulkInputArea.value,
      removeDuplicates: chkRemoveDuplicates.checked,
      replace: false
    },
    () => {
      bulkInputArea.value = '';
      updateInputMeta();
      scheduleRenderAll();
    }
  );
});

document.getElementById('btnReplaceQueue').addEventListener('click', () => {
  if (!bulkInputArea.value.trim()) return;
  if (!confirm('Replace the entire existing queue with these inputs?')) return;
  selectedIds.clear();
  document.getElementById('chkSelectAll').checked = false;
  currentPage = 1;
  chrome.runtime.sendMessage(
    {
      type: 'AOC_ADD_INPUTS',
      rawText: bulkInputArea.value,
      removeDuplicates: chkRemoveDuplicates.checked,
      replace: true
    },
    () => {
      bulkInputArea.value = '';
      updateInputMeta();
      scheduleRenderAll();
    }
  );
});

document.getElementById('btnClearQueue').addEventListener('click', () => {
  if (!confirm('Are you sure you want to clear the entire queue and all results?')) return;
  selectedIds.clear();
  document.getElementById('chkSelectAll').checked = false;
  currentPage = 1;
  chrome.runtime.sendMessage({ type: 'AOC_CLEAR_QUEUE' }, scheduleRenderAll);
});

// Processing Controls
document.getElementById('pBtnStart').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'AOC_START' }, scheduleRenderAll));
document.getElementById('pBtnPause').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'AOC_PAUSE' }, scheduleRenderAll));
document.getElementById('pBtnResume').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'AOC_RESUME' }, scheduleRenderAll));
document.getElementById('pBtnStop').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'AOC_STOP' }, scheduleRenderAll));
document.getElementById('pBtnRetryFailed').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'AOC_RETRY_FAILED', autoStart: true }, scheduleRenderAll);
});
document.getElementById('btnResumeFromBanner').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'AOC_RESUME' }, scheduleRenderAll);
});

// Settings
async function loadSettingsUI() {
  const s = await getSettings();
  document.getElementById('setConcurrentTabs').value = s.concurrentTabs;
  document.getElementById('setTimeoutSec').value = s.pageLoadTimeoutSec;
  document.getElementById('setMaxRetries').value = s.maxRetries;
  document.getElementById('setAutoClose').checked = s.autoCloseTabs;
  document.getElementById('setAutoNext').checked = s.autoStartNextBatch;
  document.getElementById('setSaveAuto').checked = s.saveProgressAuto;
  document.getElementById('setResumeInterrupted').checked = s.resumeInterrupted;
  document.getElementById('setPreserveCompleted').checked = s.preserveCompleted;
  document.getElementById('setRetryFailed').checked = s.retryFailed;
}

document.getElementById('btnSaveSettings').addEventListener('click', () => {
  const settings = {
    concurrentTabs: Number(document.getElementById('setConcurrentTabs').value),
    pageLoadTimeoutSec: Number(document.getElementById('setTimeoutSec').value),
    maxRetries: Number(document.getElementById('setMaxRetries').value),
    autoCloseTabs: document.getElementById('setAutoClose').checked,
    autoStartNextBatch: document.getElementById('setAutoNext').checked,
    saveProgressAuto: document.getElementById('setSaveAuto').checked,
    resumeInterrupted: document.getElementById('setResumeInterrupted').checked,
    preserveCompleted: document.getElementById('setPreserveCompleted').checked,
    retryFailed: document.getElementById('setRetryFailed').checked
  };
  chrome.runtime.sendMessage({ type: 'AOC_SAVE_SETTINGS', settings }, () => {
    const msg = document.getElementById('settingsSavedMsg');
    msg.classList.remove('hidden');
    setTimeout(() => msg.classList.add('hidden'), 2000);
  });
});

// Results Filtering, Sorting, Pagination & Export
const resSearch = document.getElementById('resSearch');
const resFilter = document.getElementById('resFilter');
const resSort = document.getElementById('resSort');
const resultsTableBody = document.getElementById('resultsTableBody');
const chkSelectAll = document.getElementById('chkSelectAll');

resSearch.addEventListener('input', debounce(() => { currentPage = 1; renderResults(cachedQueue); }, 150));
resFilter.addEventListener('change', () => { currentPage = 1; renderResults(cachedQueue); });
resSort.addEventListener('change', () => { currentPage = 1; renderResults(cachedQueue); });

document.getElementById('btnPrevPage').addEventListener('click', () => {
  if (currentPage > 1) { currentPage--; renderResults(cachedQueue); }
});
document.getElementById('btnNextPage').addEventListener('click', () => {
  currentPage++;
  renderResults(cachedQueue);
});

// Event delegation for result row checkboxes
resultsTableBody.addEventListener('change', (e) => {
  if (!e.target.classList.contains('row-chk')) return;
  const id = e.target.dataset.id;
  if (e.target.checked) selectedIds.add(id);
  else selectedIds.delete(id);
});

chkSelectAll.addEventListener('change', (e) => {
  const filtered = getFilteredSortedQueue(cachedQueue);
  if (e.target.checked) {
    filtered.forEach((i) => selectedIds.add(i.id));
  } else {
    filtered.forEach((i) => selectedIds.delete(i.id));
  }
  renderResults(cachedQueue);
});

function getFilteredSortedQueue(queue) {
  const q = resSearch.value.trim().toLowerCase();
  const filter = resFilter.value;
  const sort = resSort.value;

  const list = queue.filter((item) => {
    if (filter !== 'all' && item.status !== filter) return false;
    if (q) {
      const hay = `${item.input} ${item.lowestPrice || ''} ${item.offersText} ${item.error}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (sort === 'input_asc') {
    list.sort((a, b) => a.input.localeCompare(b.input));
  } else if (sort === 'offers_desc') {
    list.sort((a, b) => (b.offerCount ?? -1) - (a.offerCount ?? -1));
  } else if (sort === 'offers_asc') {
    list.sort((a, b) => (a.offerCount ?? 999999) - (b.offerCount ?? 999999));
  } else {
    list.sort((a, b) => (a.sl ?? 0) - (b.sl ?? 0));
  }
  return list;
}

function renderResults(queue) {
  // Prune any selectedIds that are no longer in the queue
  if (selectedIds.size > 0) {
    const validIds = new Set(queue.map((i) => i.id));
    for (const id of selectedIds) {
      if (!validIds.has(id)) selectedIds.delete(id);
    }
  }

  const list = getFilteredSortedQueue(queue);
  const totalPages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;

  const start = (currentPage - 1) * PAGE_SIZE;
  const pageItems = list.slice(start, start + PAGE_SIZE);

  if (pageItems.length === 0) {
    resultsTableBody.innerHTML = '<tr><td colspan="8" class="empty-state">No results to display.</td></tr>';
  } else {
    resultsTableBody.innerHTML = pageItems
      .map((item) => {
        const checked = selectedIds.has(item.id) ? 'checked' : '';
        const linkHtml = item.productUrl
          ? `<a href="${escapeHtml(item.productUrl)}" target="_blank" rel="noopener noreferrer" class="text-accent">Open</a>`
          : '—';
        const lowestPrice = item.lowestPrice || 'Not Available';
        return `
          <tr>
            <td><input type="checkbox" class="row-chk" data-id="${escapeHtml(item.id)}" ${checked}></td>
            <td>${item.sl}</td>
            <td><code>${escapeHtml(item.input)}</code></td>
            <td><span class="status-badge status-${escapeHtml(item.status)}">${escapeHtml(item.status)}</span></td>
            <td>${escapeHtml(lowestPrice)}</td>
            <td>${escapeHtml(item.offersText || '—')}</td>
            <td>${linkHtml}</td>
            <td>${escapeHtml(item.error || '—')}</td>
          </tr>
        `;
      })
      .join('');
  }

  chkSelectAll.checked = list.length > 0 && list.every((i) => selectedIds.has(i.id));

  const end = Math.min(start + PAGE_SIZE, list.length);
  document.getElementById('paginationInfo').textContent = `Showing ${list.length ? start + 1 : 0}–${end} of ${list.length}`;
  document.getElementById('btnPrevPage').disabled = currentPage <= 1;
  document.getElementById('btnNextPage').disabled = currentPage >= totalPages;
}

document.getElementById('btnExportCsv').addEventListener('click', async () => {
  const queue = await getQueue();
  if (!queue.length) return;
  downloadCsv(generateCsvContent(queue), 'amazon-offer-results.csv');
});

document.getElementById('btnExportSuccess').addEventListener('click', async () => {
  const queue = await getQueue();
  const successItems = queue.filter((i) => i.status === 'success');
  if (!successItems.length) return;
  downloadCsv(generateCsvContent(successItems), 'amazon-offer-success.csv');
});

document.getElementById('btnExportFailed').addEventListener('click', async () => {
  const queue = await getQueue();
  const failedItems = queue.filter((i) => i.status === 'failed');
  if (!failedItems.length) return;
  downloadCsv(generateCsvContent(failedItems), 'amazon-offer-failed.csv');
});

document.getElementById('btnCopyAll').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const queue = await getQueue();
  if (!queue.length) return;
  const text = queue
    .map((i) =>
      [i.input, i.status, i.lowestPrice || 'Not Available', i.offersText, i.productUrl]
        .map(cleanTsvCell)
        .join('\t')
    )
    .join('\n');
  await navigator.clipboard.writeText(text);
  flashButton(btn);
});

document.getElementById('btnCopySelected').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const queue = await getQueue();
  const sel = queue.filter((i) => selectedIds.has(i.id));
  if (!sel.length) return;
  const text = sel
    .map((i) =>
      [i.input, i.status, i.lowestPrice || 'Not Available', i.offersText, i.productUrl]
        .map(cleanTsvCell)
        .join('\t')
    )
    .join('\n');
  await navigator.clipboard.writeText(text);
  flashButton(btn);
});

document.getElementById('btnClearLogs').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'AOC_CLEAR_LOGS' }, scheduleRenderAll);
});

let rendering = false;
let renderPending = false;

async function renderAll() {
  if (rendering) {
    renderPending = true;
    return;
  }
  rendering = true;

  try {
    do {
      renderPending = false;

      const [queue, state, logs] = await Promise.all([getQueue(), getProcessingState(), getLogs()]);
      cachedQueue = queue;
      const stats = computeQueueStats(queue);

      // Dashboard
      document.getElementById('dTotal').textContent = stats.total;
      document.getElementById('dPending').textContent = stats.pending;
      document.getElementById('dProcessing').textContent = stats.processing;
      document.getElementById('dSuccess').textContent = stats.success;
      document.getElementById('dFailed').textContent = stats.failed;
      document.getElementById('dPct').textContent = `${stats.percentage}%`;
      document.getElementById('dOffers').textContent = stats.totalOffers;
      document.getElementById('dProgressLabel').textContent = `${stats.completed} / ${stats.total} completed`;
      document.getElementById('dProgressBar').style.width = `${stats.percentage}%`;

      // Sidebar & Banner
      const status = state.status || 'idle';
      document.getElementById('sidebarStatusText').textContent = status.toUpperCase();
      document.getElementById('sidebarStatusDot').className = `status-dot dot-${status}`;

      const banner = document.getElementById('blockBanner');
      if (status === 'blocked') {
        banner.classList.remove('hidden');
        document.getElementById('blockBannerText').textContent = `Processing paused: ${state.blockReason || 'Action required'}`;
      } else {
        banner.classList.add('hidden');
      }

      // Live Processing
      document.getElementById('pTotal').textContent = stats.total;
      document.getElementById('pCompleted').textContent = stats.completed;
      document.getElementById('pRemaining').textContent = stats.pending;
      const activeEntries = Object.entries(state.activeTabs || {});
      document.getElementById('pActive').textContent = activeEntries.length;
      document.getElementById('pSuccess').textContent = stats.success;
      document.getElementById('pFailed').textContent = stats.failed;
      document.getElementById('pPct').textContent = `${stats.percentage}%`;

      document.getElementById('pBtnStart').disabled = status === 'running' || stats.pending === 0;
      document.getElementById('pBtnPause').disabled = status !== 'running';
      document.getElementById('pBtnResume').disabled = status !== 'paused' && status !== 'blocked';
      document.getElementById('pBtnStop').disabled =
        status !== 'running' && status !== 'paused' && status !== 'blocked' && activeEntries.length === 0;

      const activeList = document.getElementById('activeTabsList');
      activeList.innerHTML = activeEntries.length
        ? activeEntries
            .map(
              ([tabId, info]) => `
            <div class="tab-item">
              <div><strong>Processing:</strong> <code>${escapeHtml(info.input)}</code> (Tab #${tabId})</div>
              <div class="help-text" style="margin:2px 0 0">Status: ${escapeHtml(info.statusText)}</div>
            </div>`
            )
            .join('')
        : '<div class="empty-state">No active tabs.</div>';

      // Logs
      const renderLogHtml = (list) =>
        list.length
          ? list
              .map(
                (l) => `
              <div class="log-entry">
                <span class="log-time">${formatTime(l.timestamp)}</span>
                ${l.input ? `<span class="log-input">[${escapeHtml(l.input)}]</span>` : ''}
                <span>${escapeHtml(l.message)}</span>
              </div>`
              )
              .join('')
          : '<div class="empty-state">No logs recorded yet.</div>';

      document.getElementById('liveLogFeed').innerHTML = renderLogHtml(logs.slice(0, 30));
      document.getElementById('fullLogContainer').innerHTML = renderLogHtml(logs);

      renderResults(queue);
    } while (renderPending);
  } finally {
    rendering = false;
  }
}

const scheduleRenderAll = debounce(renderAll, 80);

const WATCHED_DASHBOARD_KEYS = new Set([STORAGE_KEYS.QUEUE, STORAGE_KEYS.STATE, STORAGE_KEYS.LOGS]);

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  for (const key of Object.keys(changes)) {
    if (WATCHED_DASHBOARD_KEYS.has(key)) {
      scheduleRenderAll();
      return;
    }
  }
});

initTheme();
loadSettingsUI();
renderAll();
