/**
 * Recovery Manager for Manifest V3 Service Worker suspension/restarts.
 */

import {
  getSettings,
  mutateQueue,
  mutateProcessingState,
  appendLog
} from '../scripts/storage.js';
import { scheduleNextTabs } from './tab-manager.js';

/**
 * Recover any interrupted queue items whose tabs no longer exist or were never registered.
 */
export async function recoverInterruptedSession() {
  const settings = await getSettings();

  let existingTabIds = new Set();
  try {
    const tabs = await chrome.tabs.query({});
    existingTabIds = new Set(tabs.map((t) => t.id));
  } catch {
    // Ignore query errors
  }

  const stateResult = await mutateProcessingState((state) => {
    let stateChanged = false;
    const activeTabs = { ...(state.activeTabs || {}) };

    for (const tabIdStr of Object.keys(activeTabs)) {
      const tabId = Number(tabIdStr);
      if (!existingTabIds.has(tabId)) {
        delete activeTabs[tabIdStr];
        stateChanged = true;
      }
    }

    const liveItemIds = new Set(
      Object.values(activeTabs)
        .map((info) => info?.itemId)
        .filter(Boolean)
    );

    if (stateChanged) {
      state.activeTabs = activeTabs;
    }

    return {
      state,
      save: stateChanged,
      result: { status: state.status, liveItemIds }
    };
  });

  // Any item stuck in 'processing' without a surviving managed tab is orphaned -> reset to pending.
  await mutateQueue((queue) => {
    let queueChanged = false;
    const recoveredQueue = queue.map((item) => {
      if (item.status === 'processing' && !stateResult.liveItemIds.has(item.id)) {
        queueChanged = true;
        return { ...item, status: 'pending', error: '', updatedAt: Date.now() };
      }
      return item;
    });
    return { queue: recoveredQueue, save: queueChanged };
  });

  if (stateResult.status === 'running' && settings.resumeInterrupted) {
    await appendLog({ level: 'info', message: 'Service worker recovered. Resuming queue...' });
    await scheduleNextTabs();
  }
}
