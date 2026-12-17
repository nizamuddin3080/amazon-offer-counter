import { STORAGE_KEYS, getQueue, getProcessingState, getTheme } from '../scripts/storage.js';
import { computeQueueStats } from '../background/queue-manager.js';

const el = {
  statusBadge: document.getElementById('statusBadge'),
  statTotal: document.getElementById('statTotal'),
  statSuccess: document.getElementById('statSuccess'),
  statFailed: document.getElementById('statFailed'),
  statOffers: document.getElementById('statOffers'),
  statPct: document.getElementById('statPct'),
  progressBar: document.getElementById('progressBar'),
  btnStart: document.getElementById('btnStart'),
  btnPause: document.getElementById('btnPause'),
  btnStop: document.getElementById('btnStop'),
  btnOpenDashboard: document.getElementById('btnOpenDashboard')
};

let currentStatus = 'idle';

async function syncTheme() {
  const theme = await getTheme();
  document.documentElement.setAttribute('data-theme', theme);
}

async function refresh() {
  const [queue, state] = await Promise.all([getQueue(), getProcessingState()]);
  const stats = computeQueueStats(queue);

  el.statTotal.textContent = stats.total;
  el.statSuccess.textContent = stats.success;
  el.statFailed.textContent = stats.failed;
  el.statOffers.textContent = stats.totalOffers;
  el.statPct.textContent = `${stats.percentage}%`;
  el.progressBar.style.width = `${stats.percentage}%`;

  const status = state.status || 'idle';
  currentStatus = status;
  const activeCount = Object.keys(state.activeTabs || {}).length;

  el.statusBadge.textContent = status.toUpperCase();
  el.statusBadge.className = `badge badge-${status}`;

  const isResumable = status === 'paused' || status === 'blocked';
  el.btnStart.textContent = isResumable ? 'Resume' : 'Start';
  el.btnStart.disabled = status === 'running' || (!isResumable && stats.pending === 0);
  el.btnPause.disabled = status !== 'running';
  el.btnStop.disabled =
    status !== 'running' && status !== 'paused' && status !== 'blocked' && activeCount === 0;
}

el.btnStart.addEventListener('click', () => {
  const type = currentStatus === 'paused' || currentStatus === 'blocked' ? 'AOC_RESUME' : 'AOC_START';
  chrome.runtime.sendMessage({ type }, refresh);
});
el.btnPause.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'AOC_PAUSE' }, refresh));
el.btnStop.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'AOC_STOP' }, refresh));

el.btnOpenDashboard.addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('dashboard/dashboard.html') });
});

const WATCHED_POPUP_KEYS = new Set([STORAGE_KEYS.QUEUE, STORAGE_KEYS.STATE, STORAGE_KEYS.THEME]);

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (changes[STORAGE_KEYS.THEME]) {
    syncTheme();
  }
  for (const key of Object.keys(changes)) {
    if (key !== STORAGE_KEYS.THEME && WATCHED_POPUP_KEYS.has(key)) {
      refresh();
      return;
    }
  }
});

syncTheme();
refresh();
