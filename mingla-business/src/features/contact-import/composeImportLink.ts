/**
 * #4962 — the composer's side of the import round trip (the import page's side
 * is composeReturn.ts). Two files so neither route's chunk shares a module with
 * the other, which would move it into the eager web chunk.
 */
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
