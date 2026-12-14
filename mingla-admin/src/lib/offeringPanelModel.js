// Seth 12 Dec (#4847): words and numbers for the offering side panel (components/offerings/OfferingPanel.jsx).
import { formatMoneyMinor } from "./moneyFormat.js";
import { offeringTypeLabel } from "./peopleSegments.js";

const STATE = {
  live: ["On sale", "bg-[var(--color-success-50)]/90 text-[var(--color-success-700)]"],
  upcoming: ["Upcoming", "bg-[var(--color-success-50)]/90 text-[var(--color-success-700)]"],
  draft: ["Draft", "bg-white/85 text-[var(--color-text-secondary)]"],
  past: ["Past", "bg-white/85 text-[var(--color-text-secondary)]"],
  ended: ["Ended", "bg-white/85 text-[var(--color-text-secondary)]"],
  cancelled: ["Cancelled", "bg-[var(--color-error-50)]/90 text-[var(--color-error-700)]"],
};

export function money(minor, currency) {
  if (minor == null || !currency) return "—";
  return formatMoneyMinor(minor, currency);
}

/** "Sat 14 Dec, 8:00 pm" in the offering's zone when known. */
export function when(iso, timeZone) {
  if (!iso) return "Not set";
  const d = new Date(iso);
  const opts = { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" };
  try { return d.toLocaleString("en-GB", timeZone ? { ...opts, timeZone } : opts); } catch { return d.toLocaleString("en-GB", opts); }
}

/** "14 Dec" */
export function dayChip(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** Everything the panel shows that is worked out, never invented: missing numbers stay 0 or "—". */
export function offerViewModel(b, ev, tickets, orders, rsvps) {
  const live = (tickets || []).filter((t) => !t.deleted_at);
  const bucket = String(b?.lifecycle_bucket || b?.status || "");
  const [stateLabel, stateTone] = STATE[bucket] || [bucket ? bucket.replace(/_/g, " ") : "Unknown", "bg-white/85 text-[var(--color-text-secondary)]"];
  const sum = orders?.summary || {};
  const counts = rsvps?.counts || {};
  const sold = Number(sum.ticket_count ?? live.reduce((n, t) => n + (Number(t.sold_count) || 0), 0)) || 0;
  const unlimited = live.some((t) => t.is_unlimited);
  const capTotal = b?.event_type === "rsvp" ? Number(b?.rsvp_capacity) || 0 : unlimited ? 0 : live.reduce((n, t) => n + (Number(t.quantity_total) || 0), 0);
  const paid = live.filter((t) => !t.is_free).map((t) => Number(t.price_cents) || 0);
  return {
    typeLabel: offeringTypeLabel(b?.event_type),
    stateLabel: stateLabel.charAt(0).toUpperCase() + stateLabel.slice(1),
    stateTone,
    sold,
    gross: sum.gross_cents ?? null,
    refunded: Number(sum.refunded_cents) || 0,
    paidOrders: Number(sum.paid_count) || 0,
    going: Number(counts.going ?? counts.confirmed_attending) || 0,
    waitlisted: Number(counts.waitlisted) || 0,
    pending: Number(counts.pending) || 0,
    capacityLine: capTotal > 0 ? `of ${capTotal}` : "",
    priceLine: (cur) => {
      if (b?.event_type === "rsvp") return "Free RSVP";
      if (b?.pricing_mode === "whole" && b?.whole_price_cents != null) return money(b.whole_price_cents, cur);
      if (live.length === 0) return "No tickets yet";
      if (paid.length === 0) return "Free";
      const lo = Math.min(...paid);
      const hi = Math.max(...paid);
      return lo === hi ? money(lo, cur) : `${money(lo, cur)} – ${money(hi, cur)}`;
    },
  };
}
