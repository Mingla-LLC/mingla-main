/**
 * #4734 D3 — the bubble menu's Copy. Puts a message's words on the clipboard.
 *
 * THROWS when nothing was copied (empty text, no clipboard, a refused write),
 * so the screen can say "Couldn't copy this message." (Constitution 3).
 * expo-clipboard loads on tap, never at module scope (I-HOST-CHAT-ONE-KIT).
 */
import { Platform } from "react-native";

type WebClipboard = { writeText?: (value: string) => Promise<void> } | undefined;

const browserClipboard = (): WebClipboard =>
  (globalThis as { navigator?: { clipboard?: WebClipboard } }).navigator?.clipboard;

export async function copyHostChatText(text: string, webClipboard: () => WebClipboard = browserClipboard): Promise<void> {
  if (text.trim().length === 0) throw new Error("copy_empty");
  if (Platform.OS === "web") {
    const clipboard = webClipboard();
    if (clipboard?.writeText === undefined) throw new Error("clipboard_unavailable");
    await clipboard.writeText(text);
    return;
  }
  const Clipboard = await import("expo-clipboard");
  const done = await Clipboard.setStringAsync(text);
  if (done === false) throw new Error("clipboard_refused");
}
