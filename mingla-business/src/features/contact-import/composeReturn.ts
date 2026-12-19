/**
 * #4962 — back to the composer with the "Who gets this?" sheet open: the saved
 * draft (when there was one) and Your Book's count before the import, so the
 * sheet can tick the people it added. Ids only; never contact details.
 */
export function composeReturnHref(draft: string | undefined, bookBefore: string | undefined): string {
  const query = ["openAudience=1"];
  if (draft !== undefined && /^[0-9a-f-]{36}$/i.test(draft)) query.unshift(`draft=${draft}`);
  if (bookBefore !== undefined && /^\d+$/.test(bookBefore)) query.push(`bookBefore=${bookBefore}`);
  return `/(tabs)/marketing/campaigns/compose?${query.join("&")}`;
}

/** #4962 — the CSV import, opened from the composer's "Who gets this?" sheet. */
export function composeImportHref(brandId: string, draft: string | null, bookBefore: number | null): string {
  const query = [`returnTo=compose`, `brandId=${encodeURIComponent(brandId)}`];
  if (draft !== null) query.push(`draft=${encodeURIComponent(draft)}`);
  if (bookBefore !== null && Number.isSafeInteger(bookBefore) && bookBefore >= 0) query.push(`bookBefore=${bookBefore}`);
  return `/(tabs)/people/import?${query.join("&")}`;
}

/** #4962 — Your Book's count before the import, read back from the return link. */
export function parseBookBefore(value: string | string[] | undefined): number | null {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : null;
}
