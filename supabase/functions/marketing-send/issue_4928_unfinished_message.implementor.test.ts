// MINGLA-INVARIANT: I-4928-MESSAGE-SEND-LANE | issue #4928 | send_unfinished_v1 sends each claimed person exactly one message by the campaign's method and nothing to a refused claim; it records every provider answer, sends nothing while not live, stops at its time budget leaving the campaign sending for the same request id, holds texts in quiet hours, sends push with no Finish booking token, and the generic Blast resolver refuses the unfinished_checkouts kind.
// #4928 S4 — Message / Message all, the marketing-send lane (./unfinishedMessage.ts).
//
// What the database guarantees is proven against PostgreSQL 17, not a fake, in
// supabase/migrations/__tests__/issue_4928_unfinished_message.implementor.pg17.test.sql:
//   a person who pays between the quote and the send is never claimed (M-5, SC-F3), one claim
//   per person per group (M-8), a replay answers the same group with each campaign's status
//   (M-9), at most one host message per person per window across groups, so a retry with a new
//   request id messages nobody twice (M-12), two racing prepares with one request id end in one
//   group (M-15, 23505 answered as a replay). The tests here cover what this file decides: the
//   order of methods, the time budget and continuation, paging, quiet hours, push without a
//   token, the totals a replay reports and the rendering.
//
// Fails on revert: drop the channel filter and U-1 sends twice; drop the live gate and U-5 calls a
// provider; drop the time budget and U-11 never answers done:false; finalize a campaign whose
// recipients failed to load and U-13 fails; drop the quiet-hours hold and U-14 texts at night;
// give push a token and U-16 fails; drop the resolver throw and U-10 resolves contacts through
// the generic path; send a replay with the request's words and U-19 fails.
import { assert, assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  fillTokens,
  type GroupTotals,
  parseUnfinishedSendBody,
  renderUnfinishedMessageEmail,
  runUnfinishedSend,
  tokenValues,
  type UnfinishedClaim,
  type UnfinishedDeps,
  type UnfinishedMethod,
  type UnfinishedMethodsInput,
  type UnfinishedRecipient,
} from "./unfinishedMessage.ts";
import { resolveAudience } from "../_shared/marketingAudience.ts";
import { unfinishedPrepareError } from "./unfinishedMessageAction.ts";

const EVENT = "11111111-1111-4111-8111-111111111111";
const REQ = "22222222-2222-4222-8222-222222222222";
const SMS_TEMPLATE = "{brand}: your {event} tickets are saved. Finish in one tap: {finish_link}";
// 12:00 UTC = 13:00 in Lagos: outside quiet hours.
const NOON = Date.parse("2026-12-18T12:00:00Z");

function person(id: string, channel: UnfinishedMethod, extra: Partial<UnfinishedRecipient> = {}): UnfinishedRecipient {
  return {
    unfinishedId: id,
    channel,
    firstName: "Kemi",
    email: channel === "email" ? `${id}@guest.test` : null,
    phone: channel === "sms" ? "+2348030000000" : null,
    userId: channel === "push" ? "33333333-3333-4333-8333-333333333333" : null,
    eventId: EVENT,
    eventTitle: "Rooftop Supper",
    eventTimezone: "Africa/Lagos",
    eventSlug: "rooftop-supper",
    startsAt: "2026-12-20T18:00:00Z",
    cartLabel: "2 × General",
    brandId: "44444444-4444-4444-8444-444444444444",
    brandName: "Harmattan Club",
    brandSlug: "harmattan-club",
    brandContactEmail: null,
    ...extra,
  };
}

/** A campaign's channel_payload as unfinished_checkout_message_prepare stores it. */
function storedPayload(channel: UnfinishedMethod, methods: UnfinishedMethodsInput): Record<string, unknown> | null {
  if (channel === "email" && methods.email) {
    return { kind: "email", subject: methods.email.subject, body_html: methods.email.body, body_text: methods.email.body };
  }
  if (channel === "sms" && methods.sms) return { kind: "sms", body: methods.sms.body };
  if (channel === "push" && methods.push) return { kind: "push", title: methods.push.title, body: methods.push.body };
  return null;
}

interface Calls {
  email: Array<{ to: string; subject: string; html: string; text: string }>;
  sms: Array<{ to: string; message: string }>;
  push: Array<{ userId: string; title: string; body: string }>;
  begin: Array<{ campaignId: string; unfinishedId: string; tokenHash: string | null }>;
  pages: Array<{ campaignId: string; after: string | null; limit: number }>;
  finish: Array<{ ledgerId: string; ok: boolean; reason: string | null }>;
  finalized: string[];
  /** Campaigns the server will finish later: id, reason, when, people the event start cut. */
  waits: unknown[][];
}

/**
 * A stand-in for the database's answers. It keeps a ledger like the SQL does (a claimed person is
 * no longer resolved for the group), so continuation can be exercised; the rules themselves
 * (paid, window, allowance) are the pg17 suite's.
 */
function fakeDeps(opts: {
  recipients: Partial<Record<UnfinishedMethod, UnfinishedRecipient[]>>;
  skip?: Record<string, UnfinishedClaim>;
  live?: boolean;
  failEmail?: boolean;
  replay?: boolean;
  status?: string;
  /** Milliseconds the clock moves on each provider call. */
  tick?: number;
  now?: number;
  failRecipients?: boolean;
  ledger?: Set<string>;
  /** The words the group was created with (each campaign's channel_payload). Default: BODY's. */
  stored?: UnfinishedMethodsInput;
}): { deps: UnfinishedDeps; calls: Calls; ledger: Set<string> } {
  const calls: Calls = { email: [], sms: [], push: [], begin: [], pages: [], finish: [], finalized: [], waits: [] };
  const ledger = opts.ledger ?? new Set<string>();
  const sent = new Set<string>();
  let clock = opts.now ?? NOON;
  const advance = (): void => {
    clock += opts.tick ?? 0;
  };
  const totals = (): GroupTotals => {
    const byMethod: Record<UnfinishedMethod, number> = { push: 0, email: 0, sms: 0 };
    for (const key of sent) byMethod[key.split(":")[0] as UnfinishedMethod] += 1;
    return { sent: sent.size, failed: calls.finish.filter((f) => !f.ok).length, byMethod };
  };
  const deps: UnfinishedDeps = {
    prepare: () =>
      Promise.resolve({
        replay: opts.replay === true,
        groupId: REQ,
        campaigns: (Object.keys(opts.recipients) as UnfinishedMethod[]).map((channel) => ({
          id: `c-${channel}`,
          channel,
          status: opts.status ?? "sending",
          payload: storedPayload(channel, opts.stored ?? BODY.methods),
        })),
      }),
    recipients: (campaignId, after, limit) => {
      calls.pages.push({ campaignId, after, limit });
      if (opts.failRecipients) return Promise.reject(new Error("db down"));
      const all = (opts.recipients[campaignId.slice(2) as UnfinishedMethod] ?? [])
        .filter((p) => !ledger.has(p.unfinishedId))
        .sort((a, b) => a.unfinishedId.localeCompare(b.unfinishedId));
      return Promise.resolve(all.filter((p) => after === null || p.unfinishedId > after).slice(0, limit));
    },
    begin: (campaignId, unfinishedId, tokenHash) => {
      calls.begin.push({ campaignId, unfinishedId, tokenHash });
      const refused = opts.skip?.[unfinishedId];
      if (refused !== undefined) return Promise.resolve(refused);
      if (ledger.has(unfinishedId)) return Promise.resolve({ skipped: "already_in_group" } as UnfinishedClaim);
      ledger.add(unfinishedId);
      return Promise.resolve({ ledgerId: `l-${campaignId.slice(2)}:${unfinishedId}`, messageId: `m-${unfinishedId}` });
    },
    finish: (ledgerId, ok, reason) => {
      calls.finish.push({ ledgerId, ok, reason });
      if (ok) sent.add(ledgerId.slice(2));
      return Promise.resolve();
    },
    finalize: (campaignId) => {
      calls.finalized.push(campaignId);
      return Promise.resolve("sent");
    },
    groupTotals: () => Promise.resolve(totals()),
    shortLink: () => Promise.resolve("https://usemingla.com/m/55555555-5555-4555-8555-555555555555"),
    signUnsubscribe: () => Promise.resolve("unsub-token"),
    sendEmail: (input) => {
      advance();
      calls.email.push(input);
      return Promise.resolve(opts.failEmail ? { ok: false, error: "provider_500" } : { ok: true });
    },
    sendSms: (input) => {
      advance();
      calls.sms.push(input);
      return Promise.resolve({ ok: true });
    },
    sendPush: (input) => {
      advance();
      calls.push.push(input);
      return Promise.resolve({ ok: true });
    },
    emailWait: (campaignId, reason, nextAt, eventStarted) => {
      calls.waits.push([campaignId, reason, nextAt, eventStarted]);
      return Promise.resolve();
    },
    sender: () => ({ fromHeader: "Harmattan Club <harmattan-club@campaigns.usemingla.com>", replyTo: "support@usemingla.com" }),
    live: opts.live ?? true,
    webOrigin: "https://host.usemingla.com",
    unsubscribeOrigin: "https://usemingla.com/unsubscribe",
    randomToken: () => "t".repeat(43),
    sha256Hex: () => Promise.resolve("a".repeat(64)),
    now: () => clock,
    log: () => {},
  };
  return { deps, calls, ledger };
}

const BODY = parseUnfinishedSendBody({
  client_request_id: REQ,
  event_id: EVENT,
  unfinished_ids: null,
  methods: {
    push: { title: "{event}", body: "Your tickets are still in your cart. Tap to finish." },
    email: {
      subject: "Your seats for {event} are still waiting",
      body: "Hi {first_name}, you were almost done booking {event} on {date}. We kept your {cart}, so it only takes a tap.\n\n{finish_link}",
    },
    sms: { body: SMS_TEMPLATE },
  },
})!;

Deno.test("U-1 one message per person, by the campaign's own method (push, email, SMS)", async () => {
  const { deps, calls } = fakeDeps({
    recipients: {
      push: [person("pia", "push")],
      email: [person("ken", "email"), person("sam", "email")],
      // A row of another method in this campaign's list is never sent here.
      sms: [person("pat", "sms"), person("zed", "email")],
    },
  });
  const result = await runUnfinishedSend("actor", BODY, deps);
  assertEquals(calls.push.length, 1);
  assertEquals(calls.email.map((e) => e.to).sort(), ["ken@guest.test", "sam@guest.test"]);
  assertEquals(calls.sms.map((s) => s.to), ["+2348030000000"]);
  assertEquals(result.sent, 4);
  assertEquals(result.byMethod, { push: 1, email: 2, sms: 1 });
  assertEquals(result.done, true);
  assertEquals(calls.finalized, ["c-push", "c-email", "c-sms"]);
});

Deno.test("U-4 a provider failure is recorded (the reminder comes back in SQL)", async () => {
  const { deps, calls } = fakeDeps({ recipients: { email: [person("sam", "email")] }, failEmail: true });
  const result = await runUnfinishedSend("actor", BODY, deps);
  assertEquals(result.failed, 1);
  assertEquals(result.sent, 0);
  assertEquals(calls.finish, [{ ledgerId: "l-email:sam", ok: false, reason: "provider_500" }]);
});

Deno.test("U-5 not live: no provider is called, each claim is closed as preview_skipped", async () => {
  const { deps, calls } = fakeDeps({
    recipients: { push: [person("pia", "push")], email: [person("sam", "email")], sms: [person("pat", "sms")] },
    live: false,
  });
  const result = await runUnfinishedSend("actor", BODY, deps);
  assertEquals(calls.email.length + calls.sms.length + calls.push.length, 0);
  assertEquals(result.previewSkipped, 3);
  assert(calls.finish.every((f) => !f.ok && f.reason === "preview_skipped"));
});

Deno.test("U-7 the email: tokens filled, the link is the one button, brand text escaped", () => {
  const values = tokenValues(person("sam", "email", { brandName: "<script>x</script>" }), "https://usemingla.com/m/abc");
  const out = renderUnfinishedMessageEmail({
    subject: BODY.methods.email!.subject,
    body: BODY.methods.email!.body,
    values,
    brandName: "<script>x</script>",
    unsubscribeUrl: "https://usemingla.com/unsubscribe/u",
  });
  assertEquals(out.subject, "Your seats for Rooftop Supper are still waiting");
  assert(out.html.includes("Hi Kemi, you were almost done booking Rooftop Supper on"));
  assert(out.html.includes("2 × General"));
  assertEquals(out.html.split("Finish booking</a>").length - 1, 1, "one Finish booking button");
  assert(!out.html.includes("<script>x</script>"));
  assert(out.html.includes("https://usemingla.com/unsubscribe/u"));
  assert(out.text.includes("https://usemingla.com/m/abc"));
  assert(!/\{(first_name|event|date|cart|brand|finish_link)\}/.test(out.html + out.text), "no token left unfilled");
});

Deno.test("U-8 the SMS template is 160 characters or less with the short link and the STOP line", () => {
  const values = tokenValues(person("pat", "sms"), "https://usemingla.com/m/55555555-5555-4555-8555-555555555555");
  const sms = `${fillTokens(SMS_TEMPLATE, values)}\n\nReply STOP to opt out.`;
  assert(sms.length <= 160, `SMS is ${sms.length} characters`);
});

Deno.test("U-9 parse: unknown methods, empty bodies and bad ids are refused", () => {
  const base = { client_request_id: REQ, event_id: EVENT, methods: { sms: { body: "x" } } };
  assert(parseUnfinishedSendBody(base) !== null);
  assertEquals(parseUnfinishedSendBody({ ...base, methods: { fax: { body: "x" } } }), null);
  assertEquals(parseUnfinishedSendBody({ ...base, methods: { sms: { body: "  " } } }), null);
  assertEquals(parseUnfinishedSendBody({ ...base, methods: {} }), null);
  assertEquals(parseUnfinishedSendBody({ ...base, event_id: "nope" }), null);
  assertEquals(parseUnfinishedSendBody({ ...base, unfinished_ids: ["nope"] }), null);
  assertEquals(parseUnfinishedSendBody({ ...base, unfinished_ids: [] }), null);
});

Deno.test("U-10 the generic Blast resolver refuses the unfinished_checkouts kind (no contact path)", async () => {
  let message = "";
  try {
    // deno-lint-ignore no-explicit-any
    await resolveAudience({} as any, {
      kind: "unfinished_checkouts",
      brand_id: "44444444-4444-4444-8444-444444444444",
      event_id: EVENT,
      unfinished_ids: null,
    }, "c-email");
  } catch (error) {
    message = String(error);
  }
  assert(message.includes("unfinished_audience_uses_its_own_lane"));
});

Deno.test("U-11 a large send stops at its time budget (done:false, campaign left sending), and the same request id continues it with nobody sent twice", async () => {
  const people = Array.from({ length: 30 }, (_, i) => person(`p${String(i).padStart(2, "0")}`, "email"));
  const ledger = new Set<string>();
  // Each email takes 2 s of a 10 s budget: about 5 per run.
  const first = fakeDeps({ recipients: { email: people }, tick: 2_000, ledger });
  const r1 = await runUnfinishedSend("actor", BODY, first.deps, { budgetMs: 10_000, pageSize: 4 });
  assertEquals(r1.done, false);
  assertEquals(first.calls.finalized, [], "the campaign stays sending");
  assert(first.calls.email.length >= 4 && first.calls.email.length <= 6);
  // The client repeats the same request id: a replay whose campaign is still sending.
  let rounds = 1;
  let last = r1;
  const reached = new Set(first.calls.email.map((e) => e.to));
  while (!last.done && rounds < 20) {
    const again = fakeDeps({ recipients: { email: people }, tick: 2_000, ledger, replay: true });
    last = await runUnfinishedSend("actor", BODY, again.deps, { budgetMs: 10_000, pageSize: 4 });
    for (const e of again.calls.email) {
      assert(!reached.has(e.to), `${e.to} was sent twice`);
      reached.add(e.to);
    }
    rounds += 1;
    if (last.done) assertEquals(again.calls.finalized, ["c-email"]);
  }
  assertEquals(last.done, true);
  assertEquals(reached.size, 30, "everyone reached once across the runs");
  assert(rounds > 2, "it took several runs");
});

Deno.test("U-12 a replay of a finished group sends nothing and reports the group's totals (never sent:0)", async () => {
  const ledger = new Set<string>();
  const first = fakeDeps({ recipients: { email: [person("sam", "email"), person("ken", "email")] }, ledger });
  await runUnfinishedSend("actor", BODY, first.deps);
  const replay = fakeDeps({ recipients: { email: [person("sam", "email")] }, ledger, replay: true, status: "sent" });
  replay.deps.groupTotals = () => Promise.resolve({ sent: 2, failed: 0, byMethod: { push: 0, email: 2, sms: 0 } });
  const result = await runUnfinishedSend("actor", BODY, replay.deps);
  assert(result.replay);
  assertEquals(result.done, true);
  assertEquals(replay.calls.email.length + replay.calls.begin.length + replay.calls.pages.length, 0);
  assertEquals(result.sent, 2);
  assertEquals(result.byMethod.email, 2);
});

Deno.test("U-13 a recipients read that fails leaves the campaign sending (done:false), never closed as if done", async () => {
  const { deps, calls } = fakeDeps({ recipients: { email: [person("sam", "email")] }, failRecipients: true });
  const result = await runUnfinishedSend("actor", BODY, deps);
  assertEquals(result.done, false);
  assertEquals(calls.finalized, []);
});

Deno.test("U-14 at 3 AM everything goes at once, except a Nigerian text: the server sends that at 8 (#4931)", async () => {
  const night = Date.parse("2026-12-18T02:00:00Z"); // 3 AM in Lagos
  const recipients = {
    push: [person("pia", "push")],
    email: [person("sam", "email")],
    sms: [person("pat", "sms"), person("una", "sms", { phone: "+12125550123" })],
  };
  const { deps, calls, ledger } = fakeDeps({ recipients, now: night });
  const result = await runUnfinishedSend("actor", BODY, deps);
  assertEquals([calls.push.length, calls.email.length, calls.sms.map((c) => c.to)], [1, 1, ["+12125550123"]]);
  assertEquals([result.dropped, result.textWaitingCount, result.done], [0, 1, true]);
  assert(!calls.begin.some((b) => b.unfinishedId === "pat"), "a waiting text is not claimed");
  assertEquals(calls.waits, [["c-sms", "retry", "2026-12-18T07:00:00.000Z", 0]]);
  assert(!calls.finalized.includes("c-sms"), "its campaign stays open");
  // At 8 the server runs the same Message again: only the waiting person is left.
  const morning = fakeDeps({ recipients, now: Date.parse("2026-12-18T07:00:00Z"), ledger, replay: true });
  const rest = await runUnfinishedSend("actor", BODY, morning.deps);
  assertEquals(morning.calls.sms.map((c) => c.to), ["+2348030000000"]);
  assertEquals([rest.textWaitingCount, morning.calls.waits, morning.calls.finalized.includes("c-sms")], [undefined, [], true]);
});

Deno.test("U-14b a Nigerian text that would land after the event starts is not sent, and is said now", async () => {
  const { deps, calls } = fakeDeps({
    recipients: { sms: [person("pat", "sms", { startsAt: "2026-12-18T07:00:00Z" })] },
    now: Date.parse("2026-12-18T02:00:00Z"),
  });
  const result = await runUnfinishedSend("actor", BODY, deps);
  assertEquals([calls.sms.length, result.droppedReasons.event_started, result.textWaitingCount], [0, 1, undefined]);
  assertEquals(calls.finalized, ["c-sms"]);
});

Deno.test("U-15 every refusal is counted by its reason, and nothing is sent for it", async () => {
  const { deps, calls } = fakeDeps({
    recipients: { email: [person("a1", "email"), person("a2", "email"), person("a3", "email"), person("a4", "email")] },
    skip: {
      a1: { skipped: "paid" },
      a2: { skipped: "recently_messaged" },
      a3: { skipped: "allowance" },
    },
  });
  const result = await runUnfinishedSend("actor", BODY, deps);
  assertEquals(calls.email.map((e) => e.to), ["a4@guest.test"]);
  assertEquals(result.dropped, 3);
  assertEquals(result.droppedReasons, { paid: 1, recently_messaged: 1, allowance: 1 });
});

Deno.test("U-16 push carries no Finish booking token; email and SMS each carry their own", async () => {
  const { deps, calls } = fakeDeps({
    recipients: { push: [person("pia", "push")], email: [person("sam", "email")], sms: [person("pat", "sms")] },
  });
  await runUnfinishedSend("actor", BODY, deps);
  assertEquals(calls.begin.find((b) => b.unfinishedId === "pia")?.tokenHash, null);
  assertEquals(calls.begin.find((b) => b.unfinishedId === "sam")?.tokenHash, "a".repeat(64));
  assertEquals(calls.begin.find((b) => b.unfinishedId === "pat")?.tokenHash, "a".repeat(64));
  assert(!/resume=|usemingla\.com\/m\//.test(calls.push[0].body + calls.push[0].title));
});

Deno.test("U-17 recipients are read a page at a time after a cursor", async () => {
  const people = ["a", "b", "c", "d", "e"].map((id) => person(id, "email"));
  const { deps, calls } = fakeDeps({ recipients: { email: people } });
  const result = await runUnfinishedSend("actor", BODY, deps, { pageSize: 2 });
  assertEquals(calls.pages.map((p) => p.after), [null, "b", "d"]);
  assertEquals(result.sent, 5);
});

Deno.test("U-18 every refusal of the send has its own answer code (the composer says each in words)", () => {
  assertEquals(unfinishedPrepareError("42501"), { status: 403, error: "UNFINISHED_MESSAGE_FORBIDDEN" });
  assertEquals(unfinishedPrepareError("55000"), { status: 409, error: "UNFINISHED_MESSAGE_OFF" });
  assertEquals(unfinishedPrepareError("22023"), { status: 400, error: "UNFINISHED_MESSAGE_INVALID" });
  assertEquals(unfinishedPrepareError("P0002"), { status: 400, error: "UNFINISHED_MESSAGE_INVALID" });
  assertEquals(unfinishedPrepareError(undefined), { status: 500, error: "UNFINISHED_MESSAGE_FAILED" });
  assertEquals(unfinishedPrepareError("23505"), { status: 500, error: "UNFINISHED_MESSAGE_FAILED" });
});

Deno.test("U-19 a replay sends the group's stored words, never the words of the request in hand (S4 test P3-5)", async () => {
  // The group was made with BODY's email; the retry (same request id) arrives with the host's
  // edited, SMS-only methods. The replay continues the email campaign with the stored email.
  const edited = parseUnfinishedSendBody({
    client_request_id: REQ,
    event_id: EVENT,
    unfinished_ids: null,
    methods: { sms: { body: "EDITED {finish_link}" } },
  })!;
  const { deps, calls } = fakeDeps({ recipients: { email: [person("ken", "email")] }, replay: true });
  const result = await runUnfinishedSend("actor", edited, deps);
  assertEquals(calls.email.length, 1);
  assertEquals(calls.email[0].subject, "Your seats for Rooftop Supper are still waiting");
  assertEquals(calls.sms.length, 0);
  assertEquals(result.sent, 1);
  // And edited words for a stored method are not used either.
  const editedEmail = parseUnfinishedSendBody({
    client_request_id: REQ,
    event_id: EVENT,
    unfinished_ids: null,
    methods: { email: { subject: "EDITED SUBJECT", body: "EDITED {finish_link}" } },
  })!;
  const again = fakeDeps({ recipients: { email: [person("sam", "email")] }, replay: true });
  await runUnfinishedSend("actor", editedEmail, again.deps);
  assertEquals(again.calls.email[0].subject, "Your seats for Rooftop Supper are still waiting");
  assert(!again.calls.email[0].text.includes("EDITED"));
});
