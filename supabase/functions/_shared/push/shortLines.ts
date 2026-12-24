// #4931: each kind's short line, in the person's language. The English line sits beside the kind's
// link in ./kinds; a language with no wording for it shows the English one.
import { pushKind } from "./pushKinds.ts";

export const SHORT_LINES: Record<string, Record<string, string>> = {};

export function shortLineIn(kind: string, language: string): string | null {
  const english = pushKind(kind).short;
  return SHORT_LINES[language]?.[english] ?? (english || null);
}
