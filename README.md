# Amazon Offer Counter

[![Manifest V3](https://img.shields.io/badge/Manifest-V3-orange?style=flat-square)](https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3)
[![Browser Support](https://img.shields.io/badge/Browser-Chrome%20%7C%20Edge-blue?style=flat-square)](https://developer.chrome.com/docs/extensions/)
[![Dependencies](https://img.shields.io/badge/Dependencies-Zero-brightgreen?style=flat-square)](#privacy--security)
[![Storage](https://img.shields.io/badge/Architecture-100%25%20Local%20%26%20Serverless-informational?style=flat-square)](#privacy--security)

A **100% local, serverless, zero-dependency Manifest V3 browser extension** for Google Chrome and Microsoft Edge built for Amazon & eBay product sourcing workflows. It combines two tools in one unified dashboard:

1. **Amazon Seller Central Bulk Offer & Lowest Price Counter** — Bulk-checks **Lowest Price**, **Used & New Offers** counts, and Amazon product links across concurrent Seller Central tabs while preserving your exact input order.
2. **Offline eBay Product Data Extractor** — Parses copied eBay search/product page text completely offline to extract **UPC**, **Title**, **Price**, and **Shipping Cost** serially, ready for one-click paste into Excel or Google Sheets.

---

## Table of Contents

- [Features](#features)
- [Installation (Load Unpacked)](#installation-load-unpacked)
- [Quick Start](#quick-start)
  - [1. Amazon Offer Counter](#1-amazon-offer-counter)
  - [2. Offline eBay Product Data Extractor](#2-offline-ebay-product-data-extractor)
- [Configuration & Settings](#configuration--settings)
- [Export Formats](#export-formats)
- [Architecture & Project Structure](#architecture--project-structure)
- [Running Tests](#running-tests)
- [Privacy & Security](#privacy--security)
- [Troubleshooting](#troubleshooting)
- [Updating the Extension](#updating-the-extension)

---

## Features

### Amazon Seller Central Bulk Checker
- **Bulk Input Manager**: Paste hundreds or thousands of ASINs, UPCs, EANs, ISBNs, or keywords (one per line) or import `.txt` / `.csv` files with live valid-input and duplicate counters.
- **Controlled Tab Concurrency**: Run **1–10 concurrent tabs** (default `3`) with automatic tab cleanup, out-of-order completion handling, and strict original serial order (`SL`) preservation.
- **Resilient DOM & Shadow DOM Extraction**: Uses a throttled `MutationObserver`, bounded polling, fallback script injection, and Shadow DOM host traversal to reliably capture `Lowest Price`, `Used & New Offers`, and the product `Open Link`.
- **Automatic Login & CAPTCHA Protection**: Detects Seller Central sign-in, MFA, and CAPTCHA gates, immediately pauses the queue, leaves the tab open for manual resolution, and re-queues the interrupted item so **Resume** retries it seamlessly.
- **MV3 Crash & Restart Recovery**: Serialized per-key `chrome.storage.local` locking prevents concurrent race conditions, and startup recovery automatically resets orphaned in-progress items back to `pending`.
- **Searchable, Paginated Results**: Filter by status (`All`, `Success`, `Failed`, `Pending`), search across inputs/offers/errors, sort by original order, input, or offer count, and copy or export UTF-8 BOM CSV files.
- **Quick Popup & Live Activity Log**: Control Start/Resume, Pause, and Stop from the toolbar popup or full dashboard, monitor active tabs in real time, and review timestamped logs (last 1,000 events).

### Offline eBay Product Data Extractor
- **Serial Extraction**: Extracts **UPC**, **Title**, **Price**, and **Shipping Cost** in original serial order (`SL`) with zero network requests.
- **Real-World eBay Copy-Paste Support**: Automatically strips `New Listing` prefixes, `Opens in a new window or tab` suffixes, markdown images/links, ratings, seller badges, and coupon/comparison price lines while preserving clean titles (even titles containing words like `Shipping` or `Delivery`).
- **Flexible Block & Format Parsing**: Handles standard condition blocks (`Brand New`, `Brand New · Brand`, `New with box`, `Pre-Owned`, `Refurbished`, etc.), condition-less blocks, multi-line `UPC:` values, combined `Price + Shipping` lines, and shipping variants (`Free`, `Free international shipping`, `+$9.95 delivery`, `Shipping: $9.95`, etc.).
- **Spreadsheet-Ready Copy & Export**: One-click **Copy All** / **Copy Selected** (tab-separated `UPC`, `Title`, `Price`, `Shipping Cost`), **Copy UPCs Only**, **Export TXT**, and **Export CSV**.
- **Deduplication & Append Mode**: Optionally remove duplicate UPCs and append multiple batches into a single running results table.

### Theme & Usability
- **Dark & Light Themes**: Persistent theme preference synced across both the Full Dashboard and Toolbar Popup.

---

## Installation (Load Unpacked)

1. Clone this repository or download and extract the ZIP archive:
   ```bash
   git clone https://github.com/nizamuddin3080/amazon-offer-counter.git
   ```
2. Open Chrome or Edge and navigate to:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked** and select the `amazon-offer-counter` folder.
5. *(Optional)* Pin **Amazon Offer Counter** to your browser toolbar for quick access.

---

## Quick Start

### 1. Amazon Offer Counter

1. Sign in to your **Amazon Seller Central** account (`https://sellercentral.amazon.com`) in the same browser profile.
2. Click the **Amazon Offer Counter** toolbar icon and select **Open Full Dashboard**.
3. Open **Input Manager**, paste your list of ASINs/UPCs/EANs/ISBNs/keywords (or click **Import TXT**), optionally toggle **Remove duplicates**, and click **Add to Queue**.
4. Review concurrency, timeout, and retry options under **Settings** if needed.
5. Open **Live Processing** and click **START** (or start directly from the toolbar popup).
6. View, search, filter, sort, copy, or export your completed results under **Results**.

### 2. Offline eBay Product Data Extractor

1. Open the dashboard and click **EBAY PRODUCT DATA EXTRACTOR** in the sidebar.
2. Copy product listings from eBay and paste them into the input box (or use **Paste from Clipboard** / **Import TXT**).
3. Configure **Remove Duplicate UPCs** (uncheck if you want repeated UPCs kept serially) and **Add to Existing Results** as needed.
4. Click **Extract Product Data**.
5. Review results in serial order (`SL` | `UPC` | `Title` | `Price` | `Shipping Cost` | `Status`), then click **Copy All** to paste directly into Excel / Google Sheets, or export to **CSV** / **TXT**.

---

## Configuration & Settings

| Setting | Range / Options | Default | Description |
| :--- | :--- | :---: | :--- |
| **Concurrent Tabs** | `1` – `10` | `3` | Maximum Seller Central search tabs open simultaneously |
| **Page Load Timeout (seconds)** | `10` – `120` | `30` | Maximum wait time per tab before timing out |
| **Maximum Retry Attempts** | `0` – `10` | `2` | Automatic retries for transient errors (timeouts, page errors) |
| **Automatically close processed tabs** | On / Off | `On` | Closes managed tabs automatically once extraction completes |
| **Automatically start next batch** | On / Off | `On` | Launches the next pending item as soon as a slot frees up |
| **Save progress automatically** | On / Off | `On` | Persists queue progress continuously in local storage |
| **Resume interrupted queue** | On / Off | `On` | Resumes running queues after service worker or browser restart |
| **Preserve completed results** | On / Off | `On` | Retains completed results across pause/stop/retry cycles |
| **Retry failed inputs** | On / Off | `On` | Automatically re-queues retryable failures up to max retries |

---

## Export Formats

All CSV files are RFC 4180 escaped and prefixed with a **UTF-8 BOM (`\uFEFF`)** so currency symbols (`$`, `£`, `€`) and Unicode text open cleanly in Microsoft Excel and Google Sheets.

### Amazon Offer Results CSV (`amazon-offer-results.csv`)
```text
SL, Original Input, Status, Lowest Price, Used & New Offers, Open Link, Error / Details
```

### eBay Product Data CSV (`ebay-product-data.csv`)
```text
SL, UPC, Title, Price, Shipping Cost, Status
```

### eBay Product Data Clipboard Copy (`Copy All` / `Copy Selected`)
Tab-separated rows in exact serial order for direct spreadsheet paste:
```text
UPC	Title	Price	Shipping Cost
```

### UPC-Only Export (`extracted-upcs.txt`)
One valid UPC per line (`\r\n`) in original serial order.

---

## Architecture & Project Structure

```text
amazon-offer-counter/
├── manifest.json                   # Manifest V3 config (permissions, host scope, worker, content scripts)
├── README.md
├── assets/
│   └── icons/                      # Extension icons (16px, 48px, 128px)
├── background/
│   ├── service-worker.js           # MV3 event router (messages, tab events, alarms, fallback injection)
│   ├── tab-manager.js              # Concurrency engine, timeout alarms, retries, BLOCKED handling
│   ├── queue-manager.js            # Atomic queue mutations, duplicate tracking, queue statistics
│   └── recovery.js                 # Orphaned tab & processing-state recovery on startup/restart
├── content/
│   ├── page-detector.js            # Pure DOM & Shadow DOM detector (offers, lowest price, login/CAPTCHA)
│   └── amazon-extractor.js         # Throttled MutationObserver + bounded polling runner
├── dashboard/
│   ├── dashboard.html              # Full dashboard UI (6 Amazon tabs + eBay Product Data Extractor)
│   ├── dashboard.css               # Dark/light themed responsive dashboard styles
│   ├── dashboard.js                # Dashboard controller (debounced rendering, pagination, CSV/TSV)
│   └── upc-extractor-ui.js         # eBay Product Data Extractor UI controller
├── popup/
│   ├── popup.html                  # Compact toolbar popup UI
│   ├── popup.css                   # Dark/light themed popup styles
│   └── popup.js                    # Live popup status & Start/Resume/Pause/Stop controls
├── scripts/
│   ├── storage.js                  # chrome.storage.local wrapper with per-key async mutex locks
│   ├── upc-extractor.js            # Offline eBay product parser + CSV/TSV/TXT generators
│   ├── csv-export.js               # RFC 4180 CSV escaping, UTF-8 BOM & safe Blob downloads
│   └── utils.js                    # URL builder, line parser, HTML escaping, debounce, ID generator
└── tests/
    ├── extractor-tests.js          # Seller Central DOM, Shadow DOM, login & CAPTCHA detection tests
    ├── queue-tests.js              # Input parsing, queue stats, URL validation & CSV export tests
    ├── storage-and-tab-tests.js    # Async lock concurrency, stop/block races & recovery tests
    └── upc-extractor-tests.js      # eBay serial parser, edge cases, CSV/TSV & UPC export tests
```

---

## Running Tests

The test suite uses Node.js's built-in `node:assert` module with **zero external packages** (Node.js 18+ recommended):

```bash
node tests/upc-extractor-tests.js
node tests/extractor-tests.js
node tests/queue-tests.js
node tests/storage-and-tab-tests.js
```

---

## Privacy & Security

- **100% Local & Serverless**: No external APIs, no telemetry, no analytics, and no remote code execution.
- **Minimal Permissions**:
  - `host_permissions`: Restricted strictly to `https://sellercentral.amazon.com/*`.
  - `storage`: Stores queue state, results, settings, logs, and theme locally in `chrome.storage.local`.
  - `tabs` & `alarms`: Opens/closes extension-managed Seller Central tabs and enforces timeout fallbacks.
  - `scripting`: Fallback injection of the local content scripts if a Seller Central tab finishes loading before script attachment.
- **XSS-Safe Rendering**: All extracted values and URLs are escaped before DOM rendering and restricted to `http:` / `https:` links.

---

## Troubleshooting

| Issue | Solution |
| :--- | :--- |
| **Amazon Login Required** | Sign in to `https://sellercentral.amazon.com` in the open tab (same browser profile), then click **Resume**. |
| **CAPTCHA Detected** | Complete the security challenge manually in the open tab, then click **Resume**. The blocked item is automatically re-queued. |
| **Page Load Timeout** | Increase **Page Load Timeout (seconds)** in **Settings** or lower **Concurrent Tabs** (e.g., to `2`–`3`). |
| **Duplicate eBay UPCs Skipped** | Uncheck **Remove Duplicate UPCs** in **EBAY PRODUCT DATA EXTRACTOR** before clicking **Extract Product Data**. |
| **Changes Not Appearing After Update** | Reload the extension from `chrome://extensions` or `edge://extensions` and refresh open dashboard tabs. |

---

## Updating the Extension

1. Pull the latest changes (or replace the folder contents):
   ```bash
   git pull origin main
   ```
2. Open `chrome://extensions` or `edge://extensions`.
3. Click the **Reload** icon on the **Amazon Offer Counter** extension card.
