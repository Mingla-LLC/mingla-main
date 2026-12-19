// MINGLA-INVARIANT: I-4969-CHAT-FILE-CHECKED | issue #4969 | a PDF's first-page preview is made on the sender's device by the vendored pdf.js (eval off, XFA off, nothing fetched) and any failure sends the file without a preview, never a fake one
/**
 * Issue #4969 (D10) — the PDF first-page preview pieces that run without a
 * device: the page the WebView / iframe loads, the reply parser, the runner
 * registry's refusals, and the vendored pdf.js itself (it loads and reads a
 * real PDF's page count and page-1 size in Deno; the canvas draw needs a
 * WebView and is a device check).
 *
 *   deno test --allow-read --no-check packages/offering-rendering/__tests__/issue_4969_pdf_preview.test.ts
 *
 * FAILS-ON-REVERT: drop the `<\/` escaping (a "</script>" inside pdf.js would
 * end the page's script) or let a non-base64 PDF into the page -> red.
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  buildPdfPreviewHtml,
  hasPdfPreviewRunner,
  parsePdfPreviewReply,
  PDF_PREVIEW_MAX_BYTES,
  renderPdfFirstPage,
  setPdfPreviewRunner,
} from "../chatFiles/pdfPreview.ts";
import { PDFJS_LIB_SOURCE, PDFJS_VERSION, PDFJS_WORKER_SOURCE } from "../chatFiles/pdfjs/pdfjsInline.generated.ts";

// A one-page 200x100 PDF, hand-built.
function tinyPdf(): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << >> >>",
    "<< /Length 21 >>\nstream\n0 0 1 rg 10 10 50 50 re f\nendstream",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

Deno.test("the page escapes pdf.js so nothing ends its script early, and embeds only base64", () => {
  const html = buildPdfPreviewHtml('x = "</script><script>alert(1)</script>";', "w", "QUJD");
  assertEquals(html.match(/<\/script>/g)?.length, 1, "only the page's own closing tag");
  assert(html.includes('var RUN = "QUJD";'));
  const hostile = buildPdfPreviewHtml("l", "w", '";alert(1);"');
  assert(hostile.includes('var RUN = "";'), "anything but base64 is dropped");
  assert(html.includes("isEvalSupported: false") && html.includes("enableXfa: false"));
  assert(!/fetch\(|XMLHttpRequest|src=\"http/.test(buildPdfPreviewHtml("l", "w")), "the page fetches nothing");
});

Deno.test("the reply parser takes a real JPEG answer and nothing else", () => {
  const good = JSON.stringify({ ok: true, jpeg: "data:image/jpeg;base64,/9j/AA==", width: 480, height: 240, pages: 3 });
  assertEquals(parsePdfPreviewReply(good), { jpegBase64: "/9j/AA==", width: 480, height: 240, pages: 3 });
  assertEquals(parsePdfPreviewReply(JSON.stringify({ ok: false, error: "x" })), null);
  assertEquals(parsePdfPreviewReply(JSON.stringify({ ok: true, jpeg: "data:image/svg+xml;base64,AA==", width: 1, height: 1 })), null);
  assertEquals(parsePdfPreviewReply(JSON.stringify({ ok: true, jpeg: "data:image/jpeg;base64,AA==", width: 0, height: 1 })), null);
  assertEquals(parsePdfPreviewReply("not json"), null);
});

Deno.test("no host, a throwing host or an oversized PDF means no preview (the send goes on)", async () => {
  setPdfPreviewRunner(null);
  assertEquals(hasPdfPreviewRunner(), false);
  assertEquals(await renderPdfFirstPage("QUJD"), null);
  let calls = 0;
  setPdfPreviewRunner(() => {
    calls += 1;
    return Promise.reject(new Error("webview gone"));
  });
  assertEquals(await renderPdfFirstPage("QUJD"), null);
  assertEquals(await renderPdfFirstPage("A".repeat(Math.ceil(PDF_PREVIEW_MAX_BYTES / 3) * 4 + 4)), null);
  assertEquals(calls, 1, "the oversized one never reaches the renderer");
  setPdfPreviewRunner(null);
});

Deno.test("the vendored pdf.js loads from a blob and reads a real PDF's first page", async () => {
  assert(/^\d+\.\d+\.\d+$/.test(PDFJS_VERSION));
  const lib = await import(URL.createObjectURL(new Blob([PDFJS_LIB_SOURCE], { type: "text/javascript" })));
  lib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([PDFJS_WORKER_SOURCE], { type: "text/javascript" }));
  const task = lib.getDocument({ data: tinyPdf(), isEvalSupported: false, enableXfa: false });
  const doc = await task.promise;
  try {
    assertEquals(doc.numPages, 1);
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    assertEquals([Math.round(viewport.width), Math.round(viewport.height)], [200, 100]);
  } finally {
    await task.destroy();
  }
});
