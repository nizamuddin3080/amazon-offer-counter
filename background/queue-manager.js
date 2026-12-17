/**
 * Queue Manager: pure and storage-backed queue operations.
 * Preserves original input order and unique item IDs.
 */

import { createItemId, parseInputLines, parseOfferCount } from '../scripts/utils.js';
import { mutateQueue } from '../scripts/storage.js';

/**
 * Create queue item objects from raw text.
 * @param {string} rawText
 * @param {{ removeDuplicates?: boolean, startSl?: number }} [options]
 */
export function buildQueueItems(rawText, { removeDuplicates = false, startSl = 1 } = {}) {
  const { inputs, duplicateCount } = parseInputLines(rawText, { removeDuplicates });
  const items = inputs.map((input, idx) => ({
    id: createItemId(startSl + idx),
    sl: startSl + idx,
    input,
    status: 'pending', // 'pending' | 'processing' | 'success' | 'failed'
    lowestPrice: '',
    offersText: '',
    offerCount: null,
    productUrl: '',
    error: '',
    retries: 0,
    updatedAt: null
  }));
  return { items, duplicateCount };
}

/**
 * Append new inputs to the existing queue atomically, reporting accurate duplicate counts.
 */
export async function appendInputsToQueue(rawText, removeDuplicates = false) {
  return mutateQueue((queue) => {
    const startSl = queue.length + 1;
    const parsed = parseInputLines(rawText, { removeDuplicates });
    let inputsToAdd = parsed.inputs;
    let duplicateCount = parsed.duplicateCount;

    if (queue.length > 0) {
      const existingSet = new Set(queue.map((q) => q.input));
      let existingDupes = 0;
      const filtered = [];
      for (const inp of inputsToAdd) {
        if (existingSet.has(inp)) {
          existingDupes++;
          if (removeDuplicates) continue;
        }
        filtered.push(inp);
      }
      duplicateCount += existingDupes;
      if (removeDuplicates) {
        inputsToAdd = filtered;
      }
    }

    const items = inputsToAdd.map((input, idx) => ({
      id: createItemId(startSl + idx),
      sl: startSl + idx,
      input,
      status: 'pending',
      lowestPrice: '',
      offersText: '',
      offerCount: null,
      productUrl: '',
      error: '',
      retries: 0,
      updatedAt: null
    }));

    const updated = [...queue, ...items];
    return {
      queue: updated,
      result: { added: items.length, duplicateCount, total: updated.length }
    };
  });
}

/**
 * Replace the entire queue with new inputs atomically.
 */
export async function replaceQueueWithInputs(rawText, removeDuplicates = false) {
  return mutateQueue(() => {
    const { items, duplicateCount } = buildQueueItems(rawText, { removeDuplicates, startSl: 1 });
    return {
      queue: items,
      result: { added: items.length, duplicateCount, total: items.length }
    };
  });
}

/**
 * Get the next pending item from the queue.
 */
export function getNextPendingItem(queue) {
  return queue.find((item) => item.status === 'pending') || null;
}

/**
 * Atomically claim the next pending item and mark it as 'processing'.
 */
export async function claimNextPendingItem() {
  return mutateQueue((queue) => {
    const idx = queue.findIndex((item) => item.status === 'pending');
    if (idx === -1) {
      return { save: false, result: null };
    }
    const claimed = {
      ...queue[idx],
      status: 'processing',
      error: '',
      updatedAt: Date.now()
    };
    const updated = [...queue];
    updated[idx] = claimed;
    return { queue: updated, result: claimed };
  });
}

/**
 * Update a specific item in the queue by ID atomically.
 */
export async function updateQueueItem(itemId, patch) {
  return mutateQueue((queue) => {
    const idx = queue.findIndex((item) => item.id === itemId);
    if (idx === -1) return { save: false, result: null };

    const resolvedPatch = typeof patch === 'function' ? patch(queue[idx]) : patch;
    if (!resolvedPatch) return { save: false, result: queue[idx] };

    const updatedItem = {
      ...queue[idx],
      ...resolvedPatch,
      updatedAt: Date.now()
    };

    if (resolvedPatch.offersText !== undefined && resolvedPatch.offerCount === undefined) {
      updatedItem.offerCount = parseOfferCount(resolvedPatch.offersText);
    }

    const updated = [...queue];
    updated[idx] = updatedItem;
    return { queue: updated, result: updatedItem };
  });
}

/**
 * Reset failed items back to pending for retry (including resetting retry counters).
 */
export async function resetFailedItems() {
  return mutateQueue((queue) => {
    let count = 0;
    const updated = queue.map((item) => {
      if (item.status === 'failed') {
        count++;
        return {
          ...item,
          status: 'pending',
          retries: 0,
          error: '',
          updatedAt: Date.now()
        };
      }
      return item;
    });
    return { queue: updated, save: count > 0, result: count };
  });
}

/**
 * Compute summary statistics from a queue array.
 */
export function computeQueueStats(queue) {
  let pending = 0;
  let processing = 0;
  let success = 0;
  let failed = 0;
  let totalOffers = 0;

  for (const item of queue) {
    if (item.status === 'pending') pending++;
    else if (item.status === 'processing') processing++;
    else if (item.status === 'success') {
      success++;
      if (typeof item.offerCount === 'number' && !Number.isNaN(item.offerCount)) {
        totalOffers += item.offerCount;
      }
    } else if (item.status === 'failed') failed++;
  }

  const total = queue.length;
  const completed = success + failed;
  const percentage = total > 0 ? Math.round((completed / total) * 100) : 0;

  return {
    total,
    pending,
    processing,
    success,
    failed,
    completed,
    percentage,
    totalOffers
  };
}
