// @ts-nocheck — Deno-runtime source suite; app-mobile's tsc sweep has no Deno globals.
//
// Issue #4969 (items 1 + 10, Explorer) — how Explorer chats draw and send GIFs
// and files. app-mobile's render suites need react-test-renderer, so these pin
// the wiring in source (the #4931 brandGuestMedia suite does the same):
//   * a 'gif' bubble draws the shared GifMessage from the GIPHY reference;
//   * a stored .gif photo shows the file itself, never its JPEG thumbnail;
//   * a file draws the shared FileMessageCard with the server's check state,
//     and opens only once checked;
//   * the attach sheet's GIF is a step inside the same panel (the shared
//     picker), hidden without a key; the file picker takes the document list;
//   * a file is broadcast and pushed only after chat-file-verify says ok, and
//     reaches others as the realtime UPDATE that marks it ok;
//   * the lightbox animates a GIF through expo-image.
//
// FAILS-ON-REVERT: restore `message.localUri ?? message.thumbPath ?? message.fileUrl`
// (GIFs freeze again), drop the GifMessage branch, or broadcast a pending file.
// Enforces I-4969-CHAT-FILE-CHECKED (declared in supabase/migrations/__tests__/issue_4969_gif_and_chat_files.implementor.pg17.test.sql): Explorer never broadcasts or pushes a chat file before chat-file-verify marks it ok; a file is shown to others only once ok

const read = (rel: string) => Deno.readTextFile(new URL(rel, import.meta.url));
function ok(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}

Deno.test("a GIF bubble draws the shared GifMessage; a stored GIF never shows its thumbnail", async () => {
  const bubble = await read("../MessageBubble.tsx");
  ok(/message\.type === 'gif' && message\.gif \? \(\s*<GifMessage gif=\{message\.gif\}/.test(bubble), "gif branch");
  ok(bubble.includes("isStoredGifFile(message.fileName ?? message.fileUrl) ? message.fileUrl : message.thumbPath ?? message.fileUrl"), "single photo source");
  ok(bubble.includes("isStoredGifFile(item.fileUrl) ? item.fileUrl : item.thumbPath ?? item.fileUrl"), "album source");
  ok(!bubble.includes("source={message.localUri ?? message.thumbPath ?? message.fileUrl}"), "old freezing source is gone");
});

Deno.test("a file draws the shared card with the server's check and opens only once checked", async () => {
  const bubble = await read("../MessageBubble.tsx");
  ok(bubble.includes("<FileMessageCard"), "file card");
  ok(bubble.includes("checkStatus: message.fileCheckStatus ?? null"), "check state");
  const ui = await read("../../MessageInterface.tsx");
  ok(ui.includes('message.fileCheckStatus !== "pending" && message.fileCheckStatus !== "refused"'), "open gate");
  ok(ui.includes("type: [...CHAT_DOCUMENT_MIME_TYPES]"), "document picker list");
  ok(ui.includes("chatDocumentMime(asset.mimeType, asset.name) !== null"), "off-list files refused before upload");
});

Deno.test("GIF is a step inside the attach panel (shared picker), hidden without a key", async () => {
  const sheet = await read("../ChatAttachSheet.tsx");
  ok(sheet.includes('const gifAvailable = Boolean(gifApiKey && onPickGif);'), "key gate");
  ok(/step === "gif" && gifAvailable && onPickGif[\s\S]*<GifPickerPanel/.test(sheet), "in-panel step");
  const key = await read("../giphyKey.ts");
  ok(key.includes("Constants.expoConfig?.extra") && key.includes("process.env.EXPO_PUBLIC_GIPHY_API_KEY"), "extra first, static env fallback");
  ok(!/process\.env\[/.test(key), "no dynamic env read");
  const config = await Deno.readTextFile(new URL("../../../../app.config.js", import.meta.url));
  ok(config.includes("EXPO_PUBLIC_GIPHY_API_KEY: giphyKeyConfigValue()"), "key in extra");
  ok(/isReleaseBound && \(fromEnv === undefined \|\| fromEnv\.length === 0\)[\s\S]*EXPO_PUBLIC_GIPHY_API_KEY is required/.test(config), "release guard");
});

Deno.test("a file is broadcast and pushed only after chat-file-verify says ok (by the server)", async () => {
  const page = await read("../../ConnectionsPage.tsx");
  const gate = page.indexOf('if (sentMessage.message_type === "file") {');
  const broadcast = page.indexOf('event: "new_message"');
  ok(gate > 0 && broadcast > gate, "the check runs before the broadcast");
  const block = page.slice(gate, broadcast);
  ok(block.includes("await requestChatFileCheck(sentMessage.id)"), "asks the server");
  // Rework 1 (P2-3): the server announces a file when it turns ok (notify-message
  // file_checked, from chat-file-verify), whoever checked it; the app never does.
  ok(block.includes('if (status === "pending") return;') && block.includes('if (status === "refused") showToast('), "the verdict reaches the sender's bubble");
  ok(/\n        return;\n      }\n/.test(block), "a file never reaches the app's broadcast");
  ok(page.includes('const fileJustChecked = transformed.type === "file" && transformed.fileCheckStatus === "ok" && !transformed.isMe;'), "arrives live once ok");
  const service = await read("../../../services/messagingService.ts");
  ok(service.includes("if (messageType !== 'file') {") && service.includes("if (media?.type !== 'file') {"), "no app push for a file (DM or Guest chat)");
  ok(!/notifyMessageSent|notifyBrandGuestMessage|skipNotifications/.test(service + page), "no second announce path");
});

Deno.test("the lightbox animates a GIF through expo-image", async () => {
  const lightbox = await read("../../ImageLightbox.tsx");
  ok(/isStoredGifFile\(uri\) \? \([\s\S]*<ExpoImage[\s\S]*autoplay/.test(lightbox), "gif via expo-image");
});
