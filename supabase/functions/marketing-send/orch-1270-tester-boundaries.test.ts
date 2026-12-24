// The only hold left on a text, to the minute, on the shipped helper: Nigerian networks drop ours from
// 20:00 to 08:00 in Lagos (UTC+1, no summer time), so those wait for 08:00 and are never given up on.
import { assertEquals } from "jsr:@std/assert@1";
import { decideSmsDisposition } from "./index.ts";

const t = (name: string, fn: () => void) => Deno.test({ name, sanitizeResources: false, sanitizeOps: false, fn });
const ng = (at: string, existing: { attempt_count?: number | null } | null = null) => decideSmsDisposition("NG", new Date(at), existing);
const until = (next_attempt_at: string, attempt_count = 1) => ({ action: "defer" as const, next_attempt_at, attempt_count });

t("19:58 in Lagos sends; 19:59 waits, so it cannot reach a closed network; 20:00 and midnight wait", () => {
  assertEquals(ng("2026-07-15T18:58:59Z"), { action: "send" });
  for (const at of ["2026-07-15T18:59:00Z", "2026-07-15T19:00:00Z", "2026-07-15T23:00:00Z"]) {
    assertEquals(ng(at), until("2026-07-16T07:00:00.000Z"), at);
  }
});

t("07:59 still waits for 08:00 the same morning; 08:00 sends", () => {
  assertEquals(ng("2026-07-16T06:59:59Z"), until("2026-07-16T07:00:00.000Z"));
  assertEquals(ng("2026-07-16T07:00:00Z"), { action: "send" });
});

t("a text held many times is still held or sent, never failed for waiting", () => {
  assertEquals(ng("2026-07-15T22:00:00Z", { attempt_count: 99 }), until("2026-07-16T07:00:00.000Z", 100));
  assertEquals(ng("2026-07-16T09:00:00Z", { attempt_count: 99 }), { action: "send" });
});

t("a US text at 3 AM where the guest is goes now, also one the old rule had held", () => {
  const threeInNewYork = new Date("2026-07-15T07:00:00Z");
  assertEquals(decideSmsDisposition("US", threeInNewYork, null), { action: "send" });
  assertEquals(decideSmsDisposition("US", threeInNewYork, { attempt_count: 30 }), { action: "send" });
  assertEquals(decideSmsDisposition(null, threeInNewYork, null), { action: "send" });
});
