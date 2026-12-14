// Seth 12 Dec (#4847): an offering (event, experience, trip, RSVP) in a side panel, compact and complete:
// cover, title, brand, state, the key facts, sales or RSVPs, tickets, dates, recent orders, trip days or
// experience stops, tags and the description. Reads the same sources as the Offerings page
// (pages/OfferingDetailView.jsx); "Open full page" goes there for actions.
import { useEffect, useState } from "react";
import { CalendarDays, MapPin, Ticket, Users, Wallet, Clock, Globe } from "lucide-react";
import { supabase } from "../../lib/supabase";
import {
  getOffering, getTicketTypes, getEventDates, listEventOrders, listEventRsvps, getTripDetail, getExperienceDetail,
} from "../../services/offeringsService";
import { formatMoneyMinor } from "../../lib/moneyFormat";
import { offerViewModel, money, when, dayChip } from "../../lib/offeringPanelModel";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] focus-visible:ring-offset-2";
const LABEL = "text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--color-text-tertiary)]";
const CARD = "rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)]";

async function load(id) {
  const b = await getOffering(id);
  if (!b) return { missing: true };
  const type = b.event_type || "event";
  const ev = await supabase.from("events").select("cover_media_url,cover_media_alt,timezone,online_url,is_online,party_types,vibe_tags,music_genres,organiser_contact").eq("id", id).maybeSingle();
  const [tickets, dates, orders, rsvps, trip, exp] = await Promise.all([
    type === "rsvp" ? [] : getTicketTypes(id).catch(() => []),
    getEventDates(id).catch(() => []),
    type === "rsvp" ? null : listEventOrders(id, { pageSize: 5 }).catch(() => null),
    type === "rsvp" ? listEventRsvps(id, { pageSize: 1 }).catch(() => null) : null,
    type === "trip" ? getTripDetail(id).catch(() => null) : null,
    type === "experience" ? getExperienceDetail(id).catch(() => null) : null,
  ]);
  return { b, ev: ev.data || {}, tickets, dates, orders, rsvps, trip, exp };
}

function Fact({ icon, label, children }) {
  return (
    <div className="flex min-w-0 items-start gap-2 px-3 py-2">
      <span aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--color-text-tertiary)] [&>svg]:h-3.5 [&>svg]:w-3.5">{icon}</span>
      <span className="min-w-0">
        <span className={`block ${LABEL}`}>{label}</span>
        <span className="block break-words text-[12.5px] font-medium text-[var(--color-text-primary)]">{children}</span>
      </span>
    </div>
  );
}

function Stat({ label, value, sub }) {
  return (
    <div className="flex min-w-0 flex-col px-3 py-2">
      <span className={LABEL}>{label}</span>
      <span className="truncate text-[17px] font-semibold tabular-nums text-[var(--color-text-primary)]">{value}</span>
      {sub && <span className="truncate text-[11px] text-[var(--color-text-tertiary)]">{sub}</span>}
    </div>
  );
}

export function OfferingPanel({ offeringId, onOpenSide = null }) {
  const [st, setSt] = useState({ id: null, data: null, error: "" });
  const [more, setMore] = useState(false);
  useEffect(() => {
    let live = true;
    load(offeringId).then((data) => live && setSt({ id: offeringId, data, error: "" }), (e) => live && setSt({ id: offeringId, data: null, error: e?.message || "Couldn't load this offering." }));
    return () => { live = false; };
  }, [offeringId]);
  if (st.id !== offeringId) {
    return <div role="status" className="flex flex-col gap-2"><span className="sr-only">Loading…</span><div className="aspect-[16/9] animate-pulse rounded-xl bg-[var(--gray-100)]" /><div className="h-5 w-2/3 animate-pulse rounded bg-[var(--gray-100)]" /><div className="h-20 animate-pulse rounded-xl bg-[var(--gray-100)]" /></div>;
  }
  if (st.error) return <p className="text-[13px] text-[var(--color-error-700)]">{st.error}</p>;
  if (st.data?.missing) return <p className="text-[13px] text-[var(--color-text-tertiary)]">This offering is no longer here.</p>;
  const { b, ev, tickets, dates, orders, rsvps, trip, exp } = st.data;
  const v = offerViewModel(b, ev, tickets, orders, rsvps);
  const cur = b.currency;
  const upcoming = dates.filter((d) => !d.start_at || new Date(d.start_at) >= new Date()).slice(0, 6);
  const openBrand = () => (typeof onOpenSide === "function" && b.brand_id ? onOpenSide("brand", b.brand_id) : null);
  const tags = [...(ev.party_types || []), ...(ev.vibe_tags || []), ...(ev.music_genres || [])].filter(Boolean).slice(0, 10);
  return (
    <article data-offering-panel-body="" className="flex min-w-0 flex-col gap-3">
      {/* Cover with the state on it */}
      <div className="relative overflow-hidden rounded-xl bg-[var(--gray-100)]">
        {ev.cover_media_url
          ? <img src={ev.cover_media_url} alt={ev.cover_media_alt || ""} className="aspect-[16/9] w-full object-cover" />
          : <div className="flex h-14 w-full items-center justify-end px-3 text-[11.5px] text-[var(--color-text-tertiary)]">No cover yet</div>}
        <span className="absolute left-2 top-2 flex gap-1">
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold backdrop-blur ${v.stateTone}`}>{v.stateLabel}</span>
          {b.visibility && b.visibility !== "public" && <span className="rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-semibold text-white backdrop-blur">{b.visibility}</span>}
        </span>
      </div>

      {/* Title block */}
      <header className="flex min-w-0 flex-col gap-0.5">
        <span className={LABEL}>{v.typeLabel}</span>
        <h3 className="text-[18px] font-semibold leading-snug text-[var(--color-text-primary)]">{b.title || "Untitled"}</h3>
        <span className="text-[12.5px] text-[var(--color-text-secondary)]">
          by {typeof onOpenSide === "function" && b.brand_id
            ? <button type="button" onClick={openBrand} className={`font-semibold text-[var(--color-text-primary)] underline-offset-2 hover:underline ${FOCUS}`}>{b.brand_name || "a brand"}</button>
            : <span className="font-semibold">{b.brand_name || "a brand"}</span>}
          {b.brand_city ? ` · ${b.brand_city}` : ""}
        </span>
      </header>

      {/* The numbers */}
      <div className={`grid grid-cols-3 divide-x divide-[var(--gray-200)] ${CARD}`}>
        {b.event_type === "rsvp" ? (
          <>
            <Stat label="Going" value={v.going} sub={v.capacityLine} />
            <Stat label="Waitlist" value={v.waitlisted} />
            <Stat label="Pending" value={v.pending} />
          </>
        ) : (
          <>
            <Stat label="Sold" value={v.sold} sub={v.capacityLine} />
            <Stat label="Gross" value={money(v.gross, cur)} sub={v.refunded ? `−${money(v.refunded, cur)} refunded` : ""} />
            <Stat label="Orders" value={v.paidOrders} />
          </>
        )}
      </div>

      {/* Key facts */}
      <div className={`grid grid-cols-2 divide-y divide-[var(--gray-200)] ${CARD} [&>*:nth-child(odd)]:border-r [&>*:nth-child(odd)]:border-[var(--gray-200)]`}>
        <Fact icon={<CalendarDays />} label="When">{b.schedule_line || when(b.next_start_at || b.master_start_at, ev.timezone)}</Fact>
        <Fact icon={<MapPin />} label="Where">{ev.is_online ? "Online" : b.location_text || b.destination_text || b.city || "Not set"}</Fact>
        <Fact icon={<Ticket />} label="Price">{v.priceLine(cur)}</Fact>
        <Fact icon={<Users />} label="Capacity">{v.capacityLine || "Unlimited"}</Fact>
        <Fact icon={<Clock />} label="Booking">{b.bookings_closed ? "Closed" : b.booking_deadline ? `Until ${when(b.booking_deadline, ev.timezone)}` : "Open"}</Fact>
        <Fact icon={<Wallet />} label="Refunds">{b.refund_policy ? String(b.refund_policy).replace(/_/g, " ") : "Not set"}</Fact>
        {b.published_at && <Fact icon={<Globe />} label="Published">{when(b.published_at)}</Fact>}
        {b.upcoming_count > 1 && <Fact icon={<CalendarDays />} label="Dates ahead">{b.upcoming_count}</Fact>}
      </div>

      {/* Tickets */}
      {tickets.length > 0 && (
        <section className="flex flex-col gap-1">
          <span className={LABEL}>Tickets · {tickets.filter((t) => !t.deleted_at).length}</span>
          <ul className={`divide-y divide-[var(--gray-200)] ${CARD}`}>
            {tickets.filter((t) => !t.deleted_at).map((t) => (
              <li key={t.id} className="flex min-w-0 items-center gap-2 px-3 py-2 text-[12.5px]">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-[var(--color-text-primary)]">{t.name}</span>
                  <span className="block truncate text-[11px] text-[var(--color-text-tertiary)]">
                    {[t.is_hidden && "Hidden", t.is_disabled && "Off", t.requires_approval && "Needs approval", t.sale_end_at && `Sales end ${dayChip(t.sale_end_at)}`].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <span className="shrink-0 tabular-nums text-[var(--color-text-secondary)]">{Number(t.sold_count) || 0}{t.is_unlimited ? "" : `/${t.quantity_total ?? "—"}`}</span>
                <span className="w-20 shrink-0 text-right font-semibold tabular-nums">{t.is_free ? "Free" : formatMoneyMinor(t.price_cents, t.currency || cur)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Dates */}
      {upcoming.length > 1 && (
        <section className="flex flex-col gap-1">
          <span className={LABEL}>Coming dates</span>
          <div className="flex flex-wrap gap-1.5">
            {upcoming.map((d) => <span key={d.id} className="rounded-md border border-[var(--gray-200)] px-2 py-1 text-[11.5px] font-medium tabular-nums">{dayChip(d.start_at)}</span>)}
          </div>
        </section>
      )}

      {/* Trip / experience */}
      {trip && (
        <section className="flex flex-col gap-1">
          <span className={LABEL}>Trip · {trip.days.length} days · {trip.inclusions.length} included</span>
          <ol className={`divide-y divide-[var(--gray-200)] ${CARD}`}>
            {trip.days.slice(0, 6).map((d) => <li key={d.id} className="truncate px-3 py-1.5 text-[12.5px]"><b>Day {d.ordinal}</b> · {d.title || d.name || ""}</li>)}
          </ol>
        </section>
      )}
      {exp && exp.stops.length > 0 && (
        <section className="flex flex-col gap-1">
          <span className={LABEL}>Stops · {exp.stops.length}</span>
          <ol className={`divide-y divide-[var(--gray-200)] ${CARD}`}>
            {exp.stops.slice(0, 8).map((s, i) => <li key={s.id} className="truncate px-3 py-1.5 text-[12.5px]"><b>{i + 1}.</b> {s.name || s.title || s.place_name || "Stop"}</li>)}
          </ol>
        </section>
      )}

      {/* Recent orders (no buyer contact details here) */}
      {orders?.rows?.length > 0 && (
        <section className="flex flex-col gap-1">
          <span className={LABEL}>Recent orders · {orders.total}</span>
          <ul className={`divide-y divide-[var(--gray-200)] ${CARD}`}>
            {orders.rows.map((o) => (
              <li key={o.order_id} className="flex min-w-0 items-center gap-2 px-3 py-1.5 text-[12.5px]">
                <span className="min-w-0 flex-1 truncate">{o.buyer_name || "A buyer"}<span className="text-[var(--color-text-tertiary)]"> · {o.ticket_count ?? o.quantity ?? ""} {o.is_door_sale ? "· door" : ""}</span></span>
                <span className="shrink-0 text-[11px] text-[var(--color-text-tertiary)]">{dayChip(o.created_at)}</span>
                <span className="w-20 shrink-0 text-right font-semibold tabular-nums">{money(o.total_cents, o.currency || cur)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {tags.map((t) => <span key={t} className="rounded-full bg-[var(--gray-100)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-text-secondary)]">{String(t).replace(/_/g, " ")}</span>)}
        </div>
      )}

      {b.description && (
        <section className="flex flex-col gap-1">
          <span className={LABEL}>About</span>
          <p className={`whitespace-pre-line text-[12.5px] leading-relaxed text-[var(--color-text-secondary)] ${more ? "" : "line-clamp-4"}`}>{b.description}</p>
          {String(b.description).length > 220 && <button type="button" onClick={() => setMore((m) => !m)} className={`self-start text-[12px] font-semibold underline-offset-2 hover:underline ${FOCUS}`}>{more ? "Less" : "More"}</button>}
        </section>
      )}
    </article>
  );
}
