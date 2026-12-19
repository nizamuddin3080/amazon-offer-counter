/**
 * Chrome local storage wrapper, state schema, and serialized mutators for Amazon Offer Counter.
 */

export const STORAGE_KEYS = {
  QUEUE: 'aoc_queue',
  SETTINGS: 'aoc_settings',
  STATE: 'aoc_state',
  LOGS: 'aoc_logs',
  THEME: 'aoc_theme'
};

export const DEFAULT_SETTINGS = Object.freeze({
  concurrentTabs: 3,
  autoCloseTabs: true,
  autoStartNextBatch: true,
  saveProgressAuto: true,
  resumeInterrupted: true,
  preserveCompleted: true,
  retryFailed: true,
  maxRetries: 2,
  pageLoadTimeoutSec: 30,
  removeDuplicates: false
});

export const DEFAULT_STATE = Object.freeze({
  status: 'idle', // 'idle' | 'running' | 'paused' | 'stopped' | 'completed' | 'blocked'
  startedAt: null,
  stoppedAt: null,
  activeTabs: Object.freeze({}), // { [tabId]: { itemId, input, statusText, startedAt, lastTriggeredUrl, lastTriggeredAt } }
  blockReason: ''
});

/**
 * Create a fresh, mutable default processing state object (never shares nested references).
 */
export function createDefaultState() {
  return {
    status: DEFAULT_STATE.status,
    startedAt: DEFAULT_STATE.startedAt,
    stoppedAt: DEFAULT_STATE.stoppedAt,
    activeTabs: {},
    blockReason: DEFAULT_STATE.blockReason
  };
}

// Per-key async lock chains to prevent read-modify-write races across concurrent tabs.
const lockChains = new Map();

/**
 * Serialize async read-modify-write operations for a given storage key.
 * @template T
 * @param {string} key
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export function withStorageLock(key, fn) {
  const prev = lockChains.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  const cleanup = next.then(
    () => {
      if (lockChains.get(key) === cleanup) lockChains.delete(key);
    },
    () => {
      if (lockChains.get(key) === cleanup) lockChains.delete(key);
    }
  );
  lockChains.set(key, cleanup);
  return next;
}

export async function getStorage(keys) {
  return chrome.storage.local.get(keys);
}

export async function setStorage(data) {
  return chrome.storage.local.set(data);
}

export async function getQueue() {
  const res = await getStorage(STORAGE_KEYS.QUEUE);
  return Array.isArray(res[STORAGE_KEYS.QUEUE]) ? res[STORAGE_KEYS.QUEUE] : [];
}

export async function saveQueue(queue) {
  return setStorage({ [STORAGE_KEYS.QUEUE]: queue });
}

/**
 * Atomically read, update, and persist the queue under a per-key lock.
 * @template T
 * @param {(queue: Array<object>) => Promise<{ queue?: Array<object>, result?: T, save?: boolean }> | { queue?: Array<object>, result?: T, save?: boolean }} updater
 * @returns {Promise<T>}
 */
export function mutateQueue(updater) {
  return withStorageLock(STORAGE_KEYS.QUEUE, async () => {
    const current = await getQueue();
    const out = await updater(current);
    const shouldSave = out?.save !== false;
    if (shouldSave) {
      await saveQueue(out?.queue ?? current);
    }
    return out?.result;
  });
}

export async function getSettings() {
  const res = await getStorage(STORAGE_KEYS.SETTINGS);
  return { ...DEFAULT_SETTINGS, ...(res[STORAGE_KEYS.SETTINGS] || {}) };
}

function clampInt(val, min, max, fallback) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export async function saveSettings(settings) {
  const merged = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  merged.concurrentTabs = clampInt(merged.concurrentTabs, 1, 10, DEFAULT_SETTINGS.concurrentTabs);
  merged.maxRetries = clampInt(merged.maxRetries, 0, 10, DEFAULT_SETTINGS.maxRetries);
  merged.pageLoadTimeoutSec = clampInt(merged.pageLoadTimeoutSec, 10, 120, DEFAULT_SETTINGS.pageLoadTimeoutSec);
  return setStorage({ [STORAGE_KEYS.SETTINGS]: merged });
}

export async function getProcessingState() {
  const res = await getStorage(STORAGE_KEYS.STATE);
  const raw = res[STORAGE_KEYS.STATE] || {};
  return {
    ...createDefaultState(),
    ...raw,
    activeTabs: { ...(raw.activeTabs || {}) }
  };
}

export async function saveProcessingState(state) {
  const normalized = {
    ...createDefaultState(),
    ...(state || {}),
    activeTabs: { ...(state?.activeTabs || {}) }
  };
  return setStorage({ [STORAGE_KEYS.STATE]: normalized });
}

/**
 * Atomically read, update, and persist processing state under a per-key lock.
 * @template T
 * @param {(state: object) => Promise<{ state?: object, result?: T, save?: boolean }> | { state?: object, result?: T, save?: boolean }} updater
 * @returns {Promise<T>}
 */
export function mutateProcessingState(updater) {
  return withStorageLock(STORAGE_KEYS.STATE, async () => {
    const current = await getProcessingState();
    const out = await updater(current);
    const shouldSave = out?.save !== false;
    if (shouldSave) {
      await saveProcessingState(out?.state ?? current);
    }
    return out?.result;
  });
}

export async function getLogs() {
  const res = await getStorage(STORAGE_KEYS.LOGS);
  return Array.isArray(res[STORAGE_KEYS.LOGS]) ? res[STORAGE_KEYS.LOGS] : [];
}

export function appendLog(entry) {
  return withStorageLock(STORAGE_KEYS.LOGS, async () => {
    const logs = await getLogs();
    const newEntry = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now(),
      level: entry.level || 'info', // 'info' | 'success' | 'warn' | 'error'
      input: entry.input || '',
      message: entry.message || ''
    };
    logs.unshift(newEntry);
    // Keep latest 1000 logs to prevent storage bloat
    if (logs.length > 1000) logs.length = 1000;
    await setStorage({ [STORAGE_KEYS.LOGS]: logs });
    return newEntry;
  });
}

export function clearLogs() {
  return withStorageLock(STORAGE_KEYS.LOGS, () => setStorage({ [STORAGE_KEYS.LOGS]: [] }));
}

export async function getTheme() {
  const res = await getStorage(STORAGE_KEYS.THEME);
  return res[STORAGE_KEYS.THEME] === 'light' ? 'light' : 'dark';
}

export async function saveTheme(theme) {
  return setStorage({ [STORAGE_KEYS.THEME]: theme === 'light' ? 'light' : 'dark' });
}
