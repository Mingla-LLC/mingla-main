/**
 * #4969 — the phone half of the pdf.js loader: fetch once, check the SHA-256,
 * cache in the document folder. Native only (the web build gets the stub in
 * pdfjsDeviceLoader.ts), so expo-file-system never reaches Host web's startup.
 */
import { PDFJS_VERSION, base64ToBytes, isPinnedPdfjs, pdfjsPath, pdfjsUrl, type PdfjsFile } from "./pdfjsAsset.ts";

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

export async function loadOnDevice(file: PdfjsFile): Promise<string | null> {
  const FileSystem = (await import("expo-file-system/legacy")) as unknown as LegacyFileSystem;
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
