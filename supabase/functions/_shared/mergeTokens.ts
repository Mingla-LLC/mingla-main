// #4847 M44: the email short codes (merge tokens) a card email, a setup request and a card automation may use, in
// one place. The Admin editors keep the same list in mingla-admin/src/lib/mergeTokens.js (a node test checks the two
// agree). The values come from the database (crm_4847_card_tokens), so the preview and the send read the same.
//
//   {first_name}          the person's first name (blank when the card's "who" is not a name: a city, a label)
//   {name}                their full name
//   {business_name}       the business the email is about: the brand picked (else the main brand), else the main
//                         place, else the typed business. Never the person's own name.
//   {brand_name}          the picked (else main) Mingla brand only
//   {city}                the card's city
//   {sender_first_name}   who the email is from (the person sending; an automation sends as the card's owner)
//   {sender_name}         their full name
//   {setup_link}          a setup request only: their own setup page
//
// Old names keep working (saved words are never broken): {card_name} and {business} are {business_name};
// {owner_first_name} and {owner_name} are the sender.
//
// A token may carry words for when it is blank: {first_name|there} reads "there" when the card has no first name.
// Without them a blank holds the email (never sent with a gap). Fallback words: 1 to 40 characters, no braces, bars
// or angle brackets.

export const CARD_TOKEN_KEYS = [
  "first_name",
  "name",
  "business_name",
  "brand_name",
  "city",
  "sender_first_name",
  "sender_name",
] as const;
export type CardTokenKey = (typeof CARD_TOKEN_KEYS)[number];

/** Old names → the token they mean now. */
export const TOKEN_ALIASES: Readonly<Record<string, CardTokenKey>> = Object
  .freeze({
    card_name: "business_name",
    business: "business_name",
    owner_first_name: "sender_first_name",
    owner_name: "sender_name",
  });

/** {token} or {token|fallback}; a token may have one dotted part ({answers.city}, forms). */
export const TOKEN_PATTERN =
  /\{([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)?)(?:\|([^{}|<>\n]{1,40}))?\}/g;

export function canonicalToken(name: string): string {
  return TOKEN_ALIASES[name] ?? name;
}

export interface TokenUse {
  token: string;
  fallback: string | null;
}

/** Every token use in a text, in order (the name as written, canonical in `token`). */
export function tokenUses(text: string): TokenUse[] {
  const out: TokenUse[] = [];
  for (const m of String(text ?? "").matchAll(TOKEN_PATTERN)) {
    const fb = m[2] === undefined ? null : m[2].trim();
    out.push({ token: canonicalToken(m[1]), fallback: fb ? fb : null });
  }
  return out;
}

/** The value of a token (aliases resolved), trimmed; "" when it has none. */
export function tokenValue(
  values: Record<string, string | null | undefined>,
  name: string,
): string {
  const now = canonicalToken(name);
  for (
    const k of [
      now,
      name,
      ...Object.keys(TOKEN_ALIASES).filter((a) => TOKEN_ALIASES[a] === now),
    ]
  ) {
    const v = values[k];
    if (typeof v === "string" && v.trim() !== "") return v.trim();
  }
  return "";
}

/**
 * The tokens in `texts` that would come out blank: no value and no fallback words. Unknown tokens count too when
 * `known` is given (a name outside it, after aliases, is a blank: it can never be filled).
 */
export function blankTokens(
  texts: string[],
  values: Record<string, string | null | undefined>,
  known?: readonly string[],
): string[] {
  const out = new Set<string>();
  for (const t of texts) {
    for (const m of String(t ?? "").matchAll(TOKEN_PATTERN)) {
      const name = canonicalToken(m[1]);
      const unknown = known !== undefined && !known.includes(name);
      const fb = (m[2] ?? "").trim();
      if (unknown || (tokenValue(values, m[1]) === "" && fb === "")) {
        out.add(name);
      }
    }
  }
  return [...out].sort();
}

/**
 * Fill every token in one pass (a value is never expanded again). A blank token uses its fallback words; with none,
 * `blank(name)` decides what stands in ("" by default). `escape` HTML-escapes the values (the fallback words come
 * from the text itself and are left as written).
 */
export function fillTokens(
  text: string,
  values: Record<string, string | null | undefined>,
  opts: { escape?: (v: string) => string; blank?: (name: string) => string } =
    {},
): string {
  return String(text ?? "").replace(
    TOKEN_PATTERN,
    (_m, raw: string, fb: string | undefined) => {
      const v = tokenValue(values, raw);
      if (v !== "") return opts.escape ? opts.escape(v) : v;
      const words = (fb ?? "").trim();
      if (words) return words;
      return opts.blank ? opts.blank(canonicalToken(raw)) : "";
    },
  );
}

/** A card's values with the old names filled in too (for code that still reads them). */
export function withAliases(
  values: Record<string, string | null | undefined>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) {
    out[k] = typeof v === "string" ? v : "";
  }
  for (const [old, now] of Object.entries(TOKEN_ALIASES)) {
    if (out[old] === undefined) out[old] = out[now] ?? "";
  }
  return out;
}
