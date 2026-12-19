// #4959 Admin texts — tester adversarial suite (different angles from the implementor's happy paths).
//
//   ADV-1  the Admin meter (mingla-admin/src/lib/textMessage.js) and the server's per-person segments agree for every
//          body length 120..500, in GSM-7, with GSM extension characters and with an emoji, for both footers
//          (SC-9, SC-2). A 10-letter name is the meter's stand-in, so the server is run with a 10-letter name.
//   ADV-2  SC-9 boundaries on the server's composed text: 160 GSM = 1, 161 = 2, "€" costs 2, an emoji = 70/67.
//   ADV-3  malformed numbers never become recipients: +234 with 9 or 11 national digits, +2340..., +1 with a 0/1
//          area code or exchange, a Canadian number while Canada is off (SC-6, SC-5).
//   ADV-4  a SCHEDULED text (rows stored with no hold) drained at 21:00 Lagos and 03:00 New York sends nothing and
//          holds every row until its window opens (SC-8, I-ADMIN-TEXT-HOLD-NOT-SKIP).
//   ADV-5  an account-level opt-out (user_id only, no number) made after review is honoured at send; a row on its
//          last try that fails again is failed, never handed to the provider a 4th time (SC-3, SC-7).
import { assert, assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { computeSegments } from "../_shared/adapters/smsAdapter.ts";
import { parseSmsCountrySwitches } from "../_shared/smsCountrySwitches.ts";
import type { SmsSendInput } from "../_shared/adapters/smsAdapter.ts";
import { finalTextFor, OPTOUT_LINK_SAMPLE, textReachFor, validTextNumber } from "./textRules.ts";
import { processClaimedTextCampaign, type TextDeps } from "./text.ts";
// The Admin meter itself (plain ESM, no React).
import { computeSegments as meterSegments, meteredText, textMeter } from "../../../mingla-admin/src/lib/textMessage.js";

type Row = Record<string, unknown>;

const SWITCHES = parseSmsCountrySwitches({
  marketingServiceSid: "MG" + "b".repeat(32),
  countries: [
    { country: "NG", marketingEnabled: true, sender: "termii", registrationRequired: false, registrationDone: false },
    { country: "US", marketingEnabled: true, sender: "toll_free", registrationRequired: false, registrationDone: false },
    { country: "CA", marketingEnabled: false, sender: "toll_free", registrationRequired: false, registrationDone: false },
  ],
}, { US: true, NG: true });

Deno.test("#4959 ADV-1 the Admin meter equals the server's segments for every length, alphabet and footer", () => {
  const fills = [
    { name: "gsm", unit: "a" },
    { name: "gsm-ext", unit: "a€" },
    { name: "emoji", unit: "a", tail: "🎉" },
  ];
  let checked = 0;
  for (const fill of fills) {
    for (let n = 120; n <= 500; n += 1) {
      let body = "Mingla: hi {first_name} ";
      while (body.length < n) body += fill.unit;
      body = body.slice(0, n) + (fill.tail ?? "");
      for (const route of ["termii", "toll_free"] as const) {
        const server = computeSegments(finalTextFor(body, "Abcdefghij", route));
        const meter = meterSegments(meteredText(body, [route]));
        assertEquals(meter, server, `${fill.name} n=${n} ${route}: meter ${meter} vs server ${server}`);
        const shown = textMeter(body, [route]);
        assertEquals(shown.segments, server, `${fill.name} n=${n} ${route}: textMeter`);
        if (server > 3) assertEquals(shown.state, "block");
        checked += 1;
      }
    }
  }
  assert(checked > 2000);
});

Deno.test("#4959 ADV-2 SC-9 boundaries on the composed text the provider gets", () => {
  // Toll-free footer "\n\nReply STOP to opt out." is 24 GSM characters.
  const footer = "\n\nReply STOP to opt out.".length;
  const fill = (len: number, ch = "a") => "Mingla:" + ch.repeat(len - "Mingla:".length);
  assertEquals(computeSegments(finalTextFor(fill(160 - footer), null, "toll_free")), 1, "160 GSM characters is one text");
  assertEquals(computeSegments(finalTextFor(fill(161 - footer), null, "toll_free")), 2, "161 is two");
  // One "€" (2 septets) instead of an "a" pushes exactly-160 over the line.
  assertEquals(computeSegments(finalTextFor(fill(159 - footer) + "€", null, "toll_free")), 2, "€ counts 2");
  // An emoji makes the whole text UCS-2: 70 units in one, 67 per part after that.
  const linkFooter = ("\n\nStop: " + OPTOUT_LINK_SAMPLE).length;
  const emojiBody = (units: number) => "Mingla:" + "a".repeat(units - "Mingla:".length - 2) + "🎉";
  assertEquals(computeSegments(finalTextFor(emojiBody(70 - linkFooter), null, "termii")), 1, "70 UCS-2 units is one");
  assertEquals(computeSegments(finalTextFor(emojiBody(71 - linkFooter), null, "termii")), 2, "71 is two");
});

Deno.test("#4959 ADV-3 malformed and switched-off numbers never become recipients", () => {
  const bad = ["+234803000000", "+23480300000011", "+2340803000000", "+10125550123", "+12121550123", "+1212555012"];
  for (const phone of bad) assertEquals(validTextNumber(phone).ok, false, phone);
  const rows = [
    ...bad.map((phone, i) => ({ person_key: `b:${i}`, phone_e164: phone, marketing_consent: "yes" })),
    { person_key: "ca", phone_e164: "+14165550123", marketing_consent: "yes" }, // Toronto: Canada is off
    { person_key: "ok", phone_e164: "+2348030000009", marketing_consent: "yes" },
  ];
  const reach = textReachFor(rows, {
    body: "Mingla: hi",
    switches: SWITCHES,
    suppressions: { phones: new Set(), userIds: new Set() },
    now: new Date("2026-12-19T12:00:00Z"),
  });
  assertEquals(reach.recipients.map((r) => r.recipient_phone), ["+2348030000009"]);
  assertEquals(reach.reasons.number_wrong, bad.length);
  assertEquals(reach.reasons.country_off, 1);
  assertEquals(reach.countryOff, { CA: 1 });
});

// ─── A small drain harness (independent of the implementor's) ────────────────
function drainDb(rows: Row[], extra: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = {
    admin_email_log: [{ id: "c-1", channel: "text", status: "sending", text_body: "Mingla: hi {first_name}", audience: { mode: "people" } }],
    admin_text_recipient_deliveries: rows.map((r, i) => ({
      id: `d-${i}`, person_key: `u:${i}`, campaign_id: "c-1", status: "pending", attempts: 0, next_attempt_at: "2026-01-01T00:00:00Z",
      held_until: null, provider_attempted_at: null, personalization: { first_name: "Ada", email: null }, segments: 1,
      optout_code: r.route === "toll_free" ? null : `code${String(i).padStart(4, "0")}`, ...r,
    })),
    channel_suppressions: [],
    marketing_unsubscribes: [],
    ...extra,
  };
  function chain(table: string | null, source: () => Row[]) {
    const filters: Array<(r: Row) => boolean> = [];
    let patch: Row | null = null;
    let head = false;
    let single = false;
    let range: [number, number] | null = null;
    let limit: number | null = null;
    const run = () => {
      let hit = source().filter((r) => filters.every((f) => f(r)));
      if (patch) for (const r of hit) Object.assign(r, patch);
      const count = hit.length;
      if (range) hit = hit.slice(range[0], range[1] + 1);
      if (limit !== null) hit = hit.slice(0, limit);
      if (single) return { data: hit[0] ?? null, error: null, count };
      return { data: head ? null : hit.map((r) => ({ ...r })), error: null, count };
    };
    const api: Record<string, unknown> = {
      select: (_c?: string, o?: { head?: boolean }) => ((head = !!o?.head), api),
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), api),
      in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), api),
      is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), api),
      not: (k: string, _o: string, v: unknown) => (filters.push((r) => (r[k] ?? null) !== v), api),
      order: () => api,
      range: (a: number, b: number) => ((range = [a, b]), api),
      limit: (n: number) => ((limit = n), api),
      update: (p: Row) => ((patch = p), api),
      insert: (r: Row) => (source().push({ id: crypto.randomUUID(), ...r }), api),
      maybeSingle: () => ((single = true), api),
      single: () => ((single = true), api),
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    void table;
    return api;
  }
  return {
    tables,
    from: (t: string) => chain(t, () => (tables[t] ??= [])),
    rpc: (fn: string) => {
      // [TEST-MOD-APPROVED #4959] rework D6: the drain now reads each person's consent in People right before the
      // batch (admin_people_directory by person_key); this fake answers 'yes' for every row, so the angles below are
      // unchanged.
      if (fn === "admin_people_directory") {
        return chain(null, () => tables.admin_text_recipient_deliveries.map((r) => ({ person_key: r.person_key, marketing_consent: "yes" })));
      }
      if (fn !== "claim_admin_text_delivery_batch") throw new Error(`unexpected rpc ${fn}`);
      // The migration's claim: due rows that are held, or pending/retrying under 3 tries.
      const now = Date.now();
      const due = tables.admin_text_recipient_deliveries.filter((r) =>
        Date.parse(String(r.next_attempt_at)) <= now &&
        (r.status === "held" || (["pending", "retrying"].includes(String(r.status)) && Number(r.attempts) < 3))
      );
      for (const r of due) r.status = "sending";
      return Promise.resolve({ data: due.map((r) => ({ ...r })), error: null });
    },
  };
}

function deps(now: Date, send: TextDeps["send"]): TextDeps {
  return {
    expandAudience: () => Promise.reject(new Error("unused")),
    assertCountConfirmed: () => {},
    isAdminCaller: () => Promise.resolve(true),
    createEmailCampaign: () => Promise.reject(new Error("unused")),
    goalReachedAmong: () => Promise.resolve(new Set()),
    campaignGoal: () => null,
    scheduleBackground: () => {},
    send,
    now: () => now,
    loadSwitches: () => Promise.resolve(SWITCHES),
    loadRates: () => Promise.resolve([]),
    newCode: () => "zzzz0000",
  };
}

function recorder(result: Partial<{ status: string; error: string }> = { status: "sent" }) {
  const calls: SmsSendInput[] = [];
  const send = async (input: SmsSendInput) => {
    calls.push(input);
    await input.beforeProviderIo?.();
    return {
      ok: result.status === "sent",
      status: (result.status ?? "sent") as "sent",
      providerMessageId: result.status === "sent" ? `pm-${calls.length}` : null,
      segments: 1,
      provider: "termii" as const,
      error: result.error,
    };
  };
  return { calls, send };
}

Deno.test("#4959 ADV-4 a scheduled text started at night holds every row and texts nobody", async () => {
  const db = drainDb([
    { recipient_phone: "+2348030000001", country: "NG", route: "termii" },
    { recipient_phone: "+12125550123", country: "US", route: "toll_free" },
  ]);
  const out = recorder();
  // 20:30 UTC = 21:30 Lagos and 15:30 New York: Lagos is closed, New York open.
  await processClaimedTextCampaign(db as never, db.tables.admin_email_log[0] as Row & { id: string }, deps(new Date("2026-12-19T20:30:00Z"), out.send));
  const [ng, us] = db.tables.admin_text_recipient_deliveries;
  assertEquals(ng.status, "held");
  assertEquals(ng.held_until, "2026-12-20T07:00:00.000Z");
  assertEquals(out.calls.map((c) => c.to), ["+12125550123"], "only the open window is texted");
  assertEquals(us.status, "accepted");
  // 08:00 UTC = 03:00 New York, 09:00 Lagos: a fresh US row is held, the Lagos row goes.
  db.tables.admin_text_recipient_deliveries.push({
    id: "d-9", person_key: "u:9", campaign_id: "c-1", status: "pending", attempts: 0, next_attempt_at: "2026-01-01T00:00:00Z",
    recipient_phone: "+13105550123", country: "US", route: "toll_free", personalization: {}, optout_code: null,
  });
  ng.next_attempt_at = "2026-01-01T00:00:00Z";
  await processClaimedTextCampaign(db as never, db.tables.admin_email_log[0] as Row & { id: string }, deps(new Date("2026-12-20T08:00:00Z"), out.send));
  const la = db.tables.admin_text_recipient_deliveries[2];
  assertEquals(la.status, "held", "03:00/00:00 in the US is held, never sent");
  assertEquals(out.calls.map((c) => c.to), ["+12125550123", "+2348030000001"]);
});

Deno.test("#4959 ADV-5 an account opt-out after review is honoured; a last try never becomes a 4th send", async () => {
  const db = drainDb([
    { recipient_phone: "+2348030000001", country: "NG", route: "termii", profile_id: "user-opted-out" },
    { recipient_phone: "+2348030000002", country: "NG", route: "termii", status: "retrying", attempts: 2 },
  ], { channel_suppressions: [{ user_id: "user-opted-out", contact: null, channel: "sms", scope: "all", reason: "stop_keyword" }] });
  const out = recorder({ status: "failed", error: "provider_unavailable" });
  const campaign = db.tables.admin_email_log[0] as Row & { id: string };
  await processClaimedTextCampaign(db as never, campaign, deps(new Date("2026-12-19T12:00:00Z"), out.send));
  const [optedOut, lastTry] = db.tables.admin_text_recipient_deliveries;
  assertEquals(optedOut.status, "skipped_opt_out");
  assertEquals(out.calls.map((c) => c.to), ["+2348030000002"]);
  assertEquals([lastTry.status, lastTry.attempts], ["failed", 3]);
  // Draining again hands nobody to the provider.
  await processClaimedTextCampaign(db as never, campaign, deps(new Date("2026-12-19T12:05:00Z"), out.send));
  assertEquals(out.calls.length, 1);
  assertEquals(campaign.status, "failed");
});
