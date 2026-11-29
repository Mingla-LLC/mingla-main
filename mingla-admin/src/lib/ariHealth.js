export const ARI_HEALTH_WINDOWS = ["7d", "28d"];
export const ARI_HEALTH_COHORTS = ["all", "outside_hosts"];

export function selectAriHealth(health, windowKey = "7d", cohort = "all") {
  if (!ARI_HEALTH_WINDOWS.includes(windowKey)) return null;
  if (!ARI_HEALTH_COHORTS.includes(cohort)) return null;
  const value = health?.[windowKey]?.[cohort];
  return value && typeof value === "object" ? value : null;
}

export function healthPercent(value) {
  return value == null ? "—" : `${Math.round(Number(value) * 100)}%`;
}

export function healthMillis(value) {
  return value == null
    ? "—"
    : `${new Intl.NumberFormat().format(Number(value))} ms`;
}

export function healthCost(value) {
  return value == null ? "—" : `$${(Number(value) / 1_000_000).toFixed(4)}`;
}

export function healthRouteCostSummary(costMicros) {
  const tiers = costMicros?.by_route_tier || {};
  const labels = { quick: "Quick", considered: "Considered", deep: "Deep" };
  const measured = Object.entries(labels).flatMap(([key, label]) => {
    const tier = tiers[key];
    return Number(tier?.turns || 0) > 0
      ? [`${label} ${healthCost(tier.mean)} (${tier.turns})`]
      : [];
  });
  return measured.length > 0 ? measured.join(" · ") : "No route-tier cost data";
}

export function activeRuntimeDuplicates(versions = []) {
  const activeByKind = new Map();
  for (const version of versions) {
    if (version?.status !== "active" || !version.kind) continue;
    const rows = activeByKind.get(version.kind) || [];
    rows.push(version.version_key || version.id);
    activeByKind.set(version.kind, rows);
  }
  return [...activeByKind.entries()]
    .filter(([, rows]) => rows.length > 1)
    .map(([kind, versionKeys]) => ({ kind, versionKeys }));
}
