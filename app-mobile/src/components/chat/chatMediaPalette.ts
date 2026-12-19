/**
 * #4969 — Explorer's colours for the shared chat media pieces (GIF picker, GIF
 * bubble, file card) from the dark chat tokens, and the one "is this stored
 * file a GIF" rule the bubbles use.
 */
import type { ChatMediaPalette } from '@mingla/offering-rendering/gif/chatMediaPalette';
import { chatTokens } from '../../constants/chatTokens';

export const CHAT_MEDIA_PALETTE: ChatMediaPalette = {
  text: chatTokens.textPrimary,
  textSoft: chatTokens.textSoft,
  surface: chatTokens.surfaceRaised,
  control: chatTokens.strip,
  line: chatTokens.hairline,
  highlight: chatTokens.accentBorder,
  error: chatTokens.danger,
};

/**
 * #4969: a stored photo that is a GIF (by its name or path). Its bubble shows
 * the GIF itself, never the JPEG thumbnail older app versions made for it.
 */
export function isStoredGifFile(nameOrPath: string | null | undefined): boolean {
  if (!nameOrPath) return false;
  return /\.gif$/i.test(nameOrPath.split('?')[0]);
}
