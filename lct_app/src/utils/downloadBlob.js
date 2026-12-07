/**
 * Trigger a browser file download from a Blob without leaving dangling DOM nodes or Object URLs.
 *
 * @param {Blob} blob
 * @param {string} filename
 */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/**
 * Trigger a browser file download from a UTF-8 text string.
 *
 * @param {string} text
 * @param {string} filename
 * @param {string} [mimeType="text/plain;charset=utf-8"]
 */
export function downloadText(text, filename, mimeType = "text/plain;charset=utf-8") {
  downloadBlob(new Blob([text], { type: mimeType }), filename);
}

/**
 * Trigger a browser file download from a JSON-serializable object.
 *
 * @param {unknown} data
 * @param {string} filename
 */
export function downloadJSON(data, filename) {
  downloadBlob(new Blob([JSON.stringify(data)], { type: "application/json" }), filename);
}
