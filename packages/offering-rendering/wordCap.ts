/** Issue #5022: how far one word may grow before it is wider than its line. */
import { growthThatFits } from "./wordFit";

/** A page's margins, a card's padding and a sheet's own, on both sides. */
const EDGES = 96;
/** On a tablet a card is no wider than a phone's. */
const WIDEST = 430;

/**
 * Worked out from the screen's width and the words, before anything is drawn.
 * `beside` is what a picture or an arrow takes from the line.
 * A browser never asks: WordRow.web.tsx.
 */
export const wordCap = (words: string, size: number, screen: number, beside = 0): number | undefined =>
  growthThatFits(words, size, Math.min(screen, WIDEST) - EDGES - beside);
