// #4912 bundle B — Admin › Explorer app › City and event report
// (#/explorer-report). What explorers did by the city they are in (sign-ups,
// onboarding, activation, card views, saves, "I'm going", tickets) and by
// event (views, saves, RSVPs, tickets), for the last 7, 30 or 90 days, each
// table with a CSV export. The numbers are a stored report prepared once a
// day: the page makes one read and filters the events by city on screen.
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
import { useIsOwner } from "../context/AuthContext";
import {
  CITY_COLUMNS, EVENT_COLUMNS, PAGE_COPY, PERIODS, cityNameOf, cityNameWords, cityRows, citiesExport, countWords,
  eventRows, eventsExport, noEventsWords, periodWords, preparedWords, repeatedCityNames, stateForPeriod, viewsCoverageWords,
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
            const on = r.kind === "city" && Boolean(r.cityId) && selected === r.cityId;
            return (
              <tr key={r.key} data-report-city={r.kind} aria-selected={on || undefined}
                className={`border-b border-[var(--a-line)] last:border-0 ${r.kind === "totals" ? "bg-[var(--a-panel)] font-semibold" : ""} ${on ? "bg-[var(--a-soft)]" : ""}`}>
                <th scope="row" className={`${TD} text-left font-semibold text-[var(--color-text-primary)]`}>
                  {r.kind === "city" && r.cityId && onSelect ? (
                    <button type="button" data-report-city-pick={r.cityId} onClick={() => onSelect(on ? "" : r.cityId)} aria-pressed={on}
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

export function EventTable({ data, cityId = "" }) {
  const rows = eventRows(data, cityId);
  if (rows.length === 0) {
    return (
      <div className="px-4 py-10 text-center" data-report-events-empty="">
        <p className="font-semibold text-[var(--color-text-primary)]">{noEventsWords(data, cityId)}</p>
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
export function ReportView({ state, cityId = "", onCity, onExportCities, onExportEvents }) {
  const report = state.data;
  const data = report?.data;
  const cityName = cityNameOf(data, cityId);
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
      {report.stale ? (
        <p role="status" data-report-stale="" className="rounded-xl border border-[var(--a-line)] bg-[var(--a-soft)] px-4 py-3 text-sm font-medium text-[var(--color-text-primary)]">
          {PAGE_COPY.stale}
        </p>
      ) : null}
      {state.status === "error" ? (
        <LoadError title="Couldn't refresh the report" message={explorerReportErrorWords(state.error)} onRetry={state.retry} />
      ) : null}

      <section className={SECTION}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--a-line)] px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">{PAGE_COPY.byCity}</h2>
            <p className="text-xs text-[var(--color-text-tertiary)]">{PAGE_COPY.byCityHint}</p>
          </div>
          {/* #4847: the export buttons are the Owner's alone (the page passes no handler to anyone else). */}
          {onExportCities ? <Button variant="secondary" size="sm" icon={Download} onClick={onExportCities}>{PAGE_COPY.exportCities}</Button> : null}
        </div>
        <CityTable data={data} selected={cityId} onSelect={onCity} />
      </section>

      <section className={SECTION}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--a-line)] px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">
              {cityName ? `${PAGE_COPY.byEvent} · ${cityName}` : PAGE_COPY.byEvent}
            </h2>
            <p className="text-xs text-[var(--color-text-tertiary)]">{PAGE_COPY.byEventHint}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {cityId ? (
              <Button variant="secondary" size="sm" icon={X} data-report-show-all="" onClick={() => onCity("")}>{PAGE_COPY.showAll}</Button>
            ) : null}
            {onExportEvents ? <Button variant="secondary" size="sm" icon={Download} onClick={onExportEvents}>{PAGE_COPY.exportEvents}</Button> : null}
          </div>
        </div>
        {viewsCoverageWords(data) ? (
          <p className="border-b border-[var(--a-line)] px-4 py-2 text-xs font-medium text-[var(--color-text-primary)]" data-report-views-partial="">{viewsCoverageWords(data)}</p>
        ) : null}
        {data.eventsTruncated ? (
          <p className="border-b border-[var(--a-line)] px-4 py-2 text-xs text-[var(--color-text-secondary)]" data-report-truncated="">{PAGE_COPY.truncated}</p>
        ) : null}
        <EventTable data={data} cityId={cityId} />
      </section>

      <ul className="list-disc space-y-1 pl-5 text-xs text-[var(--color-text-tertiary)]" data-report-notes="">
        {PAGE_COPY.notes.map((n) => <li key={n}>{n}</li>)}
      </ul>
    </div>
  );
}

export function ExplorerReportPage() {
  const [days, setDays] = useState(7);
  const [cityId, setCityId] = useState("");
  const load = useCallback(() => fetchExplorerReport(days), [days]);
  const state = stateForPeriod(useServerRead(load), days);
  const save = (file) => { if (file) exportCsv(file.columns, file.rows, file.name); };
  const exportCities = () => save(citiesExport(state.data));
  const exportEvents = () => save(eventsExport(state.data, cityId));
  const canExport = useIsOwner();
  return (
    <div className="flex flex-col gap-6" data-explorer-report-page="">
      <PageHeader title={PAGE_COPY.title} description={PAGE_COPY.description} />
      <div className="flex flex-wrap items-end gap-3" data-report-filters="">
        <div className="w-44">
          <Select aria-label="Period" value={String(days)} onChange={(e) => { setDays(Number(e.target.value)); setCityId(""); }}
            options={PERIODS.map((p) => ({ value: String(p.value), label: p.label }))} />
        </div>
      </div>
      <ReportView state={state} cityId={cityId} onCity={setCityId} onExportCities={canExport ? exportCities : undefined} onExportEvents={canExport ? exportEvents : undefined} />
    </div>
  );
}

export default ExplorerReportPage;
