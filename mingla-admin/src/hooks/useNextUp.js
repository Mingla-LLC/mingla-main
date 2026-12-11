// Issue #4847 S1.1, S2 — Next up (work_next_up) and the Work badge.
//
// The badge is my Next up items due today or overdue, capped at 99 by the
// server: not the total of open cards. One poll per tab (60 s, and on focus
// through useOpsPoll); the Next up view reads the same answer with its own
// scope (Mine, Team or a person).
import { useEffect } from "react";
import { useAuth } from "../context/AuthContext";
import { canOpenPage } from "../lib/access";
import { fetchNextUp } from "../services/crmService";
import { useOpsPoll } from "./useOpsWork";

export const NEXT_UP_CHANGED = "mingla:next-up-changed";

/** Tell every Next up reader (the badge, the view) to read again now. */
export function announceNextUpChange() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(NEXT_UP_CHANGED));
}

function useRefetchOnChange(refetch) {
  useEffect(() => {
    const again = () => refetch?.({ quiet: true });
    window.addEventListener(NEXT_UP_CHANGED, again);
    return () => window.removeEventListener(NEXT_UP_CHANGED, again);
  }, [refetch]);
}

export function useNextUp({ scope = "mine", owner = null, enabled = true } = {}) {
  const { access } = useAuth();
  const can = enabled && canOpenPage(access, "work-board") && Array.isArray(access?.areas) && access.areas.includes("crm");
  const read = useOpsPoll(() => fetchNextUp(scope, scope === "person" ? owner : null), {
    key: `${access?.email || ""}|next-up|${scope}|${owner || ""}`,
    intervalMs: 60_000,
    enabled: can,
  });
  useRefetchOnChange(read.refetch);
  return read;
}

export function useNextUpBadge() {
  const read = useNextUp({ scope: "mine" });
  const count = read.data && Number.isFinite(Number(read.data.count)) ? Math.min(Number(read.data.count), 99) : 0;
  return { count, capped: !!read.data?.count_capped, loaded: read.data != null };
}
