// #4847 M43 round emails (outreach-runner step round_emails) — implementor suite.
// MINGLA-INVARIANT: I-ROUND-EMAIL-ONCE-PER-ROUND | issue #4847 | a claimed round email is sent at most once: its id is the
//   Gmail send key (outreach_email_claim) and a taken key is never sent again.
// Hermetic: the real sendRoundEmails over a scripted rpc client and a fake Gmail. Fake people (example.test), the demo
// brands' names only. The database side (who is claimed, the stop rules, working hours, the cap, publishing) is the
// pg17 suite issue_4847_round_emails_booking_moves.implementor.pg17.test.sql.
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { type RoundJob, sendRoundEmails } from "./roundEmails.ts";
import { type GmailApi, GmailRefusal } from "../admin-send-email/gmailSend.ts";

const JOB: RoundJob = {
  id: "48474300-0000-4000-a000-000000000001",
  record_id: "48474300-0000-4000-a000-0000000000c1",
  round: 2,
  to: "tunde@lantern.example.test",
  sender: "bayo@usemingla.com",
  sender_name: "Bayo",
  step: {
    id: "round_2",
    type: "email",
    name: "Round 2 email",
    to: "person",
    from: "owner",
    reply_to: "owner",
    show_answers: false,
    action_bar: "off",
    subject: "15 minutes this week, {first_name}?",
    doc: [{
      type: "rich_text",
      html:
        "<p>Hi {first_name},</p><p>I tried calling again about {card_name}.</p><p>{owner_first_name}</p>",
    }],
  },
  card: {
    id: "48474300-0000-4000-a000-0000000000c1",
    name: "Lantern Room",
    contact: "Tunde Bello",
    pipeline: "hosts",
    label: "host",
    email: "tunde@lantern.example.test",
    city: "Lagos",
    country: "NG",
    zone: "Africa/Lagos",
    icp: null,
    grade: "B",
    stage: "contacted",
    owner_email: "bayo@usemingla.com",
    owner_name: "Bayo Demo",
  },
};

function decode(b64: string): string {
  return new TextDecoder().decode(
    Uint8Array.from(atob(b64.replace(/\r\n/g, "")), (c) => c.charCodeAt(0)),
  );
}
function htmlOf(mime: string): string {
  const parts = mime.split(/\r\n--mingla-[^\r\n]*\r\n/);
  const p = parts.find((x) => x.startsWith("Content-Type: text/html")) ?? "";
  return decode(p.split("\r\n\r\n")[1]?.split("\r\n--")[0] ?? "");
}

function fakeGmail(over: Partial<GmailApi> = {}) {
  const sent: Array<{ from: string; mime: string }> = [];
  const sigAsked: string[] = [];
  const api: GmailApi = {
    connected: () => true,
    signature: (address) => {
      sigAsked.push(address);
      return Promise.resolve({
        html: "<div><b>Bayo Demo</b><br>Mingla</div>",
        displayName: "Bayo Demo",
      });
    },
    send: (from, mime) => {
      sent.push({ from, mime });
      return Promise.resolve({ id: "18c0ffee43", threadId: "18c0ffee43" });
    },
    messageHeaders: () =>
      Promise.resolve({ messageId: "<m43@mail.gmail.com>", references: [] }),
    ...over,
  };
  return { api, sent, sigAsked };
}

function rpcs(
  jobs: RoundJob[] | null,
  over: Record<string, (a: Record<string, unknown>) => unknown> = {},
) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const keys = new Map<string, string>();
  const rpc = (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (over[name]) {
      return Promise.resolve({ data: over[name](args), error: null });
    }
    if (name === "crm_round_emails_claim") {
      return Promise.resolve({
        data: jobs === null ? { skipped: "off", jobs: [] } : { jobs },
        error: null,
      });
    }
    if (name === "outreach_email_claim") {
      const id = String(args.p_id);
      if (args.p_release) {
        keys.delete(id);
        return Promise.resolve({ data: "released", error: null });
      }
      if (keys.has(id)) {
        return Promise.resolve({ data: keys.get(id), error: null });
      }
      keys.set(id, "sending");
      return Promise.resolve({ data: "claimed", error: null });
    }
    if (name === "outreach_email_log_gmail") {
      keys.set(String(args.p_id), "sent");
    }
    return Promise.resolve({ data: {}, error: null });
  };
  const finishes = () =>
    calls.filter((c) => c.name === "crm_round_email_finish").map((c) => c.args);
  return { rpc, calls, finishes, keys };
}

const env = (
  n: string,
) => (n === "MINGLA_SEND_ALLOWLIST" ? undefined : undefined);

Deno.test("nothing is claimed while the runner is off or the follow-up emails are not published (the claim says so)", async () => {
  const g = fakeGmail();
  const r = rpcs(null);
  const out = await sendRoundEmails({
    rpc: r.rpc,
    gmail: g.api,
    env,
    log: () => {},
  });
  assertEquals(out.skipped, "off");
  assertEquals(g.sent.length, 0);
  assertEquals(r.calls.map((c) => c.name), ["crm_round_emails_claim"]);
});

Deno.test("a claimed round email goes from the card owner's own Gmail, with their signature, and is logged and finished", async () => {
  const g = fakeGmail();
  const r = rpcs([JOB]);
  const out = await sendRoundEmails({
    rpc: r.rpc,
    gmail: g.api,
    env,
    log: () => {},
  });
  assertEquals(out.done, 1);
  assertEquals(g.sent.length, 1);
  assertEquals(g.sent[0].from, "bayo@usemingla.com");
  assertStringIncludes(
    g.sent[0].mime,
    'From: "Bayo Demo" <bayo@usemingla.com>',
  );
  assertStringIncludes(g.sent[0].mime, "To: tunde@lantern.example.test");
  assertEquals(g.sigAsked, ["bayo@usemingla.com"]); // the From's own signature
  const html = htmlOf(g.sent[0].mime);
  assertStringIncludes(html, "Hi Tunde,");
  assertStringIncludes(html, "about Lantern Room");
  assertStringIncludes(html, "<b>Bayo Demo</b>");
  // The send key is the round email's own id; the log row has the same id (the thread and History).
  assertEquals(
    r.calls.find((c) => c.name === "outreach_email_claim")?.args.p_id,
    JOB.id,
  );
  const logged =
    r.calls.find((c) => c.name === "outreach_email_log_gmail")!.args;
  assertEquals([
    logged.p_id,
    logged.p_record,
    logged.p_from,
    logged.p_to,
    logged.p_gmail_id,
  ], [JOB.id, JOB.record_id, "bayo@usemingla.com", JOB.to, "18c0ffee43"]);
  assertEquals(logged.p_subject, "15 minutes this week, Tunde?");
  assert(
    r.calls.some((c) =>
      c.name === "crm_email_html_keep" && c.args.p_id === JOB.id
    ),
  );
  assert(
    r.calls.some((c) =>
      c.name === "outreach_email_sent_meta" &&
      c.args.p_signature === "bayo@usemingla.com" &&
      c.args.p_message_id === "<m43@mail.gmail.com>"
    ),
  );
  assertEquals(r.finishes(), [{
    p_id: JOB.id,
    p_status: "sent",
    p_reason: null,
    p_subject: "15 minutes this week, Tunde?",
    p_gmail_id: "18c0ffee43",
    p_thread_id: "18c0ffee43",
  }]);
  // The finish comes after the log, so the round's task says "email sent" only once it is on the card.
  const names = r.calls.map((c) => c.name);
  assert(
    names.indexOf("outreach_email_log_gmail") <
      names.indexOf("crm_round_email_finish"),
  );
});

Deno.test("never twice: a send key already taken is not sent again", async () => {
  const g = fakeGmail();
  const r = rpcs([JOB]);
  r.keys.set(JOB.id, "sent");
  const out = await sendRoundEmails({
    rpc: r.rpc,
    gmail: g.api,
    env,
    log: () => {},
  });
  assertEquals([out.done, out.failed, g.sent.length], [0, 1, 0]);
  assertEquals(r.finishes()[0].p_status, "failed");
  assertStringIncludes(String(r.finishes()[0].p_reason), "not sent again");
  // The same job handed over twice in one run (a double claim) still goes once.
  const g2 = fakeGmail();
  const r2 = rpcs([JOB, JOB]);
  await sendRoundEmails({ rpc: r2.rpc, gmail: g2.api, env, log: () => {} });
  assertEquals(g2.sent.length, 1);
});

Deno.test("a blank holds it: nothing is sent, the key is freed, and the hold names the blank", async () => {
  const g = fakeGmail();
  const r = rpcs([{ ...JOB, card: { ...JOB.card, contact: null } }]);
  const out = await sendRoundEmails({
    rpc: r.rpc,
    gmail: g.api,
    env,
    log: () => {},
  });
  assertEquals([out.held, g.sent.length], [1, 0]);
  assertEquals(r.finishes()[0].p_status, "held");
  assertStringIncludes(String(r.finishes()[0].p_reason), "first name");
  assert(
    r.calls.some((c) =>
      c.name === "outreach_email_claim" && c.args.p_release === true
    ),
  );
});

Deno.test("the test send lock is checked first: a recipient off the allowlist is never sent to", async () => {
  const g = fakeGmail();
  const r = rpcs([JOB]);
  const out = await sendRoundEmails({
    rpc: r.rpc,
    gmail: g.api,
    env: (n) => (n === "MINGLA_SEND_ALLOWLIST" ? "@usemingla.com" : undefined),
    log: () => {},
  });
  assertEquals([out.failed, g.sent.length], [1, 0]);
  assertStringIncludes(String(r.finishes()[0].p_reason), "allowlist");
  // An allowed recipient goes.
  const g2 = fakeGmail();
  const r2 = rpcs([{ ...JOB, to: "info@usemingla.com" }]);
  const ok = await sendRoundEmails({
    rpc: r2.rpc,
    gmail: g2.api,
    env: (n) => (n === "MINGLA_SEND_ALLOWLIST" ? "@usemingla.com" : undefined),
    log: () => {},
  });
  assertEquals([ok.done, g2.sent.length], [1, 1]);
});

Deno.test("Gmail refusing it frees the key and asks for a retry; Gmail unsure is never retried", async () => {
  const g = fakeGmail({
    send: () =>
      Promise.reject(
        new GmailRefusal("gmail_refused", "Gmail didn't take the email.", 502),
      ),
  });
  const r = rpcs([JOB]);
  const out = await sendRoundEmails({
    rpc: r.rpc,
    gmail: g.api,
    env,
    log: () => {},
  });
  assertEquals(out.retried, 1);
  assertEquals(r.finishes()[0].p_status, "retry");
  assert(
    r.calls.some((c) =>
      c.name === "outreach_email_claim" && c.args.p_release === true
    ),
  );
  assert(!r.calls.some((c) => c.name === "outreach_email_log_gmail"));
  const u = fakeGmail({
    send: () =>
      Promise.reject(
        new GmailRefusal("gmail_unsure", "Gmail may have taken it.", 504),
      ),
  });
  const r2 = rpcs([JOB]);
  const out2 = await sendRoundEmails({
    rpc: r2.rpc,
    gmail: u.api,
    env,
    log: () => {},
  });
  assertEquals(out2.failed, 1);
  assertEquals(r2.finishes()[0].p_status, "failed");
  assert(
    !r2.calls.some((c) =>
      c.name === "outreach_email_claim" && c.args.p_release === true
    ),
  );
});

Deno.test("one email failing never stops the next, and logs carry counts only", async () => {
  const logs: string[] = [];
  let n = 0;
  const g = fakeGmail({
    send: (_f, _m) => {
      n++;
      if (n === 1) return Promise.reject(new Error("socket hang up"));
      return Promise.resolve({ id: "18c0ffee44", threadId: null });
    },
  });
  const second = { ...JOB, id: "48474300-0000-4000-a000-000000000002" };
  const r = rpcs([JOB, second]);
  const out = await sendRoundEmails({
    rpc: r.rpc,
    gmail: g.api,
    env,
    log: (l) => logs.push(l),
  });
  assertEquals([out.retried, out.done], [1, 1]);
  assert(logs.every((l) => !l.includes("@") && !l.includes("Tunde")));
});

Deno.test("a version for the card's country is used (the US words for a US card)", async () => {
  const g = fakeGmail();
  const us = {
    ...JOB,
    step: {
      ...JOB.step,
      versions: {
        us: {
          subject: "Quick call, {first_name}?",
          doc: [{ type: "rich_text", html: "<p>Hello {first_name}</p>" }],
        },
      },
    },
    card: { ...JOB.card, country: "US", zone: "America/New_York" },
  };
  const r = rpcs([us]);
  await sendRoundEmails({ rpc: r.rpc, gmail: g.api, env, log: () => {} });
  assertEquals(r.finishes()[0].p_subject, "Quick call, Tunde?");
  assertStringIncludes(htmlOf(g.sent[0].mime), "Hello Tunde");
});
