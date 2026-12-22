/**
 * #4969 — the ONE dynamic-import target for everything in a chat that draws
 * pictures: the GIF bubble, the GIF picker, the file card and the expo-image
 * picture. Every consumer reaches these through lazyChatMedia.tsx, so expo-image
 * and the GIPHY client load together, on first use, as a single chunk instead of
 * landing in Host web's eager `__common` boot chunk (bundle-baseline-movement).
 * Never import this file statically.
 */
export { Image as ChatImage } from "expo-image";
export { GifMessage } from "./GifMessage.tsx";
export { GifPickerPanel } from "./GifPickerPanel.tsx";
export { FileMessageCard } from "../chatFiles/FileMessageCard.tsx";
