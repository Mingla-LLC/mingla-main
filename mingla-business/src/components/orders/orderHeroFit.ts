/** #5022: how big a buyer's name draws at the top of their order. */
import { growthThatFits, longestWord } from "@mingla/offering-rendering/wordFit";

/** The page's margins, the card's padding and its border, on both sides. */
const EDGES = 90;
/** On a tablet or a desktop the line is never measured wider than this. */
const WIDEST = 430;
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

/** Words wrap at spaces at full size first. Only a word that can't have a line of its own makes the name smaller. */
export function orderHeroFit(name: string, size: number, width: number, fontScale: number): HeroFit {
  const room = Math.min(width, WIDEST) - EDGES;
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
