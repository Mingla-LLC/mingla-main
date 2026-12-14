// #4847 E11 (SC-28, the sending half) — outreach-runner step (e), qualified_leads.
// MINGLA-INVARIANT: I-QUALIFIED-LEAD-ONCE | issue #4847 | each queued row is fired once with its
//   stable event id qualified:<record>:<pipeline>, as the label's qualified kind, with the grade.
// Hermetic: the real step over a scripted claim/finish and a scripted conversion fire.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { qualifiedOutcome, sendQualifiedLeads } from "./qualifiedLeads.ts";
import type { HostEventInput } from "../_shared/adConversionFire.ts";
import { HOST_FUNNEL_EVENT_NAMES, parseHostFunnelEventId } from "../_shared/adEventCatalog.ts";

const REC = "48470000-0000-4000-e000-000000000601";
const REC2 = "48470000-0000-4000-e000-000000000602";

Deno.test("off: nothing is fired", async () => {
  const fired: HostEventInput[] = [];
  const out = await sendQualifiedLeads({
    claim: () => Promise.resolve({ data: { skipped: "off", rows: [] }, error: null }),
    finish: () => Promise.resolve({ error: null }),
    fire: (e) => { fired.push(e); return Promise.resolve(null); },
    log: () => {},
  });
  assertEquals(out, { done: 0, skipped: "off", failed: 0 });
  assertEquals(fired.length, 0);
});

Deno.test("each row fires once as its label's qualified kind, with the stable id and the grade", async () => {
  const fired: HostEventInput[] = [];
  const finished: string[] = [];
  const logs: string[] = [];
  const out = await sendQualifiedLeads({
    claim: () => Promise.resolve({ data: { rows: [
      { event_id: `qualified:${REC}:hosts`, record_id: REC, pipeline: "hosts", grade: "A", label: "host", subject_id: "form:x" },
      { event_id: `qualified:${REC2}:creators`, record_id: REC2, pipeline: "creators", grade: "B", label: "creator", subject_id: "booking" },
    ] }, error: null }),
    finish: (id, status, reason) => { finished.push(`${id}|${status}|${reason ?? ""}`); return Promise.resolve({ error: null }); },
    fire: (e) => {
      fired.push(e);
      return Promise.resolve(e.kind === "host_qualified_lead"
        ? { ok: true, eventId: e.eventId, results: [{ channel: "meta", status: "sent" }, { channel: "snap", status: "skipped", reason: "no_channel_event" }] }
        : { ok: true, eventId: e.eventId, results: [{ channel: "meta", status: "skipped", reason: "no_connection" }] });
    },
    log: (l) => logs.push(l),
  });
  assertEquals(fired.map((e) => [e.kind, e.eventId, e.subjectType, e.subjectId, e.leadGrade]), [
    ["host_qualified_lead", `qualified:${REC}:hosts`, "lead", `${REC}:hosts`, "A"],
    ["creator_qualified_lead", `qualified:${REC2}:creators`, "lead", `${REC2}:creators`, "B"],
  ]);
  assertEquals(finished, [
    `qualified:${REC}:hosts|sent|`,
    `qualified:${REC2}:creators|skipped|meta: no_connection`,
  ]);
  assertEquals(out, { done: 2, failed: 0 });
  // Counts only in the logs.
  assertEquals(logs.some((l) => l.includes(REC) || l.includes("form:x")), false);
});

Deno.test("a failure goes back for another try; a thrown fire is a failure", async () => {
  const finished: string[] = [];
  const out = await sendQualifiedLeads({
    claim: () => Promise.resolve({ data: { rows: [
      { event_id: `qualified:${REC}:hosts`, record_id: REC, pipeline: "hosts", grade: "A", label: "host", subject_id: "form:x" },
      { event_id: `qualified:${REC2}:hosts`, record_id: REC2, pipeline: "hosts", grade: "B", label: "host", subject_id: "form:y" },
    ] }, error: null }),
    finish: (id, status) => { finished.push(`${id.slice(-6)}|${status}`); return Promise.resolve({ error: null }); },
    fire: (e) => e.eventId.includes(REC2) ? Promise.reject(new Error("down")) : Promise.resolve({ ok: true, results: [{ channel: "meta", status: "failed", reason: "http_500" }] }),
    log: () => {},
  });
  assertEquals(finished, [":hosts|failed", ":hosts|failed"]);
  assertEquals(out.failed, 2);
});

Deno.test("C or an unknown label is never fired", async () => {
  const fired: HostEventInput[] = [];
  await sendQualifiedLeads({
    claim: () => Promise.resolve({ data: { rows: [
      { event_id: `qualified:${REC}:hosts`, record_id: REC, pipeline: "hosts", grade: "C", label: "host", subject_id: "form:x" },
    ] }, error: null }),
    finish: () => Promise.resolve({ error: null }),
    fire: (e) => { fired.push(e); return Promise.resolve(null); },
    log: () => {},
  });
  assertEquals(fired.length, 0);
});

Deno.test("a stored qualified id parses back to its kind (the retry lane)", () => {
  assertEquals(parseHostFunnelEventId(`qualified:${REC}:hosts`), { kind: "host_qualified_lead", subjectType: "lead", subjectId: `${REC}:hosts` });
  assertEquals(parseHostFunnelEventId(`qualified:${REC}:creators`)?.kind, "creator_qualified_lead");
  assertEquals(parseHostFunnelEventId("qualified:not-a-card"), null);
  assertEquals(HOST_FUNNEL_EVENT_NAMES.host_qualified_lead.snap, null);
});

Deno.test("outcome words", () => {
  assertEquals(qualifiedOutcome(null).status, "failed");
  assertEquals(qualifiedOutcome({ ok: true, deduped: true, results: [] }).status, "sent");
  assertEquals(qualifiedOutcome({ ok: false, reason: "no_context" }), { status: "failed", reason: "no_context" });
});
