/**
 * #4734 — the kit's layout rules as pure functions, so they are tested without
 * a renderer and the components only apply them.
 */
import { brandGroupChat } from "../../constants/brandGroupChatTokens";
import { liftedBottomSpacer } from "../../wrappers/keyboardClearance";
import type { HostChatPosition } from "./hostChatRows";

export const BUBBLE_RADIUS = brandGroupChat.hostBubbleRadius;
export const BUBBLE_TAIL = brandGroupChat.hostBubbleTail;

export interface BubbleCorners {
  topLeft: number;
  topRight: number;
  bottomLeft: number;
  bottomRight: number;
}

/**
 * Explorer bubble corners: the outer corners are round (BUBBLE_RADIUS), the
 * inner corners where a bubble joins its group are tight (BUBBLE_TAIL).
 */
export function bubbleCorners(mine: boolean, position: HostChatPosition): BubbleCorners {
  const R = BUBBLE_RADIUS;
  const T = BUBBLE_TAIL;
  if (mine) {
    return {
      topLeft: R,
      bottomLeft: R,
      topRight: position === "middle" || position === "last" ? T : R,
      bottomRight: position === "last" ? R : T,
    };
  }
  return {
    topLeft: T,
    topRight: R,
    bottomRight: R,
    bottomLeft: position === "middle" ? T : R,
  };
}

/** The composer grows to this many lines, then scrolls. */
export const COMPOSER_MAX_LINES = 5;
export const COMPOSER_LINE_HEIGHT = 21;
export const COMPOSER_VERTICAL_PADDING = 10;
export const COMPOSER_MIN_HEIGHT = 44;

export const composerMaxHeight = (): number =>
  COMPOSER_LINE_HEIGHT * COMPOSER_MAX_LINES + COMPOSER_VERTICAL_PADDING * 2;

/**
 * What the chat chrome does while the keyboard is up (#4734 SC-4): the
 * composer drops its resting bottom space for the keyboard's visible gap, and
 * a tall status banner collapses to its title so the messages keep room.
 */
export function hostChatChrome(keyboardHeight: number, bottomInset: number): {
  keyboardOpen: boolean;
  collapseBanner: boolean;
  composerBottom: number;
} {
  const keyboardOpen = keyboardHeight > 0;
  return {
    keyboardOpen,
    collapseBanner: keyboardOpen,
    composerBottom: liftedBottomSpacer(keyboardOpen, bottomInset),
  };
}
