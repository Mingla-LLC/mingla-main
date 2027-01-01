/** #5022: how big a buyer's name draws at the top of their order. */
import { growthThatFits, longestWord } from "@mingla/offering-rendering/wordFit";

import { DESKTOP_BEZEL_MARGIN, DESKTOP_SIDEBAR_WIDTH } from "../../constants/desktopLayout";

/** The page's margins, the card's padding and its border, on both sides. */
const EDGES = 90;
const SMALLEST = 11;
const EMAIL = 13;

export interface HeroFit {
  /** The name's own size: smaller than usual only for a single word longer than a whole line. */
  fontSize: number;
  /** How far the name may grow before one of its words would be broken. */
  growth: number;
  /** The email under it is never the bigger of the two. */
  emailSize: number;
  emailGrowth: number | undefined;
  /** The room the longest word needs: with less than this beside the picture, the name goes under it. */
  basis: number;
}

/** What a computer's window leaves the page beside the menu. A closed menu only leaves it more. */
export const orderPageWidth = (width: number, hasSideMenu: boolean): number =>
  hasSideMenu ? width - DESKTOP_SIDEBAR_WIDTH - 2 * DESKTOP_BEZEL_MARGIN : width;

/** Words wrap at spaces at full size first. Only a word that can't have a line of its own makes the name smaller. `width` is the page's. */
export function orderHeroFit(name: string, size: number, width: number, fontScale: number): HeroFit {
  const room = width - EDGES;
  const word = longestWord(name);
  const fontSize = Math.max(SMALLEST, Math.min(size, Math.floor((room / word) * 10) / 10));
  const growth = growthThatFits(name, fontSize, room);
  const drawn = fontSize * Math.min(fontScale, growth);
  return {
    fontSize,
    growth,
    emailSize: Math.min(EMAIL, fontSize),
    emailGrowth: growth < fontScale ? growth : undefined,
    basis: Math.min(room, Math.max(160 * fontScale, Math.ceil(word * drawn))),
  };
}
