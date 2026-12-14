// Seth 12 Dec (#4847): one tabbed section on the host card, Brands · Offerings · Venues, for everything
// linked to the host's account: every brand they are on (linked or on the team), every offering (event,
// experience, trip) across those brands, and the brands' venues plus places linked by hand. A brand or an
// offering opens in a panel beside the card. #4847 B1: a fourth tab, Library (components/crm/HostLibraryTab), so the
// box always shows on a host card.
import { useEffect, useMemo, useState } from "react";
import { hostBrands, mergeOfferings, mergeVenues } from "../../lib/hostBrandsModel";
import { listOfferingsBoard } from "../../services/offeringsService";
import { listVenues } from "../../services/venuesService";
import { offeringState, soldOrGoing } from "../../lib/peopleSegments";
import { formatDate } from "../../lib/formatters";
import { sideHref } from "../../lib/panelStack";
import { Badge } from "../ui/Badge";
import { HostLibraryTab } from "./HostLibraryTab";
import { useHostLibrary } from "../../hooks/useHostLibrary";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] focus-visible:ring-offset-2";
const PER_BRAND = 20;
const ROW = `flex min-h-9 w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left hover:bg-[var(--gray-50)] ${FOCUS}`;
const TITLE = "block truncate text-[12.5px] font-semibold text-[var(--color-text-primary)]";
const SUB = "block truncate text-[11px] text-[var(--color-text-tertiary)]";
const LIST = "flex max-h-56 min-w-0 flex-col divide-y divide-[var(--gray-100)] overflow-y-auto";
const EMPTY = "px-3 py-2.5 text-[12px] text-[var(--color-text-tertiary)]";

export function HostBrandsOfferings({ record, links, onOpenSide = null, disabled = false, initialTab = "brands" }) {
  const brands = useMemo(() => hostBrands(links, record), [links, record]);
  const places = useMemo(() => (Array.isArray(links) ? links : []).filter((l) => l?.kind === "place"), [links]);
  const key = brands.map((b) => b.id).join(",");
  const [tab, setTab] = useState(initialTab);
  const library = useHostLibrary(record?.id);
  const [state, setState] = useState({ key: null, error: "", offerings: [], moreOfferings: 0, perVenue: [] });
  useEffect(() => {
    let live = true;
    Promise.all(brands.map((brand) => Promise.all([
      listOfferingsBoard("all", { page: 0, pageSize: PER_BRAND, filters: { show: "all" } }, brand.id),
      listVenues({ filters: { brand_id: brand.id }, page: 0, pageSize: 50 }),
    ]).then(([o, v]) => ({ brand, offerings: o?.rows || [], total: Number(o?.total) || 0, venues: v?.rows || [] }))))
      .then((all) => {
        if (!live) return;
        setState({
          key, error: "",
          offerings: mergeOfferings(all.map((x) => ({ brand: x.brand, rows: x.offerings }))),
          moreOfferings: all.reduce((n, x) => n + Math.max(0, x.total - x.offerings.length), 0),
          perVenue: all.map((x) => ({ brand: x.brand, rows: x.venues })),
        });
      }, (e) => { if (live) setState({ key, error: e?.message || "Couldn't load.", offerings: [], moreOfferings: 0, perVenue: [] }); });
    return () => { live = false; };
    // brands is derived from key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const venues = useMemo(() => mergeVenues(state.perVenue, places), [state.perVenue, places]);
  const loading = state.key !== key;
  const open = (kind, id) => (typeof onOpenSide === "function" ? onOpenSide(kind, id) : window.location.assign(sideHref({ kind, id })));
  const tabs = [
    ["brands", "Brands", brands.length],
    ["offerings", "Offerings", loading ? null : state.offerings.length + state.moreOfferings],
    ["venues", "Venues", loading ? null : venues.length],
    ["library", "Library", library.loading ? null : library.files.length],
  ];
  return (
    <section aria-label="Brands, offerings, venues and library" data-host-section="brands-offerings" className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
      <div role="tablist" aria-label="On Mingla" className="flex min-w-0 gap-1 border-b border-[var(--gray-200)] bg-[var(--color-background-secondary)] p-1">
        {tabs.map(([id, label, n]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} data-host-tab={id} onClick={() => setTab(id)} tabIndex={tab === id ? 0 : -1}
            onKeyDown={(e) => {
              if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
              e.preventDefault();
              const i = tabs.findIndex((t) => t[0] === tab);
              setTab(tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length][0]);
            }}
            className={`inline-flex h-7 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[12.5px] font-semibold transition-colors max-sm:h-11 ${tab === id ? "bg-[var(--color-background-primary)] text-[var(--color-text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.08)]" : "text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)]"} ${FOCUS}`}>
            {label}{n !== null && <span className="rounded-full max-[359.98px]:hidden bg-[var(--gray-100)] px-1.5 text-[10.5px] font-semibold tabular-nums text-[var(--color-text-secondary)]">{n}</span>}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="min-w-0">
        {tab === "brands" && (brands.length === 0 ? (
          <p className={EMPTY}>No brand on Mingla yet.</p>
        ) : (
          <ul className={LIST}>
            {brands.map((b) => (
              <li key={b.id} className="min-w-0">
                <button type="button" data-host-brand={b.id} onClick={() => open("brand", b.id)} className={ROW}>
                  <span className="min-w-0 flex-1">
                    <span className={TITLE}>{b.name}</span>
                    <span className={SUB}>{[b.main ? "Main brand" : "", b.role ? `On the team · ${b.role}` : ""].filter(Boolean).join(" · ") || "Linked"}</span>
                  </span>
                  {b.live && <Badge variant="success">Live</Badge>}
                </button>
              </li>
            ))}
          </ul>
        ))}
        {tab === "library" && <HostLibraryTab record={record} library={library} disabled={disabled} open={open} />}
        {(tab === "offerings" || tab === "venues") && loading && (
          <div role="status" className="p-2"><span className="sr-only">Loading…</span><div className="h-8 animate-pulse rounded-md bg-[var(--gray-100)]" /></div>
        )}
        {(tab === "offerings" || tab === "venues") && !loading && state.error && <p className="px-3 py-2.5 text-[12px] text-[var(--color-error-700)]">Couldn't load. {state.error}</p>}
        {tab === "offerings" && !loading && !state.error && (state.offerings.length === 0 ? (
          <p className={EMPTY}>No events, experiences or trips yet.</p>
        ) : (
          <ul className={LIST}>
            {state.offerings.map((o) => {
              const st = offeringState(o.state);
              return (
                <li key={o.id} className="min-w-0">
                  <button type="button" data-host-offering={o.id} onClick={() => open("offering", o.id)} className={ROW}>
                    <span className="min-w-0 flex-1">
                      <span className={TITLE}>{o.title || "Untitled"}</span>
                      <span className={SUB}>{[brands.length > 1 ? o.brand_name : "", o.start_at ? formatDate(o.start_at) : "", soldOrGoing(o)].filter(Boolean).join(" · ")}</span>
                    </span>
                    <Badge variant={st.variant}>{st.label}</Badge>
                  </button>
                </li>
              );
            })}
            {state.moreOfferings > 0 && <li className="px-3 py-1.5 text-[11px] text-[var(--color-text-tertiary)]">Plus {state.moreOfferings} older. Open a brand to see them all.</li>}
          </ul>
        ))}
        {tab === "venues" && !loading && !state.error && (venues.length === 0 ? (
          <p className={EMPTY}>No venues yet.</p>
        ) : (
          <ul className={LIST}>
            {venues.map((v) => (
              <li key={v.id} className="min-w-0">
                {v.source === "brand" ? (
                  <a href={`#/brands?tab=venues&venueId=${encodeURIComponent(v.id)}`} data-host-venue={v.id} className={ROW}>
                    <span className="min-w-0 flex-1">
                      <span className={TITLE}>{v.name}</span>
                      <span className={SUB}>{[v.city, brands.length > 1 ? v.brand_name : ""].filter(Boolean).join(" · ")}</span>
                    </span>
                  </a>
                ) : (
                  <span data-host-venue={v.id} className={`${ROW} hover:bg-transparent`} data-help="A place linked to this card by hand. It is in Mingla's place list, not one of their brands' venues.">
                    <span className="min-w-0 flex-1">
                      <span className={TITLE}>{v.name}</span>
                      <span className={SUB}>{[v.city, "Linked place"].filter(Boolean).join(" · ")}</span>
                    </span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        ))}
      </div>
    </section>
  );
}
