/** Where the last few short words of a sentence start: up to `most` letters, so width decides, not the language. Text under `shortest` is left alone. */
export function lastWordsStart(text: string, most = 20, shortest = 24): number {
  if (text.length < shortest) return text.length;
  const words = text.split(" ");
  let tail = (words.pop() as string).length;
  let joined = 1;
  while (words.length > 1 && tail < 12 && tail + words[words.length - 1].length < most) {
    tail += (words.pop() as string).length + 1;
    joined += 1;
  }
  return joined === 1 ? text.length : text.length - tail;
}

/**
 * A sentence that wraps never leaves a scrap alone on its last line: its last
 * few short words hold together.
 */
export function keepLastWords(text: string, most = 20, shortest = 24): string {
  const start = Math.min(lastWordsStart(text, most, shortest), text.lastIndexOf(" ") + 1);
  const ending = text.slice(start).replace(/ /g, "\u00a0").replace(/\bcheck-in/g, "check\u2011in");
  return text.length < shortest ? text : text.slice(0, start) + ending;
}
