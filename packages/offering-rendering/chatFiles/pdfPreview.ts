/**
 * #4969 (D10) — a PDF's first page as a JPEG preview, made on the sender's
 * device at send time with pdf.js inside a hidden WebView (native) or a srcdoc
 * iframe (web). The preview is stored as the message's thumb_path (the photo
 * thumbnail sibling path). Any failure, a file over 8 MB, or no mounted
 * preview host gives null: the card then shows its type icon, never a fake.
 *
 * pdf.js is not in any bundle: the pinned build is fetched on first use from
 * Host web's static files and checked against its SHA-256 (pdfjsAsset.ts,
 * pdfjsLoader.ts). It never runs in Hermes. Pure JS: no native module, ships
 * over the air.
 */

export const PDF_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;
/** The longest edge of the preview (the card shows it 118 high, 262 wide). */
export const PDF_PREVIEW_EDGE = 480;
/** Spec 10b risk: time-box the render; low-end Android sends without a preview. */
export const PDF_PREVIEW_RENDER_MS = 4000;
/** Fetching (first use) and loading the 1.9 MB library has its own budget. */
export const PDF_PREVIEW_LOAD_MS = 8000;

export interface PdfPreviewResult {
  /** JPEG bytes, base64 (no data: prefix). */
  jpegBase64: string;
  width: number;
  height: number;
  pages: number;
}

export type PdfPreviewRunner = (pdfBase64: string) => Promise<PdfPreviewResult | null>;

let runner: PdfPreviewRunner | null = null;

/** The mounted PdfPreviewHost registers itself here (null on unmount). */
export function setPdfPreviewRunner(next: PdfPreviewRunner | null): void {
  runner = next;
}

export function hasPdfPreviewRunner(): boolean {
  return runner !== null;
}

/** The first page of a PDF (base64), or null when no preview can be made. */
export async function renderPdfFirstPage(pdfBase64: string): Promise<PdfPreviewResult | null> {
  const current = runner;
  if (current === null || pdfBase64.length === 0 || pdfBase64.length > Math.ceil(PDF_PREVIEW_MAX_BYTES / 3) * 4) {
    return null;
  }
  try {
    return await current(pdfBase64);
  } catch (error) {
    console.warn("[pdfPreview] preview failed; sending without one", error);
    return null;
  }
}

/** Reads the page's reply ({ ok, jpeg, width, height, pages } or { ok: false, error }). */
export function parsePdfPreviewReply(raw: unknown): PdfPreviewResult | null {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;
  const reply = value as { ok?: unknown; jpeg?: unknown; width?: unknown; height?: unknown; pages?: unknown };
  if (reply.ok !== true || typeof reply.jpeg !== "string") return null;
  const prefix = "data:image/jpeg;base64,";
  if (!reply.jpeg.startsWith(prefix)) return null;
  const jpegBase64 = reply.jpeg.slice(prefix.length);
  const whole = (n: unknown): number | null => (typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 4096 ? n : null);
  const width = whole(reply.width);
  const height = whole(reply.height);
  const pages = typeof reply.pages === "number" && Number.isInteger(reply.pages) && reply.pages > 0 ? reply.pages : 1;
  if (jpegBase64.length === 0 || width === null || height === null) return null;
  return { jpegBase64, width, height, pages };
}

const jsString = (source: string): string => JSON.stringify(source).replace(/<\//g, "<\\/").replace(/<!--/g, "<\\!--");

/**
 * The preview page. It loads pdf.js from blob URLs (the worker too; pdf.js
 * falls back to its in-page worker when a module worker cannot start), then
 * renders `pdfBase64` (when given) or waits for `window.__minglaPdf(base64)`.
 * It answers ({ ready } first, then the result) through the React Native
 * WebView bridge, or (web iframe) the parent's `__minglaPdfReply`. No network:
 * the PDF comes in as data and nothing is fetched. pdf.js runs with eval off
 * and XFA off.
 */
export function buildPdfPreviewHtml(
  libSource: string,
  workerSource: string,
  pdfBase64: string | null = null,
  edge: number = PDF_PREVIEW_EDGE,
): string {
  const run = pdfBase64 !== null && /^[A-Za-z0-9+/=]*$/.test(pdfBase64) ? pdfBase64 : "";
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body>
<script>
(function () {
  var LIB = ${jsString(libSource)};
  var WORKER = ${jsString(workerSource)};
  var EDGE = ${Math.max(64, Math.min(2048, Math.round(edge)))};
  function reply(message) {
    var text = JSON.stringify(message);
    if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) window.ReactNativeWebView.postMessage(text);
    else if (window.parent && window.parent !== window && typeof window.parent.__minglaPdfReply === "function") window.parent.__minglaPdfReply(text);
  }
  var libReady = (async function () {
    var lib = await import(URL.createObjectURL(new Blob([LIB], { type: "text/javascript" })));
    lib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([WORKER], { type: "text/javascript" }));
    return lib;
  })();
  libReady.then(function () { reply({ ready: true }); }, function (error) { reply({ ok: false, error: "load: " + String(error) }); });
  window.__minglaPdf = async function (base64) {
    try {
      var lib = await libReady;
      var raw = atob(base64);
      var data = new Uint8Array(raw.length);
      for (var i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
      var task = lib.getDocument({ data: data, isEvalSupported: false, enableXfa: false, stopAtErrors: false });
      var doc = await task.promise;
      var page = await doc.getPage(1);
      var base = page.getViewport({ scale: 1 });
      var scale = Math.min(2, EDGE / Math.max(base.width, base.height));
      var viewport = page.getViewport({ scale: scale });
      var canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      var context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context, viewport: viewport, canvas: canvas }).promise;
      var pages = doc.numPages;
      await task.destroy();
      reply({ ok: true, jpeg: canvas.toDataURL("image/jpeg", 0.72), width: canvas.width, height: canvas.height, pages: pages });
    } catch (error) {
      reply({ ok: false, error: String(error) });
    }
  };
  var RUN = "${run}";
  if (RUN) libReady.then(function () { window.__minglaPdf(RUN); }, function () {});
})();
</script></body></html>`;
}
