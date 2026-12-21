// Issue #4847 M27 — Work › Review › Duplicates: every pair of cards that may be the same host or creator
// (the same email or phone, the same Mingla account, or a similar name), Hosts and Creators. Each pair opens
// either card beside, merges (pick the card to keep; Undo from the kept card for 7 days), or is marked "Not a
// duplicate" with a reason (Undo on the toast). Two hosts on one brand are not a duplicate (a brand has a team).
import { listNav, openListRow } from "../../lib/listNav";
import { useEffect, useState } from "react";
import { useOpsPoll } from "../../hooks/useOpsWork";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { useCrmConfig } from "../../hooks/useCrmConfig";
import { useToast } from "../../context/ToastContext";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { duplicateReasonWords } from "../../lib/cardLinksModel";
import { Box, FOCUS, LateSkeleton, ReasonSheet, ScreenError } from "./WorkKit";
import { MergePairSheet } from "../crm/RecordHygiene";
import { PersonName } from "../crm/PersonName";

const BTN = `min-h-9 whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-2.5 text-[12.5px] font-semibold disabled:opacity-50 max-sm:min-h-11 ${FOCUS}`;
const PIPES = [["hosts", "Hosts"], ["creators", "Creators"]];

function PairRow({ pipeline, pair, stage, onOpen, onCompare, onMerge, onDismiss }) {
  const card = (c) => (
    <span className="min-w-0">
      <button type="button" onClick={() => onOpen(c.id)} className={`break-words text-left text-[13.5px] font-semibold text-[var(--a-ink)] underline-offset-2 hover:underline ${FOCUS}`}><PersonName row={c} businessClassName="font-normal text-[var(--a-text2)]" /></button>
      <span className="text-[12.5px] text-[var(--a-text2)]"> · {stage(c.stage)}</span>
    </span>
  );
  return (
    <div data-duplicate-pair={pair.reason} data-pipeline={pipeline} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 p-3">
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
        {card(pair.a)}
        <span aria-hidden="true" className="text-[var(--a-text2)]">and</span>
        {card(pair.b)}
        <span data-duplicate-reason="" className="w-full text-[12.5px] text-[var(--a-text2)]">{duplicateReasonWords(pair)}</span>
      </span>
      <span className="flex shrink-0 flex-wrap gap-1">
        {/* Seth 13 Dec: both cards open side by side, so the difference is plain before merging. */}
        <button type="button" data-duplicate-compare="" className={BTN} onClick={onCompare} data-help="Open both cards side by side to see how they differ.">Compare</button>
        <button type="button" className={BTN} onClick={onMerge} data-help="Merge one card into the other. You pick the card to keep; Undo stays on it for 7 days.">Merge…</button>
        <button type="button" className={BTN} onClick={onDismiss} data-help="They are two different hosts. The pair leaves this list and both cards' flags; your reason goes on both Histories.">Not a duplicate</button>
      </span>
    </div>
  );
}

export function DuplicatesView({ onChanged = null }) {
  const ws = useWorkspacePanels();
  const { addToast } = useToast();
  const cfg = useCrmConfig();
  const [tick, setTick] = useState(0);
  const [merge, setMerge] = useState(null); // { pipeline, pair }
  const [dismiss, setDismiss] = useState(null);
  const hosts = useOpsPoll(() => crm.duplicatePairs("hosts"), { key: `dups|hosts|${tick}`, intervalMs: 300_000 });
  const creators = useOpsPoll(() => crm.duplicatePairs("creators"), { key: `dups|creators|${tick}`, intervalMs: 300_000 });
  const reads = { hosts, creators };
  const changed = () => { setTick((n) => n + 1); onChanged?.(); };
  const stageOf = (p) => (s) => cfg.config?.pipelines?.[p]?.stages?.find((x) => x.id === s)?.label || s || "";
  const all = PIPES.every(([p]) => reads[p].data) ? PIPES.reduce((n, [p]) => n + Number(reads[p].data.total || 0), 0) : null;

  // #4847 M60: both cards of every pair, in order, for the shared Previous / Next strip.
  useEffect(() => {
    const rows = PIPES.flatMap(([p]) => (Array.isArray(reads[p]?.data?.pairs) ? reads[p].data.pairs : [])
      .flatMap((pair) => [pair.a.id, pair.b.id].map((id) => ({ kind: p === "creators" ? "creator" : "host", id }))));
    listNav.publish("dupes", { key: "dupes", rows, label: "Duplicates" });
  }, [PIPES.map(([p]) => reads[p]?.data).join("|")]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div data-duplicates-view="" className="flex min-w-0 flex-col gap-4">
      <p className="text-[13px] text-[var(--a-text2)]">Cards that may be the same host or creator: the same email or phone, the same Mingla account, or a similar name. Two hosts on one brand are not listed; a brand can have several hosts on its team.</p>
      {all === 0 && <p data-duplicates-empty="" className="rounded-[10px] border-[1.5px] border-[var(--a-rule)] p-4 text-[14px] text-[var(--a-ink)]">No possible duplicates.</p>}
      {PIPES.map(([p, words]) => {
        const q = reads[p];
        const pairs = Array.isArray(q.data?.pairs) ? q.data.pairs : [];
        if (q.data && pairs.length === 0) return null;
        return (
          <Box key={p} title={words} count={q.data ? q.data.total : null}>
            {q.loading && !q.data ? <LateSkeleton rows={2} label={`Loading ${words}`} />
              : q.error && !q.data ? <div className="p-3"><ScreenError title={`${words} didn’t load.`} error={q.error} onRetry={() => q.refetch()} /></div>
              : pairs.map((pair) => (
                <PairRow key={`${pair.a.id}:${pair.b.id}`} pipeline={p} pair={pair} stage={stageOf(p)}
                  onOpen={(id) => openListRow("dupes", { kind: p === "creators" ? "creator" : "host", id }, ws.open)}
                  onCompare={() => { const kind = p === "creators" ? "creator" : "host"; ws.closeAll(); ws.open({ kind, id: pair.a.id }); ws.open({ kind, id: pair.b.id }); }}
                  onMerge={() => setMerge({ pipeline: p, pair })}
                  onDismiss={() => setDismiss({ pipeline: p, pair })} />
              ))}
            {q.data?.truncated && <p className="p-3 text-[12.5px] text-[var(--a-text2)]">Showing the first 200. Resolve these to see the rest.</p>}
          </Box>
        );
      })}
      {merge && <MergePairSheet pair={merge.pair} onClose={() => setMerge(null)} onMerged={() => { setMerge(null); changed(); }} />}
      <ReasonSheet open={!!dismiss} title="Not a duplicate"
        intro={dismiss ? `${dismiss.pair.a.name} and ${dismiss.pair.b.name} stop showing as a possible duplicate. The reason goes on both cards' History.` : ""}
        saveLabel="Save" onCancel={() => setDismiss(null)}
        onSave={async (reason) => {
          const { a, b } = dismiss.pair;
          try {
            await crm.dismissDuplicate(a.id, b.id, reason);
            setDismiss(null);
            changed();
            addToast({
              variant: "success", duration: 10_000, title: `${a.name} and ${b.name}: not a duplicate`,
              action: { label: "Undo", onClick: () => { crm.undismissDuplicate(a.id, b.id).then(changed, (e) => addToast({ variant: "error", title: "Not undone", description: errorWords(e) })); } },
            });
            return "";
          } catch (e) { return errorWords(e); }
        }} />
    </div>
  );
}
