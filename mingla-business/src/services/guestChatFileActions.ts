/**
 * #4969 — Open, Share and Save for a document in the Host Guest chat (design D).
 *
 * Host has no expo-sharing in its binary (an OTA cannot add it), so:
 *   * web: Open in a new tab; Save downloads (an <a download>); Share uses the
 *     browser's share sheet where there is one, else copies nothing and opens.
 *   * iPhone: Open in the in-app browser (QuickLook-quality PDF and Office
 *     preview); Share and Save hand the downloaded file to React Native's
 *     Share sheet, which has "Save to Files".
 *   * Android: Open and Share hand the link to the system share sheet; Save
 *     asks for a folder (Storage Access Framework, expo-file-system) and
 *     writes the file there.
 * Every failure throws; the card turns it into "Couldn't open that file.
 * Try again." (no silent failure).
 *
 * #1615: every Share.share here hands over a chat document (the file or its
 * signed link), never Mingla content, so each call carries the gate's
 * `SHARE-NON-CONTENT:file-export` classification on the line above it.
 */
import { Platform, Share } from "react-native";

export class GuestChatFileActionError extends Error {
  constructor(readonly code: "download_failed" | "save_cancelled" | "save_failed" | "open_failed", message: string) {
    super(message);
    this.name = "GuestChatFileActionError";
  }
}

/** A safe local file name from the sender's name (no folders, no odd characters). */
export function guestChatFileName(fileName: string | null | undefined): string {
  const base = (fileName ?? "").split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[^\w.\- ()]+/g, "_").replace(/^\.+/, "").slice(0, 120).trim();
  return clean.length > 0 ? clean : "file";
}

async function downloadToCache(url: string, fileName: string): Promise<string> {
  const FileSystem = await import("expo-file-system/legacy");
  const target = `${FileSystem.cacheDirectory ?? ""}${Date.now()}-${guestChatFileName(fileName)}`;
  const result = await FileSystem.downloadAsync(url, target);
  if (result.status < 200 || result.status >= 300) {
    await FileSystem.deleteAsync(target, { idempotent: true }).catch(() => undefined);
    throw new GuestChatFileActionError("download_failed", `download_status_${result.status}`);
  }
  return result.uri;
}

function webDownload(url: string, fileName: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = guestChatFileName(fileName);
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export async function openGuestChatFile(url: string): Promise<void> {
  if (Platform.OS === "web") {
    const opened = window.open(url, "_blank", "noopener,noreferrer");
    if (opened === null) throw new GuestChatFileActionError("open_failed", "popup_blocked");
    return;
  }
  if (Platform.OS === "ios") {
    const WebBrowser = await import("expo-web-browser");
    await WebBrowser.openBrowserAsync(url);
    return;
  }
  // SHARE-NON-CONTENT:file-export
  await Share.share({ message: url, url });
}

export async function shareGuestChatFile(url: string, fileName: string): Promise<void> {
  if (Platform.OS === "web") {
    const nav = navigator as Navigator & { share?: (data: { url: string; title: string }) => Promise<void> };
    if (typeof nav.share === "function") {
      await nav.share({ url, title: fileName });
      return;
    }
    await openGuestChatFile(url);
    return;
  }
  if (Platform.OS === "ios") {
    const local = await downloadToCache(url, fileName);
    // SHARE-NON-CONTENT:file-export
    await Share.share({ url: local, title: fileName });
    return;
  }
  // SHARE-NON-CONTENT:file-export
  await Share.share({ message: url, title: fileName });
}

export async function saveGuestChatFile(url: string, fileName: string, mimeType: string | null): Promise<"saved" | "shared"> {
  if (Platform.OS === "web") {
    webDownload(url, fileName);
    return "saved";
  }
  const local = await downloadToCache(url, fileName);
  if (Platform.OS === "ios") {
    // SHARE-NON-CONTENT:file-export
    await Share.share({ url: local, title: fileName });
    return "shared";
  }
  const FileSystem = await import("expo-file-system/legacy");
  const saf = FileSystem.StorageAccessFramework;
  const permission = await saf.requestDirectoryPermissionsAsync();
  if (!permission.granted) throw new GuestChatFileActionError("save_cancelled", "save_cancelled");
  try {
    const name = guestChatFileName(fileName);
    const target = await saf.createFileAsync(permission.directoryUri, name.replace(/\.[^.]+$/, ""), mimeType ?? "application/octet-stream");
    const data = await FileSystem.readAsStringAsync(local, { encoding: FileSystem.EncodingType.Base64 });
    await FileSystem.writeAsStringAsync(target, data, { encoding: FileSystem.EncodingType.Base64 });
    return "saved";
  } catch (error) {
    console.warn("[guestChatFileActions] save failed", error);
    throw new GuestChatFileActionError("save_failed", "save_failed");
  }
}
