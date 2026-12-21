/**
 * #4969 — Open, Share and Save for a document in an Explorer chat (design D).
 *
 *   * Open: iPhone previews in the in-app browser (QuickLook quality for PDF
 *     and Office); Android downloads to the cache and hands it to "Open with"
 *     (Custom Tabs would download rather than preview).
 *   * Share: downloads to the cache and opens the system share sheet.
 *   * Save: iPhone through the share sheet ("Save to Files"); Android asks for
 *     a folder (Storage Access Framework) and writes the file there.
 *
 * Modules already in the binary (expo-file-system, expo-sharing): OTA-safe.
 * Every failure throws a ChatFileActionError the screen turns into a toast.
 */
import { Platform } from 'react-native';
import * as Sharing from 'expo-sharing';

export class ChatFileActionError extends Error {
  constructor(readonly code: 'download_failed' | 'share_unavailable' | 'save_cancelled' | 'save_failed', message: string) {
    super(message);
    this.name = 'ChatFileActionError';
  }
}

/** A safe cache file name: the picked name without folders or odd characters. */
export function chatFileCacheName(fileName: string | null | undefined, fallbackExt = 'pdf'): string {
  const base = (fileName ?? '').split(/[\\/]/).pop() ?? '';
  const clean = base.replace(/[^\w.\- ()]+/g, '_').replace(/^\.+/, '').slice(0, 120).trim();
  return clean.length > 0 ? clean : `file.${fallbackExt}`;
}

async function downloadToCache(url: string, fileName: string): Promise<string> {
  const FileSystem = await import('expo-file-system/legacy');
  const folder = `${FileSystem.cacheDirectory ?? ''}chat-files/`;
  await FileSystem.makeDirectoryAsync(folder, { intermediates: true }).catch(() => undefined);
  const target = `${folder}${Date.now()}-${chatFileCacheName(fileName)}`;
  const result = await FileSystem.downloadAsync(url, target);
  if (result.status < 200 || result.status >= 300) {
    await FileSystem.deleteAsync(target, { idempotent: true }).catch(() => undefined);
    throw new ChatFileActionError('download_failed', `download_status_${result.status}`);
  }
  return result.uri;
}

async function shareLocal(uri: string, mimeType: string | null, title: string): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) {
    throw new ChatFileActionError('share_unavailable', 'sharing_unavailable');
  }
  await Sharing.shareAsync(uri, {
    ...(mimeType ? { mimeType } : {}),
    dialogTitle: title,
    ...(mimeType === 'application/pdf' ? { UTI: 'com.adobe.pdf' } : {}),
  });
}

/** Open: iPhone in-app preview; Android "Open with" on a cached copy. */
export async function openChatFile(args: {
  url: string;
  fileName: string;
  mimeType: string | null;
  openInApp: (url: string) => void;
}): Promise<void> {
  if (Platform.OS === 'ios') {
    args.openInApp(args.url);
    return;
  }
  const local = await downloadToCache(args.url, args.fileName);
  await shareLocal(local, args.mimeType, args.fileName);
}

/** Share: the system share sheet with the file itself. */
export async function shareChatFile(args: { url: string; fileName: string; mimeType: string | null }): Promise<void> {
  const local = await downloadToCache(args.url, args.fileName);
  await shareLocal(local, args.mimeType, args.fileName);
}

/** Save: iPhone via the share sheet's "Save to Files"; Android into a folder the person picks. */
export async function saveChatFile(args: { url: string; fileName: string; mimeType: string | null }): Promise<'saved' | 'shared'> {
  const local = await downloadToCache(args.url, args.fileName);
  if (Platform.OS !== 'android') {
    await shareLocal(local, args.mimeType, args.fileName);
    return 'shared';
  }
  const FileSystem = await import('expo-file-system/legacy');
  const saf = FileSystem.StorageAccessFramework;
  const permission = await saf.requestDirectoryPermissionsAsync();
  if (!permission.granted) throw new ChatFileActionError('save_cancelled', 'save_cancelled');
  try {
    const name = chatFileCacheName(args.fileName);
    const target = await saf.createFileAsync(permission.directoryUri, name.replace(/\.[^.]+$/, ''), args.mimeType ?? 'application/octet-stream');
    const data = await FileSystem.readAsStringAsync(local, { encoding: FileSystem.EncodingType.Base64 });
    await FileSystem.writeAsStringAsync(target, data, { encoding: FileSystem.EncodingType.Base64 });
    return 'saved';
  } catch (error) {
    console.warn('[chatFileActions] save failed', error);
    throw new ChatFileActionError('save_failed', 'save_failed');
  }
}
