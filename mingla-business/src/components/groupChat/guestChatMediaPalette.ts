/**
 * #4969 — Host's colours for the shared chat media pieces (GIF picker, GIF
 * bubble, file card), from the Host design tokens.
 */
import type { ChatMediaPalette } from "@mingla/offering-rendering/gif/chatMediaPalette";
import { color } from "../../constants/designSystem";

export const GUEST_CHAT_MEDIA_PALETTE: ChatMediaPalette = {
  text: color.text1,
  textSoft: color.text3,
  surface: color.card2,
  control: color.fill.inset,
  line: color.line,
  highlight: color.accentLine,
  error: color.errorText,
};

/** #4969: the web file input's accept list for Guest chat documents. */
export const GUEST_CHAT_DOCUMENT_ACCEPT = ".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv";
