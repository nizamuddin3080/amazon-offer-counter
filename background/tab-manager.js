/**
 * Batch Tab Management Engine.
 * Enforces concurrency limits, tracks extension-managed tabs in chrome.storage.local,
 * handles timeouts via chrome.alarms, and ensures out-of-order completion preserves queue order.
 */

import { buildSearchUrl } from '../scripts/utils.js';
import {
  getQueue,
  getSettings,
  getProcessingState,
  mutateQueue,
  mutateProcessingState,
  appendLog
} from '../scripts/storage.js';
import { claimNextPendingItem, updateQueueItem } from './queue-manager.js';

const ALARM_PREFIX = 'aoc_timeout_';
let schedulingActive = false;
let rescheduleRequested = false;

/**
 * Mark queue completed if running with no pending items and no active tabs.
 */
async function checkAndMarkCompleted() {
  const [state, queue] = await Promise.all([getProcessingState(), getQueue()]);
  if (state.status !== 'running') return false;

  const hasPendingOrProcessing = queue.some((i) => i.status === 'pending' || i.status === 'processing');
  const hasActive = Object.keys(state.activeTabs || {}).length > 0;

  if (!hasPendingOrProcessing && !hasActive) {
    const marked = await mutateProcessingState((latest) => {
      if (latest.status !== 'running' || Object.keys(latest.activeTabs || {}).length > 0) {
        return { save: false, result: false };
      }
      latest.status = 'completed';
      latest.stoppedAt = Date.now();
      return { state: latest, result: true };
    });
    if (marked) {
      await appendLog({ level: 'success', message: 'All queued inputs have been processed.' });
    }
    return marked;
  }
  return false;
}

/**
 * Schedule up to `concurrentTabs` pending items if state is 'running'.
 * Coalesces concurrent scheduling requests so freed slots are never stranded.
 */
export async function scheduleNextTabs() {
  if (schedulingActive) {
    rescheduleRequested = true;
    return;
  }
  schedulingActive = true;

  try {
    do {
      rescheduleRequested = false;

      const [state, settings] = await Promise.all([getProcessingState(), getSettings()]);
      if (state.status !== 'running') break;

      const activeCount = Object.keys(state.activeTabs || {}).length;
      let availableSlots = settings.concurrentTabs - activeCount;

      while (availableSlots > 0) {
        // Re-check status before each launch in case user paused/stopped mid-batch
        const currentState = await getProcessingState();
        if (currentState.status !== 'running') break;

        const nextItem = await claimNextPendingItem();
        if (!nextItem) break;

        await launchTabForItem(nextItem, settings);
        availableSlots--;
      }

      await checkAndMarkCompleted();
    } while (rescheduleRequested);
  } finally {
    schedulingActive = false;
  }
}

const SELLER_CENTRAL_ORIGIN = 'https://sellercentral.amazon.com/';

function classifyBlockedUrl(url) {
  const raw = String(url || '').toLowerCase();
  let pathname = raw;
  try {
    if (raw.startsWith('http://') || raw.startsWith('https://')) {
      pathname = new URL(raw).pathname.toLowerCase();
    }
  } catch {
    // Keep raw fallback
  }
  if (pathname.includes('/ap/signin') || pathname.includes('/ap/mfa') || pathname.includes('/signin')) {
    return 'Amazon Login Required';
  }
  if (pathname.includes('/errors/validatecaptcha')) {
    return 'CAPTCHA Detected';
  }
  return null;
}

/**
 * Trigger content-script extraction for a managed tab once it finishes loading a real URL.
 * Safe against redirects (re-triggers when URL changes) and rapid duplicate `complete` events.
 */
export async function triggerTabExtraction(tabId, tab) {
  const url = tab?.url || '';
  if (!url || url === 'about:blank' || url.startsWith('chrome://') || url.startsWith('edge://')) {
    return;
  }

  const tabInfo = await claimTabExtractionAttempt(tabId, url);
  if (!tabInfo) return;

  const blockedReason = classifyBlockedUrl(url);
  if (blockedReason) {
    await handleTabExtractionResult(tabId, {
      status: 'BLOCKED',
      error: blockedReason,
      permanent: true
    });
    return;
  }

  await appendLog({ level: 'info', input: tabInfo.input, message: `Page loaded on Tab #${tabId}. Starting extraction.` });

  const settings = await getSettings();
  const payload = {
    type: 'AOC_EXTRACT_OFFERS',
    input: tabInfo.input,
    itemId: tabInfo.itemId,
    timeoutMs: Math.max(5000, (settings.pageLoadTimeoutSec || 30) * 1000 - 2000)
  };

  try {
    await chrome.tabs.sendMessage(tabId, payload);
  } catch (err) {
    // Fallback: if on Seller Central and content script wasn't injected yet, inject once and retry
    if (url.startsWith(SELLER_CENTRAL_ORIGIN) && chrome.scripting?.executeScript) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ['content/page-detector.js', 'content/amazon-extractor.js']
        });
        await chrome.tabs.sendMessage(tabId, payload);
        return;
      } catch (retryErr) {
        await handleUnreachableTab(tabId, url, retryErr);
        return;
      }
    }

    await handleUnreachableTab(tabId, url, err);
  }
}

async function handleUnreachableTab(tabId, attemptedUrl, err) {
  // Check if tab redirected while sendMessage was failing (e.g., SSO bounce)
  try {
    if (chrome.tabs?.get) {
      const freshTab = await chrome.tabs.get(tabId);
      const freshUrl = freshTab?.url || '';
      const freshBlocked = classifyBlockedUrl(freshUrl);
      if (freshBlocked) {
        await handleTabExtractionResult(tabId, {
          status: 'BLOCKED',
          error: freshBlocked,
          permanent: true
        });
        return;
      }
      if (freshUrl && freshUrl !== attemptedUrl) {
        // Tab navigated to a new URL; let the next onUpdated (or immediate trigger if already complete) handle it
        if (freshTab.status === 'complete') {
          await triggerTabExtraction(tabId, freshTab);
        }
        return;
      }
      if (freshTab?.status === 'loading') {
        // Tab is actively reloading/redirecting; wait for the next complete event
        return;
      }
    }
  } catch {
    // Tab may have been closed; handleManagedTabRemoved covers it
    return;
  }

  await handleTabExtractionResult(tabId, {
    status: 'FAILED',
    error: `Content script unreachable: ${err?.message || 'Page error'}`,
    permanent: false
  });
}

/**
 * Open a single managed tab for an already-claimed queue item.
 */
async function launchTabForItem(item, settings) {
  const url = buildSearchUrl(item.input);
  await appendLog({ level: 'info', input: item.input, message: 'Input started. Creating tab...' });

  try {
    const tab = await chrome.tabs.create({ url, active: false });

    const registered = await mutateProcessingState((state) => {
      if (state.status !== 'running') {
        return { save: false, result: false };
      }
      state.activeTabs[tab.id] = {
        itemId: item.id,
        input: item.input,
        statusText: 'Loading Seller Central page...',
        startedAt: Date.now(),
        lastTriggeredUrl: '',
        lastTriggeredAt: 0
      };
      return { state, result: true };
    });

    if (!registered) {
      // Queue was stopped/paused/cleared while chrome.tabs.create was in flight
      await updateQueueItem(item.id, { status: 'pending', error: '' });
      await safeCloseTab(tab.id);
      return;
    }

    // Set a hard fallback timeout alarm for this tab
    const timeoutMinutes = Math.max(0.5, (settings.pageLoadTimeoutSec || 30) / 60);
    await chrome.alarms.create(`${ALARM_PREFIX}${tab.id}`, { delayInMinutes: timeoutMinutes });

    await appendLog({ level: 'info', input: item.input, message: `Tab #${tab.id} created.` });

    // If the tab already finished loading before activeTabs[tab.id] was persisted, trigger immediately
    if (chrome.tabs?.get) {
      try {
        const freshTab = await chrome.tabs.get(tab.id);
        if (freshTab && freshTab.status === 'complete') {
          await triggerTabExtraction(tab.id, freshTab);
        }
      } catch {
        // Ignore if tab closed immediately
      }
    }
  } catch (err) {
    await updateQueueItem(item.id, {
      status: 'failed',
      error: `Failed to create tab: ${err?.message || 'Unknown error'}`
    });
    await appendLog({
      level: 'error',
      input: item.input,
      message: `Tab creation failed: ${err?.message || 'Unknown error'}`
    });
  }
}

/**
 * Update the live status text for an active tab atomically.
 */
export async function updateActiveTabStatus(tabId, statusText) {
  await mutateProcessingState((state) => {
    if (!state.activeTabs[tabId]) {
      return { save: false };
    }
    state.activeTabs[tabId] = {
      ...state.activeTabs[tabId],
      statusText
    };
    return { state };
  });
}

/**
 * Atomically record an extraction trigger for a managed tab & URL.
 * Deduplicates rapid duplicate `complete` events for the exact same URL within 1.5s,
 * while always allowing re-triggering if Seller Central redirects to a new URL.
 */
export async function claimTabExtractionAttempt(tabId, url) {
  const now = Date.now();
  return mutateProcessingState((state) => {
    const tabInfo = state.activeTabs[tabId];
    if (!tabInfo) {
      return { save: false, result: null };
    }
    if (tabInfo.lastTriggeredUrl === url && now - (tabInfo.lastTriggeredAt || 0) < 1500) {
      return { save: false, result: null };
    }
    const updatedInfo = {
      ...tabInfo,
      lastTriggeredUrl: url,
      lastTriggeredAt: now,
      statusText: 'Extracting offers...'
    };
    state.activeTabs[tabId] = updatedInfo;
    return { state, result: updatedInfo };
  });
}

/**
 * Handle extraction result from a managed tab.
 */
export async function handleTabExtractionResult(tabId, result) {
  const isBlocked = result?.status === 'BLOCKED';
  const blockReason = result?.error || 'Amazon Login or CAPTCHA required';

  // Atomically claim & remove this tab from activeTabs first so concurrent events
  // (timeout, onRemoved, duplicate messages) cannot double-process it.
  const claim = await mutateProcessingState((state) => {
    const tabInfo = state.activeTabs[tabId];
    if (!tabInfo) {
      return { save: false, result: null };
    }
    delete state.activeTabs[tabId];
    if (isBlocked) {
      state.status = 'blocked';
      state.blockReason = blockReason;
    }
    return { state, result: { tabInfo, statusAfter: state.status } };
  });

  if (!claim) return; // Not a managed tab or already processed
  const { tabInfo } = claim;

  await chrome.alarms.clear(`${ALARM_PREFIX}${tabId}`);
  const settings = await getSettings();

  if (isBlocked) {
    // Login required or CAPTCHA: re-queue item to pending so Resume automatically retries it,
    // and leave the tab open so the user can sign in or solve the challenge.
    await updateQueueItem(tabInfo.itemId, {
      status: 'pending',
      error: result.error || 'Security challenge or login required'
    });
    await appendLog({
      level: 'error',
      input: tabInfo.input,
      message: `Processing paused: ${blockReason}`
    });
    return;
  }

  if (result?.status === 'SUCCESS') {
    await updateQueueItem(tabInfo.itemId, {
      status: 'success',
      lowestPrice: result.lowestPrice !== undefined ? result.lowestPrice : 'Not Available',
      offersText: result.offersText,
      offerCount: result.offerCount,
      productUrl: result.productUrl || '',
      error: ''
    });
    await appendLog({
      level: 'success',
      input: tabInfo.input,
      message: `Extracted: ${result.offersText}`
    });
  } else {
    const isPermanent = result?.permanent === true;
    const errMsg = result?.error || 'Extraction failed';
    let retried = false;
    let nextRetryNum = 0;

    await updateQueueItem(tabInfo.itemId, (item) => {
      const currentRetries = item.retries || 0;
      if (!isPermanent && settings.retryFailed && currentRetries < settings.maxRetries) {
        retried = true;
        nextRetryNum = currentRetries + 1;
        return {
          status: 'pending',
          retries: nextRetryNum,
          error: errMsg
        };
      }
      return {
        status: 'failed',
        error: errMsg
      };
    });

    if (retried) {
      await appendLog({
        level: 'warn',
        input: tabInfo.input,
        message: `Retry ${nextRetryNum}/${settings.maxRetries}: ${errMsg}`
      });
    } else {
      await appendLog({
        level: 'error',
        input: tabInfo.input,
        message: `Failed: ${errMsg}`
      });
    }
  }

  if (settings.autoCloseTabs) {
    await safeCloseTab(tabId, tabInfo.input);
  }

  const latestState = await getProcessingState();
  if (latestState.status === 'running') {
    if (settings.autoStartNextBatch) {
      await scheduleNextTabs();
    } else {
      await checkAndMarkCompleted();
    }
  }
}

/**
 * Handle tab timeout alarm.
 */
export async function handleTabTimeout(alarmName) {
  if (!alarmName || !alarmName.startsWith(ALARM_PREFIX)) return;
  const tabId = Number(alarmName.slice(ALARM_PREFIX.length));
  if (Number.isNaN(tabId)) return;

  const state = await getProcessingState();
  if (!state.activeTabs?.[tabId]) return;

  await handleTabExtractionResult(tabId, {
    status: 'FAILED',
    error: 'Page Load Timeout',
    permanent: false
  });
}

/**
 * Handle unexpected tab closure by user or browser.
 */
export async function handleManagedTabRemoved(tabId) {
  const removed = await mutateProcessingState((state) => {
    const tabInfo = state.activeTabs[tabId];
    if (!tabInfo) return { save: false, result: null };
    delete state.activeTabs[tabId];
    return { state, result: { tabInfo, status: state.status } };
  });

  if (!removed) return;
  const { tabInfo, status } = removed;

  await chrome.alarms.clear(`${ALARM_PREFIX}${tabId}`);
  await updateQueueItem(tabInfo.itemId, {
    status: 'failed',
    error: 'Tab Closed Unexpectedly'
  });
  await appendLog({
    level: 'warn',
    input: tabInfo.input,
    message: 'Managed tab was closed unexpectedly.'
  });

  const settings = await getSettings();
  if (status === 'running') {
    if (settings.autoStartNextBatch) {
      await scheduleNextTabs();
    } else {
      await checkAndMarkCompleted();
    }
  }
}

/**
 * Safely close a managed tab.
 */
export async function safeCloseTab(tabId, inputLabel = '') {
  try {
    await chrome.tabs.remove(tabId);
    if (inputLabel) {
      await appendLog({ level: 'info', input: inputLabel, message: `Tab #${tabId} closed.` });
    }
  } catch {
    // Tab may already be closed
  }
}

/**
 * Close all currently managed tabs (used on STOP and CLEAR QUEUE).
 * Clears activeTabs atomically BEFORE closing tabs so onRemoved does not mark items as failed.
 */
export async function closeAllManagedTabs({ resetQueueItems = true } = {}) {
  const entries = await mutateProcessingState((state) => {
    const list = Object.entries(state.activeTabs || {}).map(([idStr, info]) => ({
      tabId: Number(idStr),
      info
    }));
    state.activeTabs = {};
    return { state, save: list.length > 0, result: list };
  });

  if (!entries || entries.length === 0) return;

  if (resetQueueItems) {
    const stoppedItemIds = new Set(entries.map((e) => e.info?.itemId).filter(Boolean));
    if (stoppedItemIds.size > 0) {
      await mutateQueue((queue) => {
        let changed = false;
        const updated = queue.map((item) => {
          if (stoppedItemIds.has(item.id) && item.status === 'processing') {
            changed = true;
            return {
              ...item,
              status: 'pending',
              error: 'Stopped by user',
              updatedAt: Date.now()
            };
          }
          return item;
        });
        return { queue: updated, save: changed };
      });
    }
  }

  await Promise.allSettled(
    entries.map(async ({ tabId, info }) => {
      await chrome.alarms.clear(`${ALARM_PREFIX}${tabId}`);
      await safeCloseTab(tabId, info?.input || '');
    })
  );
}
