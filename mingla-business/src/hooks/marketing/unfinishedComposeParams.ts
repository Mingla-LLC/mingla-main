/**
 * #4928 S4 — the Message composer's link (D11-A, spec §4.9). The parser is read by the composer
 * route only and the builder (unfinishedComposeHref.ts) by the Unfinished page only, so neither
 * rides in the shared boot chunk.
 */
// #4928 S4 — Message all / Message from the Unfinished page (D11-A, spec §4.9):
//   /marketing/campaigns/compose?audience=unfinished:{eventId}[&people={unfinishedId}]
// Event-scoped. It is NOT one of the `{kind}:{id}` audiences above (KIND_RE stays as it is, so
// the Blast composer's own audience path never sees it): the composer route hands this shape to
// the Message composer, which resolves nothing but counts (contact never reaches the host).
export interface UnfinishedComposeParams {
  eventId: string;
  /** One person (the sheet's Message), or null for everyone still waiting. */
  personId: string | null;
}

const UNFINISHED_RE = /^unfinished:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const one = (value: string | string[] | null | undefined): string | null =>
  Array.isArray(value) ? (value[0] ?? null) : typeof value === "string" ? value : null;

/** The Message composer's params, or null for any other composer link (including a bad id). */
export function parseUnfinishedComposeParams(params: {
  audience?: string | string[];
  people?: string | string[];
}): UnfinishedComposeParams | null {
  const match = (one(params.audience) ?? "").match(UNFINISHED_RE);
  if (match === null) return null;
  const people = one(params.people);
  if (people !== null && !UUID_RE.test(people)) return null;
  return { eventId: match[1], personId: people };
}
