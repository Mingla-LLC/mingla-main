// Enforces I-4969-CHAT-FILE-CHECKED (declared in supabase/migrations/__tests__/issue_4969_gif_and_chat_files.implementor.pg17.test.sql): a PDF's first-page preview is made on the sender's device by the vendored pdf.js (eval off, XFA off, nothing fetched) and any failure sends the file without a preview, never a fake one
/**
 * Issue #4969 (D10) — the PDF first-page preview pieces that run without a
 * device: the page the WebView / iframe loads, the reply parser, the runner
 * registry's refusals, the pinned-hash check (pure SHA-256, as Hermes has no
 * crypto.subtle), and the hosted pdf.js itself (Host web's static file loads
 * and reads a real PDF's page count and page-1 size in Deno; the canvas draw
 * needs a WebView and is a device check).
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
import { isPinnedPdfjs, PDFJS_LIB, PDFJS_VERSION, PDFJS_WORKER, pdfjsUrl, sha256Hex } from "../chatFiles/pdfjsAsset.ts";

const hosted = (name: string) =>
  Deno.readFile(new URL(`../../../mingla-business/public/static/pdfjs/${PDFJS_VERSION}/${name}`, import.meta.url));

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

Deno.test("the pure SHA-256 matches WebCrypto, and only the pinned bytes pass", async () => {
  for (const sample of [new Uint8Array(0), new TextEncoder().encode("abc"), new Uint8Array(1000).fill(7)]) {
    const expected = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", sample)), (b) => b.toString(16).padStart(2, "0")).join("");
    assertEquals(sha256Hex(sample), expected);
  }
  const lib = await hosted(PDFJS_LIB.name);
  assert(isPinnedPdfjs(PDFJS_LIB, lib), "Host web's file is the pinned build");
  const tampered = lib.slice();
  tampered[100] ^= 1;
  assert(!isPinnedPdfjs(PDFJS_LIB, tampered), "one flipped byte is refused");
  // A missing file on Host web answers with the app's HTML page: refused.
  assert(!isPinnedPdfjs(PDFJS_LIB, new TextEncoder().encode("<!DOCTYPE html><html></html>")));
  assertEquals(pdfjsUrl(PDFJS_WORKER), `https://host.usemingla.com/static/pdfjs/${PDFJS_VERSION}/pdf.worker.min.mjs`);
});

Deno.test("the hosted pdf.js loads from a blob and reads a real PDF's first page", async () => {
  const libSource = new TextDecoder().decode(await hosted(PDFJS_LIB.name));
  const workerSource = new TextDecoder().decode(await hosted(PDFJS_WORKER.name));
  const lib = await import(URL.createObjectURL(new Blob([libSource], { type: "text/javascript" })));
  lib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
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

Deno.test("no app bundle carries pdf.js: nothing imports a vendored copy or pdfjs-dist", async () => {
  const pkg = JSON.parse(await Deno.readTextFile(new URL("../../../app-mobile/package.json", import.meta.url)));
  assert(!("pdfjs-dist" in { ...pkg.dependencies, ...pkg.devDependencies }), "app-mobile does not depend on pdfjs-dist");
  const host = await Deno.readTextFile(new URL("../chatFiles/PdfPreviewHost.tsx", import.meta.url));
  assert(host.includes("loadPinnedPdfjs()") && !/pdfjsInline|pdfjs-dist/.test(host));
});
