/**
 * CSV export utilities with RFC 4180 escaping and UTF-8 BOM for Excel compatibility.
 */

/**
 * Escape a single CSV cell value.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Convert queue items into a UTF-8 BOM CSV string.
 * @param {Array<object>} items
 * @returns {string}
 */
export function generateCsvContent(items) {
  const headers = [
    'SL',
    'Original Input',
    'Status',
    'Lowest Price',
    'Used & New Offers',
    'Open Link',
    'Error / Details'
  ];

  const rows = [headers.map(escapeCsvCell).join(',')];

  items.forEach((item, idx) => {
    const sl = item.sl ?? idx + 1;
    const row = [
      sl,
      item.input ?? '',
      (item.status ?? 'pending').toUpperCase(),
      item.lowestPrice || 'Not Available',
      item.offersText ?? '',
      item.productUrl ?? '',
      item.error ?? ''
    ];
    rows.push(row.map(escapeCsvCell).join(','));
  });

  // Prepend UTF-8 BOM
  return '\uFEFF' + rows.join('\r\n');
}

/**
 * Trigger a browser download of arbitrary text content with safe Blob URL cleanup.
 * @param {string} content
 * @param {string} filename
 * @param {string} [mimeType='text/plain;charset=utf-8;']
 */
export function downloadTextFile(content, filename, mimeType = 'text/plain;charset=utf-8;') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Trigger a browser download of the generated CSV.
 * @param {string} csvContent
 * @param {string} filename
 */
export function downloadCsv(csvContent, filename = 'amazon-offer-results.csv') {
  downloadTextFile(csvContent, filename, 'text/csv;charset=utf-8;');
}
