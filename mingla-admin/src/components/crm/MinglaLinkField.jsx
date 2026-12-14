import { useEffect, useRef, useState } from "react";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { CONTROL_CLASS, Segmented } from "./fields";
import { loadErrorWords } from "../../lib/crmModel";
import { TEAM_HELP, linkList, sourceWords } from "../../lib/cardLinksModel";
import { linkSearch } from "../../services/crmService";
import { SideLink } from "../ui/PanelStack";

const KINDS = [
  { value: "brand", label: "Brand" },
  { value: "place", label: "Place" },
];
const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-500)]";
const SMALL = `inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-md px-1.5 text-[12px] font-semibold text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)] disabled:opacity-50 max-sm:h-11 ${FOCUS}`;

/**
 * #4847 M27: the search for a Mingla brand or place, on its own. `onPick(kind, row)` resolves to true when
 * the link was saved (the search then clears); `onCancel` closes it.
 */
export function LinkSearch({ disabled = false, saving = false, onPick, onCancel = null, defaultKind = "brand" }) {
  const [kind, setKind] = useState(defaultKind);
  const [query, setQuery] = useState("");
  // The answer to one search, remembered with the question it answers, so a
  // slow reply to an earlier question is never shown for a later one.
  const [answer, setAnswer] = useState({ key: "", results: [], error: "" });
  const [attempt, setAttempt] = useState(0);
  const inputRef = useRef(null);

  const term = query.trim();
  const askKey = term.length >= 2 ? `${kind}:${term}:${attempt}` : "";
  useEffect(() => {
    if (!askKey) return undefined;
    let live = true;
    const t = setTimeout(() => {
      linkSearch(kind, term).then(
        (data) => {
          if (live) setAnswer({ key: askKey, results: Array.isArray(data?.results) ? data.results : [], error: "" });
        },
        (err) => {
          if (live) setAnswer({ key: askKey, results: [], error: loadErrorWords(err) });
        }
      );
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [askKey, kind, term]);
  const search = !askKey
    ? { state: "idle", results: [], error: "" }
    : answer.key !== askKey
      ? { state: "loading", results: [], error: "" }
      : { state: answer.error ? "error" : "done", results: answer.results, error: answer.error };

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const pick = async (row) => {
    const ok = await onPick(kind, row);
    if (ok) setQuery("");
  };

  return (
    <div data-link-search="" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented label="Search for" options={KINDS} value={kind} onChange={setKind} disabled={saving} />
        {onCancel && (
          <Button variant="ghost" size="sm" className="max-sm:h-11" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
      <input
        ref={inputRef}
        type="text"
        value={query}
        maxLength={80}
        disabled={disabled || saving}
        onChange={(e) => setQuery(e.target.value)}
        aria-label={kind === "brand" ? "Search Mingla brands" : "Search Mingla places"}
        placeholder={kind === "brand" ? "Type a brand name" : "Type a place name"}
        className={CONTROL_CLASS}
      />
      <div aria-live="polite">
        {term.length < 2 && <p className="text-xs text-[var(--color-text-tertiary)]">Type 2 or more letters to search.</p>}
        {search.state === "loading" && (
          <div className="flex items-center gap-2 text-xs text-[var(--color-text-tertiary)]">
            <Spinner size="sm" /> Searching…
          </div>
        )}
        {search.state === "error" && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-error-700)]">
            <span>{search.error}</span>
            <Button variant="secondary" size="sm" className="max-sm:h-11" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </Button>
          </div>
        )}
        {search.state === "done" && search.results.length === 0 && (
          <p className="text-xs text-[var(--color-text-tertiary)]">Nothing found. Check the spelling, or leave it unlinked for now.</p>
        )}
      </div>
      {search.state === "done" && search.results.length > 0 && (
        <ul className="flex flex-col gap-1">
          {search.results.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                disabled={disabled || saving}
                onClick={() => pick(row)}
                className={`flex min-h-10 w-full cursor-pointer flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--gray-200)] px-3 py-1.5 text-left text-sm hover:bg-[var(--gray-50)] disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS}`}
              >
                <span className="min-w-0 break-words text-[var(--color-text-primary)]">
                  <b>{row.name}</b>
                  {row.city ? <span className="text-[var(--color-text-tertiary)]"> · {row.city}</span> : null}
                </span>
                {kind === "brand" && (row.is_live ? <Badge variant="success">Live</Badge> : <Badge variant="default">No public listing yet</Badge>)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * #4847 M27: every brand and place on the card, compact. A brand read from Mingla (the host is on its team)
 * shows "On the team" and has no Remove. Remove asks a short reason in place.
 */
export function CardLinksList({ links, disabled = false, busy = "", onSetMain, onRemove, onLinkTeam = null }) {
  const rows = linkList(links);
  const [asking, setAsking] = useState(null); // the link whose Remove asks a reason
  const [reason, setReason] = useState("");
  if (rows.length === 0) return <p className="text-[12.5px] text-[var(--color-text-tertiary)]">No brand or place linked yet.</p>;
  return (
    <ul data-card-links="" className="flex flex-col divide-y divide-[var(--gray-200)] rounded-lg border border-[var(--gray-200)]">
      {rows.map((l) => {
        const key = l.id || `${l.kind}:${l.target_id}`;
        const team = (Array.isArray(l.sources) ? l.sources : [l.source]).includes("team");
        const words = sourceWords(l);
        const also = Array.isArray(l.also_on) ? l.also_on : [];
        return (
          <li key={key} data-card-link={l.kind} data-link-source={l.source || ""} className="flex min-w-0 flex-col gap-1 px-2 py-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="rounded bg-[var(--gray-100)] px-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]">{l.kind === "brand" ? "Brand" : "Place"}</span>
              <b className="min-w-0 break-words text-[13px] text-[var(--color-text-primary)]">{l.name || "No longer in Mingla"}</b>
              {l.city ? <span className="text-[12px] text-[var(--color-text-tertiary)]">· {l.city}</span> : null}
              {l.kind === "brand" && l.is_live ? <Badge variant="success">Live</Badge> : null}
              {l.is_main ? (
                <span data-link-main="" data-help={l.kind === "brand" ? "The main brand decides Live: the card moves to Live once it has a public listing." : "The main place of this card."}
                  className="rounded-full bg-[var(--color-brand-50)] px-1.5 text-[11px] font-semibold text-[var(--color-brand-700)]">Main</span>
              ) : null}
            </div>
            {(words || also.length > 0) && (
              <p className="min-w-0 break-words text-[11.5px] text-[var(--color-text-tertiary)]">
                {words && <span data-help={team ? TEAM_HELP : undefined}>{words}</span>}
                {words && also.length > 0 ? " · " : ""}
                {also.length > 0 && (
                  <span data-link-also-on="" data-help="Another card is linked to this too. That is normal when a brand has several hosts on its team.">
                    Also on{" "}
                    {also.slice(0, 2).map((o, i) => (
                      <span key={o.record_id}>
                        {i > 0 ? ", " : ""}
                        <SideLink side={{ kind: o.pipeline === "creators" ? "creator" : "host", id: o.record_id }} className={`underline ${FOCUS}`}>{o.name}</SideLink>
                      </span>
                    ))}
                    {also.length > 2 ? ` and ${also.length - 2} more` : ""}
                  </span>
                )}
              </p>
            )}
            {asking && asking === l.id ? (
              <form className="flex min-w-0 flex-wrap items-center gap-1"
                onSubmit={async (e) => { e.preventDefault(); const ok = await onRemove(l, reason.trim()); if (ok) { setAsking(null); setReason(""); } }}>
                <input autoFocus aria-label="Why remove it?" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why remove it?"
                  className={`${CONTROL_CLASS} !h-8 min-w-0 flex-1 text-[12.5px]`} />
                <button type="submit" disabled={disabled || !reason.trim() || busy === l.id} className={SMALL}>Remove</button>
                <button type="button" onClick={() => { setAsking(null); setReason(""); }} className={SMALL}>Cancel</button>
              </form>
            ) : (
              <div className="flex flex-wrap items-center gap-0.5">
                {!l.is_main && l.id && (
                  <button type="button" disabled={disabled || !!busy} onClick={() => onSetMain(l)} className={SMALL}
                    data-help={l.kind === "brand" ? "Make this the main brand. The main brand decides Live; the stage follows it as for any brand link." : "Make this the main place."}>Make main</button>
                )}
                {!l.id && team && l.kind === "brand" && onLinkTeam && (
                  <button type="button" disabled={disabled || !!busy} onClick={() => onLinkTeam(l)} className={SMALL}
                    data-help="Link this brand to the card too. It becomes the main brand if the card has none, or if it has a public listing and the main one doesn't.">Link</button>
                )}
                {l.id && l.removable !== false && (
                  <button type="button" disabled={disabled || !!busy} onClick={() => { setAsking(l.id); setReason(""); }} className={SMALL}
                    data-help="Take this link off the card. You'll say why; it goes into History.">Remove</button>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Hosts only: the brands and places a pipeline record is linked to in Mingla. With `onAdd` / `onRemove` /
 * `onSetMain` (#4847 M27) it lists every link (and every brand the host is on the team of) and adds more;
 * without them it keeps the older one-brand, one-place form that saves through `onSave` (brand_id /
 * place_pool_id). Linking a brand can move the card by itself (to Setting up after a demo Yes, or to Live
 * when the brand has a public listing).
 */
export function MinglaLinkField({ record, links, disabled = false, saving = false, onSave, startOpen = false, onAdd = null, onRemove = null, onSetMain = null, busy = "" }) {
  const [open, setOpen] = useState(startOpen);
  const rows = linkList(links);

  if (typeof onAdd === "function") {
    const mainBrand = rows.find((l) => l.kind === "brand" && l.is_main);
    return (
      <div className="flex min-w-0 flex-col gap-2 sm:col-span-2">
        <CardLinksList links={rows} disabled={disabled} busy={busy} onSetMain={onSetMain} onRemove={onRemove}
          onLinkTeam={(l) => onAdd("brand", { id: l.target_id, name: l.name })} />
        {mainBrand && record.stage === "live" && (
          <p className="text-xs text-[var(--color-text-tertiary)]">This host is Live because of its main brand. Changing or removing it moves the card back to Setting up, unless the new main brand also has a public listing.</p>
        )}
        {!open ? (
          <div>
            <button type="button" disabled={disabled || saving} onClick={() => setOpen(true)} data-add-link=""
              data-help="Link another brand or place in Mingla to this card. A host can be on many brands. Linking puts a line on History; the main brand decides Live."
              className="rounded-md px-1 text-[12.5px] font-semibold text-[var(--color-text-secondary)] underline-offset-2 hover:underline disabled:opacity-50 max-sm:min-h-11">
              Add a brand or place
            </button>
          </div>
        ) : (
          <div className="border-t border-[var(--gray-200)] pt-2">
            <LinkSearch disabled={disabled} saving={saving} onCancel={() => setOpen(false)}
              onPick={async (kind, row) => { const ok = await onAdd(kind, row); if (ok) setOpen(false); return ok; }} />
          </div>
        )}
      </div>
    );
  }

  const brand = rows.find((l) => l.kind === "brand" && l.is_main) || null;
  const place = rows.find((l) => l.kind === "place" && l.is_main) || null;
  const hasBrand = !!record.brand_id;
  const hasPlace = !!record.place_pool_id;
  const isLive = record.stage === "live";

  return (
    <div className="sm:col-span-2">
      {/* Seth 11 Dec: sits under On Mingla, so no second heading or box. */}
      <div className={`flex flex-col gap-2 ${hasBrand || hasPlace ? "rounded-lg border border-[var(--gray-200)] p-3" : ""}`}>
        {hasPlace && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 break-words text-sm text-[var(--color-text-primary)]">
              Place in Mingla: <b>{place?.name || record.place_name || "no longer available"}</b>
              {place?.city ? <span className="text-[var(--color-text-tertiary)]"> · {place.city}</span> : null}
            </p>
            <Button variant="ghost" size="sm" className="max-sm:h-11" disabled={disabled || saving} onClick={() => onSave({ place_pool_id: null })}>
              Remove place link
            </Button>
          </div>
        )}
        {hasBrand && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 break-words text-sm text-[var(--color-text-primary)]">
              Brand in Mingla: <b>{brand?.name || record.brand_name || "no longer available"}</b>{" "}
              {brand ? brand.is_live ? <Badge variant="success">Live</Badge> : <Badge variant="default">No public listing yet</Badge> : null}
            </p>
            <Button variant="ghost" size="sm" className="max-sm:h-11" disabled={disabled || saving} onClick={() => onSave({ brand_id: null })}>
              Remove brand link
            </Button>
          </div>
        )}
        {hasBrand && isLive && (
          <p className="text-xs text-[var(--color-text-tertiary)]">
            This host is Live because of this brand. Changing or removing the link moves the card back to
            Setting up, unless the new brand also has a public listing.
          </p>
        )}
        {hasBrand && !isLive && brand && !brand.is_live && record.stage !== "lost" && (
          <p className="text-xs text-[var(--color-text-tertiary)]">
            The card moves to Live by itself once this brand has a public listing. Nothing else to do here.
          </p>
        )}
        {!open ? (
          <div>
            <button type="button" disabled={disabled || saving} onClick={() => setOpen(true)}
              data-help="Only if they signed up with details that are not on this card. Linking a brand puts Brand linked on History; the card moves to Setting up only if their demo was a yes, and to Live by itself once the brand has a public listing."
              className="rounded-md px-1 text-[12.5px] font-semibold text-[var(--color-text-secondary)] underline-offset-2 hover:underline disabled:opacity-50 max-sm:min-h-11">
              {hasBrand || hasPlace ? "Link a different brand or place" : "Link a brand by hand"}
            </button>
          </div>
        ) : (
          <div className="border-t border-[var(--gray-200)] pt-2">
            <LinkSearch disabled={disabled} saving={saving} onCancel={() => setOpen(false)}
              onPick={async (kind, row) => {
                const ok = await onSave(kind === "brand" ? { brand_id: row.id } : { place_pool_id: row.id });
                if (ok) setOpen(false);
                return ok;
              }} />
          </div>
        )}
      </div>
    </div>
  );
}
