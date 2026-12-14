// Issue #4847 M42 — Work › Pipeline › Conversion: where hosts get stuck (crm_conversion).
//
// From the stage moves in History: cards in each stage now (a bar), overdue actions in that stage,
// median days to the next stage and the share that moves on at all, for 30 days, 90 days or all.
// The slowest step gets the due-orange edge and "Stuck here". Tapping a stage opens Pipeline filtered to it.
import { useState } from "react";
import { useOpsPoll } from "../../hooks/useOpsWork";
import * as crm from "../../services/crmService";
import { conversionRows } from "../../lib/nextAction";
import { Box, Chip, FOCUS, LateSkeleton, ScreenError } from "./WorkKit";

const WINDOWS = [[30, "30 days"], [90, "90 days"], [0, "All"]];

export function ConversionView({ onOpenStage }) {
  const [days, setDays] = useState(90);
  const read = useOpsPoll(() => crm.fetchConversion(days), { key: `conversion|${days}`, intervalMs: 300_000 });
  const rows = conversionRows(read.data);
  const stuck = rows.find((r) => r.stuck);
  return (
    <div data-conversion="" className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto">
      <div role="group" aria-label="Window" className="flex w-fit rounded-lg border-[1.5px] border-[var(--a-rule)] p-0.5">
        {WINDOWS.map(([d, w]) => (
          <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}
            className={`h-9 rounded-md px-3 text-[13px] font-semibold ${days === d ? "bg-[var(--a-ink)] text-[var(--a-panel)]" : "text-[var(--a-text2)]"} ${FOCUS}`}>{w}</button>
        ))}
      </div>
      {read.loading ? <LateSkeleton rows={5} label="Loading conversion" /> : read.error ? (
        <ScreenError title="Couldn’t load conversion" error={read.error} onRetry={read.refetch} />
      ) : (
        <>
          <div className="grid min-w-0 gap-3 min-[700px]:grid-cols-3">
            <div data-kpi="overdue" className="rounded-[10px] border-[1.5px] border-[var(--a-rule)] p-3">
              <p className="text-[26px] font-bold tabular-nums text-[var(--a-ink)]">{read.data?.overdue ?? 0}</p>
              <p className="text-[13px] text-[var(--a-text2)]">Overdue actions now</p>
            </div>
            <div data-kpi="stuck" className="rounded-[10px] border-[1.5px] border-[var(--a-rule)] p-3">
              <p className="text-[26px] font-bold tabular-nums text-[var(--a-ink)]">{stuck ? stuck.days : "—"}</p>
              <p className="text-[13px] text-[var(--a-text2)]">{stuck ? `Median ${stuck.label} → next (stuck most)` : "Not enough moves yet"}</p>
            </div>
            <div data-kpi="selling" className="rounded-[10px] border-[1.5px] border-[var(--a-rule)] p-3">
              <p className="text-[26px] font-bold tabular-nums text-[var(--a-ink)]">{read.data?.prospect_to_selling == null ? "—" : `${read.data.prospect_to_selling}%`}</p>
              <p className="text-[13px] text-[var(--a-text2)]">New lead → First sale, last 90 days</p>
            </div>
          </div>
          <Box title="By stage" count={rows.length}>
            <div role="row" className="grid min-w-0 grid-cols-[minmax(8rem,1.3fr)_minmax(6rem,2fr)_4.5rem_5.5rem_5rem] items-center gap-2 px-3 py-2 text-[12px] font-semibold text-[var(--a-text2)] max-[699.98px]:hidden">
              <span>Stage</span><span>Cards now</span><span>Overdue</span><span>Days to next</span><span>Moves on</span>
            </div>
            {rows.map((r) => (
              <button key={r.stage} type="button" data-conversion-stage={r.stage} onClick={() => onOpenStage?.(r.stage)}
                className={`grid w-full min-w-0 grid-cols-[minmax(8rem,1.3fr)_minmax(6rem,2fr)_4.5rem_5.5rem_5rem] items-center gap-2 px-3 py-2.5 text-left text-[13.5px] hover:bg-[var(--a-well)] max-[699.98px]:grid-cols-2 ${r.stuck ? "border-l-[4px] border-l-[var(--a-due)]" : ""} ${FOCUS}`}>
                <span className="font-semibold text-[var(--a-ink)]">{r.label}{r.legacy ? <span className="font-normal text-[var(--a-text2)]"> · old stage</span> : ""}{r.stuck && <span className="ml-1.5 inline-block align-middle"><Chip tone="due">Stuck here</Chip></span>}</span>
                <span className="flex min-w-0 items-center gap-2">
                  <span aria-hidden="true" className="h-2.5 rounded-full bg-[var(--a-ink)]" style={{ width: `${Math.max(2, r.bar)}%` }} />
                  <b className="tabular-nums">{r.cards}</b>
                </span>
                <b className={`tabular-nums ${r.overdue ? "text-[var(--a-due)]" : ""}`}>{r.overdue}<span className="sr-only"> overdue</span></b>
                <b className="tabular-nums">{r.days}</b>
                <span className="tabular-nums">{r.moves}</span>
              </button>
            ))}
          </Box>
          <p className="text-[12.5px] text-[var(--a-text2)]">Days to next: the median time a card took to move on from the stage, and the share that moved on at all, for cards that entered it in the window. Tap a stage to open the board filtered to it.</p>
        </>
      )}
    </div>
  );
}
