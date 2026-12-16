// Issue #4847 S41.5 to S41.9 — reviewing one card's stage on evidence (Work › Review).
// Seth 13 Dec: it also sits at the top of the host card (embedded), so a row in Work › Review opens the card and
// the review happens right there. Confirming or undoing tells the Review list to refresh (crm:review-changed).
import { useEffect, useRef, useState } from "react";
import { useOpsPoll } from "../../hooks/useOpsWork";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { useToast } from "../../context/ToastContext";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { EVIDENCE_KINDS, needsWords } from "../../lib/reviewModel";
import { nextToReview, queueStep, reviewQueue, useReviewQueue } from "../../lib/reviewQueueNav";
import { Box, Chip, FOCUS, LateSkeleton, ReasonSheet, ScreenError } from "./WorkKit";

const BTN = `min-h-11 whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold disabled:opacity-50 ${FOCUS}`;
const INK = `min-h-11 whitespace-nowrap rounded-lg bg-[var(--a-ink)] px-3 text-[13px] font-semibold text-[var(--a-panel)] disabled:opacity-50 ${FOCUS}`;
const when = (iso) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");
const reviewChanged = () => { if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("crm:review-changed")); };

// ── The card being reviewed (S41.5 to S41.9, S41.12) ──────────────────────────
export function CardReview({ recordId, pipeline, onDone, onClose, phone = false, embedded = false }) {
  const { addToast } = useToast();
  const ws = useWorkspacePanels();
  const [tick, setTick] = useState(0);
  const read = useOpsPoll(() => crm.fetchReviewCard(recordId, pipeline), { key: `review-card|${recordId}|${tick}`, intervalMs: 300_000 });
  const [open, setOpen] = useState("");
  const [menu, setMenu] = useState(false);
  const [sheet, setSheet] = useState(null); // { kind: "other", stage } | { kind: "undo" }
  const [busy, setBusy] = useState(false);
  const [allEvidence, setAllEvidence] = useState(false);
  const rootRef = useRef(null);
  // Seth 16 Dec: opened from Work › Review, the card steps through that list (Previous / Next, next after Confirm).
  const queue = useReviewQueue();
  const qAt = embedded ? queue.rows.findIndex((r) => r.id === recordId) : -1;
  const inQueue = qAt >= 0 && typeof queue.open === "function";
  const step = (delta) => { const r = queueStep(queue.rows, recordId, delta); if (r) queue.open(r, recordId); };
  useEffect(() => { setOpen(""); setMenu(false); setSheet(null); setAllEvidence(false); }, [recordId]);
  const c = read.data;
  const sug = c?.suggested;
  const done = c?.review_state === "reviewed";
  const undo = async (reason) => {
    try {
      const r = await crm.reviewUndo(recordId, pipeline, reason);
      addToast({ variant: "success", title: `${c?.name || "The card"} is back at ${r.label}`, description: "It needs review again." });
      setSheet(null); setTick((t) => t + 1); reviewQueue.markReviewed(recordId, false); reviewChanged(); onDone?.(); return "";
    } catch (e) { return errorWords(e); }
  };
  const confirm = async (stage, label, reason, evidence = []) => {
    setBusy(true);
    try {
      const r = await crm.reviewConfirm(recordId, pipeline, stage, evidence, reason);
      addToast({
        variant: "success", duration: 10_000,
        title: `${c.name}: ${r.old_label} → ${r.label}`,
        description: "Proof and reviewer recorded. Undo for 10 seconds here, or later from the card's History.",
        action: { label: "Undo", onClick: () => { void undo("Undone right after confirming").then((f) => { if (f) addToast({ variant: "error", title: "Not undone", description: f }); }); } },
      });
      setSheet(null); setMenu(false); setTick((t) => t + 1);
      reviewQueue.markReviewed(recordId);
      const next = inQueue ? nextToReview(reviewQueue.state.rows, recordId) : null;
      reviewChanged(); onDone?.();
      if (next) queue.open(next, recordId);
      return "";
    } catch (e) { return errorWords(e); }
    finally { setBusy(false); }
  };
  const confirmSuggested = async () => {
    const reason = sug.proof ? `Reviewed on the evidence: ${sug.proof}` : "Reviewed: no email, call, WhatsApp, note, demo, order or brand on sale found";
    const f = await confirm(sug.stage, sug.label, reason.slice(0, 300), (c.evidence || []).slice(0, 50).map((e) => e.id));
    if (f) addToast({ variant: "error", title: `${c.name} wasn’t confirmed`, description: f });
  };
  // Keys while this card's panel has focus (never while typing or in a sheet): J next, K previous, Enter confirms
  // the suggested stage when the panel itself (not a button) has focus.
  useEffect(() => {
    if (!inQueue) return undefined;
    const onKey = (e) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target?.closest?.("input,textarea,select,[contenteditable='true'],[aria-modal='true']")) return;
      const panel = rootRef.current?.closest("[data-workspace-panel]");
      const active = document.activeElement;
      const here = panel && (panel.contains(active) || ((!active || active === document.body) && panel.dataset.focused === "true"));
      if (!here) return;
      if (e.key === "j" || e.key === "J") { e.preventDefault(); step(1); }
      else if (e.key === "k" || e.key === "K") { e.preventDefault(); step(-1); }
      else if (e.key === "Enter" && (active === document.body || active?.matches?.("[data-panel-focus],[data-workspace-panel]"))
        && c?.review_state === "needs_review" && sug && c.can_confirm && !busy) { e.preventDefault(); void confirmSuggested(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });
  const body = read.loading ? <LateSkeleton rows={3} label="Loading the card" />
    : read.error ? <ScreenError title="This card didn’t load." error={read.error} onRetry={() => read.refetch()} />
    : !c ? null : (
      <div className="flex min-w-0 flex-col gap-3 p-3">
        <div className="flex min-w-0 flex-col gap-1">
          {!embedded && <h2 data-review-name="" className="break-words text-[17px] font-semibold text-[var(--a-ink)]">{c.name}</h2>}
          <p className="flex flex-wrap items-center gap-1.5 text-[13px]">
            <span data-review-old="" className="text-[var(--a-text2)] line-through">{c.old_label} (old)</span>
            {done && <><span aria-hidden="true">→</span><b className="text-[var(--a-ink)]">{c.stage_label}</b></>}
            {done ? <Chip tone="live">Reviewed{c.reviewed_by ? ` by ${c.reviewed_by}` : ""}</Chip> : <Chip dashed>Needs review</Chip>}
          </p>
          {!embedded && (
            <button type="button" onClick={() => ws.open({ kind: pipeline === "creators" ? "creator" : "host", id: recordId })}
              className={`self-start text-[13px] font-semibold underline ${FOCUS}`}>Open the card</button>
          )}
        </div>
        {/* On the card, the decision comes first and the evidence under it. */}
        <div className={`flex min-w-0 flex-col gap-3 ${embedded ? "order-1" : "order-2"}`}>
        <Box title={done ? "Reviewed" : "Suggested stage"}>
          <div className="flex min-w-0 flex-col gap-2 p-3">
            {done ? (
              <>
                <p className="text-[13.5px]"><b>{c.stage_label}</b>{c.last_review?.proof ? ` · proof: ${c.last_review.proof}` : ""}</p>
                {c.last_review?.reason && <p className="text-[13px] text-[var(--a-text2)]">“{c.last_review.reason}”</p>}
                <button type="button" data-review-undo="" disabled={!c.can_confirm} onClick={() => setSheet({ kind: "undo" })} className={`${BTN} self-start`}>Undo</button>
              </>
            ) : sug && (
              <>
                <p data-review-suggestion="" className="text-[13.5px]"><b>{sug.label}</b>{sug.proof ? ` · proof: ${sug.proof}` : " · no proof found"}</p>
                <span className="flex flex-wrap gap-1.5">
                  <button type="button" data-review-confirm="" disabled={busy || !c.can_confirm} onClick={confirmSuggested} className={INK}>{busy ? "Saving…" : `Confirm ${sug.label}`}</button>
                  <button type="button" aria-expanded={menu} onClick={() => setMenu(!menu)} className={BTN}>Another stage ▾</button>
                </span>
                {menu && (
                  <div role="menu" aria-label="Another stage" data-review-other="" className="flex min-w-0 flex-col divide-y divide-[var(--a-line)] rounded-lg border-[1.5px] border-[var(--a-rule)]">
                    {(sug.options || []).filter((o) => o.id !== sug.stage).map((o) => (
                      <button key={o.id} type="button" role="menuitem" disabled={!o.ok || !c.can_confirm} aria-disabled={!o.ok}
                        onClick={() => setSheet({ kind: "other", stage: o })}
                        className={`min-h-11 whitespace-nowrap px-3 text-left text-[13px] ${o.ok ? "font-semibold text-[var(--a-ink)]" : "text-[var(--a-text2)]"} ${FOCUS}`}>
                        {o.label}{o.ok ? "" : ` · needs ${needsWords(o)}`}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
            <p className="text-[12.5px] text-[var(--a-text2)]">An agent may suggest; only a person confirms.</p>
          </div>
        </Box>
        </div>
        <div className={`flex min-w-0 flex-col gap-3 ${embedded ? "order-2" : "order-1"}`}>
        <Box title="Evidence found" count={(c.evidence || []).length}>
          {(c.evidence || []).length === 0 ? (
            <p className="p-3 text-[13px] text-[var(--a-text2)]">No email, call, WhatsApp, note, demo, order or brand on sale found. With no proof the card goes to New lead{c.old_stage === "lost" || c.old_stage === "passed" ? `; ${c.old_label} stays ${c.old_label}` : ""}.</p>
          ) : c.evidence.map((e) => (
            <div key={e.id} data-evidence={e.kind} className="flex min-w-0 flex-col gap-1 p-3">
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                <span aria-hidden="true" className="w-4 text-center">{EVIDENCE_KINDS[e.kind]?.icon || "•"}</span>
                <b className="min-w-0 flex-1 break-words text-[13.5px] text-[var(--a-ink)]">{e.title} · {when(e.at)}</b>
                <button type="button" aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? "" : e.id)} className={BTN}>{open === e.id ? "Close" : "Open"}</button>
              </span>
              <span className={`break-words pl-6 text-[13px] text-[var(--a-text2)] ${open === e.id ? "" : "line-clamp-1"}`}>{e.detail || "No words logged."}</span>
            </div>
          ))}
        </Box>
        </div>
      </div>
    );
  // Seth 13 Dec: on the host card itself (opened from Work › Review), the review sits at the top of the card.
  // Seth 16 Dec: one flat block, decision first (no box inside a box); evidence shows three rows, then Show all.
  // Once reviewed, the card goes back to normal: the review's Undo lives in History (and on the toast for 10 s).
  // Opened from Work › Review, a strip steps through the list: Previous / Next, J and K, Enter confirms.
  if (embedded) {
    const waiting = c?.review_state === "needs_review";
    if (!inQueue && !waiting) return null;
    const total = queue.rows.length;
    const left = queue.rows.filter((r) => !r.reviewed).length;
    const ev = c?.evidence || [];
    const shown = allEvidence ? ev : ev.slice(0, 3);
    return (
      <section ref={rootRef} aria-label="Review this card" data-card-review={c?.review_state || "loading"}
        className="min-w-0 overflow-hidden rounded-xl border-[1.5px] border-[var(--a-ink)] bg-[var(--a-panel)]">
        {inQueue ? (
          <div data-review-nav="" className="flex min-h-11 items-center gap-2 bg-[var(--a-ink)] px-2 text-[13px] text-[var(--a-panel)]">
            <button type="button" data-review-prev="" disabled={qAt <= 0} onClick={() => step(-1)} aria-keyshortcuts="K"
              className={`min-h-9 whitespace-nowrap rounded-lg border border-[var(--a-panel)] px-2.5 font-semibold disabled:opacity-40 ${FOCUS}`}>‹ Previous</button>
            <span data-review-position="" className="min-w-0 flex-1 truncate text-center font-semibold tabular-nums">Reviewing {qAt + 1} of {total}{queue.label ? ` · ${queue.label}` : ""}</span>
            <button type="button" data-review-next="" disabled={qAt >= total - 1} onClick={() => step(1)} aria-keyshortcuts="J"
              className={`min-h-9 whitespace-nowrap rounded-lg border border-[var(--a-panel)] px-2.5 font-semibold disabled:opacity-40 ${FOCUS}`}>Next ›</button>
          </div>
        ) : (
          <div className="flex min-h-10 items-center gap-2 bg-[var(--a-ink)] px-3 text-[13px] font-semibold text-[var(--a-panel)]">
            <span className="flex-1">Review this card</span>
            <span className="text-[12px] font-normal opacity-80">Work › Review</span>
          </div>
        )}
        {read.loading ? <LateSkeleton rows={2} label="Loading the review" />
          : read.error ? <ScreenError title="The review didn’t load." error={read.error} onRetry={() => read.refetch()} />
          : !c ? null : !waiting ? (
            <div data-review-finished="" className="flex min-w-0 flex-wrap items-center gap-2 p-3 text-[13px]">
              <span className="min-w-0 flex-1 text-[var(--a-text2)]">
                {left ? `Reviewed. ${left} still need review on this page.` : "All reviewed on this page."} Undo is in History.
              </span>
              {!left && queue.nextPage && <button type="button" data-review-next-page="" onClick={() => queue.nextPage(recordId)} className={INK}>Next page ›</button>}
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-2.5 p-3">
              <p className="flex flex-wrap items-center gap-1.5 text-[13.5px]">
                <span data-review-old="" className="text-[var(--a-text2)] line-through">{c.old_label}</span>
                {sug && <><span aria-hidden="true">→</span><b data-review-suggestion="" className="text-[var(--a-ink)]">{sug.label}</b>
                  <span className="text-[12.5px] text-[var(--a-text2)]">{sug.proof ? `proof: ${sug.proof}` : "no proof found"}</span></>}
              </p>
              {sug && (
                <span className="flex flex-wrap gap-1.5">
                  <button type="button" data-review-confirm="" disabled={busy || !c.can_confirm} onClick={confirmSuggested} aria-keyshortcuts={inQueue ? "Enter" : undefined} className={INK}>{busy ? "Saving…" : `Confirm ${sug.label}`}</button>
                  <button type="button" aria-expanded={menu} onClick={() => setMenu(!menu)} className={BTN}>Another stage ▾</button>
                </span>
              )}
              {menu && sug && (
                <div role="menu" aria-label="Another stage" data-review-other="" className="flex min-w-0 flex-col divide-y divide-[var(--a-line)] rounded-lg border-[1.5px] border-[var(--a-rule)]">
                  {(sug.options || []).filter((o) => o.id !== sug.stage).map((o) => (
                    <button key={o.id} type="button" role="menuitem" disabled={!o.ok || !c.can_confirm} aria-disabled={!o.ok}
                      onClick={() => setSheet({ kind: "other", stage: o })}
                      className={`min-h-11 whitespace-nowrap px-3 text-left text-[13px] ${o.ok ? "font-semibold text-[var(--a-ink)]" : "text-[var(--a-text2)]"} ${FOCUS}`}>
                      {o.label}{o.ok ? "" : ` · needs ${needsWords(o)}`}
                    </button>
                  ))}
                </div>
              )}
              <div data-review-evidence="" className="flex min-w-0 flex-col divide-y divide-[var(--a-line)] border-t border-[var(--a-line)]">
                {ev.length === 0 ? (
                  <p className="pt-2 text-[13px] text-[var(--a-text2)]">No email, call, WhatsApp, note, demo, order or brand on sale found.</p>
                ) : shown.map((e) => (
                  <button key={e.id} type="button" data-evidence={e.kind} aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? "" : e.id)}
                    className={`flex min-h-11 min-w-0 flex-col items-start gap-0.5 py-2 text-left ${FOCUS}`}>
                    <span className="flex min-w-0 items-center gap-2 text-[13.5px] font-semibold text-[var(--a-ink)]">
                      <span aria-hidden="true" className="w-4 text-center">{EVIDENCE_KINDS[e.kind]?.icon || "•"}</span>
                      <span className="min-w-0 break-words">{e.title} · {when(e.at)}</span>
                    </span>
                    <span className={`break-words pl-6 text-[13px] text-[var(--a-text2)] ${open === e.id ? "" : "line-clamp-1"}`}>{e.detail || "No words logged."}</span>
                  </button>
                ))}
              </div>
              {ev.length > 3 && !allEvidence && (
                <button type="button" data-review-show-all="" onClick={() => setAllEvidence(true)} className={`${BTN} self-start`}>Show all {ev.length}</button>
              )}
              <p className="text-[12.5px] text-[var(--a-text2)]">An agent may suggest; only a person confirms.</p>
            </div>
          )}
        <ReasonSheet open={sheet?.kind === "other"} title={sheet?.kind === "other" ? `Move to ${sheet.stage.label}` : ""}
          intro="Only stages whose proof exists can be picked. The old stage is kept, so this can be undone." saveLabel="Confirm"
          onCancel={() => setSheet(null)} onSave={(reason) => confirm(sheet.stage.id, sheet.stage.label, reason, (c?.evidence || []).slice(0, 50).map((e) => e.id))} />
        <ReasonSheet open={sheet?.kind === "undo"} title="Undo this review" intro={`${c?.name || "The card"} goes back to ${c?.old_label || "its old stage"} and needs review again.`}
          saveLabel="Undo" onCancel={() => setSheet(null)} onSave={undo} />
      </section>
    );
  }
  return (
    <aside aria-label="Review this card" data-review-detail=""
      className={phone ? "fixed inset-0 overflow-y-auto bg-[var(--a-bg)]" : "min-w-0 rounded-[10px] border-[1.5px] border-[var(--a-rule)] bg-[var(--a-panel)]"}
      style={phone ? { zIndex: "var(--z-modal)" } : undefined}>
      <div className="flex min-h-11 items-center gap-2 border-b-[1.5px] border-[var(--a-rule)] px-3">
        <button type="button" onClick={onClose} className={`min-h-11 whitespace-nowrap px-1 text-[13px] font-semibold ${FOCUS}`}>{phone ? "← Back" : "Close"}</button>
        <span className="text-[13px] font-semibold">Review</span>
      </div>
      {body}
      <ReasonSheet open={sheet?.kind === "other"} title={sheet?.kind === "other" ? `Move to ${sheet.stage.label}` : ""}
        intro="Only stages whose proof exists can be picked. The old stage is kept, so this can be undone." saveLabel="Confirm"
        onCancel={() => setSheet(null)} onSave={(reason) => confirm(sheet.stage.id, sheet.stage.label, reason, (c?.evidence || []).slice(0, 50).map((e) => e.id))} />
      <ReasonSheet open={sheet?.kind === "undo"} title="Undo this review" intro={`${c?.name || "The card"} goes back to ${c?.old_label || "its old stage"} and needs review again.`}
        saveLabel="Undo" onCancel={() => setSheet(null)} onSave={undo} />
    </aside>
  );
}

