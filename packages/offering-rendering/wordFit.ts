/** Issue #5022: how much room words need, so a word is never broken and never cut at any text size. */

/** A Japanese or Chinese line may break between any two letters. */
const NO_SPACES = /[\u3040-\u30ff\u3400-\u9fff]/;
/** Thai has no spaces either; the phone knows its words, and none is longer than this. */
const THAI = /[\u0e00-\u0e7f]/;

/** How wide words draw, as a share of their size: a little too much, so nothing is ever a hair too wide. */
export const wordWidth = (words: string): number =>
  [...words].reduce(
    (sum, letter) =>
      sum +
      (/[.,:’' \u00a0]/.test(letter) ? 0.32
        : /[\u2060\u200b\u0300-\u036f]/.test(letter) ? 0
        : /[mwMW@•₦%−\uac00-\ud7a3]/.test(letter) ? 0.95
        : NO_SPACES.test(letter) ? 1
        : /[^A-Z$€£0-9]/.test(letter) ? 0.62 : 0.76),
    0,
  );

/** The longest run that must stay on one line. Words held together by a no-break space are one run. */
export const longestWord = (text: string): number =>
  Math.max(
    0.01,
    ...text.split(/[ \n\t-]+/).map((word) =>
      NO_SPACES.test(word) ? 1 : THAI.test(word) ? Math.min(8, wordWidth(word)) : wordWidth(word)
    ),
  );

/** The most this text may grow before its longest word is wider than `room`. A word that is never broken stays readable. */
export const growthThatFits = (text: string, size: number, room: number): number =>
  Math.max(1, room / (longestWord(text) * size));
