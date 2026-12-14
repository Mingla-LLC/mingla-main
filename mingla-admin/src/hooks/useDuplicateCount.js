// Issue #4847 M27 — the number of open possible-duplicate pairs (Hosts and Creators), for Work › Review's tab.
import { useOpsPoll } from "./useOpsWork";
import * as crm from "../services/crmService";

export function useDuplicateCount(tick = 0) {
  const h = useOpsPoll(() => crm.duplicatePairs("hosts"), { key: `dup-count|hosts|${tick}`, intervalMs: 300_000 });
  const c = useOpsPoll(() => crm.duplicatePairs("creators"), { key: `dup-count|creators|${tick}`, intervalMs: 300_000 });
  if (!h.data || !c.data) return null;
  return Number(h.data.total || 0) + Number(c.data.total || 0);
}
