// Issue #4270 (Wave 2) — "Brand and team" on a host card: the brand, once
// (photo, name, Open Brand group), the host's Mingla owners, and the brand's
// own team by name and role (never their email). Linking or unlinking the
// brand stays under Details ("Brand in Mingla").
import { BRAND_ROLE_WORDS, opsErrorWords } from "../../lib/opsModel";
import { Button } from "../ui/Button";
import { PageLink, SideLink } from "../ui/PanelStack";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] focus-visible:ring-offset-2";
const WORDS = "break-normal [overflow-wrap:normal] hyphens-none";

function initials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : String(name || "?").slice(0, 2)).toUpperCase();
}

/** The Brand group of a brand, on the Brand groups screen (#4452 §7.2). */
function brandGroupHref(brandId) {
  return brandId ? `#/brand-groups?brand=${encodeURIComponent(brandId)}` : "";
}

/**
 * `onOpenSide(kind, id)` (#4270 W7 rework, D-1): set inside the Brand group
 * panel. The brand then opens in that panel, and "Open Brand group" (which
 * would leave the panel for the same group) is not shown. Without it the
 * links are as before.
 */
export function HostTeamSection({ record, read, onOpenSide = null, moreBrands = 0 }) {
  const id = record?.id;
  const data = read?.data;
  const brand = data?.brand || null;
  const members = Array.isArray(data?.team?.brand_members) ? data.team.brand_members : [];
  // Seth 11 Dec: with no brand there is nothing to show (On Mingla says how it links); owners are in the header.
  if (!read?.loading && !(read?.error && !data) && !brand) return null;
  return (
    <section aria-labelledby={`host-team-${id}`} data-host-section="team" className="flex min-w-0 flex-col gap-2 border-t border-[var(--gray-200)] pt-3">
      <h3 id={`host-team-${id}`} className="text-[14px] font-semibold text-[var(--color-text-primary)]">{moreBrands > 0 ? "Main brand" : "Brand"}</h3>
      {read?.loading ? (
        <div role="status" className="h-11 animate-pulse rounded-lg bg-[var(--gray-100)]"><span className="sr-only">Loading the brand and team…</span></div>
      ) : read?.error && !data ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-[13px] text-[var(--color-error-700)]">
          <span className={`min-w-0 ${WORDS}`}>Couldn’t load the brand and team. {opsErrorWords(read.error)}</span>
          <Button variant="secondary" size="sm" className="min-h-11" onClick={read.retry}>Try again</Button>
        </div>
      ) : (
        <>
          {brand ? (
            <div data-host-brand="" className="flex min-w-0 flex-wrap items-center gap-3 rounded-xl border border-[var(--gray-200)] px-3 py-2">
              {brand.photo_url
                ? <img src={brand.photo_url} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover" />
                : <span aria-hidden="true" className="inline-grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[var(--color-brand-100)] text-[12px] font-bold text-[var(--color-brand-700)]">{initials(brand.name)}</span>}
              <span className="min-w-0 flex-1">
                {/* #4270 W7: on a page with a side panel the brand opens beside; elsewhere it is the plain link. */}
                {typeof onOpenSide === "function" ? (
                  <PageLink side={{ kind: "brand", id: brand.id }} href={`#/brands?brandId=${encodeURIComponent(brand.id)}`} onOpenSide={onOpenSide} className={`block text-[13.5px] font-semibold text-[var(--color-text-primary)] hover:underline ${WORDS} ${FOCUS}`} textClassName={`block text-[13.5px] font-semibold text-[var(--color-text-primary)] ${WORDS}`}>{brand.name}</PageLink>
                ) : (
                  <SideLink side={{ kind: "brand", id: brand.id }} href={`#/brands?brandId=${encodeURIComponent(brand.id)}`} className={`block text-[13.5px] font-semibold text-[var(--color-text-primary)] hover:underline ${WORDS} ${FOCUS}`}>{brand.name}</SideLink>
                )}
                {brand.slug && <span className="block text-[12px] text-[var(--color-text-tertiary)]">/{brand.slug}</span>}
              </span>
              <PageLink href={brandGroupHref(brand.id)} onOpenSide={onOpenSide} hide className={`inline-flex min-h-11 items-center rounded-lg px-2 text-[12.5px] font-semibold text-[var(--color-brand-700)] hover:bg-[var(--color-brand-50)] ${FOCUS}`}>Open Brand group</PageLink>
            </div>
          ) : (
            <p className={`rounded-xl bg-[var(--gray-100)] px-3 py-2 text-[13px] text-[var(--color-text-primary)] ${WORDS}`}>No brand linked yet.</p>
          )}
          {/* #4847 M27: a host can be on many brands; this block follows the main one and counts the rest. */}
          {brand && moreBrands > 0 && (
            <p data-host-more-brands="" data-help="A host can be on many Mingla brands. This shows the main brand, the one that decides Live. Open On Mingla at the top of the card to see them all."
              className={`text-[12px] text-[var(--color-text-tertiary)] ${WORDS}`}>
              Also on {moreBrands} more {moreBrands === 1 ? "brand" : "brands"}. See On Mingla at the top.
            </p>
          )}
          <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
            {brand && (
              <>
                <dt className="text-[var(--color-text-tertiary)]">Brand team</dt>
                <dd className="min-w-0">
                  {members.length ? (
                    <ul className="flex min-w-0 flex-col gap-1">
                      {members.map((m, i) => (
                        <li key={`${m.name}-${m.role}-${i}`} className={`text-[var(--color-text-primary)] ${WORDS}`}>
                          {m.name} <span className="text-[var(--color-text-tertiary)]">· {BRAND_ROLE_WORDS[m.role] || "Team"}</span>
                        </li>
                      ))}
                    </ul>
                  ) : <span className="text-[var(--color-text-tertiary)]">Nobody has joined the brand’s team yet.</span>}
                </dd>
              </>
            )}
          </dl>
        </>
      )}
    </section>
  );
}
