// #4892 — a Blast text reaches guests on every in-service area code.
//
// Run: deno test --allow-read --allow-net --allow-env --no-check supabase/functions/marketing-send/issue_4892_sms_reach.implementor.test.ts
//
// MINGLA-INVARIANT: I-4892-UNKNOWN-LOCAL-TIME-SENDS-NOW | issue #4892 | A marketing text whose local time Mingla cannot work out is sent at once, never held or failed for it (Seth, 14 Dec 2026); a known zone keeps the quiet-hours hold.
// MINGLA-INVARIANT: I-4892-INVALID-PHONE-IS-RECORDED | issue #4892 | A stored phone that is not E.164 is written as failed('invalid_recipient') and counted, never skipped without a row.
//
// Drives the real processClaimedCampaigns over a fake database at 07:00 UTC
// (02:00 Eastern, out of every US window):
//   - an area code Mingla cannot place (500) is texted now;
//   - 336 (missing before #4892, Eastern now) and 202 are held for quiet hours;
//   - "(202) 555-0199" (not E.164) gets one failed row, invalid_recipient,
//     and never reaches the provider — sealed Blast and legacy list alike.
// FAILS ON REVERT: restore `fail("unknown_timezone")` in decideSmsDisposition
// (500 is then failed, not texted), or restore the silent `continue` for a
// non-E.164 phone (no invalid_recipient row).

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { FakeTime } from "https://deno.land/std@0.224.0/testing/time.ts";

import { seededSmsSwitches } from "../_shared/__tests__/_issue4273SmsSwitchesFixture.ts";
import { smsAdapter } from "../_shared/adapters/smsAdapter.ts";
import { decideSmsDisposition, processClaimedCampaigns, SMS_INVALID_RECIPIENT } from "./index.ts";

const t = (name: string, fn: () => Promise<void> | void) =>
  Deno.test({ name, sanitizeResources: false, sanitizeOps: false, fn });

const UNPLACED = "+15005550100"; // 500: not a geographic code, still routes as US
const WAS_MISSING = "+13365550101"; // 336: North Carolina, Eastern
const KNOWN = "+12025550142"; // 202: DC, Eastern
const NOT_E164 = "(202) 555-0199";
const NIGHT = new Date("2026-11-09T07:00:00Z"); // 02:00 EST

type Write = { table: string; op: string; payload: unknown };

function fakeDb(writes: Write[], sealed: boolean) {
  const brandId = "48920000-0000-4000-8000-0000000000b1";
  const row = (key: string, phone: string) => ({
    contact_key: key,
    display_name: "Guest",
    first_name: "Guest",
    raw_email: null,
    raw_phone: phone,
    order_count: 1,
    total_spend_minor: 0,
    total_spend_currency: "USD",
    last_event_id: null,
    last_event_name: null,
    last_purchase_at: null,
    email_marketing_ok: false,
    sms_marketing_ok: true,
  });
  const builder = (table: string) => {
    let op = "select";
    const result = () => {
      if (op === "upsert" && table === "marketing_messages") {
        return { data: { id: `msg-${writes.length}` }, error: null };
      }
      if (op !== "select") return { data: null, error: null };
      if (table === "marketing_audiences") {
        return {
          data: {
            id: "aud",
            brand_id: brandId,
            query_definition: { kind: "all_brand_people", brand_id: brandId },
          },
          error: null,
        };
      }
      if (table === "brands") {
        return { data: { id: brandId, name: "Lantern Room", slug: "lantern-room" }, error: null };
      }
      if (table === "marketing_messages") return { data: null, error: null };
      if (table === "marketing_book_send_executions") {
        return { data: sealed ? { id: "exec" } : null, error: null };
      }
      return { data: [], error: null };
    };
    const chain: Record<string, unknown> = {};
    for (const method of ["eq", "in", "is", "neq", "or", "order", "range", "limit"]) {
      chain[method] = () => chain;
    }
    const write = (kind: string) => (payload?: unknown) => {
      op = kind;
      writes.push({ table, op, payload: payload ?? null });
      return chain;
    };
    chain.select = () => chain;
    chain.insert = write("insert");
    chain.update = write("update");
    chain.upsert = write("upsert");
    chain.delete = write("delete");
    chain.maybeSingle = () => Promise.resolve(result());
    chain.single = () => Promise.resolve(result());
    chain.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(result()).then(resolve, reject);
    return chain;
  };
  return {
    from: builder,
    rpc: (name: string) =>
      Promise.resolve(
        name === "biz_marketing_book_send_audience"
          ? {
            data: {
              brand_id: brandId,
              reach: { total: 4, reachable_email: 0, reachable_sms: 4 },
              rows: [
                row("unplaced", UNPLACED),
                row("missing", WAS_MISSING),
                row("known", KNOWN),
                row("bad", NOT_E164),
              ],
            },
            error: null,
          }
          : { data: null, error: null },
      ),
  };
}

async function runNightSend(sealed: boolean) {
  const writes: Write[] = [];
  const sentTo: string[] = [];
  const realSend = smsAdapter.send;
  const time = new FakeTime(NIGHT);
  smsAdapter.send = (input) => {
    sentTo.push(input.to);
    return Promise.resolve({
      ok: true,
      status: "sent",
      providerMessageId: `SM-${sentTo.length}`,
      provider: "twilio",
      segments: 1,
      // deno-lint-ignore no-explicit-any
    } as any);
  };
  try {
    const summary = await processClaimedCampaigns(
      // deno-lint-ignore no-explicit-any
      fakeDb(writes, sealed) as any,
      [{
        id: "48920000-0000-4000-8000-0000000000c1",
        account_id: "48920000-0000-4000-8000-0000000000d1",
        brand_id: "48920000-0000-4000-8000-0000000000b1",
        audience_id: "aud",
        channel: "sms",
        channel_payload: { kind: "sms", body: "Doors at 9." },
        name: "Night",
        scheduled_for: null,
        // deno-lint-ignore no-explicit-any
      }] as any,
      {
        live: true,
        resendApiKey: "re_test_key",
        smsRoutes: [{ country: "US", provider: "twilio" }],
        smsSwitches: seededSmsSwitches(),
        // deno-lint-ignore no-explicit-any
      } as any,
    );
    return { summary, writes, sentTo };
  } finally {
    smsAdapter.send = realSend;
    time.restore();
  }
}

const messageRows = (writes: Write[]) =>
  writes.filter((w) => w.table === "marketing_messages" && w.op === "upsert")
    .map((w) => w.payload as { recipient_phone: string; status: string; failure_reason?: string });

t("#4892 R-1 an unplaceable number is sent now; known zones still wait for quiet hours", () => {
  assertEquals(decideSmsDisposition(UNPLACED, "US", NIGHT, null).action, "send");
  assertEquals(decideSmsDisposition(WAS_MISSING, "US", NIGHT, null).action, "defer");
  assertEquals(decideSmsDisposition(KNOWN, "US", NIGHT, null).action, "defer");
  // Inside the window everyone goes.
  const noon = new Date("2026-11-09T17:00:00Z");
  assertEquals(decideSmsDisposition(WAS_MISSING, "US", noon, null).action, "send");
});

for (const sealed of [true, false]) {
  const kind = sealed ? "sealed Blast" : "legacy list";
  t(`#4892 R-2 (${kind}) at 2 AM: 500 is texted, 336 and 202 are held, the bad number is recorded`, async () => {
    const { summary, writes, sentTo } = await runNightSend(sealed);
    assertEquals(sentTo, [UNPLACED], JSON.stringify(summary));
    const rows = messageRows(writes);
    const finalFor = (phone: string) => rows.filter((r) => r.recipient_phone === phone).at(-1);
    assertEquals(finalFor(WAS_MISSING)?.status, "deferred");
    assertEquals(finalFor(KNOWN)?.status, "deferred");
    assertEquals(
      rows.some((r) => r.failure_reason === "unknown_timezone"),
      false,
      "unknown_timezone is never written any more",
    );
    const bad = rows.filter((r) => r.recipient_phone === NOT_E164);
    assertEquals(bad.length, 1, "one row for the number that is not E.164");
    assertEquals(bad[0].status, "failed");
    assertEquals(bad[0].failure_reason, SMS_INVALID_RECIPIENT);
    assertEquals(SMS_INVALID_RECIPIENT, "invalid_recipient");
  });
}
