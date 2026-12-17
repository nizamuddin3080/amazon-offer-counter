/**
 * Manifest V3 Background Service Worker for Amazon Offer Counter.
 */

import {
  saveQueue,
  getSettings,
  saveSettings,
  mutateProcessingState,
  appendLog,
  clearLogs,
  createDefaultState
} from '../scripts/storage.js';
import {
  appendInputsToQueue,
  replaceQueueWithInputs,
  resetFailedItems
} from './queue-manager.js';
import {
  scheduleNextTabs,
  handleTabExtractionResult,
  handleTabTimeout,
  handleManagedTabRemoved,
  updateActiveTabStatus,
  markTabExtractionStarted,
  closeAllManagedTabs
} from './tab-manager.js';
import { recoverInterruptedSession } from './recovery.js';

const SELLER_CENTRAL_ORIGIN = 'https://sellercentral.amazon.com/';

function classifyBlockedUrl(url) {
  const lower = String(url || '').toLowerCase();
  if (lower.includes('/ap/signin') || lower.includes('/ap/mfa') || lower.includes('/signin')) {
    return 'Amazon Login Required';
  }
  if (lower.includes('/errors/validatecaptcha')) {
    return 'CAPTCHA Detected';
  }
  return null;
}

// Recover on service worker startup or extension install/update
chrome.runtime.onStartup.addListener(() => {
  recoverInterruptedSession();
});

chrome.runtime.onInstalled.addListener(() => {
  recoverInterruptedSession();
});

// Listen for tab load completion on managed tabs
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete') return;

  const tabInfo = await markTabExtractionStarted(tabId);
  if (!tabInfo) return;

  const url = tab?.url || '';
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
        await handleTabExtractionResult(tabId, {
          status: 'FAILED',
          error: `Content script unreachable: ${retryErr?.message || 'Page error'}`,
          permanent: false
        });
        return;
      }
    }

    await handleTabExtractionResult(tabId, {
      status: 'FAILED',
      error: `Content script unreachable: ${err?.message || 'Page error'}`,
      permanent: false
    });
  }
});

// Listen for unexpected tab closures
chrome.tabs.onRemoved.addListener((tabId) => {
  handleManagedTabRemoved(tabId);
});

// Listen for timeout alarms
chrome.alarms.onAlarm.addListener((alarm) => {
  handleTabTimeout(alarm.name);
});

// Handle messages from content scripts, popup, and dashboard
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      switch (message?.type) {
        case 'AOC_EXTRACTION_RESULT': {
          const tabId = sender?.tab?.id;
          if (tabId) {
            await handleTabExtractionResult(tabId, message.result);
          }
          sendResponse({ ok: true });
          break;
        }

        case 'AOC_EXTRACTION_STATUS': {
          const tabId = sender?.tab?.id;
          if (tabId && message.statusText) {
            await updateActiveTabStatus(tabId, message.statusText);
          }
          sendResponse({ ok: true });
          break;
        }

        case 'AOC_START': {
          await mutateProcessingState((state) => {
            state.status = 'running';
            state.startedAt = state.startedAt || Date.now();
            state.stoppedAt = null;
            state.blockReason = '';
            return { state };
          });
          await appendLog({ level: 'info', message: 'Queue processing started.' });
          await scheduleNextTabs();
          sendResponse({ ok: true });
          break;
        }

        case 'AOC_PAUSE': {
          await mutateProcessingState((state) => {
            state.status = 'paused';
            return { state };
          });
          await appendLog({ level: 'warn', message: 'Queue paused. Active tabs will finish safely.' });
          sendResponse({ ok: true });
          break;
        }

        case 'AOC_RESUME': {
          await mutateProcessingState((state) => {
            state.status = 'running';
            state.stoppedAt = null;
            state.blockReason = '';
            return { state };
          });
          await appendLog({ level: 'info', message: 'Queue resumed.' });
          await scheduleNextTabs();
          sendResponse({ ok: true });
          break;
        }

        case 'AOC_STOP': {
          await mutateProcessingState((state) => {
            state.status = 'stopped';
            state.stoppedAt = Date.now();
            state.blockReason = '';
            return { state };
          });
          await closeAllManagedTabs({ resetQueueItems: true });
          await appendLog({ level: 'warn', message: 'Queue stopped and managed tabs closed.' });
          sendResponse({ ok: true });
          break;
        }

        case 'AOC_RETRY_FAILED': {
          const count = await resetFailedItems();
          await appendLog({ level: 'info', message: `Reset ${count} failed item(s) to pending.` });
          if (message.autoStart && count > 0) {
            await mutateProcessingState((state) => {
              state.status = 'running';
              state.stoppedAt = null;
              state.blockReason = '';
              return { state };
            });
            await scheduleNextTabs();
          }
          sendResponse({ ok: true, count });
          break;
        }

        case 'AOC_ADD_INPUTS': {
          const settings = await getSettings();
          const removeDupes = message.removeDuplicates ?? settings.removeDuplicates;
          if (message.replace) {
            await closeAllManagedTabs({ resetQueueItems: false });
          }
          const res = message.replace
            ? await replaceQueueWithInputs(message.rawText, removeDupes)
            : await appendInputsToQueue(message.rawText, removeDupes);
          if (message.replace) {
            await mutateProcessingState(() => ({ state: createDefaultState() }));
          }
          await appendLog({
            level: 'info',
            message: `${message.replace ? 'Replaced' : 'Added to'} queue: ${res.added} input(s) (${res.duplicateCount} duplicate(s) detected).`
          });
          sendResponse({ ok: true, ...res });
          break;
        }

        case 'AOC_CLEAR_QUEUE': {
          await closeAllManagedTabs({ resetQueueItems: false });
          await saveQueue([]);
          await mutateProcessingState(() => ({ state: createDefaultState() }));
          await appendLog({ level: 'warn', message: 'Queue cleared.' });
          sendResponse({ ok: true });
          break;
        }

        case 'AOC_SAVE_SETTINGS': {
          await saveSettings(message.settings);
          await appendLog({ level: 'info', message: 'Settings updated.' });
          sendResponse({ ok: true });
          break;
        }

        case 'AOC_CLEAR_LOGS': {
          await clearLogs();
          sendResponse({ ok: true });
          break;
        }

        default:
          sendResponse({ ok: false, error: 'Unknown message type' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || 'Internal error' });
    }
  })();
  return true; // Keep message channel open for async response
});
