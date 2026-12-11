// Issue #4847 S1.9, S8 — Outreach › Grading. In P4 it shows every ICP's live
// rubric (questions, answer bands, points, cut-offs, rules) per pipeline, as
// the server holds them (grading_rubrics_get). The editors (Rubric, Every
// door, Unfinished forms, How grades did, ICPs) are U6 in the next build.
import { useState } from "react";
import { PageHeader } from "../components/ui/PageHeader";
import { useOpsPoll } from "../hooks/useOpsWork";
import { fetchRubrics } from "../services/crmService";
import { Box, Chip, FOCUS, LateSkeleton, ScreenError } from "../components/work/WorkKit";

const PIPELINES = [["hosts", "Hosts"], ["creators", "Creators"]];

export function GradingPage() {
  const [pipeline, setPipeline] = useState("hosts");
  const read = useOpsPoll(() => fetchRubrics(pipeline), { key: `grading|${pipeline}`, intervalMs: 120_000 });
  const rows = Array.isArray(read.data) ? read.data : [];
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <PageHeader title="Grading" description="One rubric per ICP. A lead graded on a form, on a call or by the connector means the same thing." />
      <div role="tablist" aria-label="Pipeline" className="flex gap-1 border-b-[1.5px] border-[var(--a-rule)]">
        {PIPELINES.map(([id, label]) => (
          <button key={id} role="tab" type="button" aria-selected={pipeline === id} onClick={() => setPipeline(id)}
            className={`min-h-11 px-3 text-[14px] font-semibold ${pipeline === id ? "border-b-[3px] border-[var(--a-ink)] text-[var(--a-ink)]" : "text-[var(--a-text2)]"} ${FOCUS}`}>{label}</button>
        ))}
      </div>
      {read.loading ? <LateSkeleton label="Loading the rubrics" /> : read.error ? (
        <ScreenError title="Couldn’t load the rubrics" error={read.error} onRetry={read.refetch} />
      ) : rows.length === 0 ? (
        <p className="text-[14px] text-[var(--a-text2)]">No ICPs in this pipeline yet.</p>
      ) : (
        <div className="grid min-w-0 gap-4 xl:grid-cols-2">
          {rows.map((r) => {
            const live = r.rubric?.live;
            return (
              <Box key={r.icp} title={r.label} count={`${r.graded ?? 0} of ${r.cards ?? 0} graded`}>
                {!live ? (
                  <p className="p-3 text-[14px] text-[var(--a-text2)]">No rubric for {r.label} yet. Cards with this ICP wait in Grade until one is made.</p>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2 p-3 text-[13px]">
                      <Chip tone="ink">v{live.version} live</Chip>
                      <Chip>A from {live.cutoffs?.A}</Chip><Chip>B from {live.cutoffs?.B}</Chip>
                      {(live.rules || []).map((rule, i) => <Chip key={i} tone="due">{rule.label || rule.kind || "Rule"}</Chip>)}
                    </div>
                    {(live.questions || []).map((q) => (
                      <div key={q.key} className="p-3">
                        <p className="text-[14px] font-semibold text-[var(--a-ink)]">{q.form_wording}</p>
                        <ul className="mt-1.5 flex flex-col gap-1 text-[13px] text-[var(--a-text2)]">
                          {(q.answers || []).map((a) => (
                            <li key={a.key} className="flex gap-2"><span className="w-8 shrink-0 tabular-nums font-semibold text-[var(--a-ink)]">{a.points}</span><span>{a.label}{a.ng_band ? ` · ${a.ng_band} / ${a.us_band}` : ""}</span></li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </>
                )}
              </Box>
            );
          })}
        </div>
      )}
    </div>
  );
}
