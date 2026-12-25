// Issue #5023: on Platform health, one line on how the Host city report is doing, and the way to its page.
import { SectionCard } from "./ui/Card";
import { Badge } from "./ui/Badge";
import { Skeleton } from "./ui/Skeleton";
import { LoadError } from "./ui/LoadError";
import { useServerRead } from "../hooks/useServerRead";
import { cityReportErrorWords, dollars, filterCounts } from "../lib/cityReportAdmin";
import { fetchCityReportOverview } from "../services/cityReportAdminService";

export function CityReportPanel() {
  const { status, data, error, retry } = useServerRead(fetchCityReportOverview);
  if (!data) {
    return status === "error"
      ? <LoadError title="Couldn't load the Host city report" message={cityReportErrorWords(error)} onRetry={retry} />
      : <SectionCard title="Host city report"><Skeleton height={18} /></SectionCard>;
  }
  const { look } = filterCounts(data);
  return (
    <SectionCard
      title="Host city report"
      badge={<Badge variant={look ? "warning" : data.visible && data.scanning ? "success" : "default"}>{look ? `${look} ${look === 1 ? "city needs" : "cities need"} a look` : data.visible && data.scanning ? "Working" : "Off"}</Badge>}
      action={<a href="#/host-city-report" className="inline-flex min-h-11 items-center rounded-xl border border-[var(--a-line)] px-4 text-sm font-semibold text-[var(--color-text-primary)] hover:bg-[var(--a-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-500)]">Open</a>}
    >
      <p className="text-sm text-[var(--color-text-secondary)]">{`${dollars(data.spent_microusd)} of ${dollars(data.cap_microusd)} used this month.`}</p>
    </SectionCard>
  );
}
