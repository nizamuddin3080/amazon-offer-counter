/**
 * Content Script Extraction Engine for Amazon Seller Central.
 * Uses a throttled MutationObserver + bounded polling to wait for dynamic product info.
 */
(function () {
  'use strict';

  if (window.__aocExtractorLoaded) return;
  window.__aocExtractorLoaded = true;

  let cancelActiveRun = null;

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== 'AOC_EXTRACT_OFFERS') return;

    // Prevent leaked observers/timers if a duplicate trigger arrives in the same tab
    if (typeof cancelActiveRun === 'function') {
      cancelActiveRun();
      cancelActiveRun = null;
    }

    const timeoutMs = Math.max(5000, Number(message.timeoutMs) || 25000);
    runExtraction(timeoutMs).then((result) => {
      if (!result) return; // Cancelled by a newer run
      try {
        const res = chrome.runtime.sendMessage({
          type: 'AOC_EXTRACTION_RESULT',
          itemId: message.itemId,
          input: message.input,
          result
        });
        if (res && typeof res.catch === 'function') {
          res.catch(() => {});
        }
      } catch {
        // Ignore send errors if extension context was invalidated
      }
    });

    sendResponse({ started: true });
    return false;
  });

  function runExtraction(timeoutMs) {
    return new Promise((resolve) => {
      const detector = window.AOCPageDetector;
      if (!detector) {
        resolve({ status: 'FAILED', error: 'Extractor module missing', permanent: true });
        return;
      }

      let settled = false;
      let observer = null;
      let pollTimer = null;
      let timeoutTimer = null;
      let mutationThrottleTimer = null;

      function cleanup() {
        if (observer) {
          observer.disconnect();
          observer = null;
        }
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
        if (mutationThrottleTimer) {
          clearTimeout(mutationThrottleTimer);
          mutationThrottleTimer = null;
        }
      }

      function finish(result) {
        if (settled) return;
        settled = true;
        cleanup();
        if (cancelActiveRun === cancel) {
          cancelActiveRun = null;
        }
        resolve(result);
      }

      function cancel() {
        finish(null);
      }
      cancelActiveRun = cancel;

      function checkNow() {
        if (settled) return;
        const res = detector.extractOffersFromDocument(document, window.location.href);
        if (res.status !== 'PENDING') {
          finish(res);
        }
      }

      function scheduleThrottledCheck() {
        if (settled || mutationThrottleTimer) return;
        mutationThrottleTimer = setTimeout(() => {
          mutationThrottleTimer = null;
          checkNow();
        }, 150);
      }

      // Immediate check
      checkNow();
      if (settled) return;

      // Observe dynamic DOM updates with throttling so heavy SPA bursts don't thrash CPU
      observer = new MutationObserver(scheduleThrottledCheck);

      const target = document.body || document.documentElement;
      if (target) {
        observer.observe(target, {
          childList: true,
          subtree: true,
          characterData: true
        });
      }

      // Bounded fallback polling every 500ms
      pollTimer = setInterval(checkNow, 500);

      // Hard timeout
      timeoutTimer = setTimeout(() => {
        finish({
          status: 'FAILED',
          error: 'Page Load Timeout',
          permanent: false
        });
      }, timeoutMs);
    });
  }
})();
