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
  triggerTabExtraction,
  handleTabExtractionResult,
  handleTabTimeout,
  handleManagedTabRemoved,
  updateActiveTabStatus,
  closeAllManagedTabs
} from './tab-manager.js';
import { recoverInterruptedSession } from './recovery.js';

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
  await triggerTabExtraction(tabId, tab);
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
