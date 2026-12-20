// #4912 bundle B — Admin › Explorer app › City and event report. The one server
// call behind the page. It returns the server's stored report or throws an
// Error carrying its code; no failure becomes an empty answer here (the page
// says "Couldn't load", never 0). Staff only: the server checks is_admin_user.
import { supabase } from "../lib/supabase";
import { periodDays } from "../lib/explorerReportModel";

/** { periodDays, snapshotDate, asOf, data } for the last 7, 30 or 90 days. */
export async function fetchExplorerReport(days = 7) {
  const { data, error } = await supabase.rpc("admin_explorer_report", { p_days: periodDays(days) });
  if (error) {
    const err = new Error(error.message || "The server did not answer.");
    err.code = error.code;
    throw err;
  }
  if (data === null || data === undefined || typeof data !== "object" || !data.data) {
    const err = new Error("The server sent nothing back.");
    err.code = "empty";
    throw err;
  }
  return data;
}

/** Friendly words for the server's refusals. */
export function explorerReportErrorWords(error) {
  const msg = String(error?.message || "");
  const code = String(error?.code || "");
  if (code === "P0002" || /no_snapshot/.test(msg)) return "The first report is prepared tonight, just after midnight UTC. Come back tomorrow.";
  if (code === "42501" || /not_authorized|permission denied/.test(msg)) return "Only Mingla admins can open this report.";
  if (code === "PGRST202" || code === "42883" || /could not find the function|does not exist/i.test(msg)) {
    return "This report is not switched on yet. It needs its database update first.";
  }
  if (code === "22023" || /invalid_request/.test(msg)) return "That period is not stored. Pick 7, 30 or 90 days.";
  if (code === "57014" || /statement timeout|canceling statement/i.test(msg)) return "The server took too long. Try again.";
  if (/Failed to fetch|NetworkError|network/i.test(msg)) return "You look offline. Check your connection and try again.";
  return msg || "Something went wrong. Try again.";
}
