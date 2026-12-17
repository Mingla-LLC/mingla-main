// #4847 S4 — Flows › Responses: every answer to every flow, over the server's
// flow_responses view (finished, unfinished, no card yet, phone only). A row
// opens the response in a side panel. Unfinished keeps its old screen (its
// started / finished / left with name and number / came back figures and the
// follow-up drawer) so nothing the team used is lost.
import { useCallback, useState } from "react";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Input, Select } from "../ui/Input";
import { LoadError } from "../ui/LoadError";
import { Skeleton } from "../ui/Skeleton";
import { UnfinishedTab } from "../forms/UnfinishedTab";
import { useServerRead } from "../../hooks/useServerRead";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { formatDateTime } from "../../lib/formatters";
import { RESPONSE_STATE_WORDS, RESPONSE_STATUS, entryWord, responseFiltersFromParams, responseWho, responsesParams, responsesQuery } from "../../lib/flowsModel";
import { listResponses } from "../../services/flowsService";
import { formsErrorWords, listFormSessions } from "../../services/formsService";

const PAGE = 50;
const ENTRIES = ["own_page", "website_block", "popup", "outreach_link", "ad", "qr", "tool_report", "host_app", "call", "agent"];

export function ResponsesTab({ params, setParams, flows }) {
  const filters = responseFiltersFromParams(params);
  const panels = useWorkspacePanels();
  const [more, setMore] = useState(0);
  const query = responsesQuery(filters);
  const key = JSON.stringify(query);
  const load = useCallback(() => listResponses(query, PAGE * (more + 1), 0), [key, more]); // eslint-disable-line react-hooks/exhaustive-deps
  const read = useServerRead(load);
  const sessions = useServerRead(useCallback(() => listFormSessions(), []));
  const counts = read.data?.counts || {};
  const set = (patch) => { setMore(0); setParams({ ...responsesParams(filters), ...patch }); };
  const setStatus = (id) => set({ status: id === "all" ? "" : id });

  return (
    <div className="flex min-w-0 flex-col gap-4" data-flow-responses="">
      <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
        {RESPONSE_STATUS.map((s) => (
          <button key={s.id} type="button" aria-pressed={filters.status === s.id} data-status-chip={s.id} onClick={() => setStatus(s.id)}
            className={`inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full border-[1.5px] px-3 text-[13px] font-semibold ${filters.status === s.id ? "border-[var(--a-text)] bg-[var(--a-text)] text-[var(--a-panel)]" : "border-[var(--a-line)] text-[var(--a-text2)]"}`}>
            {s.label}<span className="tabular-nums opacity-80">{counts[s.id] ?? ""}</span>
          </button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Select label="Flow" value={filters.flow} onChange={(e) => set({ flow: e.target.value })} options={[{ value: "", label: "All flows" }, ...(flows || []).map((f) => ({ value: f.id, label: f.name }))]} />
        <Select label="Grade" value={filters.grade} onChange={(e) => set({ grade: e.target.value })} options={[{ value: "", label: "Any grade" }, { value: "A", label: "A" }, { value: "B", label: "B" }, { value: "C", label: "C" }]} />
        <Select label="Where they came from" value={filters.entry} onChange={(e) => set({ entry: e.target.value })} options={[{ value: "", label: "Anywhere" }, ...ENTRIES.map((k) => ({ value: k, label: entryWord(k) }))]} />
        <Input label="From" type="date" value={filters.from.slice(0, 10)} onChange={(e) => set({ from: e.target.value })} />
        <Input label="Until" type="date" value={filters.to.slice(0, 10)} onChange={(e) => set({ to: e.target.value })} />
      </div>

      {filters.status === "unfinished" ? (
        <UnfinishedTab sessions={sessions} forms={(flows || []).map((f) => ({ id: f.id, name: f.name }))} />
      ) : read.status === "loading" ? (
        <div className="space-y-px" aria-busy="true">{[0, 1, 2, 3].map((i) => <Skeleton key={i} height={57} />)}</div>
      ) : read.status === "error" && !read.data ? (
        <LoadError message={formsErrorWords(read.error)} onRetry={read.retry} />
      ) : (read.data?.rows || []).length === 0 ? (
        <div className="rounded-2xl border border-[var(--a-line)] px-4 py-10 text-center" data-responses-empty="">
          <p className="font-semibold text-[var(--color-text-primary)]">No responses here.</p>
          <p className="text-sm text-[var(--color-text-tertiary)]">{filters.status === "all" ? "Answers appear as soon as a flow gets its first visitor." : "Nothing matches. Try All, or clear a filter."}</p>
          {filters.status !== "all" && <div className="mt-3"><Button variant="secondary" onClick={() => setParams({})}>Clear the filters</Button></div>}
        </div>
      ) : (
        <section className="overflow-hidden rounded-2xl border border-[var(--a-line)] bg-[var(--color-background-primary)]">
          <div className="overflow-x-auto">
            <table data-admin-table="" className="w-full border-collapse text-sm">
              <thead><tr>{["Who", "Flow", "State", "Grade", "Came from", "Card", "When"].map((h) => <th key={h} className="whitespace-nowrap border-b border-[var(--a-line)] bg-[var(--a-panel)] px-4 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--color-text-tertiary)]">{h}</th>)}</tr></thead>
              <tbody>
                {read.data.rows.map((r) => (
                  <tr key={r.response_id} data-response-row={r.response_id} className="border-b border-[var(--a-line)] last:border-0">
                    <td className="px-4 py-3"><button type="button" title={responseWho(r)} onClick={() => panels.open({ kind: "response", id: r.response_id })} className="block max-w-[26ch] truncate min-h-11 text-left font-semibold text-[var(--color-text-primary)] hover:underline">{responseWho(r)}</button></td>
                    <td className="px-4 py-3">{r.flow_name}</td>
                    <td className="px-4 py-3"><Badge variant={r.state === "finished" ? "live" : "draft"}>{RESPONSE_STATE_WORDS[r.state] || r.state}</Badge></td>
                    <td className="px-4 py-3">{r.grade || "none"}</td>
                    <td className="px-4 py-3 whitespace-nowrap">{entryWord(r.entry_point) || "Unknown"}</td>
                    <td className="px-4 py-3 whitespace-nowrap">{r.crm_record_id ? "On a card" : "No card yet"}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-[var(--color-text-tertiary)]">{formatDateTime(r.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {read.data.total > read.data.rows.length && (
            <div className="border-t border-[var(--a-line)] p-3 text-center"><Button variant="secondary" onClick={() => setMore((n) => n + 1)}>Show more ({read.data.total - read.data.rows.length} left)</Button></div>
          )}
        </section>
      )}
    </div>
  );
}
