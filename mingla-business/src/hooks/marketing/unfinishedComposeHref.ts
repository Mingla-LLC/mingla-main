/**
 * #4928 S4 — `/marketing/campaigns/compose?audience=unfinished:{eventId}[&people={unfinishedId}]`,
 * read back by parseUnfinishedComposeParams (unfinishedComposeParams.ts).
 */
/** The ONE builder of the Message composer link (round-trips through parseUnfinishedComposeParams). */
export function unfinishedComposeHref(eventId: string, personId: string | null): string {
  const base = `/marketing/campaigns/compose?audience=unfinished:${encodeURIComponent(eventId)}`;
  return personId === null ? base : `${base}&people=${encodeURIComponent(personId)}`;
}
