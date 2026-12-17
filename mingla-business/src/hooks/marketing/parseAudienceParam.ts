/**
 * Pure parser for the composer's `?audience={kind}:{uuid}` query param
 * (I-PROPOSED-BU). Extracted from useResolveAudience.ts so jest can test
 * it without pulling in supabase / RN modules through hooks transitives.
 */

export type AudienceKind = "brand" | "event" | "manual" | "followers" | "extended" | "invitees";

export interface ParsedAudienceParam {
  kind: AudienceKind;
  id: string;
}

const KIND_RE = /^(brand|event|manual|followers|extended|invitees):([0-9a-fA-F-]{36})$/;

export function parseAudienceParam(
  value: string | null | undefined,
): ParsedAudienceParam | null {
  if (typeof value !== "string") return null;
  const match = value.match(KIND_RE);
  if (match === null) return null;
  const kind = match[1] as AudienceKind;
  return { kind, id: match[2] };
}

// #4928 S4 — Message all / Message from the Unfinished page (D11-A):
//   /marketing/campaigns/compose?audience=unfinished_checkouts&event={eventId}[&people={unfinishedId}]
// Event-scoped; the composer resolves nothing but counts (contact never reaches the host).
export interface UnfinishedComposeParams {
  eventId: string;
  /** One person (the sheet's Message), or null for everyone still waiting. */
  personId: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const one = (value: string | string[] | null | undefined): string | null =>
  Array.isArray(value) ? (value[0] ?? null) : typeof value === "string" ? value : null;

export function parseUnfinishedComposeParams(params: {
  audience?: string | string[];
  event?: string | string[];
  people?: string | string[];
}): UnfinishedComposeParams | null {
  if (one(params.audience) !== "unfinished_checkouts") return null;
  const eventId = one(params.event);
  if (eventId === null || !UUID_RE.test(eventId)) return null;
  const people = one(params.people);
  if (people !== null && !UUID_RE.test(people)) return null;
  return { eventId, personId: people };
}

export function unfinishedComposeHref(eventId: string, personId: string | null): string {
  const base = `/marketing/campaigns/compose?audience=unfinished_checkouts&event=${encodeURIComponent(eventId)}`;
  return personId === null ? base : `${base}&people=${encodeURIComponent(personId)}`;
}
