/**
 * #4969 (D10) — loads the pinned pdf.js (pdfjsAsset.ts) on first use, never
 * from an app bundle.
 *   * Phones: fetched once from Host web's versioned static path, checked
 *     against the pinned SHA-256 and size, then cached in the app's document
 *     folder (expo-file-system, already in both binaries) under its hash.
 *   * Host web: fetched from its own origin (same file) and checked the same.
 * Offline, a failed fetch or a hash mismatch gives null: the PDF is sent
 * without a preview. A failure is not remembered, so the next PDF tries again.
 */
import { Platform } from "react-native";

import { PDFJS_LIB, PDFJS_WORKER, isPinnedPdfjs, pdfjsPath, type PdfjsFile } from "./pdfjsAsset.ts";
import { loadOnDevice } from "./pdfjsDeviceLoader";

export interface PdfjsSources {
  lib: string;
  worker: string;
}

async function loadOnWeb(file: PdfjsFile): Promise<string | null> {
  const response = await fetch(pdfjsPath(file), { cache: "force-cache" });
  if (!response.ok) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!isPinnedPdfjs(file, bytes)) {
    console.warn("[pdfjsLoader] pdf.js on this origin is not the pinned build; no preview", file.name);
    return null;
  }
  return new TextDecoder("utf-8").decode(bytes);
}

let loaded: Promise<PdfjsSources | null> | null = null;

/** The pinned pdf.js library and worker, or null (offline, fetch failed, wrong hash). */
export function loadPinnedPdfjs(): Promise<PdfjsSources | null> {
  if (loaded !== null) return loaded;
  const load = Platform.OS === "web" ? loadOnWeb : loadOnDevice;
  const attempt = Promise.all([load(PDFJS_LIB), load(PDFJS_WORKER)])
    .then(([lib, worker]) => (lib !== null && worker !== null ? { lib, worker } : null))
    .catch((error: unknown) => {
      console.warn("[pdfjsLoader] pdf.js could not be loaded; no preview", error);
      return null;
    });
  loaded = attempt.then((sources) => {
    if (sources === null) loaded = null;
    return sources;
  });
  return loaded;
}
