/**
 * #4736 rework 5 — same-country reconnect: revive, replace, or stop.
 *
 *   create_new — Mingla deleted this account at the partner (local proof), or
 *                the partner itself says it is gone (resource_missing /
 *                deleted:true);
 *   reuse      — the account is live (or attached and the answer is unknown,
 *                as before #4736): main's reactivation keeps the SAME account,
 *                so a verified host whose disconnect the partner refused gets
 *                it back;
 *   unknown    — a DETACHED account we did not delete and the partner gives
 *                no clear answer (e.g. a bare 403 account_invalid): 502, never
 *                a silent new account.
 */
import { isGoneStripeAccount } from "./changeCountry.ts";

export type SameCountryReuse = "reuse" | "create_new" | "unknown";

export async function decideSameCountryReuse(input: {
  detached: boolean;
  /** rowMarkedDeletedByMingla(row): the mark is about THIS account (rework 7). */
  markedDeleted: boolean;
  deletedByUs: () => Promise<boolean>;
  retrieve: () => Promise<unknown>;
}): Promise<SameCountryReuse> {
  if (input.markedDeleted) return "create_new";
  if (await input.deletedByUs()) return "create_new";
  try {
    return isGoneStripeAccount(await input.retrieve()) ? "create_new" : "reuse";
  } catch (error) {
    if (isGoneStripeAccount(error)) return "create_new";
    return input.detached ? "unknown" : "reuse";
  }
}
