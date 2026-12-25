// #4931: how a sender says something. It names the alert, the outcome and the details; the sentence
// comes from the words table. The details travel with the message, so the save step can use the
// team's own wording instead.
import { ALERT_WORDS, type AlertWords, fill } from "./alerts.ts";

type Details<S extends string> = S extends `${string}{${infer D}}${infer Rest}` ? D | Details<Rest> : never;
type Texts<W> = W extends readonly [string, infer T extends string, infer B extends string] ? `${T}${B}` : never;
/** The outcomes of an alert whose words live in the table. */
export type OutcomeOf<A extends keyof AlertWords> = {
  [V in keyof AlertWords[A]]: AlertWords[A][V] extends readonly [string, string, string] ? V : never;
}[keyof AlertWords[A]] & string;

/** What travels with a message so its words can be put together again. */
export interface SaidWords {
  outcome: string;
  details: Record<string, string>;
  /** Set when the text beside it is already in the person's own language. That text is kept: an edit
   *  on the page changes the English only. */
  language?: string;
}
export interface Said {
  title: string;
  body: string;
  words: SaidWords;
}

// MINGLA-INVARIANT: I-4931-ONE-PLACE-FOR-WORDS | issue #4931 | An alert's words live once, in the words table. A sender passes its details, never a finished sentence, and the original and the edited words are filled in by the same code.
export function say<A extends keyof AlertWords & string, V extends OutcomeOf<A>>(
  alert: A,
  outcome: V,
  details: { [D in Details<Texts<AlertWords[A][V]>>]: string },
): Said {
  const words = (ALERT_WORDS as unknown as Record<string, Record<string, readonly string[]>>)[alert][outcome];
  const given = details as Record<string, string>;
  const [title, body] = [fill(words[1], given), fill(words[2], given)];
  // The types make this unreachable. A sender that gets round them stops here, not in someone's hand.
  if (title === null || body === null) throw new Error(`push_words_missing_detail:${alert}:${outcome}`);
  return { title, body, words: { outcome, details: given } };
}

/** " at 7 PM" and "" are the two ways an optional part of a sentence arrives. */
export const optional = (text: string | null | undefined): string => (text ?? "").trim();

/** The words a message carried, read back from a payload. Null when it carried none. */
export function saidWords(value: unknown): SaidWords | null {
  if (value === null || typeof value !== "object") return null;
  const { outcome, details, language } = value as { outcome?: unknown; details?: unknown; language?: unknown };
  if (typeof outcome !== "string" || details === null || typeof details !== "object") return null;
  const entries = Object.entries(details as Record<string, unknown>);
  if (!entries.every(([, v]) => typeof v === "string")) return null;
  return {
    outcome,
    details: Object.fromEntries(entries) as Record<string, string>,
    ...(typeof language === "string" && language ? { language } : {}),
  };
}
