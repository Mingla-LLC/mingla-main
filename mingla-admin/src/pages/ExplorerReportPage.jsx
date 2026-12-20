// #4912 bundle B — Admin › Explorer app › City and event report
// (#/explorer-report). What explorers did by the city they are in (sign-ups,
// onboarding, activation, card views, saves, "I'm going", tickets) and by
// event (views, saves, RSVPs, tickets), for the last 7, 30 or 90 days, each
// table with a CSV export. The numbers are a nightly stored report: the page
// makes one read and filters the events by city on screen.
// Staff only: the page default (lib/access.js) and is_admin_user on the server.
import { useCallback, useState } from "react";
import { Download, X } from "lucide-react";
import { PageHeader } from "../components/ui/PageHeader";
import { Button } from "../components/ui/Button";
import { Select } from "../components/ui/Input";
import { LoadError } from "../components/ui/LoadError";
import { Skeleton } from "../components/ui/Skeleton";
import { useServerRead } from "../hooks/useServerRead";
import { exportCsv } from "../lib/exportCsv";
import {
  CITY_COLUMNS, EVENT_COLUMNS, PAGE_COPY, PERIODS, cityCsv, cityNameWords, cityRows, countWords, eventCsv,
  eventRows, exportName, periodWords, preparedWords, repeatedCityNames,
} from "../lib/explorerReportModel";
import { explorerReportErrorWords, fetchExplorerReport } from "../services/explorerReportService";

const TH = "whitespace-nowrap border-b border-[var(--a-line)] bg-[var(--a-panel)] px-4 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--color-text-tertiary)]";
const TH_NUM = `${TH} !text-right`;
const TD = "px-4 py-3.5";
const TD_NUM = `${TD} text-right tabular-nums`;
const SECTION = "overflow-hidden rounded-2xl border border-[var(--a-line)] bg-[var(--color-background-primary)] shadow-[var(--a-shadow)]";

export function CityTable({ data, selected = "", onSelect }) {
  const rows = cityRows(data);
  const repeated = repeatedCityNames(data);
  return (
    <div className="overflow-x-auto">
      <table data-admin-table="" data-report-cities="" className="w-full border-collapse text-sm">
        <thead>
          <tr>{CITY_COLUMNS.map((c) => <th key={c.key} scope="col" className={c.numeric ? TH_NUM : TH}>{c.label}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const name = cityNameWords(r, repeated);
            const on = r.kind === "city" && selected === r.city;
            return (
              <tr key={r.key} data-report-city={r.kind} aria-selected={on || undefined}
                className={`border-b border-[var(--a-line)] last:border-0 ${r.kind === "totals" ? "bg-[var(--a-panel)] font-semibold" : ""} ${on ? "bg-[var(--a-soft)]" : ""}`}>
                <th scope="row" className={`${TD} text-left font-semibold text-[var(--color-text-primary)]`}>
                  {r.kind === "city" && onSelect ? (
                    <button type="button" onClick={() => onSelect(on ? "" : r.city)} aria-pressed={on}
                      className="text-left hover:underline" aria-label={on ? `Show all events, not only ${name}` : `Show only events in ${name}`}>
                      {name}
                    </button>
                  ) : name}
                </th>
                {CITY_COLUMNS.filter((c) => c.numeric).map((c) => (
                  <td key={c.key} className={TD_NUM}>{countWords(r[c.key])}</td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function EventTable({ data, city = "" }) {
  const rows = eventRows(data, city);
  if (rows.length === 0) {
    return (
      <div className="px-4 py-10 text-center" data-report-events-empty="">
        <p className="font-semibold text-[var(--color-text-primary)]">{city ? PAGE_COPY.noEventsInCity : PAGE_COPY.noEvents}</p>
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table data-admin-table="" data-report-events="" className="w-full border-collapse text-sm">
        <thead>
          <tr>{EVENT_COLUMNS.map((c) => <th key={c.key} scope="col" className={c.numeric ? TH_NUM : TH}>{c.label}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.eventId} data-report-event={r.eventId} className="border-b border-[var(--a-line)] last:border-0">
              <th scope="row" className={`${TD} text-left font-semibold text-[var(--color-text-primary)]`}>{r.title}</th>
              <td className={TD}>{r.brandName || "—"}</td>
              <td className={TD}>{r.kind}</td>
              <td className={TD}>{r.city || "—"}</td>
              <td className={TD_NUM}>{countWords(r.views)}</td>
              <td className={TD_NUM}>{countWords(r.appImpressions)}</td>
              <td className={TD_NUM}>{countWords(r.saves)}</td>
              <td className={TD_NUM}>{countWords(r.rsvps)}</td>
              <td className={TD_NUM}>{countWords(r.tickets)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Everything under the header, from one read's state ({ status, data, error,
 * retry }). Loading shows skeletons and no numbers; a failed first read shows
 * why with Retry and no table; a failed refresh keeps what was shown.
 */
export function ReportView({ state, city = "", onCity, onExportCities, onExportEvents }) {
  const report = state.data;
  const data = report?.data;
  if (!data) {
    if (state.status === "error") {
      return <LoadError title="Couldn't load the report" message={explorerReportErrorWords(state.error)} onRetry={state.retry} />;
    }
    return (
      <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading the report" data-report-loading="">
        <Skeleton height={20} />
        <Skeleton height={320} rounded="16px" />
        <Skeleton height={240} rounded="16px" />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-6" data-report-ready="" aria-busy={state.status === "refreshing" || undefined}>
      <p className="text-sm text-[var(--color-text-secondary)]" data-report-period="">
        {periodWords(data)}{report.asOf ? ` · ${preparedWords(report.asOf)}` : ""}
      </p>
      {state.status === "error" ? (
        <LoadError title="Couldn't refresh the report" message={explorerReportErrorWords(state.error)} onRetry={state.retry} />
      ) : null}

      <section className={SECTION}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--a-line)] px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">{PAGE_COPY.byCity}</h2>
            <p className="text-xs text-[var(--color-text-tertiary)]">{PAGE_COPY.byCityHint}</p>
          </div>
          <Button variant="secondary" size="sm" icon={Download} onClick={onExportCities}>{PAGE_COPY.exportCities}</Button>
        </div>
        <CityTable data={data} selected={city} onSelect={onCity} />
      </section>

      <section className={SECTION}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--a-line)] px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">
              {city ? `${PAGE_COPY.byEvent} · ${city}` : PAGE_COPY.byEvent}
            </h2>
            <p className="text-xs text-[var(--color-text-tertiary)]">{PAGE_COPY.byEventHint}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {city ? <Button variant="secondary" size="sm" icon={X} onClick={() => onCity("")}>{PAGE_COPY.showAll}</Button> : null}
            <Button variant="secondary" size="sm" icon={Download} onClick={onExportEvents}>{PAGE_COPY.exportEvents}</Button>
          </div>
        </div>
        {data.eventsTruncated ? (
          <p className="border-b border-[var(--a-line)] px-4 py-2 text-xs text-[var(--color-text-secondary)]" data-report-truncated="">{PAGE_COPY.truncated}</p>
        ) : null}
        <EventTable data={data} city={city} />
      </section>

      <ul className="list-disc space-y-1 pl-5 text-xs text-[var(--color-text-tertiary)]" data-report-notes="">
        {PAGE_COPY.notes.map((n) => <li key={n}>{n}</li>)}
      </ul>
    </div>
  );
}

export function ExplorerReportPage() {
  const [days, setDays] = useState(7);
  const [city, setCity] = useState("");
  const load = useCallback(() => fetchExplorerReport(days), [days]);
  const state = useServerRead(load);
  const data = state.data?.data;
  const exportCities = () => {
    if (!data) return;
    const { columns, rows } = cityCsv(data);
    exportCsv(columns, rows, exportName("cities", days));
  };
  const exportEvents = () => {
    if (!data) return;
    const { columns, rows } = eventCsv(data, city);
    exportCsv(columns, rows, exportName("events", days, city));
  };
  return (
    <div className="flex flex-col gap-6" data-explorer-report-page="">
      <PageHeader title={PAGE_COPY.title} description={PAGE_COPY.description} />
      <div className="flex flex-wrap items-end gap-3" data-report-filters="">
        <div className="w-44">
          <Select aria-label="Period" value={String(days)} onChange={(e) => { setDays(Number(e.target.value)); setCity(""); }}
            options={PERIODS.map((p) => ({ value: String(p.value), label: p.label }))} />
        </div>
      </div>
      <ReportView state={state} city={city} onCity={setCity} onExportCities={exportCities} onExportEvents={exportEvents} />
    </div>
  );
}

export default ExplorerReportPage;
