// #4847 S4, M60 — Flows › Responses: the one lead list. Every answer to every flow, plus the doors that never had a
// list of their own (free tools, Book a call, Explorer app sign-ups, Creator Programme), over the server's
// lead_responses view. Source picks a flow or a door; Card says where each response stands (its card, Needs grading,
// Two cards match, Response only). A row opens the response in a side panel, which steps through this list with
// Previous / Next (lib/listNav.js). Unfinished keeps its old screen. Demos to link (Book a call) sits at the top.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Input, Select } from "../ui/Input";
import { LoadError } from "../ui/LoadError";
import { Skeleton } from "../ui/Skeleton";
import { UnfinishedTab } from "../forms/UnfinishedTab";
import { DemosToLink } from "./DemosToLink";
import { useServerRead } from "../../hooks/useServerRead";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { useAuth } from "../../context/AuthContext";
import { canOpenPage } from "../../lib/access";
import { formatDate, formatDateTime } from "../../lib/formatters";
import { quietWarning } from "../../lib/inboundLeads";
import { AlertCard } from "../ui/Card";
import { lastViewedProps, listNav, openListRow, useLastViewed } from "../../lib/listNav";
import { RESPONSE_DOORS, RESPONSE_STATUS, cardWord, entryWord, partwayResponses, responsePanelId, responseStateWord, responseFiltersFromParams, responseWho, responsesParams, responsesQuery } from "../../lib/flowsModel";
import { listResponses } from "../../services/flowsService";
import { formsErrorWords, listFormSessions } from "../../services/formsService";

const PAGE = 50;
const LIST_ID = "responses";
const ENTRIES = ["own_page", "website_block", "popup", "outreach_link", "ad", "qr", "tool_report", "host_app", "call", "agent"];

/** A response as a list row (listNav): kind response, id "<source>:<id>". */
export function responseRow(r) {
  return { kind: "response", id: responsePanelId(r), label: responseWho(r) };
}

export function ResponsesTab({ params, setParams, flows }) {
  const filters = responseFiltersFromParams(params);
  const panels = useWorkspacePanels();
  const { access } = useAuth();
  const [more, setMore] = useState(0);
  const query = responsesQuery(filters);
  const key = JSON.stringify(query);
  const load = useCallback(() => listResponses(query, PAGE * (more + 1), 0), [key, more]); // eslint-disable-line react-hooks/exhaustive-deps
  const read = useServerRead(load);
  const sessions = useServerRead(useCallback(() => listFormSessions(), []));
  const counts = read.data?.counts || {};
  const set = (patch) => { setMore(0); setParams({ ...responsesParams(filters), ...patch }); };
  const setStatus = (id) => set({ status: id === "all" ? "" : id });
  const lastViewed = useLastViewed(LIST_ID);
  const rows = useMemo(() => read.data?.rows || [], [read.data]);
  const left = (read.data?.total || 0) - rows.length;
  const open = (r) => openListRow(LIST_ID, responseRow(r), panels.open);
  // Previous / Next in the response panel steps through exactly what this list shows; Show more is its next page.
  useEffect(() => {
    if (filters.status === "unfinished") return;
    listNav.publish(LIST_ID, {
      key, rows: rows.map(responseRow), label: (RESPONSE_STATUS.find((s) => s.id === filters.status) || RESPONSE_STATUS[0]).label,
      nextPage: left > 0 ? () => setMore((n) => n + 1) : null,
    });
  }, [rows, key, left, filters.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const sources = [{ value: "", label: "All sources" }, ...(flows || []).map((f) => ({ value: f.id, label: f.name })), ...RESPONSE_DOORS];
  const showDemos = (filters.source === "book_call" || filters.focus === "demos-to-link") && canOpenPage(access, "hosts");
  // "No new lead in N days" (it was on the retired Leads list): the newest response of any source.
  const quiet = read.data && filters.status === "all" && !filters.source && !filters.from && !filters.to
    ? quietWarning({ last_lead_at: rows[0]?.created_at || null }, new Date()) : null;

  return (
    <div className="flex min-w-0 flex-col gap-4" data-flow-responses="">
      {quiet && (
        <AlertCard variant="warning" title={quiet.days == null ? "No lead has arrived yet." : `No new lead in ${quiet.days} days.`}>
          {quiet.lastAt ? `The last one arrived on ${formatDate(quiet.lastAt)}. ` : ""}Check the forms and free tools are still reachable and promoted.
        </AlertCard>
      )}
      {showDemos && <DemosToLink />}
      <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
        {RESPONSE_STATUS.map((s) => (
          <button key={s.id} type="button" aria-pressed={filters.status === s.id} data-status-chip={s.id} onClick={() => setStatus(s.id)}
            className={`inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full border-[1.5px] px-3 text-[13px] font-semibold ${filters.status === s.id ? "border-[var(--a-text)] bg-[var(--a-text)] text-[var(--a-panel)]" : "border-[var(--a-line)] text-[var(--a-text2)]"}`}>
            {s.label}<span className="tabular-nums opacity-80">{counts[s.id] ?? ""}</span>
          </button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Select label="Source" value={filters.source} onChange={(e) => set({ source: e.target.value, focus: "" })} options={sources} />
        <Select label="Grade" value={filters.grade} onChange={(e) => set({ grade: e.target.value })} options={[{ value: "", label: "Any grade" }, { value: "A", label: "A" }, { value: "B", label: "B" }, { value: "C", label: "C" }]} />
        <Select label="Where they came from" value={filters.entry} onChange={(e) => set({ entry: e.target.value })} options={[{ value: "", label: "Anywhere" }, ...ENTRIES.map((k) => ({ value: k, label: entryWord(k) }))]} />
        <Input label="From" type="date" value={filters.from.slice(0, 10)} onChange={(e) => set({ from: e.target.value })} />
        <Input label="Until" type="date" value={filters.to.slice(0, 10)} onChange={(e) => set({ to: e.target.value })} />
      </div>

      {filters.status === "unfinished" ? (
        <>
          {partwayResponses(read.data?.rows).length > 0 && (
            <ResponseRows label="Answered About you, then stopped" rows={partwayResponses(read.data?.rows)} more={0} onMore={() => {}} onOpen={open} lastViewed={lastViewed} />
          )}
          <UnfinishedTab sessions={sessions} forms={(flows || []).map((f) => ({ id: f.id, name: f.name }))} finishedCount={read.data?.counts?.finished ?? null} />
        </>
      ) : read.status === "loading" ? (
        <div className="space-y-px" aria-busy="true">{[0, 1, 2, 3].map((i) => <Skeleton key={i} height={57} />)}</div>
      ) : read.status === "error" && !read.data ? (
        <LoadError message={formsErrorWords(read.error)} onRetry={read.retry} />
      ) : rows.length === 0 ? (
        <div className="rounded-2xl border border-[var(--a-line)] px-4 py-10 text-center" data-responses-empty="">
          <p className="font-semibold text-[var(--color-text-primary)]">No responses here.</p>
          <p className="text-sm text-[var(--color-text-tertiary)]">{filters.status === "all" && !filters.source ? "Answers appear as soon as a flow, a free tool or a booking gets its first visitor." : "Nothing matches. Try All, or clear a filter."}</p>
          {(filters.status !== "all" || filters.source) && <div className="mt-3"><Button variant="secondary" onClick={() => setParams({})}>Clear the filters</Button></div>}
        </div>
      ) : (
        <ResponseRows rows={rows} more={left} onMore={() => setMore((n) => n + 1)} onOpen={open} lastViewed={lastViewed} />
      )}
    </div>
  );
}

/** The responses table: who, source, state, grade, where from, card, when. A row opens the response. */
function ResponseRows({ rows, more, onMore, onOpen, label, lastViewed }) {
  return (
    <section aria-label={label} className="overflow-hidden rounded-2xl border border-[var(--a-line)] bg-[var(--color-background-primary)]">
      {label ? <h3 className="border-b border-[var(--a-line)] px-4 py-3 text-sm font-semibold text-[var(--color-text-primary)]">{label}</h3> : null}
      <div className="overflow-x-auto">
        <table data-admin-table="" className="w-full border-collapse text-sm">
          <thead><tr>{["Who", "Source", "State", "Grade", "Came from", "Card", "When"].map((h) => <th key={h} className="whitespace-nowrap border-b border-[var(--a-line)] bg-[var(--a-panel)] px-4 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--color-text-tertiary)]">{h}</th>)}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={responsePanelId(r)} data-response-row={r.response_id} data-card-state={r.card_state || ""} className="border-b border-[var(--a-line)] last:border-0" {...lastViewedProps(lastViewed, responseRow(r))}>
                <td className="px-4 py-3"><button type="button" title={responseWho(r)} onClick={() => onOpen(r)} className="block max-w-[26ch] truncate min-h-11 text-left font-semibold text-[var(--color-text-primary)] hover:underline">{responseWho(r)}</button></td>
                <td className="px-4 py-3">{r.flow_name || r.source_label}</td>
                <td className="px-4 py-3"><Badge variant={r.state === "finished" && !r.did_not_book ? "live" : "draft"}>{responseStateWord(r)}</Badge></td>
                <td className="px-4 py-3">{r.grade || "none"}</td>
                <td className="px-4 py-3 whitespace-nowrap">{entryWord(r.entry_point) || r.source_label || "Unknown"}</td>
                <td className="px-4 py-3 whitespace-nowrap" data-card-word="">
                  {cardWord(r)}{r.card_state === "on_card" && r.grade ? ` · ${r.grade}` : ""}
                  {r.card_state === "needs_grading" && r.missing_count > 0 ? <span className="text-[var(--color-text-tertiary)]"> · {r.missing_count} to answer</span> : null}
                </td>
                <td className="px-4 py-3 whitespace-nowrap text-[var(--color-text-tertiary)]">{formatDateTime(r.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {more > 0 && (
        <div className="border-t border-[var(--a-line)] p-3 text-center"><Button variant="secondary" onClick={onMore}>Show more ({more} left)</Button></div>
      )}
    </section>
  );
}
