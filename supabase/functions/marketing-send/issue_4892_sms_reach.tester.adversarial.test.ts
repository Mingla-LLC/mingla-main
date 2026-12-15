/**
 * #4892 tester adversarial — boundaries the implementor suite does not hit.
 *
 * A-1 an unknown-zone number that already has an old, over-aged deferred row
 *     still sends now: the max-defer-age / max-attempts rule must never turn
 *     an unknown zone into quiet_hours_unreachable.
 * A-2 984 (NC, overlay of 919) is Eastern: at 21:30 Eastern (19:30 Mountain)
 *     it is held. The old table had Denver and would have sent.
 * A-3 564 (WA, overlay of 360) is Pacific: at 08:30 Eastern (05:30 Pacific)
 *     it is held. The old table had New_York and would have sent.
 * A-4 850 spans Central and Eastern: at 21:30 Eastern (20:30 Central) it is
 *     held, because one of its zones is outside the window.
 * A-5 a duplicated area code (two guests on 336) resolves the same way for
 *     both: inside the window both send, outside both are held.
 *
 * FAILS-ON-REVERT: restoring `return { action: "fail", reason: "unknown_timezone" }`
 * fails A-1; restoring the hand-typed US table (984 → Denver, 564 → New_York)
 * fails A-2 and A-3.
 */
import { assertEquals } from "jsr:@std/assert@1";
import { decideSmsDisposition } from "./index.ts";

const UNKNOWN = "+14565550103"; // 456 is not an in-service NANP geographic code
const OLD = new Date(Date.UTC(2026, 11, 13, 0, 0)).toISOString();

Deno.test("#4892 A-1 an unknown zone with an aged, over-attempted deferred row still sends now", () => {
  const night = new Date(Date.UTC(2026, 11, 15, 7, 30)); // 02:30 Eastern
  const d = decideSmsDisposition(UNKNOWN, "US", night, {
    status: "deferred",
    attempt_count: 99,
    created_at: OLD,
  });
  assertEquals(d.action, "send");
});

Deno.test("#4892 A-2 984 is Eastern: held at 21:30 Eastern", () => {
  const t = new Date(Date.UTC(2026, 11, 15, 2, 30)); // 21:30 EST, 19:30 MST
  assertEquals(decideSmsDisposition("+19845550101", "US", t, null).action, "defer");
});

Deno.test("#4892 A-3 564 is Pacific: held at 08:30 Eastern / 05:30 Pacific", () => {
  const t = new Date(Date.UTC(2026, 11, 14, 13, 30)); // 08:30 EST, 05:30 PST
  assertEquals(decideSmsDisposition("+15645550101", "US", t, null).action, "defer");
});

Deno.test("#4892 A-4 850 spans Central and Eastern: held when Eastern is past 21:00", () => {
  const t = new Date(Date.UTC(2026, 11, 15, 2, 30)); // 21:30 EST, 20:30 CST
  assertEquals(decideSmsDisposition("+18505550101", "US", t, null).action, "defer");
});

Deno.test("#4892 A-5 two guests on the same area code get the same decision", () => {
  const day = new Date(Date.UTC(2026, 11, 14, 19, 0)); // 14:00 EST
  const night = new Date(Date.UTC(2026, 11, 15, 7, 0)); // 02:00 EST
  for (const phone of ["+13365550101", "+13365550102"]) {
    assertEquals(decideSmsDisposition(phone, "US", day, null).action, "send");
    assertEquals(decideSmsDisposition(phone, "US", night, null).action, "defer");
  }
});
