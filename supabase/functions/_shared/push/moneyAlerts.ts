// #4931: alerts about a dispute or a money ticket are asked about again just before they leave the queue.
type Row = Record<string, unknown>;

/** Whether this person may still see the money this queued alert is about. Throws when that cannot be read, so it does not go. */
export async function moneyAlertTheirs(
  // deno-lint-ignore no-explicit-any
  admin: { rpc(name: string, args: Row): PromiseLike<{ data: unknown; error: any }> },
  row: Row,
): Promise<boolean> {
  const kept = row.category_key === "legacy_quiet_hours_push" ? (row.payload as { legacy?: Row } | null)?.legacy ?? {} : null;
  const kind = String(kept ? kept.type ?? kept.category_key : row.category_key);
  if (!/^(business\.(dispute|support)|admin\.dispute$)/.test(kind)) return true;
  const { data, error } = await admin.rpc("money_alert_theirs_v1", {
    p_user: row.user_id ?? null,
    p_kind: kind,
    p_brand: row.brand_id ?? kept?.brandId ?? kept?.brand_id ?? null,
    p_data: (kept ? kept.data ?? kept.payload : row.payload) ?? {},
  });
  // Before 20290325174931 there is no money ticket, and nothing to ask.
  if (error?.code === "PGRST202") return true;
  if (error || typeof data !== "boolean") throw new Error("money_access_unread");
  return data;
}
