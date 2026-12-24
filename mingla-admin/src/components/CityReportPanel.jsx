// Issue #5023: City report on Platform health: is it on for hosts, what it has cost this month, and every city's last scan.
import { useState } from "react";
import { SectionCard } from "./ui/Card";
import { Button } from "./ui/Button";
import { Badge } from "./ui/Badge";
import { Skeleton } from "./ui/Skeleton";
import { LoadError } from "./ui/LoadError";
import { useServerRead } from "../hooks/useServerRead";
import { timeAgo } from "../lib/formatters";
import { cityReportErrorWords, cityRows, spendLine } from "../lib/cityReportAdmin";
import { fetchCityReportOverview, retryCityReport, setCityReport } from "../services/cityReportAdminService";

function Switch({ label, detail, on, busy, onChange }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 py-2.5">
      <div className="min-w-0">
        <p className="text-sm font-medium text-[var(--color-text-primary)]">{label}</p>
        <p className="text-xs text-[var(--color-text-tertiary)]">{detail}</p>
      </div>
      <div className="flex items-center gap-3">
        <Badge variant={on ? "success" : "default"}>{on ? "On" : "Off"}</Badge>
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => onChange(!on)} aria-label={`Turn ${on ? "off" : "on"}: ${label}`}>{on ? "Turn off" : "Turn on"}</Button>
      </div>
    </div>
  );
}

export function CityReportPanel() {
  const { status, data, error, retry } = useServerRead(fetchCityReportOverview);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const run = async (work) => {
    setBusy(true);
    setProblem("");
    try {
      await work();
      retry();
    } catch (err) {
      setProblem(cityReportErrorWords(err));
    } finally {
      setBusy(false);
    }
  };
  if (!data) {
    return status === "error"
      ? <LoadError title="Couldn't load City report" message={cityReportErrorWords(error)} onRetry={retry} />
      : <SectionCard title="City report"><Skeleton height={18} /></SectionCard>;
  }
  const rows = cityRows(data);
  return (
    <SectionCard title="City report" subtitle={spendLine(data)} noPadding>
      <div className="divide-y divide-[var(--gray-100)] px-5">
        <Switch label="Show it to hosts" detail="Every host sees the report for their city." on={data.visible} busy={busy} onChange={(v) => run(() => setCityReport({ visible: v }))} />
        <Switch label="Scan the web" detail={`${data.searches} searches and ${data.date_checks} date checks this month.`} on={data.scanning} busy={busy} onChange={(v) => run(() => setCityReport({ scanning: v }))} />
      </div>
      {problem ? <p role="alert" className="px-5 py-2 text-sm text-[var(--color-error-500)]">{problem}</p> : null}
      {status === "error" ? <p role="alert" className="px-5 py-2 text-sm text-[var(--color-error-500)]">{cityReportErrorWords(error)}</p> : null}
      {rows.length === 0 ? (
        <p className="px-5 py-8 text-center text-sm text-[var(--color-text-tertiary)]">No cities yet. They appear within 15 minutes.</p>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className="border-y border-[var(--gray-200)] text-[11px] font-semibold uppercase tracking-wider text-[var(--color-text-tertiary)]">
                <th scope="col" className="px-5 py-2.5">City</th>
                <th scope="col" className="px-3 py-2.5">Scan</th>
                <th scope="col" className="px-3 py-2.5 text-right">Events ahead</th>
                <th scope="col" className="px-3 py-2.5">Last scanned</th>
                <th scope="col" className="px-3 py-2.5"><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((city) => (
                <tr key={city.id} className="border-b border-[var(--gray-100)] last:border-b-0">
                  <td className="px-5 py-2.5">
                    <p className="font-medium text-[var(--color-text-primary)]">{city.name}{city.country_code ? `, ${city.country_code}` : ""}</p>
                    <p className="text-xs text-[var(--color-text-tertiary)]">{city.origin === "launched" ? "Launched" : "Opened by a host"}{city.shared_with ? ` · shared with ${city.shared_with}` : ""}</p>
                  </td>
                  <td className="px-3 py-2.5">
                    <Badge variant={city.status.tone}>{city.status.label}</Badge>
                    {city.status.detail ? <p className="mt-1 text-xs text-[var(--color-text-tertiary)]">{city.status.detail}</p> : null}
                    {city.failed_dates ? <p className="mt-1 text-xs text-[var(--color-text-tertiary)]">{`${city.failed_dates} date ${city.failed_dates === 1 ? "check" : "checks"} failed`}</p> : null}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{city.events}</td>
                  <td className="px-3 py-2.5 text-[var(--color-text-secondary)]">{city.last_scanned_at ? timeAgo(city.last_scanned_at) : "Not yet"}</td>
                  <td className="px-3 py-2.5 text-right">
                    {city.status.canRetry || city.failed_dates ? <Button variant="secondary" size="sm" disabled={busy} onClick={() => run(() => retryCityReport(city.id))} aria-label={`Try ${city.name} again`}>Try again</Button> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SectionCard>
  );
}
