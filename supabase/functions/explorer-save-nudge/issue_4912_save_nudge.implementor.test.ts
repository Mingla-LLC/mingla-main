// MINGLA-INVARIANT: I-4912-SAVE-NUDGE-ONE-MESSAGE | issue #4912 | For one person and step the nudge sender re-reads that the nudge is still due before any send, sends a push when push is allowed, sends an email only when push is switched off or OneSignal reports no subscription, never emails after any other push answer, and uses keys fixed per person and step so a retried run cannot deliver twice.
// #4912 bundle C explorer-save-nudge.
import { assert, assertEquals, assertMatch, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  BATCH_LIMIT,
  buildNudgeEmail,
  inboxKey,
  NUDGE_FROM,
  NUDGE_UNSUBSCRIBE_BRAND_ID,
  type NudgeDeps,
  type NudgeRow,
  processRow,
  pushIdempotencyKey,
  RUN_BUDGET_MS,
  runNudge,
  unsubscribeExp,
} from "./nudge.ts";
import { sendPush } from "../_shared/push-utils.ts";
import { signUnsubscribeToken, verifyUnsubscribeToken } from "../_shared/marketingTokens.ts";
import { handleEmailOptOut } from "../marketing-unsubscribe/emailOptOut.ts";
import { APP_CTA_LABEL, MINGLA_APP_LINK_URL } from "../_shared/email/appLink.ts";

const USER = "49120000-0000-4000-8000-0000000000a1";
const PUSH_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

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
}

function harness(over: Partial<NudgeDeps> = {}, rows: NudgeRow[] = [row()]) {
  const calls: Calls = { marks: [], inbox: [], pushes: [], emails: [], pushSent: [], claimLimits: [], logs: [], stillDue: 0 };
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
  assertEquals(await processRow(row(), h.deps), "push");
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

Deno.test("D-5: no push subscription falls to email; with email not allowed it is skipped", async () => {
  const noSub = { sendPush: () => Promise.resolve({ accepted: false as const, code: "provider_no_valid_subscription" }) };
  let h = harness(noSub);
  assertEquals(await processRow(row(), h.deps), "email");
  assertEquals(h.calls.emails.length, 1);
  assertEquals(h.calls.marks, [[USER, 24, "sent", "email", null]]);
  h = harness(noSub);
  assertEquals(await processRow(row({ emailAllowed: false }), h.deps), "skipped");
  assertEquals(h.calls.emails.length, 0);
  assertEquals(h.calls.marks, [[USER, 24, "skipped", null, "no_channel"]]);
  h = harness(noSub);
  assertEquals(await processRow(row({ email: null }), h.deps), "skipped");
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
    assertEquals(await processRow(row(), h.deps), "retried", code);
    assertEquals(h.calls.marks, [[USER, 24, "retry", null, reason]], code);
    assertEquals(h.calls.emails.length, 0, `${code} must not email`);
  }
  for (const code of ["local_payload_invalid", "provider_request_invalid", "provider_request_rejected"]) {
    const h = harness({ sendPush: () => Promise.resolve({ accepted: false as const, code }) });
    assertEquals(await processRow(row(), h.deps), "failed", code);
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
  assertEquals(await processRow(row({ pushAllowed: false }), h.deps), "email");
  assertEquals(h.calls.inbox.length, 0);
  assertEquals(h.calls.pushes.length, 0);
  assertEquals(h.calls.emails.length, 1);
});

Deno.test("D-9: no longer due means nothing at all is sent, on either leg", async () => {
  for (const pushAllowed of [true, false]) {
    const h = harness({ stillDue: () => Promise.resolve(false) });
    assertEquals(await processRow(row({ pushAllowed }), h.deps), "skipped");
    assertEquals(h.calls.inbox.length + h.calls.pushes.length + h.calls.emails.length, 0);
    assertEquals(h.calls.marks, [[USER, 24, "skipped", null, "not_due"]]);
  }
  // The check failing is not a yes: the row is left for a later run and nothing is sent.
  const h = harness({ stillDue: () => Promise.reject(new Error("still_due_failed")) });
  const res = await runNudge(post(), h.deps);
  assertEquals((await res.json()).retried, 1);
  assertEquals(h.calls.inbox.length + h.calls.pushes.length + h.calls.emails.length, 0);
  assertEquals(h.calls.marks.length, 0, "the row stays claimed; the claim takes it again after 30 minutes");
});

Deno.test("D-10: the inbox call failing sends nothing; an inbox row with no id still pushes", async () => {
  let h = harness({ writeInbox: () => Promise.resolve({ ok: false, notificationId: null }) });
  assertEquals(await processRow(row(), h.deps), "retried");
  assertEquals(h.calls.pushes.length + h.calls.emails.length, 0);
  assertEquals(h.calls.marks, [[USER, 24, "retry", null, "inbox_failed"]]);
  h = harness({ writeInbox: () => Promise.resolve({ ok: true, notificationId: null }) });
  assertEquals(await processRow(row(), h.deps), "push");
  assertEquals(h.calls.pushes[0].data, { deepLink: "mingla://home", step: 24, type: "explorer_save_nudge" });
  assertEquals(h.calls.pushSent.length, 0);
  // The push went; failing to flag the inbox row afterwards does not undo "sent".
  h = harness({ markPushSent: () => Promise.reject(new Error("x")) });
  assertEquals(await processRow(row(), h.deps), "push");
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
  await processRow(row({ pushAllowed: false }), h.deps);
  const email = h.calls.emails[0] as Record<string, string>;
  assertEquals(email.to, "ada@harmattan-guest.ng");
  assertEquals(email.from, NUDGE_FROM);
  assertStringIncludes(email.from, "hello@campaigns.usemingla.com");
  assertEquals(email.replyTo, "noreply@usemingla.com");
  assertEquals(email.subject, "Your first save");
  assertEquals(email.idempotencyKey, `explorer-save-nudge-24-${USER}`);
  assertMatch(email.unsubscribeUrl, /^https:\/\/usemingla\.com\/unsubscribe\/[^/?]+\?scope=global$/);
  assertStringIncludes(email.html, "Your first save");
  assertStringIncludes(email.html, "Save one place &lt;you&#39;d&gt; go &amp; we&#39;ll do the rest.<br>See you inside.");
  assert(!email.html.includes("<you'd>"), "copy is escaped");
  assertEquals(email.html.split(MINGLA_APP_LINK_URL).length - 1, 1, "exactly one button to the app");
  assertStringIncludes(email.html, APP_CTA_LABEL);
  assertStringIncludes(email.html, email.unsubscribeUrl.replace(/&/g, "&amp;"));
  assertStringIncludes(email.text, "Hi there.\n\nSave one place <you'd> go & we'll do the rest.\nSee you inside.");
  assertStringIncludes(email.text, `${APP_CTA_LABEL}: ${MINGLA_APP_LINK_URL}`);
  assertStringIncludes(email.text, `Unsubscribe: ${email.unsubscribeUrl}`);
});

Deno.test("D-14: a retried email is byte-identical, and a key the provider already holds counts as sent", async () => {
  const a = harness();
  const b = harness();
  await processRow(row({ pushAllowed: false, attempts: 1 }), a.deps);
  await processRow(row({ pushAllowed: false, attempts: 2 }), b.deps);
  assertEquals(a.calls.emails[0], b.calls.emails[0]);
  assertEquals(unsubscribeExp(row()), Math.floor(Date.parse("2026-12-20T09:00:00Z") / 1000) + 24 * 3600 + 90 * 86400);
  assert(unsubscribeExp(row({ step: 72 })) > unsubscribeExp(row()));
  const h = harness({ sendEmail: () => Promise.resolve({ ok: false as const, error: "provider_409", status: 409 }) });
  assertEquals(await processRow(row({ pushAllowed: false }), h.deps), "email");
  assertEquals(h.calls.marks, [[USER, 24, "sent", "email", "already_accepted"]]);
});

Deno.test("D-15: an email the provider did not take is retried, never recorded as sent", async () => {
  for (const [error, status] of [["provider_500", 500], ["provider_429", 429], ["provider_422", 422], [
    "provider_unavailable",
    undefined,
  ]] as const) {
    const h = harness({ sendEmail: () => Promise.resolve({ ok: false as const, error, status }) });
    assertEquals(await processRow(row({ pushAllowed: false }), h.deps), "retried");
    assertEquals(h.calls.marks, [[USER, 24, "retry", null, `email_${error}`]]);
  }
});

Deno.test("D-16: the unsubscribe link the email carries really unsubscribes, globally", async () => {
  const before = Deno.env.get("UNSUBSCRIBE_TOKEN_SECRET");
  Deno.env.set("UNSUBSCRIBE_TOKEN_SECRET", "issue-4912-test-secret-0123456789abcdef0123456789");
  try {
    const r = row({ email: "ada@harmattan-guest.ng" });
    const sign = (email: string, campaignId: string, exp: number) =>
      signUnsubscribeToken({ recipient_email: email, campaign_id: campaignId, brand_id: NUDGE_UNSUBSCRIBE_BRAND_ID, exp });
    const h = harness({ signUnsubscribe: sign });
    await processRow({ ...r, pushAllowed: false }, h.deps);
    const url = new URL((h.calls.emails[0] as Record<string, string>).unsubscribeUrl);
    const token = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    const payload = await verifyUnsubscribeToken(token, { nowSeconds: unsubscribeExp(r) - 1 });
    assertEquals(payload.recipient_email, "ada@harmattan-guest.ng");
    assertEquals(payload.campaign_id, "explorer-save-nudge:24");
    assertEquals(payload.exp, unsubscribeExp(r));
    assertEquals(token, await sign("ada@harmattan-guest.ng", "explorer-save-nudge:24", unsubscribeExp(r)), "stable across runs");

    const inserted: Array<Record<string, unknown>> = [];
    const admin = {
      from: (table: string) => ({
        insert: (rowIn: Record<string, unknown>) => {
          if (table === "marketing_unsubscribes") inserted.push(rowIn);
          return Promise.resolve({ error: null });
        },
        update: () => ({ eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }),
        select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }),
      }),
    };
    const get = await handleEmailOptOut(new Request(`https://x.test/u${url.search}`, { method: "GET" }), admin, token);
    assertEquals(get.status, 302);
    assertEquals(inserted.length, 0, "opening the link opts nobody out");
    const res = await handleEmailOptOut(
      new Request(`https://x.test/u${url.search}`, { method: "POST", body: "List-Unsubscribe=One-Click" }),
      admin,
      token,
    );
    assertEquals(res.status, 200);
    assertEquals(inserted.length, 1);
    assertEquals(inserted[0].contact_email, "ada@harmattan-guest.ng");
    assertEquals(inserted[0].channel, "email");
    assertEquals(inserted[0].scope, "global");
    assert(!("brand_id" in inserted[0]), "a global row carries no brand (the sentinel is not a real brand)");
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
  assertEquals(body, { ok: true, claimed: 4, push: 3, email: 0, skipped: 0, retried: 1, failed: 0 });
  assert(!JSON.stringify(body).includes("@"), "the answer names nobody");
  assert(h.calls.logs.some((l) => l.includes("row_failed boom")));

  // The clock passes the budget after the second person: the other two are handed back untouched.
  let t = Date.parse("2026-12-21T12:00:00Z");
  h = harness({
    now: () => new Date(t),
    sendPush: () => {
      t += RUN_BUDGET_MS / 2;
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
  assertStringIncludes(index, "skipPush: true");
});

Deno.test("D-19: buildNudgeEmail copes with Windows line ends and stray blank lines", () => {
  const built = buildNudgeEmail(row({ emailBody: "One.\r\n\r\n\r\nTwo.\r\nThree.\n\n" }), "tok");
  assertEquals(built.html.split("<p style=\"margin:0 0 16px 0;").length - 1, 2);
  assertStringIncludes(built.html, "Two.<br>Three.");
  assertStringIncludes(built.text, "One.\n\nTwo.\nThree.\n\n");
});
