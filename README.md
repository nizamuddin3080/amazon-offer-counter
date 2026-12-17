# Amazon Offer Counter

A 100% local, serverless, Manifest V3 Chrome & Microsoft Edge browser extension for bulk-checking **Used & New Offers** counts and extracting associated Amazon product links from Amazon Seller Central.

## Features

- **Bulk Input Manager**: Paste hundreds or thousands of ASINs, UPCs, EANs, ISBNs, or keywords, or import `.txt` / `.csv` files.
- **Batch Tab Management**: Configurable concurrency (1–10 tabs, default 3), automatic tab cleanup, out-of-order completion handling, and original order preservation.
- **Reliable Extraction**: Uses a controlled `MutationObserver` + bounded polling to wait for dynamically rendered Seller Central product information.
- **Security & Login Detection**: Automatically pauses processing if Amazon Login or CAPTCHA is detected.
- **Results & Export**: Searchable, sortable, paginated results table with UTF-8 BOM CSV export (Excel-compatible) and clipboard copy.
- **Dark & Light Themes**: Persistent theme toggle in the dashboard.
- **Offline/Local Storage**: All queue state, settings, results, and logs are stored locally in `chrome.storage.local`.
- **Offline eBay Product Data Extractor**: Paste copied text from eBay product pages to extract **UPC**, **Title**, **Price**, and **Shipping Cost** serially, remove duplicate UPCs if desired, copy tab-separated rows, and export to TXT or CSV.

## Installation (Load Unpacked)

1. Download or extract the `amazon-offer-counter` folder.
2. Open `chrome://extensions` (Chrome) or `edge://extensions` (Edge).
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked**.
5. Select the `amazon-offer-counter` folder.

## Usage

1. Log into your **Amazon Seller Central** account (`https://sellercentral.amazon.com`) in the browser.
2. Click the **Amazon Offer Counter** extension icon and click **Open Full Dashboard**.
3. Go to **Input Manager**, paste your list or import a `.txt` file, and click **Add to Queue**.
4. Adjust concurrency or timeout in **Settings** if needed.
5. Go to **Live Processing** and click **START**.
6. View, filter, copy, or export results in **Results**.

### Using the eBay Product Data Extractor

1. Open the dashboard and click **EBAY PRODUCT DATA EXTRACTOR** in the sidebar.
2. Paste copied eBay product page text (or click **Paste from Clipboard** / **Import TXT**).
3. Configure **Remove Duplicate UPCs** or **Add to Existing Results** as needed.
4. Click **Extract Product Data** to view each item serially (`SL`, `UPC`, `Title`, `Price`, `Shipping Cost`, `Status`), then copy (`UPC`, `Title`, `Price`, `Shipping Cost`) or export to **TXT** or **CSV**.

## Updating the Extension

1. Replace the files in your `amazon-offer-counter` folder with the updated version.
2. Open `chrome://extensions` or `edge://extensions`.
3. Click the **Reload** icon on the **Amazon Offer Counter** card.

## Troubleshooting

- **Amazon Login Required**: Ensure you are signed into `sellercentral.amazon.com` in the same browser profile, then click **Resume**.
- **CAPTCHA Detected**: Complete the security challenge manually in the open tab, then click **Resume**.
- **Page Load Timeout**: Increase `Page Load Timeout (seconds)` in **Settings** or lower `Concurrent Tabs`.
