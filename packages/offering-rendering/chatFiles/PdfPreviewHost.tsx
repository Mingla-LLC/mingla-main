/**
 * #4969 (D10) — the hidden renderer behind renderPdfFirstPage.
 *
 * Mount it once in a chat screen. While mounted it registers itself as the
 * preview runner. When a PDF is sent it loads the pinned pdf.js on first use
 * (pdfjsLoader.ts: fetched from Host web's static files, SHA-256 checked,
 * cached on phones; nothing in any bundle) and renders page 1:
 *   * iOS / Android: a 1×1 invisible react-native-webview (already in both
 *     binaries), torn down as soon as it answers;
 *   * web: a hidden srcdoc iframe, removed as soon as it answers.
 * Budgets: 8 s to load the library, then 4 s to render; past either the send
 * goes on without a preview. One PDF at a time. Props only (I-MOR-0827).
 */
// React comes from the package bridge (see offeringRenderingReact.ts), never a bare "react" import.
import { OfferingRenderingReact as React } from "../offeringRenderingReact";
import { Platform, StyleSheet, View, type HostComponent, type ViewStyle } from "react-native";

import {
  PDF_PREVIEW_LOAD_MS,
  PDF_PREVIEW_RENDER_MS,
  buildPdfPreviewHtml,
  parsePdfPreviewReply,
  setPdfPreviewRunner,
  type PdfPreviewResult,
} from "./pdfPreview.ts";
import { loadPinnedPdfjs } from "./pdfjsLoader.ts";

interface WebViewBridgeProps {
  source: { html: string; baseUrl?: string };
  originWhitelist: string[];
  javaScriptEnabled: boolean;
  onMessage: (event: { nativeEvent: { data: string } }) => void;
  onError?: () => void;
  style?: ViewStyle;
}

async function loadPreviewHtml(pdfBase64: string): Promise<string> {
  // First use fetches the pinned, hash-checked pdf.js (cached on phones); nothing is in the bundle.
  const sources = await loadPinnedPdfjs();
  if (sources === null) throw new Error("pdfjs_unavailable");
  return buildPdfPreviewHtml(sources.lib, sources.worker, pdfBase64);
}

interface Job {
  html: string;
  finish: (result: PdfPreviewResult | null) => void;
}

/** Web: render in a hidden srcdoc iframe (same origin, nothing fetched). */
function runInIframe(pdfBase64: string): Promise<PdfPreviewResult | null> {
  return new Promise((resolve) => {
    let iframe: HTMLIFrameElement | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const host = window as Window & { __minglaPdfReply?: (text: string) => void };
    const done = (result: PdfPreviewResult | null): void => {
      if (timer !== null) clearTimeout(timer);
      host.__minglaPdfReply = undefined;
      iframe?.remove();
      iframe = null;
      resolve(result);
    };
    timer = setTimeout(() => done(null), PDF_PREVIEW_LOAD_MS);
    host.__minglaPdfReply = (text: string) => {
      const message = (() => {
        try {
          return JSON.parse(text) as { ready?: boolean };
        } catch {
          return null;
        }
      })();
      if (message?.ready === true) {
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(() => done(null), PDF_PREVIEW_RENDER_MS);
        return;
      }
      done(parsePdfPreviewReply(text));
    };
    loadPreviewHtml(pdfBase64)
      .then((html) => {
        iframe = document.createElement("iframe");
        iframe.setAttribute("aria-hidden", "true");
        iframe.setAttribute("tabindex", "-1");
        iframe.style.cssText = "position:fixed;left:-10000px;top:0;width:1px;height:1px;border:0;opacity:0;";
        iframe.srcdoc = html;
        document.body.appendChild(iframe);
      })
      .catch((error: unknown) => {
        console.warn("[PdfPreviewHost] pdf.js did not load", error);
        done(null);
      });
  });
}

export function PdfPreviewHost() {
  const [job, setJob] = React.useState<Job | null>(null);
  const queue = React.useRef<Promise<unknown>>(Promise.resolve());
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    const runNative = (pdfBase64: string): Promise<PdfPreviewResult | null> =>
      new Promise((resolve) => {
        let settled = false;
        const finish = (result: PdfPreviewResult | null): void => {
          if (settled) return;
          settled = true;
          if (timer.current !== null) clearTimeout(timer.current);
          timer.current = null;
          setJob(null);
          resolve(result);
        };
        timer.current = setTimeout(() => finish(null), PDF_PREVIEW_LOAD_MS);
        loadPreviewHtml(pdfBase64)
          .then((html) => setJob({ html, finish }))
          .catch((error: unknown) => {
            console.warn("[PdfPreviewHost] pdf.js did not load", error);
            finish(null);
          });
      });
    const run = Platform.OS === "web" ? runInIframe : runNative;
    // One PDF at a time.
    setPdfPreviewRunner((pdfBase64) => {
      const next = queue.current.then(() => run(pdfBase64), () => run(pdfBase64));
      queue.current = next.catch(() => undefined);
      return next;
    });
    return () => {
      setPdfPreviewRunner(null);
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);

  if (Platform.OS === "web" || job === null) return null;

  // Loaded only while a PDF is being rendered (react-native-webview is in both binaries).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { WebView } = require("react-native-webview") as { WebView: HostComponent<WebViewBridgeProps> };
  return (
    <View style={styles.hidden} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <WebView
        // A real (never fetched) origin so blob: module imports are same-origin in WKWebView.
        source={{ html: job.html, baseUrl: "https://localhost/" }}
        originWhitelist={["https://localhost*", "about:*", "blob:*"]}
        javaScriptEnabled
        onError={() => job.finish(null)}
        onMessage={(event) => {
          const text = event.nativeEvent.data;
          if (/"ready":true/.test(text)) {
            if (timer.current !== null) clearTimeout(timer.current);
            timer.current = setTimeout(() => job.finish(null), PDF_PREVIEW_RENDER_MS);
            return;
          }
          job.finish(parsePdfPreviewReply(text));
        }}
        style={styles.webview}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  hidden: { position: "absolute", width: 1, height: 1, opacity: 0, overflow: "hidden", left: -10, top: -10 },
  webview: { width: 1, height: 1 },
});
