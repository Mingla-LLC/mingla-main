// #4847 M29: Work › Review batch "Host cards are people now". The migration renamed each host card that had a
// person in "Who you talk to" to that person (the old title is now its business), and listed the cards whose
// contact named nobody. A person confirms each card, or fixes it: types the person's name, or marks the card
// "contact not known yet" (titled by its business). Confirm a whole page at once.
import { listNav, openListRow } from "../../lib/listNav";
import { useState } from "react";
import { useOpsPoll } from "../../hooks/useOpsWork";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { useToast } from "../../context/ToastContext";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { peopleBatchButton, peopleRowWords, personBusinessLine, tidyName } from "../../lib/personCardModel";
import { PersonName } from "../crm/PersonName";
import { Box, Chip, FOCUS, LateSkeleton, ScreenError } from "./WorkKit";

export const PEOPLE_BATCH = "people";
const PAGE = 25;
const BTN = `min-h-11 whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold disabled:opacity-50 ${FOCUS}`;
const INK = `min-h-11 whitespace-nowrap rounded-lg bg-[var(--a-ink)] px-3 text-[13px] font-semibold text-[var(--a-panel)] disabled:opacity-50 ${FOCUS}`;
const SHOW = [["open", "Needs review"], ["done", "Reviewed"], ["all", "All"]];

/** The batch's button in the Batches row (fetches its own count). */
export function PeopleBatchButton({ active, onPick, tick = 0 }) {
  const read = useOpsPoll(() => crm.fetchPersonReview({ limit: 1 }), { key: `people-review-sum|${tick}`, intervalMs: 120_000 });
  if (!read.data || !Number(read.data.total)) return null;
  return (
    <button type="button" data-review-batch={PEOPLE_BATCH} aria-pressed={!!active} onClick={onPick}
      className={`min-h-11 whitespace-nowrap rounded-lg border-[1.5px] px-3 text-[13px] font-semibold ${active ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-rule)] text-[var(--a-ink)]"} ${FOCUS}`}>
      {peopleBatchButton(read.data)}
    </button>
  );
}

function FixForm({ row, onDone, onCancel }) {
  const { addToast } = useToast();
  const [name, setName] = useState(row.person_known ? row.name : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const send = async (person) => {
    setBusy(true); setError("");
    try {
      const r = await crm.personReviewFix(row.record_id, person);
      addToast({ variant: "success", title: person ? `${person} is the person on this card` : "Marked contact not known yet", description: personBusinessLine(r?.row || row) });
      onDone();
    } catch (e) { setError(errorWords(e)); } finally { setBusy(false); }
  };
  return (
    <form data-people-fix={row.record_id} className="flex min-w-0 flex-col gap-2 rounded-lg bg-[var(--a-well)] p-2.5"
      onSubmit={(e) => { e.preventDefault(); if (tidyName(name)) send(tidyName(name)); else setError("Type their name first."); }}>
      <label className="flex min-w-0 flex-col gap-1 text-[12.5px] font-semibold text-[var(--a-text2)]">The person you talk to
        <input autoFocus value={name} maxLength={160} onChange={(e) => setName(e.target.value)} data-people-fix-input=""
          placeholder="For example Femi Adeyemi" className="min-h-11 min-w-0 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2.5 text-[14px] font-normal text-[var(--a-ink)]" />
      </label>
      {error && <p role="alert" className="text-[13px]">{error}</p>}
      <span className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={busy || !tidyName(name)} className={INK}>Save</button>
        {row.kind === "unclear" && !row.person_known && (
          <button type="button" disabled={busy} data-people-use-title="" onClick={() => send(row.old_name)} className={BTN}>It’s {row.old_name}</button>
        )}
        <button type="button" disabled={busy} data-people-unknown="" onClick={() => send(null)} className={BTN}>Contact not known yet</button>
        <button type="button" disabled={busy} onClick={onCancel} className={BTN}>Cancel</button>
      </span>
    </form>
  );
}

/** The batch itself: rows to confirm or fix, a page at a time. */
export function PeopleReviewBatch({ query, go, batchNav }) {
  const { addToast } = useToast();
  const ws = useWorkspacePanels();
  const show = query.get("show") === "done" || query.get("show") === "all" ? query.get("show") : "open";
  const page = Math.max(0, Number(query.get("page")) || 0);
  const [tick, setTick] = useState(0);
  const [fixing, setFixing] = useState("");
  const [busy, setBusy] = useState("");
  const read = useOpsPoll(() => crm.fetchPersonReview({ show, offset: page * PAGE, limit: PAGE }),
    { key: `people-review|${show}|${page}|${tick}`, intervalMs: 120_000 });
  const q = read.data;
  const rows = q?.rows || [];
  const open = rows.filter((r) => r.state === "needs_review");
  const pages = Math.max(1, Math.ceil((q?.count || 0) / PAGE));
  const refresh = () => { setFixing(""); setTick((t) => t + 1); };
  const confirm = async (ids, words) => {
    setBusy(ids.length > 1 ? "page" : ids[0]);
    try {
      const r = await crm.personReviewConfirm(ids);
      addToast({ variant: "success", title: words(r?.confirmed ?? ids.length) });
      refresh();
    } catch (e) { addToast({ variant: "error", title: "Not confirmed", description: errorWords(e) }); } finally { setBusy(""); }
  };
  return (
    <div data-people-batch="" className="flex min-w-0 flex-col gap-3">
      {batchNav(tick)}
      <span role="group" aria-label="Show" className="flex flex-wrap gap-1">
        {SHOW.map(([k, w]) => (
          <button key={k} type="button" aria-pressed={show === k} onClick={() => go({ show: k === "open" ? null : k, page: null })}
            className={`min-h-9 whitespace-nowrap rounded-full border px-2.5 text-[12.5px] font-semibold ${show === k ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-line)] text-[var(--a-ink)]"} ${FOCUS}`}>{w}</button>
        ))}
      </span>
      {read.loading && !q ? <LateSkeleton label="Loading the batch" /> : read.error ? <ScreenError title="The batch didn’t load." error={read.error} onRetry={() => read.refetch()} /> : (
        <Box title={show === "done" ? "Reviewed" : show === "all" ? "All in this batch" : "Needs review"} count={q?.count ?? 0}>
          <p className="p-3 text-[13px] text-[var(--a-text2)]">Each host card is now named after the person you talk to, and the old title is their business. Confirm it, or fix the name.</p>
          {open.length > 0 && q?.can_confirm && (
            <div data-people-page="" className="flex min-w-0 flex-wrap items-center gap-2 px-3 pb-3">
              <span className="min-w-0 flex-1 text-[13px]"><b>Page {page + 1} of {pages}</b> · {open.length} to review</span>
              <button type="button" data-people-confirm-page="" disabled={!!busy} onClick={() => confirm(open.map((r) => r.record_id), (n) => `${n} confirmed`)} className={BTN}>Confirm {open.length} on this page</button>
            </div>
          )}
          {rows.length === 0 ? (
            <p className="p-3 text-[13px] text-[var(--a-text2)]">{show === "open" ? "Nothing left to review in this batch." : "No cards here."}</p>
          ) : rows.map((r) => (
            <div key={r.record_id} data-people-row={r.record_id} className="flex min-w-0 flex-col gap-2 border-t border-[var(--a-line)] p-2.5">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <button type="button" onClick={() => openListRow(`people-review:${PEOPLE_BATCH}`, { kind: "host", id: r.record_id }, ws.open)} className={`flex min-h-11 min-w-0 flex-1 flex-col items-start text-left ${FOCUS}`}>
                  <PersonName row={r} nameClassName="text-[14px] font-semibold text-[var(--a-ink)]" businessClassName="text-[14px] font-normal text-[var(--a-text2)]" />
                  <span className="break-words text-[12.5px] text-[var(--a-text2)]">{peopleRowWords(r)}{r.stage_label ? ` · ${r.stage_label}` : ""}</span>
                </button>
                {r.state === "needs_review" ? (
                  q?.can_confirm && (
                    <span className="flex shrink-0 gap-1.5">
                      <button type="button" data-people-confirm={r.record_id} disabled={!!busy} onClick={() => confirm([r.record_id], () => `${personBusinessLine(r)} confirmed`)} className={BTN}>Confirm</button>
                      <button type="button" data-people-fix-open={r.record_id} disabled={!!busy} onClick={() => setFixing(fixing === r.record_id ? "" : r.record_id)} className={BTN}>Fix…</button>
                    </span>
                  )
                ) : <Chip tone="live">{r.state === "fixed" ? "Fixed" : "Confirmed"}{r.reviewed_by ? ` · ${r.reviewed_by}` : ""}</Chip>}
              </div>
              {fixing === r.record_id && <FixForm row={r} onDone={refresh} onCancel={() => setFixing("")} />}
            </div>
          ))}
        </Box>
      )}
      {pages > 1 && (
        <span className="flex items-center gap-2">
          <button type="button" disabled={page === 0} onClick={() => go({ page: page - 1 ? String(page - 1) : null })} className={BTN}>Previous</button>
          <span className="text-[13px]">Page {page + 1} of {pages}</span>
          <button type="button" disabled={page + 1 >= pages} onClick={() => go({ page: String(page + 1) })} className={BTN}>Next</button>
        </span>
      )}
    </div>
  );
}
