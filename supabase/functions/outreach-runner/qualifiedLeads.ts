// #4847 E11 — outreach-runner step (e), qualified_leads (SC-28).
//
// A card's first A or B grade on a card from an ad queues one row in
// crm_qualified_leads (M13 trigger; event id qualified:<record>:<pipeline>).
// This step claims queued rows (crm_qualified_leads_claim: nothing while
// ops_settings.outreach_runner.on is false), fires each as HostQualifiedLead,
// CreatorQualifiedLead or LocalQualifiedLead through the one conversion path
// (fireAdConversion: Meta, TikTok and Reddit custom events, no Snap; the
// grade rides as lead_grade), and records the result
// (crm_qualified_lead_finish): sent, skipped (no platform took it, for
// example no connection) or failed (back in the queue until five tries).
// The conversion's own event id dedupes a resend on every platform.
// Logs carry counts only, never an id, a name or a contact.
import {
  QUALIFIED_KIND_FOR_LABEL,
  type LeadLabel,
} from "../_shared/adEventCatalog.ts";
import type {
  FireAdConversionResult,
  HostEventInput,
} from "../_shared/adConversionFire.ts";

export interface QualifiedRow {
  event_id: string;
  record_id: string;
  pipeline: string;
  grade: string;
  label: string;
  subject_id: string;
}

export interface QualifiedDeps {
  claim: (limit: number) => Promise<{ data: unknown; error: { message?: string } | null }>;
  finish: (eventId: string, status: "sent" | "skipped" | "failed", reason: string | null) => Promise<{ error: { message?: string } | null }>;
  fire: (hostEvent: HostEventInput) => Promise<FireAdConversionResult | null>;
  log?: (line: string) => void;
}

const LABELS = new Set<LeadLabel>(["host", "creator", "local"]);

/** The finished status of one fired conversion. */
export function qualifiedOutcome(
  result: FireAdConversionResult | null,
): { status: "sent" | "skipped" | "failed"; reason: string | null } {
  if (!result) return { status: "failed", reason: "fire_threw" };
  const results = result.results ?? [];
  if (results.some((r) => r.status === "sent")) return { status: "sent", reason: null };
  if (result.deduped) return { status: "sent", reason: "already_sent" };
  if (!result.ok) return { status: "failed", reason: (result.reason ?? "fire_failed").slice(0, 200) };
  if (results.some((r) => r.status === "failed")) {
    return { status: "failed", reason: results.filter((r) => r.status === "failed").map((r) => `${r.channel}: ${r.reason ?? "failed"}`).join("; ").slice(0, 200) };
  }
  return { status: "skipped", reason: (results.map((r) => `${r.channel}: ${r.reason ?? r.status}`).join("; ") || result.reason || "nothing_to_send").slice(0, 200) };
}

export async function sendQualifiedLeads(
  deps: QualifiedDeps,
  limit = 25,
): Promise<{ done: number; skipped?: string; failed: number }> {
  const log = deps.log ?? ((l: string) => console.log(l));
  const { data, error } = await deps.claim(limit);
  if (error) throw new Error("claim_failed");
  const body = (data ?? {}) as { skipped?: unknown; rows?: unknown };
  if (typeof body.skipped === "string") return { done: 0, skipped: body.skipped, failed: 0 };
  const rows = Array.isArray(body.rows) ? body.rows as QualifiedRow[] : [];
  let done = 0;
  let failed = 0;
  for (const row of rows) {
    const label = row.label as LeadLabel;
    if (!LABELS.has(label) || (row.grade !== "A" && row.grade !== "B")) {
      await deps.finish(row.event_id, "failed", "bad_row");
      failed++;
      continue;
    }
    let result: FireAdConversionResult | null = null;
    try {
      result = await deps.fire({
        kind: QUALIFIED_KIND_FOR_LABEL[label],
        eventId: row.event_id,
        subjectType: "lead",
        subjectId: `${row.record_id}:${row.pipeline}`,
        leadSource: "grade",
        leadGrade: row.grade,
      });
    } catch {
      result = null;
    }
    const outcome = qualifiedOutcome(result);
    const { error: finishError } = await deps.finish(row.event_id, outcome.status, outcome.reason);
    if (finishError) log("[outreach-runner] qualified_finish_failed");
    if (outcome.status === "failed") failed++;
    else done++;
  }
  log(`[outreach-runner] qualified_leads claimed=${rows.length} done=${done} failed=${failed}`);
  return { done, failed };
}
