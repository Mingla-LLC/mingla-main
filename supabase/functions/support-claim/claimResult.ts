// #4677 live support: reading claim_support_ticket's refusal.

/**
 * #4677: claim_support_ticket refuses with SQLSTATE PT409 `claimed_by_other`
 * (DETAIL: the holder's name) when another staff member holds the
 * conversation. Returns that name, or null for any other error.
 */
export function claimedByOther(
  err: { code?: string | null; message?: string | null; details?: string | null } | null,
): string | null {
  if (!err || err.code !== "PT409" || !String(err.message ?? "").includes("claimed_by_other")) return null;
  const name = String(err.details ?? "").trim();
  return name.length > 0 && !name.includes("@") ? name : "Someone else";
}
