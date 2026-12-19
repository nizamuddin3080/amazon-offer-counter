import assert from 'node:assert/strict';

// Lightweight in-memory Chrome API mock with simulated async latency to expose race conditions
function installChromeMock() {
  const store = new Map();
  let nextTabId = 100;
  const openTabs = new Set();
  const alarms = new Map();
  const onTabRemovedHooks = [];

  const tick = () => new Promise((r) => setTimeout(r, Math.floor(Math.random() * 5)));

  globalThis.chrome = {
    storage: {
      local: {
        async get(keys) {
          await tick();
          const out = {};
          const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys || {});
          for (const k of list) {
            if (store.has(k)) {
              out[k] = structuredClone(store.get(k));
            }
          }
          return out;
        },
        async set(obj) {
          await tick();
          for (const [k, v] of Object.entries(obj)) {
            store.set(k, structuredClone(v));
          }
        }
      }
    },
    tabs: {
      async create() {
        await tick();
        const id = nextTabId++;
        openTabs.add(id);
        return { id };
      },
      async remove(id) {
        await tick();
        const existed = openTabs.delete(id);
        if (!existed) throw new Error('Tab already closed');
        for (const fn of onTabRemovedHooks) {
          await fn(id);
        }
      },
      async query() {
        await tick();
        return Array.from(openTabs).map((id) => ({ id }));
      }
    },
    alarms: {
      async create(name, info) {
        alarms.set(name, info);
      },
      async clear(name) {
        return alarms.delete(name);
      }
    }
  };

  return { store, openTabs, alarms, onTabRemovedHooks };
}

const mock = installChromeMock();

const storage = await import('../scripts/storage.js');
const queueMgr = await import('../background/queue-manager.js');
const tabMgr = await import('../background/tab-manager.js');
const recovery = await import('../background/recovery.js');

// Wire tabs.remove -> handleManagedTabRemoved just like Chrome does!
mock.onTabRemovedHooks.push((tabId) => tabMgr.handleManagedTabRemoved(tabId));

// 1. DEFAULT_STATE immutability check (no nested activeTabs reference leak)
const s1 = await storage.getProcessingState();
s1.activeTabs[999] = { itemId: 'x' };
const s2 = await storage.getProcessingState();
assert.deepEqual(s2.activeTabs, {});
assert.deepEqual(storage.DEFAULT_STATE.activeTabs, {});

// 2. Concurrent queue/state/log writes must never drop updates
await queueMgr.replaceQueueWithInputs('A1\nA2\nA3\nA4\nA5');
const initialQueue = await storage.getQueue();
assert.equal(initialQueue.length, 5);
assert.equal(initialQueue[0].lowestPrice, '');

await Promise.all(
  initialQueue.map((item, i) =>
    queueMgr.updateQueueItem(item.id, {
      status: 'success',
      offersText: `${i + 1} Used & New Offers`,
      lowestPrice: `$${10 + i}.00`
    })
  )
);
const afterConcurrentQueue = await storage.getQueue();
assert.equal(afterConcurrentQueue.filter((i) => i.status === 'success').length, 5);
assert.equal(afterConcurrentQueue[4].offerCount, 5);
assert.equal(afterConcurrentQueue[4].lowestPrice, '$14.00');

await Promise.all(
  Array.from({ length: 10 }, (_, i) => storage.appendLog({ level: 'info', message: `Log ${i}` }))
);
const logs = await storage.getLogs();
assert.equal(logs.length, 10);

// 3. appendInputsToQueue accurately counts BOTH intra-paste AND existing-queue duplicates
await queueMgr.replaceQueueWithInputs('ITEM1\nITEM2');
const appendRes = await queueMgr.appendInputsToQueue('ITEM2\nITEM3\nITEM3\nITEM1', true);
assert.equal(appendRes.added, 1);
assert.equal(appendRes.duplicateCount, 3); // 1 intra-paste (ITEM3) + 2 existing (ITEM2, ITEM1)
assert.equal(appendRes.total, 3);

// 4. resetFailedItems resets retries back to 0
const qForRetry = await storage.getQueue();
await queueMgr.updateQueueItem(qForRetry[0].id, { status: 'failed', retries: 2, error: 'Timeout' });
const resetCount = await queueMgr.resetFailedItems();
assert.equal(resetCount, 1);
const afterReset = await storage.getQueue();
assert.equal(afterReset[0].status, 'pending');
assert.equal(afterReset[0].retries, 0);
assert.equal(afterReset[0].error, '');

// 5. Concurrent handleTabExtractionResult does not lose results or leave zombie activeTabs
await storage.saveSettings({ concurrentTabs: 3, autoCloseTabs: true, autoStartNextBatch: false, maxRetries: 2 });
await queueMgr.replaceQueueWithInputs('B1\nB2\nB3');
await storage.saveProcessingState({ ...storage.createDefaultState(), status: 'running' });
await tabMgr.scheduleNextTabs();

const stateAfterLaunch = await storage.getProcessingState();
const tabIds = Object.keys(stateAfterLaunch.activeTabs).map(Number);
assert.equal(tabIds.length, 3);

// URL-aware extraction claim: dedupes rapid duplicate complete on same URL,
// but ALWAYS allows re-triggering if Seller Central redirects to a new URL!
const url1 = 'https://sellercentral.amazon.com/product-search/keywords/search?q=B1';
const url2 = 'https://sellercentral.amazon.com/product-search/search?q=B1';
const claim1 = await tabMgr.claimTabExtractionAttempt(tabIds[0], url1);
const claim2 = await tabMgr.claimTabExtractionAttempt(tabIds[0], url1);
const claimRedirect = await tabMgr.claimTabExtractionAttempt(tabIds[0], url2);
assert.ok(claim1);
assert.equal(claim2, null);
assert.ok(claimRedirect);

// Complete all 3 tabs concurrently!
await Promise.all(
  tabIds.map((tid, idx) =>
    tabMgr.handleTabExtractionResult(tid, {
      status: 'SUCCESS',
      lowestPrice: `$${20 + idx}.00`,
      offersText: `${idx + 2} Used & New Offers`,
      offerCount: idx + 2,
      productUrl: `https://www.amazon.com/dp/B00000000${idx}`
    })
  )
);
const stateAfterAllDone = await storage.getProcessingState();
const queueAfterAllDone = await storage.getQueue();
assert.equal(Object.keys(stateAfterAllDone.activeTabs).length, 0);
assert.equal(stateAfterAllDone.status, 'completed');
assert.equal(queueAfterAllDone.filter((i) => i.status === 'success').length, 3);

// 6. BLOCKED re-queues item back to pending so Resume retries it
await queueMgr.replaceQueueWithInputs('BLK1');
await storage.saveProcessingState({ ...storage.createDefaultState(), status: 'running' });
await tabMgr.scheduleNextTabs();
const blkState = await storage.getProcessingState();
const blkTabId = Number(Object.keys(blkState.activeTabs)[0]);
await tabMgr.handleTabExtractionResult(blkTabId, {
  status: 'BLOCKED',
  error: 'CAPTCHA Detected',
  permanent: true
});
const afterBlkState = await storage.getProcessingState();
const afterBlkQueue = await storage.getQueue();
assert.equal(afterBlkState.status, 'blocked');
assert.equal(afterBlkState.blockReason, 'CAPTCHA Detected');
assert.equal(afterBlkQueue[0].status, 'pending'); // ready for Resume!
assert.ok(mock.openTabs.has(blkTabId)); // tab stayed open for user!

// 7. closeAllManagedTabs clears activeTabs BEFORE closing tabs so onRemoved does NOT mark them failed
await queueMgr.replaceQueueWithInputs('STP1\nSTP2');
await storage.saveProcessingState({ ...storage.createDefaultState(), status: 'running' });
await tabMgr.scheduleNextTabs();
await storage.mutateProcessingState((st) => {
  st.status = 'stopped';
  return { state: st };
});
await tabMgr.closeAllManagedTabs({ resetQueueItems: true });
const afterStopQueue = await storage.getQueue();
const afterStopState = await storage.getProcessingState();
assert.equal(Object.keys(afterStopState.activeTabs).length, 0);
assert.equal(afterStopQueue[0].status, 'pending');
assert.equal(afterStopQueue[0].error, 'Stopped by user');
assert.equal(afterStopQueue[1].status, 'pending');

// 8. recoverInterruptedSession resets orphaned 'processing' items even when OTHER live tabs exist
await queueMgr.replaceQueueWithInputs('LIVE1\nORPHAN2');
const recQueue = await storage.getQueue();
await queueMgr.updateQueueItem(recQueue[0].id, { status: 'processing' });
await queueMgr.updateQueueItem(recQueue[1].id, { status: 'processing' });
const liveTab = await chrome.tabs.create({});
await storage.saveProcessingState({
  ...storage.createDefaultState(),
  status: 'paused',
  activeTabs: {
    [liveTab.id]: { itemId: recQueue[0].id, input: 'LIVE1', statusText: 'Extracting...' },
    99999: { itemId: 'nonexistent', input: 'DEAD', statusText: 'Dead' }
  }
});
await recovery.recoverInterruptedSession();
const afterRecQueue = await storage.getQueue();
const afterRecState = await storage.getProcessingState();
assert.equal(afterRecQueue[0].status, 'processing'); // live tab preserved
assert.equal(afterRecQueue[1].status, 'pending'); // orphaned processing item recovered!
assert.equal(Object.keys(afterRecState.activeTabs).length, 1); // dead tab pruned

// 9. triggerTabExtraction ignores about:blank, sends message on Seller Central, and re-triggers after redirect
const sentMessages = [];
globalThis.chrome.tabs.sendMessage = async (tabId, payload) => {
  sentMessages.push({ tabId, payload });
  return { started: true };
};
await queueMgr.replaceQueueWithInputs('TRIG1');
await storage.saveProcessingState({ ...storage.createDefaultState(), status: 'running' });
await tabMgr.scheduleNextTabs();
const trigState = await storage.getProcessingState();
const trigTabId = Number(Object.keys(trigState.activeTabs)[0]);

// about:blank must be ignored
await tabMgr.triggerTabExtraction(trigTabId, { url: 'about:blank', status: 'complete' });
assert.equal(sentMessages.length, 0);

// First real Seller Central URL triggers extraction
await tabMgr.triggerTabExtraction(trigTabId, {
  url: 'https://sellercentral.amazon.com/product-search/keywords/search?q=TRIG1',
  status: 'complete'
});
assert.equal(sentMessages.length, 1);

// Redirect to new Seller Central URL re-triggers extraction
await tabMgr.triggerTabExtraction(trigTabId, {
  url: 'https://sellercentral.amazon.com/product-search/search?q=TRIG1',
  status: 'complete'
});
assert.equal(sentMessages.length, 2);

console.log('storage-and-tab-tests.js: ALL PASSED');
