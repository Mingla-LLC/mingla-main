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
