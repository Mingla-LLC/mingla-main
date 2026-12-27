// MINGLA-INVARIANT: I-4912-SAVE-NUDGE-ONE-MESSAGE | issue #4912 | For one person and step the nudge sender re-reads that the nudge is still due before any send, sends a push when push is allowed, sends an email only when push is switched off or OneSignal reports no subscription, never emails after any other push answer, bars the row from push before an email is tried, and uses keys fixed per person and step so a retried run cannot deliver twice.
// #4912 bundle C explorer-save-nudge.
import { assert, assertEquals, assertMatch, assertRejects, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  BATCH_LIMIT,
  buildNudgeEmail,
  inboxKey,
  emailRefusedForGood,
  NUDGE_FROM,
  type NudgeDeps,
  type NudgeRow,
  processRow,
  pushIdempotencyKey,
  RUN_BUDGET_MS,
  runNudge,
  unsubscribeCampaignId,
  unsubscribeExp,
} from "./nudge.ts";
import { buildDeps, CALL_TIMEOUT_MS, PUSH_TIMEOUT_MS, type WiringInput } from "./wiring.ts";
import { sendPush } from "../_shared/push-utils.ts";
import {
  PLATFORM_UNSUB_CAMPAIGN_RE,
  signUnsubscribeToken,
  verifyUnsubscribeToken,
} from "../_shared/marketingTokens.ts";
import { APP_CTA_LABEL, MINGLA_APP_LINK_URL } from "../_shared/email/appLink.ts";

const USER = "49120000-0000-4000-8000-0000000000a1";
const PUSH_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function row(over: Partial<NudgeRow> = {}): NudgeRow {
  return {
    userId: USER,
    step: 24,
    cityId: null,
    signedUpAt: "2026-12-20T09:00:00Z",
    attempts: 1,
    pushTitle: "Lagos is waiting",
    pushBody: "Save one place you'd actually go.",
    emailSubject: "Your first save",
    emailBody: "Hi there.\n\nSave one place <you'd> go & we'll do the rest.\nSee you inside.",
    email: "ada@harmattan-guest.ng",
    pushAllowed: true,
    emailAllowed: true,
    ...over,
  };
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

interface Calls {
  marks: Array<[string, number, string, string | null, string | null]>;
  inbox: Array<Record<string, unknown>>;
  pushes: Array<Record<string, unknown>>;
  emails: Array<Record<string, unknown>>;
  pushSent: string[];
  claimLimits: number[];
  logs: string[];
  stillDue: number;
  emailOnly: Array<[string, number, string]>;
  order: string[];
}

function harness(over: Partial<NudgeDeps> = {}, rows: NudgeRow[] = [row()]) {
  const calls: Calls = {
    marks: [], inbox: [], pushes: [], emails: [], pushSent: [], claimLimits: [], logs: [], stillDue: 0, emailOnly: [], order: [],
  };
  const deps: NudgeDeps = {
    isServiceBearer: () => true,
    hasProviderKeys: () => true,
    claimDue: (limit) => {
      calls.claimLimits.push(limit);
      return Promise.resolve(rows);
    },
    stillDue: () => {
      calls.stillDue += 1;
      return Promise.resolve(true);
    },
    pushStillAllowed: () => Promise.resolve(true),
    emailOnly: (userId, step, email) => {
      calls.emailOnly.push([userId, step, email]);
      calls.order.push("emailOnly");
      return Promise.resolve(true);
    },
    mark: (userId, step, state, channel, reason) => {
      calls.marks.push([userId, step, state, channel, reason]);
      return Promise.resolve();
    },
    writeInbox: (input) => {
      calls.inbox.push(input as unknown as Record<string, unknown>);
      return Promise.resolve({ ok: true, notificationId: "49120000-0000-4000-8000-0000000000n1" });
    },
    sendPush: (input) => {
      calls.pushes.push(input as unknown as Record<string, unknown>);
      return Promise.resolve({ accepted: true });
    },
    markPushSent: (id) => {
      calls.pushSent.push(id);
      return Promise.resolve();
    },
    signUnsubscribe: (email, campaignId, exp) => Promise.resolve(`tok.${email}.${campaignId}.${exp}`),
    sendEmail: (input) => {
      calls.emails.push(input as unknown as Record<string, unknown>);
      calls.order.push("sendEmail");
      return Promise.resolve({ ok: true });
    },
    sha256Hex,
    now: () => new Date("2026-12-21T12:00:00Z"),
    log: (m) => {
      calls.logs.push(m);
    },
    ...over,
  };
  return { deps, calls };
}

const post = () => new Request("https://x.test/functions/v1/explorer-save-nudge", { method: "POST" });

Deno.test("D-1: only a POST from the service role runs; a missing provider key claims nothing", async () => {
  let h = harness();
  assertEquals((await runNudge(new Request("https://x.test/", { method: "GET" }), h.deps)).status, 405);
  assertEquals(h.calls.claimLimits.length, 0);
  h = harness({ isServiceBearer: () => false });
  assertEquals((await runNudge(post(), h.deps)).status, 401);
  assertEquals(h.calls.claimLimits.length, 0);
  h = harness({ hasProviderKeys: () => false });
  const res = await runNudge(post(), h.deps);
  assertEquals(res.status, 503);
  assertEquals(h.calls.claimLimits.length, 0, "nobody is claimed, so everyone stays due");
});

Deno.test("D-2: nobody due is a clean 200 with no sends", async () => {
  const h = harness({}, []);
  const res = await runNudge(post(), h.deps);
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { ok: true, claimed: 0, push: 0, email: 0, skipped: 0, retried: 0, failed: 0 });
  assertEquals(h.calls.claimLimits, [BATCH_LIMIT]);
  assertEquals(h.calls.pushes.length + h.calls.emails.length + h.calls.inbox.length, 0);
});

Deno.test("D-4: push accepted is one inbox row, one push, sent as push, and no email", async () => {
  const h = harness();
  assertEquals((await processRow(row(), h.deps)).kind, "push");
  assertEquals(h.calls.inbox.length, 1);
  const inbox = h.calls.inbox[0];
  assertEquals(inbox.type, "explorer_save_nudge");
  assertEquals(inbox.deepLink, "mingla://home", "the top-level deepLink notify-dispatch stores (ORCH-1030)");
  assertEquals((inbox.data as Record<string, unknown>).deepLink, "mingla://home");
  assertEquals(inbox.idempotencyKey, `explorer_save_nudge:24:${USER}`);
  assertEquals(inbox.title, "Lagos is waiting");
  const push = h.calls.pushes[0];
  assertEquals(push.title, "Lagos is waiting");
  assertEquals(push.body, "Save one place you'd actually go.");
  assertEquals(push.data, {
    deepLink: "mingla://home",
    step: 24,
    type: "explorer_save_nudge",
    notificationId: "49120000-0000-4000-8000-0000000000n1",
  });
  assertEquals(h.calls.marks, [[USER, 24, "sent", "push", null]]);
  assertEquals(h.calls.pushSent, ["49120000-0000-4000-8000-0000000000n1"]);
  assertEquals(h.calls.emails.length, 0);
});

Deno.test("#4931: an alert the team switched off or keeps in the bell only is skipped, with no push and no email in its place", async () => {
  for (const noPush of ["alert_off", "list_only"] as const) {
    const h = harness({ writeInbox: () => Promise.resolve({ ok: true, notificationId: null, noPush }) });
    assertEquals((await processRow(row(), h.deps)).kind, "skipped");
    assertEquals([h.calls.pushes.length, h.calls.emails.length], [0, 0]);
    assertEquals(h.calls.marks, [[USER, 24, "skipped", null, noPush]]);
  }
  const quiet = harness({ writeInbox: () => Promise.resolve({ ok: true, notificationId: "n1", loud: false }) });
  await processRow(row(), quiet.deps);
  assertEquals(quiet.calls.pushes[0].loud, false);
});

Deno.test("D-5: no push subscription falls to email; with email not allowed it is skipped", async () => {
  const noSub = { sendPush: () => Promise.resolve({ accepted: false as const, code: "provider_no_valid_subscription" }) };
  let h = harness(noSub);
  assertEquals((await processRow(row(), h.deps)).kind, "email");
  assertEquals(h.calls.emails.length, 1);
  assertEquals(h.calls.marks, [[USER, 24, "sent", "email", null]]);
  h = harness(noSub);
  assertEquals((await processRow(row({ emailAllowed: false }), h.deps)).kind, "skipped");
  assertEquals(h.calls.emails.length, 0);
  assertEquals(h.calls.marks, [[USER, 24, "skipped", null, "no_channel"]]);
  h = harness(noSub);
  assertEquals((await processRow(row({ email: null }), h.deps)).kind, "skipped");
  assertEquals(h.calls.emails.length, 0);
});

Deno.test("D-6: every other push answer never emails: retried, or failed when the request is wrong", async () => {
  const retry: Record<string, string> = {
    provider_outcome_unknown: "push_outcome_unknown",
    provider_rate_limited: "push_provider_rate_limited",
    provider_config_missing: "push_provider_config_missing",
    provider_config_rejected: "push_provider_config_rejected",
    local_before_provider_io_failed: "push_local_before_provider_io_failed",
    something_new: "push_something_new",
  };
  for (const [code, reason] of Object.entries(retry)) {
    const h = harness({ sendPush: () => Promise.resolve({ accepted: false as const, code }) });
    assertEquals((await processRow(row(), h.deps)).kind, "retried", code);
    assertEquals(h.calls.marks, [[USER, 24, "retry", null, reason]], code);
    assertEquals(h.calls.emails.length, 0, `${code} must not email`);
  }
  for (const code of ["local_payload_invalid", "provider_request_invalid", "provider_request_rejected"]) {
    const h = harness({ sendPush: () => Promise.resolve({ accepted: false as const, code }) });
    assertEquals((await processRow(row(), h.deps)).kind, "failed", code);
    assertEquals(h.calls.marks, [[USER, 24, "failed", null, `push_${code}`]], code);
    assertEquals(h.calls.emails.length, 0, `${code} must not email`);
    assert(h.calls.logs.some((l) => l.includes(code)), "a refused push is logged");
  }
});

Deno.test("D-7: the unknown-outcome reason is exactly the one the database bars from email", async () => {
  const h = harness({ sendPush: () => Promise.resolve({ accepted: false as const, code: "provider_outcome_unknown" }) });
  await processRow(row(), h.deps);
  assertEquals(h.calls.marks[0][4], "push_outcome_unknown");
  const sql = await Deno.readTextFile(
    new URL("../../migrations/20290311004912_issue_4912_explorer_save_nudge.sql", import.meta.url),
  );
  assertStringIncludes(sql, "p_state = 'retry' AND p_reason = 'push_outcome_unknown'");
});

Deno.test("D-8: push not allowed goes straight to email, with no inbox row and no push", async () => {
  const h = harness();
  assertEquals((await processRow(row({ pushAllowed: false }), h.deps)).kind, "email");
  assertEquals(h.calls.inbox.length, 0);
  assertEquals(h.calls.pushes.length, 0);
  assertEquals(h.calls.emails.length, 1);
});

Deno.test("D-9: no longer due means nothing at all is sent, on either leg, and the row is handed back", async () => {
  for (const pushAllowed of [true, false]) {
    const h = harness({ stillDue: () => Promise.resolve(false) });
    assertEquals(await processRow(row({ pushAllowed }), h.deps), { kind: "skipped" });
    assertEquals(h.calls.inbox.length + h.calls.pushes.length + h.calls.emails.length, 0);
    // Not closed: a switch turned off for one run must not drop the step for good.
    assertEquals(h.calls.marks, [[USER, 24, "retry", null, "not_due"]]);
  }
  // The check failing is not a yes: the row is left for a later run and nothing is sent.
  const h = harness({ stillDue: () => Promise.reject(new Error("still_due_failed")) });
  const res = await runNudge(post(), h.deps);
  assertEquals((await res.json()).retried, 1);
  assertEquals(h.calls.inbox.length + h.calls.pushes.length + h.calls.emails.length, 0);
  assertEquals(h.calls.marks.length, 0, "the row stays claimed; a later claim takes it again");
});

Deno.test("D-10: the inbox call failing sends nothing, and neither does an inbox row with no id (#4931)", async () => {
  let h = harness({ writeInbox: () => Promise.resolve({ ok: false, notificationId: null }) });
  assertEquals((await processRow(row(), h.deps)).kind, "retried");
  assertEquals(h.calls.pushes.length + h.calls.emails.length, 0);
  assertEquals(h.calls.marks, [[USER, 24, "retry", null, "inbox_failed"]]);
  h = harness({ writeInbox: () => Promise.resolve({ ok: true, notificationId: null }) });
  assertEquals((await processRow(row(), h.deps)).kind, "retried");
  assertEquals(h.calls.pushes.length + h.calls.emails.length, 0);
  // The push went; failing to flag the inbox row afterwards does not undo "sent".
  h = harness({ markPushSent: () => Promise.reject(new Error("x")) });
  assertEquals((await processRow(row(), h.deps)).kind, "push");
  assertEquals(h.calls.marks, [[USER, 24, "sent", "push", null]]);
});

Deno.test("D-11: the push key is a UUID push-utils accepts, fixed per person and step", async () => {
  const a = await pushIdempotencyKey(row(), sha256Hex);
  assertMatch(a, PUSH_UUID);
  assertEquals(a, await pushIdempotencyKey(row({ attempts: 5, pushTitle: "other" }), sha256Hex));
  assert(a !== await pushIdempotencyKey(row({ step: 72 }), sha256Hex));
  assert(a !== await pushIdempotencyKey(row({ userId: "49120000-0000-4000-8000-0000000000a2" }), sha256Hex));
  for (let i = 0; i < 64; i += 1) {
    assertMatch(await pushIdempotencyKey(row({ userId: `user-${i}` }), sha256Hex), PUSH_UUID);
  }
  const h = harness();
  await processRow(row(), h.deps);
  assertEquals(h.calls.pushes[0].idempotencyKey, a);
  assertEquals(inboxKey(row({ step: 72 })), `explorer_save_nudge:72:${USER}`);
});

Deno.test("D-12: the real sendPush takes the nudge's payload and reports the answers the sender branches on", async () => {
  const realFetch = globalThis.fetch;
  const envBefore = { app: Deno.env.get("ONESIGNAL_APP_ID"), key: Deno.env.get("ONESIGNAL_REST_API_KEY") };
  Deno.env.set("ONESIGNAL_APP_ID", "49120000-0000-4000-8000-00000000aaaa");
  Deno.env.set("ONESIGNAL_REST_API_KEY", "test-key");
  const key = await pushIdempotencyKey(row(), sha256Hex);
  const send = async (response: Response | Error) => {
    let sent: Record<string, unknown> | null = null;
    globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return response instanceof Error ? Promise.reject(response) : Promise.resolve(response);
    }) as typeof fetch;
    let code: string | null = null;
    const accepted = await sendPush({
      targetUserId: USER,
      rowId: "n-1",
      title: "t",
      body: "b",
      data: { type: "explorer_save_nudge", deepLink: "mingla://home", step: 24 },
      app: "consumer",
      iosBadgeType: "Increase",
      iosBadgeCount: 1,
      oneSignalIdempotencyKey: key,
      onRejected: (c) => {
        code = c;
      },
    });
    return { accepted, code, sent: sent as Record<string, unknown> | null };
  };
  try {
    const ok = await send(Response.json({ id: "49120000-0000-4000-8000-00000000bbbb" }));
    assertEquals(ok.accepted, true);
    assertEquals(ok.sent?.idempotency_key, key);
    assertEquals(ok.sent?.app_id, "49120000-0000-4000-8000-00000000aaaa");
    assertEquals(ok.sent?.include_aliases, { external_id: [USER] });
    assertEquals((ok.sent?.data as Record<string, unknown>).deepLink, "mingla://home");
    assertEquals((await send(Response.json({ id: "", errors: ["All included players are not subscribed"] }))).code,
      "provider_no_valid_subscription");
    assertEquals((await send(Response.json({ id: "" }))).code, "provider_no_valid_subscription");
    assertEquals((await send(new Response("x", { status: 500 }))).code, "provider_outcome_unknown");
    assertEquals((await send(new Response("x", { status: 429 }))).code, "provider_rate_limited");
    assertEquals((await send(new Response("x", { status: 400 }))).code, "provider_request_invalid");
    assertEquals((await send(new Error("network"))).code, "provider_outcome_unknown");
  } finally {
    globalThis.fetch = realFetch;
    envBefore.app === undefined ? Deno.env.delete("ONESIGNAL_APP_ID") : Deno.env.set("ONESIGNAL_APP_ID", envBefore.app);
    envBefore.key === undefined
      ? Deno.env.delete("ONESIGNAL_REST_API_KEY")
      : Deno.env.set("ONESIGNAL_REST_API_KEY", envBefore.key);
  }
});

Deno.test("D-13: the email is the copy in the Mingla frame with one button and an unsubscribe link", async () => {
  const h = harness();
  await processRow(row({ pushAllowed: false, emailSubject: "Tom & <Jerry>" }), h.deps);
  const email = h.calls.emails[0] as Record<string, string>;
  assertEquals(email.to, "ada@harmattan-guest.ng");
  assertEquals(email.from, NUDGE_FROM);
  assertEquals(email.from, "Mingla <noreply@usemingla.com>");
  assertEquals(email.replyTo, "info@usemingla.com");
  // resend-webhook counts an event as a campaign's by this pattern, and refuses one it cannot match.
  assert(!/@campaigns[.]usemingla[.]com>?\s*$/.test(email.from.toLowerCase()), "not the campaign domain");
  assertEquals(email.subject, "Tom & <Jerry>", "the subject line itself is not HTML");
  assertEquals(email.idempotencyKey, `explorer-save-nudge-24-${USER}`);
  // The same two addresses Mingla's form follow-ups use (#4452): a page for a person, an API route for a mail client.
  assertMatch(email.unsubscribeUrl, /^https:\/\/usemingla\.com\/unsubscribe\?token=[^&]+$/);
  assertMatch(email.oneClickUrl, /^https:\/\/usemingla\.com\/api\/unsubscribe\/one-click\?token=[^&]+$/);
  assertEquals(new URL(email.unsubscribeUrl).searchParams.get("token"), new URL(email.oneClickUrl).searchParams.get("token"));
  assertStringIncludes(email.html, "Tom &amp; &lt;Jerry&gt;");
  assert(!email.html.includes("<Jerry>"), "the headline is escaped");
  assertStringIncludes(email.html, "Save one place &lt;you&#39;d&gt; go &amp; we&#39;ll do the rest.<br>See you inside.");
  assert(!email.html.includes("<you'd>"), "copy is escaped");
  assertEquals(email.html.split(MINGLA_APP_LINK_URL).length - 1, 1, "exactly one button to the app");
  assertStringIncludes(email.html, APP_CTA_LABEL);
  assertStringIncludes(email.html, email.unsubscribeUrl.replace(/&/g, "&amp;"));
  assertStringIncludes(email.text, "Hi there.\n\nSave one place <you'd> go & we'll do the rest.\nSee you inside.");
  assertStringIncludes(email.text, `${APP_CTA_LABEL}: ${MINGLA_APP_LINK_URL}`);
  assertStringIncludes(email.text, `Unsubscribe: ${email.unsubscribeUrl}`);
});

Deno.test("D-14: a retried email is byte-identical; a 409 is not a receipt, so it is tried again", async () => {
  const a = harness();
  const b = harness();
  await processRow(row({ pushAllowed: false, attempts: 1 }), a.deps);
  await processRow(row({ pushAllowed: false, attempts: 2 }), b.deps);
  assertEquals(a.calls.emails[0], b.calls.emails[0]);
  assertEquals(unsubscribeExp(row()), Math.floor(Date.parse("2026-12-20T09:00:00Z") / 1000) + 24 * 3600 + 90 * 86400);
  assert(unsubscribeExp(row({ step: 72 })) > unsubscribeExp(row()));
  const h = harness({ sendEmail: () => Promise.resolve({ ok: false as const, error: "provider_409", status: 409 }) });
  assertEquals((await processRow(row({ pushAllowed: false }), h.deps)).kind, "retried");
  assertEquals(h.calls.marks, [[USER, 24, "retry", null, "email_provider_409"]]);
});

Deno.test("D-15: an email the provider did not take is never recorded as sent: retried, or failed when it can never succeed", async () => {
  // 401 and 403 are a refused key or a blocked sender: ours to fix, so the person is tried again.
  for (const [error, status] of [["provider_500", 500], ["provider_429", 429], ["provider_408", 408], ["provider_401", 401], [
    "provider_403",
    403,
  ], ["provider_404", 404], ["provider_unavailable", undefined]] as const) {
    const h = harness({ sendEmail: () => Promise.resolve({ ok: false as const, error, status }) });
    assertEquals(await processRow(row({ pushAllowed: false }), h.deps), { kind: "retried", trouble: true });
    assertEquals(h.calls.marks, [[USER, 24, "retry", null, `email_${error}`]]);
  }
  for (const status of [400, 422]) {
    const h = harness({ sendEmail: () => Promise.resolve({ ok: false as const, error: `provider_${status}`, status }) });
    assertEquals(await processRow(row({ pushAllowed: false }), h.deps), { kind: "failed", trouble: true });
    assertEquals(h.calls.marks, [[USER, 24, "failed", null, `email_provider_${status}`]]);
    assert(h.calls.logs.some((l) => l.includes(`email_refused provider_${status}`)));
  }
  assertEquals([399, 400, 401, 403, 408, 409, 422, 429, 500, undefined].map(emailRefusedForGood),
    [false, true, false, false, false, false, true, false, false, false]);
});

Deno.test("D-20: before an email is tried the row is barred from push, so a lost answer cannot become email plus push", async () => {
  // Push off: bar, then send.
  let h = harness();
  await processRow(row({ pushAllowed: false }), h.deps);
  assertEquals(h.calls.emailOnly, [[USER, 24, "ada@harmattan-guest.ng"]], "the bar is asked about the address being written to");
  assertEquals(h.calls.order, ["emailOnly", "sendEmail"]);
  // No subscription: the same, after the push answer.
  h = harness({ sendPush: () => Promise.resolve({ accepted: false as const, code: "provider_no_valid_subscription" }) });
  await processRow(row(), h.deps);
  assertEquals(h.calls.order, ["emailOnly", "sendEmail"]);
  // The row is no longer claimed (another run has it, or it was closed): no email, no mark.
  h = harness({ emailOnly: () => Promise.resolve(false) });
  assertEquals(await processRow(row({ pushAllowed: false }), h.deps), { kind: "skipped" });
  assertEquals(h.calls.emails.length, 0);
  assertEquals(h.calls.marks.length, 0);
  // The bar failing sends nothing.
  h = harness({ emailOnly: () => Promise.reject(new Error("email_only_failed")) }, [row({ pushAllowed: false })]);
  const res = await runNudge(post(), h.deps);
  assertEquals(h.calls.emails.length, 0);
  assertEquals(res.status, 502);
  // No address to email: closed without barring anything.
  h = harness();
  await processRow(row({ pushAllowed: false, emailAllowed: false }), h.deps);
  assertEquals(h.calls.emailOnly.length, 0);
  // A push that is accepted never touches the bar.
  h = harness();
  await processRow(row(), h.deps);
  assertEquals(h.calls.emailOnly.length, 0);
});

Deno.test("D-16: the unsubscribe token is Mingla's own (no brand), fixed per person and step, and verifies", async () => {
  const before = Deno.env.get("UNSUBSCRIBE_TOKEN_SECRET");
  Deno.env.set("UNSUBSCRIBE_TOKEN_SECRET", "issue-4912-test-secret-0123456789abcdef0123456789");
  try {
    const r = row({ email: "ada@harmattan-guest.ng" });
    // As index.ts signs it.
    const sign = (email: string, campaignId: string, exp: number) =>
      signUnsubscribeToken({ recipient_email: email, campaign_id: campaignId, brand_id: null, exp });
    const h = harness({ signUnsubscribe: sign });
    await processRow({ ...r, pushAllowed: false }, h.deps);
    const email = h.calls.emails[0] as Record<string, string>;
    const token = new URL(email.unsubscribeUrl).searchParams.get("token") ?? "";
    const payload = await verifyUnsubscribeToken(token, { nowSeconds: unsubscribeExp(r) - 1 });
    assertEquals(payload.recipient_email, "ada@harmattan-guest.ng");
    assertEquals(payload.brand_id, null, "no brand: self-serve-unsubscribe stops all Mingla marketing email");
    assertEquals(payload.campaign_id, "form:explorer-save-nudge-24");
    assertEquals(payload.exp, unsubscribeExp(r));
    assertEquals(token, await sign("ada@harmattan-guest.ng", unsubscribeCampaignId(24), unsubscribeExp(r)), "stable across runs");
    for (const step of [24, 72] as const) assertMatch(unsubscribeCampaignId(step), PLATFORM_UNSUB_CAMPAIGN_RE);
    // The page and the one-click route are the ones forms-automation-sender already sends people to.
    const formsSender = await Deno.readTextFile(new URL("../forms-automation-sender/sender.ts", import.meta.url));
    assertStringIncludes(formsSender, "${SITE}/unsubscribe?token=");
    assertStringIncludes(formsSender, "${SITE}/api/unsubscribe/one-click?token=");
    const index = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
    assertStringIncludes(index, "campaign_id: campaignId, brand_id: null, exp");
  } finally {
    before === undefined ? Deno.env.delete("UNSUBSCRIBE_TOKEN_SECRET") : Deno.env.set("UNSUBSCRIBE_TOKEN_SECRET", before);
  }
});

Deno.test("D-17: one person failing does not stop the rest; the run stops at its time budget", async () => {
  const people = ["a", "b", "c", "d"].map((t) => row({ userId: `user-${t}` }));
  let h = harness({
    sendPush: (input) =>
      input.userId === "user-b" ? Promise.reject(new Error("boom")) : Promise.resolve({ accepted: true as const }),
  }, people);
  let res = await runNudge(post(), h.deps);
  let body = await res.json();
  assertEquals(res.status, 200, "some people were reached");
  assertEquals(body, { ok: true, claimed: 4, push: 3, email: 0, skipped: 0, retried: 1, failed: 0 });
  assert(!JSON.stringify(body).includes("@"), "the answer names nobody");
  assert(h.calls.logs.some((l) => l.includes("row_failed boom")));
  assert(h.calls.logs.some((l) => l.includes('run {"claimed":4,"push":3')), "a run that did something logs its counts");

  // The clock passes the budget after the second person: the other two are handed back untouched.
  let t = Date.parse("2026-12-21T12:00:00Z");
  h = harness({
    now: () => new Date(t),
    sendPush: () => {
      t += 8_000;
      return Promise.resolve({ accepted: true as const });
    },
  }, people);
  res = await runNudge(post(), h.deps);
  body = await res.json();
  assertEquals(body, { ok: true, claimed: 4, push: 2, email: 0, skipped: 0, retried: 2, failed: 0 });
  assertEquals(h.calls.marks.slice(2), [
    ["user-c", 24, "retry", null, "run_budget"],
    ["user-d", 24, "retry", null, "run_budget"],
  ]);
  // The job must answer inside pg_net's 30 seconds: the budget, then the slowest path for the
  // last person started (the inbox call, a push that finds no subscription, then the email).
  assertEquals(RUN_BUDGET_MS, 15_000);
  assertEquals(BATCH_LIMIT, 25);
  assertEquals(CALL_TIMEOUT_MS, 4_000);
  assert(RUN_BUDGET_MS + CALL_TIMEOUT_MS + PUSH_TIMEOUT_MS + CALL_TIMEOUT_MS < 30_000);
  const pushUtils = await Deno.readTextFile(new URL("../_shared/push-utils.ts", import.meta.url));
  assertStringIncludes(pushUtils, "controller.abort(), 5000", "sendPush still gives up after 5 seconds");
});

Deno.test("D-21: a run where things failed and nobody was reached answers 502; rules alone never do", async () => {
  const status = async (over: Partial<NudgeDeps>, rows: NudgeRow[] = [row()]) => (await runNudge(post(), harness(over, rows).deps)).status;
  assertEquals(await status({ sendPush: () => Promise.resolve({ accepted: false as const, code: "provider_config_rejected" }) }), 502);
  assertEquals(await status({ sendPush: () => Promise.resolve({ accepted: false as const, code: "provider_request_invalid" }) }), 502);
  assertEquals(await status({ writeInbox: () => Promise.resolve({ ok: false, notificationId: null }) }), 502);
  assertEquals(await status({ sendEmail: () => Promise.resolve({ ok: false as const, error: "provider_500", status: 500 }) },
    [row({ pushAllowed: false })]), 502);
  assertEquals(await status({ mark: () => Promise.reject(new Error("mark_failed")) }), 502);
  // Nobody to reach, or only rules at work: 200.
  assertEquals(await status({}, []), 200);
  assertEquals(await status({ stillDue: () => Promise.resolve(false) }), 200);
  assertEquals(await status({}, [row({ pushAllowed: false, emailAllowed: false })]), 200);
  // One failure among people who were reached: 200, and the counts say so.
  const mixed = harness({
    sendPush: (i) => Promise.resolve(i.userId === "bad" ? { accepted: false as const, code: "provider_rate_limited" } : { accepted: true as const }),
  }, [row({ userId: "bad" }), row({ userId: "good" })]);
  const res = await runNudge(post(), mixed.deps);
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { ok: true, claimed: 2, push: 1, email: 0, skipped: 0, retried: 1, failed: 0 });
});

Deno.test("D-18: the function's policy names exactly the keys it needs, and no new secret", async () => {
  const policy = JSON.parse(await Deno.readTextFile(new URL("./function-policy.json", import.meta.url)));
  assertEquals(policy.verify_jwt, true);
  assertEquals(policy.name, "explorer-save-nudge");
  assertEquals(policy.env.required_top_level, [
    "ONESIGNAL_APP_ID",
    "ONESIGNAL_REST_API_KEY",
    "RESEND_API_KEY",
    "UNSUBSCRIBE_TOKEN_SECRET",
  ]);
  const manifest = await Deno.readTextFile(new URL("../../secrets.manifest.json", import.meta.url));
  for (const name of policy.env.required_top_level) assertStringIncludes(manifest, `"${name}"`);
  const index = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  assertStringIncludes(index, 'import "../_shared/sendGuardInstall.ts"');
});

Deno.test("D-19: buildNudgeEmail copes with Windows line ends and stray blank lines", () => {
  const built = buildNudgeEmail(row({ emailBody: "One.\r\n\r\n\r\nTwo.\r\nThree.\n\n" }), "tok");
  assertEquals(built.html.split("<p style=\"margin:0 0 16px 0;").length - 1, 2);
  assertStringIncludes(built.html, "Two.<br>Three.");
  assertStringIncludes(built.text, "One.\n\nTwo.\nThree.\n\n");
});

// ── The wiring: the real requests, with the network and the database stubbed ──────────────────

interface Sent {
  url: string;
  init: RequestInit;
}

function wiring(over: Partial<WiringInput> = {}) {
  const rpcs: Array<[string, Record<string, unknown>]> = [];
  const fetches: Sent[] = [];
  const pushes: Array<Record<string, unknown>> = [];
  const flagged: Array<[string, string]> = [];
  const input: WiringInput = {
    supabaseUrl: "https://proj.test",
    serviceKey: "service-key",
    resendKey: "resend-key",
    oneSignalAppId: "app-id",
    oneSignalKey: "os-key",
    resendUrl: "https://api.resend.test/emails",
    rpc: (name, args) => {
      rpcs.push([name, args]);
      return Promise.resolve({ data: name === "explorer_save_nudge_claim_due" ? [row()] : true, error: null });
    },
    flagPushSent: (id, at) => {
      flagged.push([id, at]);
      return Promise.resolve({ error: null });
    },
    fetchImpl: ((url: string, init: RequestInit) => {
      fetches.push({ url: String(url), init });
      return Promise.resolve(Response.json({ success: true, notificationId: "n-1" }));
    }) as unknown as typeof fetch,
    sendPushImpl: (payload) => {
      pushes.push(payload as unknown as Record<string, unknown>);
      return Promise.resolve(true);
    },
    signUnsubscribe: () => Promise.resolve("tok"),
    sha256Hex,
    now: () => new Date("2026-12-21T12:00:00Z"),
    log: () => {},
    ...over,
  };
  return { deps: buildDeps(input), rpcs, fetches, pushes, flagged };
}

const bearer = (value: string | null) =>
  new Request("https://x.test/", { method: "POST", headers: value === null ? {} : { Authorization: value } });

Deno.test("W-1: only the exact service key is a service caller; an empty key lets nobody in", () => {
  const w = wiring();
  assertEquals(w.deps.isServiceBearer(bearer("Bearer service-key")), true);
  assertEquals(w.deps.isServiceBearer(bearer("bearer service-key")), true);
  assertEquals(w.deps.isServiceBearer(bearer("Bearer other-key")), false);
  assertEquals(w.deps.isServiceBearer(bearer("Bearer service-key-and-more")), false);
  assertEquals(w.deps.isServiceBearer(bearer(null)), false);
  const empty = wiring({ serviceKey: "" });
  assertEquals(empty.deps.isServiceBearer(bearer("Bearer ")), false);
  assertEquals(empty.deps.isServiceBearer(bearer(null)), false);
});

Deno.test("W-2: every provider key must be present", () => {
  assertEquals(wiring().deps.hasProviderKeys(), true);
  assertEquals(wiring({ resendKey: "" }).deps.hasProviderKeys(), false);
  assertEquals(wiring({ oneSignalAppId: "" }).deps.hasProviderKeys(), false);
  assertEquals(wiring({ oneSignalKey: "" }).deps.hasProviderKeys(), false);
});

Deno.test("W-3: the database calls use the right functions and arguments, and an error is never a yes", async () => {
  const w = wiring();
  assertEquals((await w.deps.claimDue(25)).length, 1);
  assertEquals(await w.deps.stillDue(USER, 24), true);
  assertEquals(await w.deps.emailOnly(USER, 72, "a@b.co"), true);
  assertEquals(await w.deps.pushStillAllowed(USER), true);
  await w.deps.mark(USER, 24, "sent", "push", null);
  assertEquals(w.rpcs, [
    ["explorer_save_nudge_claim_due", { p_limit: 25 }],
    ["explorer_save_nudge_still_due", { p_user: USER, p_step: 24 }],
    ["explorer_save_nudge_email_only", { p_user: USER, p_step: 72, p_email: "a@b.co" }],
    ["explorer_save_nudge_push_allowed", { p_user: USER }],
    ["explorer_save_nudge_mark", { p_user: USER, p_step: 24, p_state: "sent", p_channel: "push", p_reason: null }],
  ]);
  const failing = wiring({ rpc: () => Promise.resolve({ data: true, error: { message: "down" } }) }).deps;
  await assertRejects(() => failing.claimDue(25), Error, "claim_failed");
  await assertRejects(() => failing.stillDue(USER, 24), Error, "still_due_failed");
  await assertRejects(() => failing.emailOnly(USER, 24, "a@b.co"), Error, "email_only_failed");
  await assertRejects(() => failing.pushStillAllowed(USER), Error, "push_allowed_failed");
  await assertRejects(() => failing.mark(USER, 24, "sent", "push", null), Error, "mark_failed");
  // Anything but true is a no.
  for (const data of [false, null, "true", 1]) {
    const d = wiring({ rpc: () => Promise.resolve({ data, error: null }) }).deps;
    assertEquals(await d.stillDue(USER, 24), false);
    assertEquals(await d.emailOnly(USER, 24, "a@b.co"), false);
    assertEquals(await d.pushStillAllowed(USER), false);
  }
  assertEquals(await wiring({ rpc: () => Promise.resolve({ data: null, error: null }) }).deps.claimDue(25), []);
});

Deno.test("W-4: the inbox call asks notify-dispatch for a row with no push, and only a clear success counts", async () => {
  const input = {
    userId: USER, type: "explorer_save_nudge", title: "t", body: "b", deepLink: "mingla://home",
    data: { deepLink: "mingla://home", step: 24 }, idempotencyKey: `explorer_save_nudge:24:${USER}`,
  };
  const w = wiring();
  assertEquals(await w.deps.writeInbox(input), { ok: true, notificationId: "n-1" });
  assertEquals(w.fetches[0].url, "https://proj.test/functions/v1/notify-dispatch");
  assertEquals((w.fetches[0].init.headers as Record<string, string>).Authorization, "Bearer service-key");
  assertEquals(JSON.parse(String(w.fetches[0].init.body)), { ...input, skipPush: true });
  assert(w.fetches[0].init.signal instanceof AbortSignal, "the call has a time limit");
  const answer = (res: Response | Error) =>
    wiring({ fetchImpl: (() => res instanceof Error ? Promise.reject(res) : Promise.resolve(res)) as unknown as typeof fetch })
      .deps.writeInbox(input);
  assertEquals(await answer(Response.json({ success: true, notificationId: null, reason: "duplicate" })), { ok: true, notificationId: null });
  assertEquals(await answer(Response.json({ success: false, reason: "x" })), { ok: false, notificationId: null });
  assertEquals(await answer(new Response("oops", { status: 200 })), { ok: false, notificationId: null });
  assertEquals(await answer(Response.json({ success: true, notificationId: "n" }, { status: 500 })), { ok: false, notificationId: null });
  assertEquals(await answer(new Error("network")), { ok: false, notificationId: null });
});

Deno.test("W-5: the push goes to the Explorer app with its key; no reason given is unknown, never 'no subscription'", async () => {
  const input = { userId: USER, rowId: "n-1", title: "t", body: "b", data: { type: "explorer_save_nudge" }, idempotencyKey: "key-1" };
  const w = wiring();
  assertEquals(await w.deps.sendPush(input), { accepted: true });
  assertEquals([w.pushes[0].targetUserId, w.pushes[0].rowId], [USER, "n-1"]);
  assertEquals(w.pushes[0].app, "consumer");
  assertEquals(w.pushes[0].oneSignalIdempotencyKey, "key-1");
  assertEquals(w.pushes[0].iosBadgeType, "Increase");
  assertEquals(w.pushes[0].data, { type: "explorer_save_nudge" });
  assertEquals(await wiring({ sendPushImpl: () => Promise.resolve(false) }).deps.sendPush(input),
    { accepted: false, code: "provider_outcome_unknown" });
  assertEquals(await wiring({ sendPushImpl: () => Promise.reject(new Error("x")) }).deps.sendPush(input),
    { accepted: false, code: "provider_outcome_unknown" });
  assertEquals(
    await wiring({
      sendPushImpl: (p) => {
        p.onRejected("provider_no_valid_subscription");
        return Promise.resolve(false);
      },
    }).deps.sendPush(input),
    { accepted: false, code: "provider_no_valid_subscription" },
  );
});

Deno.test("W-6: the email request carries its key, the recipient and the one-click headers; a refusal keeps its status", async () => {
  const input = {
    to: "ada@harmattan-guest.ng", from: NUDGE_FROM, replyTo: "noreply@usemingla.com", subject: "s", html: "<p>h</p>", text: "t",
    unsubscribeUrl: "https://usemingla.com/unsubscribe?token=tok",
    oneClickUrl: "https://usemingla.com/api/unsubscribe/one-click?token=tok",
    idempotencyKey: `explorer-save-nudge-24-${USER}`,
  };
  const w = wiring({ fetchImpl: ((url: string, init: RequestInit) => {
    w.fetches.push({ url: String(url), init });
    return Promise.resolve(Response.json({ id: "re_1" }));
  }) as unknown as typeof fetch });
  assertEquals(await w.deps.sendEmail(input), { ok: true });
  const sent = w.fetches[0];
  assertEquals(sent.url, "https://api.resend.test/emails");
  const headers = sent.init.headers as Record<string, string>;
  assertEquals(headers.Authorization, "Bearer resend-key");
  assertEquals(headers["Idempotency-Key"], `explorer-save-nudge-24-${USER}`);
  assert(sent.init.signal instanceof AbortSignal, "the call has a time limit");
  const body = JSON.parse(String(sent.init.body));
  assertEquals(body.to, ["ada@harmattan-guest.ng"]);
  assertEquals(body.from, NUDGE_FROM);
  assertEquals(body.reply_to, "noreply@usemingla.com"); // as passed in by this test
  assertEquals(body.subject, "s");
  assertEquals(body.html, "<p>h</p>");
  assertEquals(body.text, "t");
  assertEquals(body.headers, {
    "List-Unsubscribe": "<https://usemingla.com/api/unsubscribe/one-click?token=tok>",
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  });
  const answer = (res: Response | Error) =>
    wiring({ fetchImpl: (() => res instanceof Error ? Promise.reject(res) : Promise.resolve(res)) as unknown as typeof fetch })
      .deps.sendEmail(input);
  assertEquals(await answer(new Response("x", { status: 500 })), { ok: false, error: "provider_500", status: 500 });
  assertEquals(await answer(new Response("x", { status: 409 })), { ok: false, error: "provider_409", status: 409 });
  assertEquals(await answer(new Response("x", { status: 422 })), { ok: false, error: "provider_422", status: 422 });
  assertEquals(await answer(new Error("network")), { ok: false, error: "provider_unavailable" });
});

Deno.test("W-7: flagging the inbox row uses the run's clock, and a failure surfaces", async () => {
  const w = wiring();
  await w.deps.markPushSent("n-1");
  assertEquals(w.flagged, [["n-1", "2026-12-21T12:00:00.000Z"]]);
  await assertRejects(() => wiring({ flagPushSent: () => Promise.resolve({ error: { message: "x" } }) }).deps.markPushSent("n"),
    Error, "push_sent_flag_failed");
});

Deno.test("W-8: a whole run through the real wiring: one push, recorded, with the inbox row flagged", async () => {
  const w = wiring();
  const res = await runNudge(bearer("Bearer service-key"), w.deps);
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { ok: true, claimed: 1, push: 1, email: 0, skipped: 0, retried: 0, failed: 0 });
  assertEquals(w.rpcs.map((r) => r[0]), [
    "explorer_save_nudge_claim_due",
    "explorer_save_nudge_still_due",
    "explorer_save_nudge_still_due",
    "explorer_save_nudge_push_allowed",
    "explorer_save_nudge_mark",
  ]);
  assertEquals(w.rpcs[4][1], { p_user: USER, p_step: 24, p_state: "sent", p_channel: "push", p_reason: null });
  assertEquals(w.pushes.length, 1);
  assertMatch(String(w.pushes[0].oneSignalIdempotencyKey), PUSH_UUID);
  assertEquals((w.pushes[0].data as Record<string, unknown>).notificationId, "n-1");
  assertEquals(w.flagged.length, 1);
  assertEquals((await runNudge(bearer("Bearer nope"), wiring().deps)).status, 401);
});

Deno.test("D-22: the second message goes through every leg as step 72, never as the first", async () => {
  const second = (over: Partial<NudgeRow> = {}) => row({ step: 72, ...over });
  const steps = (h: ReturnType<typeof harness>) => h.calls.marks.map((m) => m[1]);
  // Push accepted.
  let seen: number[] = [];
  let h = harness({ stillDue: (_u, step) => { seen.push(step); return Promise.resolve(true); } });
  assertEquals((await processRow(second(), h.deps)).kind, "push");
  assertEquals(seen, [72, 72], "both re-checks ask about the second message");
  assertEquals(h.calls.marks, [[USER, 72, "sent", "push", null]]);
  assertEquals(h.calls.inbox[0].idempotencyKey, `explorer_save_nudge:72:${USER}`);
  assertEquals((h.calls.inbox[0].data as Record<string, unknown>).step, 72);
  assertEquals((h.calls.pushes[0].data as Record<string, unknown>).step, 72);
  assertEquals(h.calls.pushes[0].idempotencyKey, await pushIdempotencyKey(second(), sha256Hex));
  // Email.
  const signed: string[] = [];
  h = harness({ signUnsubscribe: (_e, campaignId, exp) => { signed.push(`${campaignId}|${exp}`); return Promise.resolve("tok"); } });
  assertEquals((await processRow(second({ pushAllowed: false }), h.deps)).kind, "email");
  assertEquals(h.calls.emailOnly, [[USER, 72, "ada@harmattan-guest.ng"]]);
  assertEquals(signed, [`form:explorer-save-nudge-72|${unsubscribeExp(second())}`]);
  assertEquals((h.calls.emails[0] as Record<string, string>).idempotencyKey, `explorer-save-nudge-72-${USER}`);
  assertEquals(h.calls.marks, [[USER, 72, "sent", "email", null]]);
  // Every other ending records step 72.
  const endings: Array<[Partial<NudgeDeps>, Partial<NudgeRow>, string]> = [
    [{ stillDue: () => Promise.resolve(false) }, {}, "retry"],
    [{}, { pushAllowed: false, emailAllowed: false }, "skipped"],
    [{ writeInbox: () => Promise.resolve({ ok: false, notificationId: null }) }, {}, "retry"],
    [{ sendPush: () => Promise.resolve({ accepted: false as const, code: "provider_request_invalid" }) }, {}, "failed"],
    [{ sendPush: () => Promise.resolve({ accepted: false as const, code: "provider_outcome_unknown" }) }, {}, "retry"],
    [{ sendEmail: () => Promise.resolve({ ok: false as const, error: "provider_422", status: 422 }) }, { pushAllowed: false }, "failed"],
    [{ sendEmail: () => Promise.resolve({ ok: false as const, error: "provider_500", status: 500 }) }, { pushAllowed: false }, "retry"],
    [{ sendEmail: () => Promise.resolve({ ok: false as const, error: "provider_409", status: 409 }) }, { pushAllowed: false }, "retry"],
  ];
  for (const [deps, over, state] of endings) {
    h = harness(deps);
    await processRow(second(over), h.deps);
    assertEquals(steps(h), [72], state);
    assertEquals(h.calls.marks[0][2], state);
  }
  // Out of time.
  let t = Date.parse("2026-12-21T12:00:00Z");
  h = harness({ now: () => new Date(t), sendPush: () => { t += RUN_BUDGET_MS; return Promise.resolve({ accepted: true as const }); } },
    [second({ userId: "a" }), second({ userId: "b" })]);
  await runNudge(post(), h.deps);
  assertEquals(h.calls.marks, [["a", 72, "sent", "push", null], ["b", 72, "retry", null, "run_budget"]]);
});

Deno.test("D-23: a run that reached someone is a 200 whatever else failed; a 502 says ok false", async () => {
  // Reached by email only, with trouble elsewhere.
  const h = harness({
    sendEmail: (i) => Promise.resolve(i.to === "bad@x.co" ? { ok: false as const, error: "provider_500", status: 500 } : { ok: true as const }),
  }, [row({ userId: "a", pushAllowed: false }), row({ userId: "b", pushAllowed: false, email: "bad@x.co" })]);
  const res = await runNudge(post(), h.deps);
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { ok: true, claimed: 2, push: 0, email: 1, skipped: 0, retried: 1, failed: 0 });
  const bad = await runNudge(post(), harness({ writeInbox: () => Promise.resolve({ ok: false, notificationId: null }) }).deps);
  assertEquals(bad.status, 502);
  assertEquals(await bad.json(), { ok: false, claimed: 1, push: 0, email: 0, skipped: 0, retried: 1, failed: 0 });
});

Deno.test("D-24: the email carries Mingla's address, the support address and a preheader from the copy", () => {
  const built = buildNudgeEmail(row(), "tok");
  assertStringIncludes(built.html, "700 Corporate Center Dr, Raleigh, NC 27607, USA");
  assertStringIncludes(built.html, "support@usemingla.com");
  assertStringIncludes(built.html, "Hi there.");
  assertEquals(built.html.split("Hi there.").length - 1, 2, "once as the hidden preheader, once in the body");
});

Deno.test("W-9: the inbox call and the email call give up at their time limit", async () => {
  const hang = ((_url: string, init: RequestInit) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("timed out", "TimeoutError")));
    })) as unknown as typeof fetch;
  const w = wiring({ fetchImpl: hang, callTimeoutMs: 30 });
  const started = Date.now();
  assertEquals(
    await w.deps.writeInbox({ userId: USER, type: "t", title: "t", body: "b", deepLink: "d", data: {}, idempotencyKey: "k" }),
    { ok: false, notificationId: null },
  );
  assertEquals(
    await w.deps.sendEmail({
      to: "a@b.co", from: NUDGE_FROM, replyTo: "r@b.co", subject: "s", html: "h", text: "t",
      unsubscribeUrl: "u", oneClickUrl: "o", idempotencyKey: "k",
    }),
    { ok: false, error: "provider_unavailable" },
  );
  assert(Date.now() - started < 2_000, "both gave up at the limit instead of waiting");
});

Deno.test("W-10: the real handler: its database calls, the push, the inbox flag and the unsubscribe token", async () => {
  const names = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "RESEND_API_KEY", "ONESIGNAL_APP_ID", "ONESIGNAL_REST_API_KEY",
    "UNSUBSCRIBE_TOKEN_SECRET", "LOCAL_RESEND_API_URL", "MINGLA_SEND_ALLOWLIST"];
  const before = names.map((n) => [n, Deno.env.get(n)] as const);
  Deno.env.set("SUPABASE_URL", "https://proj4912.supabase.co");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-key");
  Deno.env.set("RESEND_API_KEY", "resend-key");
  Deno.env.set("ONESIGNAL_APP_ID", "49120000-0000-4000-8000-00000000aaaa");
  Deno.env.set("ONESIGNAL_REST_API_KEY", "os-key");
  Deno.env.set("UNSUBSCRIBE_TOKEN_SECRET", "issue-4912-test-secret-0123456789abcdef0123456789");
  Deno.env.delete("LOCAL_RESEND_API_URL");
  Deno.env.delete("MINGLA_SEND_ALLOWLIST");
  const realFetch = globalThis.fetch;
  const seen: Array<{ url: string; method: string; body: unknown }> = [];
  let due: NudgeRow[] = [];
  globalThis.fetch = (async (input: Request | URL | string, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const text = await req.clone().text();
    const body = text ? JSON.parse(text) : null;
    seen.push({ url: req.url, method: req.method, body });
    if (req.url.endsWith("/rest/v1/rpc/explorer_save_nudge_claim_due")) return Response.json(due);
    if (req.url.includes("/rest/v1/rpc/")) return Response.json(true);
    if (req.url.endsWith("/functions/v1/notify-dispatch")) return Response.json({ success: true, notificationId: "49120000-0000-4000-8000-0000000000f1" });
    if (req.url.includes("onesignal.com")) return Response.json({ id: "49120000-0000-4000-8000-00000000bbbb" });
    if (req.url.includes("/rest/v1/notifications")) return new Response(null, { status: 204 });
    if (req.url.includes("api.resend.com")) return Response.json({ id: "re_1" });
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;
  try {
    const { handler } = await import("./index.ts");
    const call = () => handler(new Request("https://x.test/", { method: "POST", headers: { Authorization: "Bearer service-key" } }));
    const rpc = (name: string) => seen.find((s) => s.url.endsWith(`/rest/v1/rpc/${name}`));

    // The push leg.
    due = [row()];
    let res = await call();
    assertEquals(await res.json(), { ok: true, claimed: 1, push: 1, email: 0, skipped: 0, retried: 0, failed: 0 });
    assertEquals(rpc("explorer_save_nudge_claim_due")?.body, { p_limit: 25 });
    assertEquals(rpc("explorer_save_nudge_still_due")?.body, { p_user: USER, p_step: 24 });
    assertEquals(rpc("explorer_save_nudge_mark")?.body, { p_user: USER, p_step: 24, p_state: "sent", p_channel: "push", p_reason: null });
    const push = seen.find((s) => s.url.includes("onesignal.com"))?.body as Record<string, unknown>;
    assertEquals(push.app_id, "49120000-0000-4000-8000-00000000aaaa");
    assertEquals(push.include_aliases, { external_id: [USER] });
    assertEquals(push.idempotency_key, await pushIdempotencyKey(row(), sha256Hex));
    const flag = seen.find((s) => s.url.includes("/rest/v1/notifications"));
    assertEquals(flag?.method, "PATCH");
    assertEquals(new URL(flag?.url ?? "").searchParams.get("id"), "eq.49120000-0000-4000-8000-0000000000f1");
    assertEquals((flag?.body as Record<string, unknown>).push_sent, true);
    const inbox = seen.find((s) => s.url.endsWith("/functions/v1/notify-dispatch"))?.body as Record<string, unknown>;
    assertEquals(inbox.skipPush, true);
    assertEquals(inbox.userId, USER);

    // The email leg.
    seen.length = 0;
    due = [row({ pushAllowed: false })];
    res = await call();
    assertEquals(await res.json(), { ok: true, claimed: 1, push: 0, email: 1, skipped: 0, retried: 0, failed: 0 });
    assertEquals(rpc("explorer_save_nudge_email_only")?.body, { p_user: USER, p_step: 24, p_email: "ada@harmattan-guest.ng" });
    assert(!seen.some((s) => s.url.includes("onesignal.com")), "no push when push is not allowed");
    const email = seen.find((s) => s.url.includes("api.resend.com"));
    assertEquals(email?.url, "https://api.resend.com/emails");
    const mail = email?.body as Record<string, unknown>;
    assertEquals(mail.to, ["ada@harmattan-guest.ng"]);
    const oneClick = String((mail.headers as Record<string, string>)["List-Unsubscribe"]).slice(1, -1);
    const payload = await verifyUnsubscribeToken(new URL(oneClick).searchParams.get("token") ?? "", { nowSeconds: unsubscribeExp(row()) - 1 });
    assertEquals(payload.recipient_email, "ada@harmattan-guest.ng", "the token is for the person written to");
    assertEquals(payload.brand_id, null);
    assertEquals(payload.campaign_id, "form:explorer-save-nudge-24");

    // Anyone else is refused before the database is touched.
    seen.length = 0;
    assertEquals((await handler(new Request("https://x.test/", { method: "POST", headers: { Authorization: "Bearer nope" } }))).status, 401);
    assertEquals(seen.length, 0);
  } finally {
    globalThis.fetch = realFetch;
    for (const [n, v] of before) v === undefined ? Deno.env.delete(n) : Deno.env.set(n, v);
  }
});

Deno.test("D-25: a save while the sender is waiting stops what has not gone yet", async () => {
  // dueFor(n): still due for the first n re-checks, then not (the person saved).
  const dueFor = (n: number) => {
    let asked = 0;
    return () => Promise.resolve(++asked <= n);
  };
  // Saved while the inbox row was being written: no push, no email.
  let h = harness({ stillDue: dueFor(1) });
  assertEquals(await processRow(row(), h.deps), { kind: "skipped" });
  assertEquals(h.calls.inbox.length, 1);
  assertEquals(h.calls.pushes.length + h.calls.emails.length, 0);
  assertEquals(h.calls.marks, [[USER, 24, "retry", null, "not_due"]]);
  // Saved while the push was being tried (it found no subscription): no email.
  h = harness({ stillDue: dueFor(2), sendPush: () => Promise.resolve({ accepted: false as const, code: "provider_no_valid_subscription" }) });
  assertEquals(await processRow(row(), h.deps), { kind: "skipped" });
  assertEquals(h.calls.emails.length, 0);
  assertEquals(h.calls.marks, [[USER, 24, "retry", null, "not_due"]]);
  // Push off: the email leg re-checks after barring push, just before the send.
  h = harness({ stillDue: dueFor(1) });
  assertEquals(await processRow(row({ pushAllowed: false }), h.deps), { kind: "skipped" });
  assertEquals(h.calls.emails.length, 0);
  // Still due throughout: the push leg asks twice, the email leg twice, push then email three times.
  for (const [over, deps, n] of [
    [{}, {}, 2],
    [{ pushAllowed: false }, {}, 2],
    [{}, { sendPush: () => Promise.resolve({ accepted: false as const, code: "provider_no_valid_subscription" }) }, 3],
  ] as Array<[Partial<NudgeRow>, Partial<NudgeDeps>, number]>) {
    h = harness(deps);
    await processRow(row(over), h.deps);
    assertEquals(h.calls.stillDue, n);
  }
});

Deno.test("D-26: push switched off while the sender was waiting becomes an email, never a push", async () => {
  let h = harness({ pushStillAllowed: () => Promise.resolve(false) });
  assertEquals(await processRow(row(), h.deps), { kind: "email" });
  assertEquals(h.calls.pushes.length, 0);
  assertEquals(h.calls.emails.length, 1);
  assertEquals(h.calls.marks, [[USER, 24, "sent", "email", null]]);
  // With no way to email them either, it is closed with nothing sent.
  h = harness({ pushStillAllowed: () => Promise.resolve(false) });
  assertEquals(await processRow(row({ emailAllowed: false }), h.deps), { kind: "skipped" });
  assertEquals(h.calls.pushes.length + h.calls.emails.length, 0);
  // The check failing is not a yes: nothing is sent and the row is left for a later run.
  h = harness({ pushStillAllowed: () => Promise.reject(new Error("push_allowed_failed")) });
  const res = await runNudge(post(), h.deps);
  assertEquals(res.status, 502);
  assertEquals(h.calls.pushes.length + h.calls.emails.length, 0);
});
