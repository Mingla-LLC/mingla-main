/** #5022 — how large words may grow before one would break. Only the loyalty screens need it, so it loads with them. */

/** How wide words draw, as a share of their size: a little too much, so nothing is ever a hair too wide. */
export const wordWidth = (text: string): number =>
  [...text].reduce((sum, letter) => sum + (/[.,:’' ]/.test(letter) ? 0.32 : /[mwMW₦%]/.test(letter) ? 0.9 : /[A-Z$]/.test(letter) ? 0.74 : 0.62), 0);

/** The most this text may grow before its longest word is wider than `room`. A word that is never broken stays readable. */
export function growthThatFits(text: string, size: number, room: number): number {
  const widest = Math.max(0.01, ...text.split(/[\s-]/).map(wordWidth)) * size;
  return Math.max(1, room / widest);
}
