// Issue #5023: City report on Platform health. The words and numbers; no React and no network.

export const dollars = (micro) => `$${(Number(micro || 0) / 1_000_000).toFixed(2)}`;

const SCAN_WORDS = {
  queued: "Waiting to start", running: "Scanning now", prepared: "Reading results", waiting: "Reading results", done: "Up to date",
};
const ERROR_WORDS = [
  [/^search_failed:serper_4(00|02|03)/, "Search credits may have run out"],
  [/^search_/, "Search didn't answer"],
  [/^ai_/, "The AI didn't finish"],
  [/^worker_stopped/, "The scan was cut off"],
];

export const errorWords = (error) => ERROR_WORDS.find(([re]) => re.test(error || ""))?.[1] || (error ? "Something went wrong" : "");

/** What one city's row says: { label, tone, detail, canRetry } */
export function cityStatus(city, overview) {
  if (city.state === "paused") return { label: "Resting", tone: "default", detail: "No host events for 30 days. It wakes when a host needs it.", canRetry: false };
  const scan = city.scan;
  if (!scan) return { label: "Waiting to start", tone: "info", detail: "", canRetry: false };
  if (scan.state === "failed") return { label: "Scan failed", tone: "error", detail: errorWords(scan.error), canRetry: true };
  if (scan.state === "queued" && !overview.can_scan) {
    return { label: "On hold", tone: "warning", detail: overview.scanning ? "This month's limit is reached." : "Scanning is off.", canRetry: false };
  }
  return { label: SCAN_WORDS[scan.state] || scan.state, tone: scan.state === "done" ? "success" : "info", detail: scan.state !== "done" && scan.error ? `Trying again. ${errorWords(scan.error)}.` : "", canRetry: false };
}

const ORDER = { error: 0, warning: 1, info: 2, success: 3, default: 4 };
export function cityRows(overview) {
  return (overview?.cities || [])
    .map((city) => ({ ...city, status: cityStatus(city, overview) }))
    .sort((a, b) => ORDER[a.status.tone] - ORDER[b.status.tone] || a.name.localeCompare(b.name));
}

export function spendLine(overview) {
  const base = `${dollars(overview.spent_microusd)} of ${dollars(overview.cap_microusd)} this month`;
  if (!overview.can_scan) return overview.scanning ? `${base}. New scans wait until the 1st.` : `${base}. Scanning is off.`;
  return overview.can_check_dates ? base : `${base}. One-off date checks wait until the 1st; Monday scans carry on.`;
}

export function cityReportErrorWords(error) {
  const message = String(error?.message || "");
  if (error?.code === "42501") return "Only Mingla admins can open or change this.";
  if (error?.code === "PGRST202" || /could not find the function/i.test(message)) return "City report needs its database update first.";
  if (/failed to fetch|network/i.test(message)) return "You look offline. Check your connection and try again.";
  return "The server didn't answer. Try again.";
}
