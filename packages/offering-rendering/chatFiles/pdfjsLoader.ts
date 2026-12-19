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

import { PDFJS_LIB, PDFJS_VERSION, PDFJS_WORKER, base64ToBytes, isPinnedPdfjs, pdfjsPath, pdfjsUrl, type PdfjsFile } from "./pdfjsAsset.ts";

export interface PdfjsSources {
  lib: string;
  worker: string;
}

interface LegacyFileSystem {
  documentDirectory: string | null;
  EncodingType: { Base64: "base64"; UTF8: "utf8" };
  getInfoAsync(uri: string): Promise<{ exists: boolean }>;
  makeDirectoryAsync(uri: string, options: { intermediates: boolean }): Promise<void>;
  downloadAsync(url: string, uri: string): Promise<{ status: number; uri: string }>;
  readAsStringAsync(uri: string, options?: { encoding: "base64" | "utf8" }): Promise<string>;
  moveAsync(options: { from: string; to: string }): Promise<void>;
  deleteAsync(uri: string, options: { idempotent: boolean }): Promise<void>;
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

async function loadOnDevice(file: PdfjsFile): Promise<string | null> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const FileSystem = require("expo-file-system/legacy") as LegacyFileSystem;
  const folder = `${FileSystem.documentDirectory ?? ""}pdfjs/${PDFJS_VERSION}/`;
  const cached = `${folder}${file.sha256}.mjs`;
  if ((await FileSystem.getInfoAsync(cached)).exists) {
    return await FileSystem.readAsStringAsync(cached, { encoding: FileSystem.EncodingType.UTF8 });
  }
  await FileSystem.makeDirectoryAsync(folder, { intermediates: true }).catch(() => undefined);
  const download = `${folder}${file.sha256}.download`;
  const result = await FileSystem.downloadAsync(pdfjsUrl(file), download);
  if (result.status < 200 || result.status >= 300) {
    await FileSystem.deleteAsync(download, { idempotent: true });
    return null;
  }
  const bytes = base64ToBytes(await FileSystem.readAsStringAsync(download, { encoding: FileSystem.EncodingType.Base64 }));
  if (!isPinnedPdfjs(file, bytes)) {
    // Refused: never cached, never run.
    console.warn("[pdfjsLoader] downloaded pdf.js does not match the pinned hash; no preview", file.name);
    await FileSystem.deleteAsync(download, { idempotent: true });
    return null;
  }
  await FileSystem.moveAsync({ from: download, to: cached });
  return await FileSystem.readAsStringAsync(cached, { encoding: FileSystem.EncodingType.UTF8 });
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
