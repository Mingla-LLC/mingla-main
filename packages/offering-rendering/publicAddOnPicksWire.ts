/**
 * issue #3281 — the wire half of the public page's add-on picks: the shape and
 * the `addOns` query param that carries them into checkout. It imports nothing
 * at runtime, so the eager link helpers (Host web publicUrls) can use it
 * without pulling the cart helpers into the boot payload.
 *
 * Format: `ticketId:addOnId:qty`, comma separated. Ids are uuids (no ':' or
 * ','), so nothing needs escaping beyond the one `encodeURIComponent` the
 * caller applies to the whole value.
 */

import type { CheckoutAddOnRequest } from "./ticketCheckoutContract";

/** ticket / package / option id → the add-ons picked on it. */
export type PublicAddOnPicks = Readonly<Record<string, readonly CheckoutAddOnRequest[]>>;

const ID = /^[A-Za-z0-9_-]+$/;

/** `ticketId:addOnId:qty,…`; empty when nothing is picked. */
export function encodeAddOnPicks(picks: PublicAddOnPicks | null | undefined): string {
  if (picks == null) return "";
  const parts: string[] = [];
  const ticketIds = Object.keys(picks).sort();
  for (const ticketId of ticketIds) {
    if (!ID.test(ticketId)) continue;
    const list = picks[ticketId] ?? [];
    for (const entry of list) {
      const q = Math.floor(entry.quantity);
      if (!ID.test(entry.addOnId) || !(q > 0)) continue;
      parts.push(ticketId + ":" + entry.addOnId + ":" + q);
    }
  }
  return parts.join(",");
}

/** The inverse of encodeAddOnPicks; anything malformed is dropped. */
export function decodeAddOnPicks(raw: string | null | undefined): Record<string, CheckoutAddOnRequest[]> {
  const out: Record<string, CheckoutAddOnRequest[]> = {};
  if (typeof raw !== "string" || raw.length === 0) return out;
  for (const part of raw.split(",")) {
    const bits = part.split(":");
    if (bits.length !== 3) continue;
    const ticketId = bits[0];
    const addOnId = bits[1];
    const q = Number.parseInt(bits[2], 10);
    if (!ID.test(ticketId) || !ID.test(addOnId) || !Number.isFinite(q) || q <= 0) continue;
    const list = out[ticketId] ?? [];
    if (list.some((entry) => entry.addOnId === addOnId)) continue;
    list.push({ addOnId, quantity: q });
    list.sort((a, b) => a.addOnId.localeCompare(b.addOnId));
    out[ticketId] = list;
  }
  return out;
}
