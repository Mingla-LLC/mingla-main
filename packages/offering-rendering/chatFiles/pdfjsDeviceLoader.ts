/**
 * #4969 — web stub of the phone half of the pdf.js loader (see
 * pdfjsDeviceLoader.native.ts). Host web loads pdf.js from its own origin, so
 * this is never called; it exists so expo-file-system stays out of the web build.
 */
import type { PdfjsFile } from "./pdfjsAsset.ts";

export async function loadOnDevice(_file: PdfjsFile): Promise<string | null> {
  return null;
}
