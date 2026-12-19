// #4962 — automatic checkout reminders pass the send-time guard, follow the brand's sending tier (Q6)
// and are counted for pacing, never paced or held (D3). Absent the deliverability dep, unchanged.
// Demo brand: Harmattan Club.
//
// FAILS-ON-REVERT: skipping the guard emails a suppressed address (R-1); sending on a guard read
// failure fails R-2; dropping the domain argument sends updates.-tier reminders from campaigns. (R-3).
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { type ReminderContext, runRemind, type RemindDeps } from "./remind.ts";

const NOW = new Date("2026-12-20T12:00:00Z");
const TT = "49620000-0000-4000-8000-0000000000a9";

function ctx(over: Partial<ReminderContext> = {}): ReminderContext {
  return {
    messageId: "49620000-0000-4000-8000-0000000000d9", kind: "reminder_1", state: "scheduled", dueAt: NOW.toISOString(),
    unfinishedId: "49620000-0000-4000-8000-0000000000e9", status: "unfinished", email: "ada@harmattan-guest.test",
    name: "Ada Obi", remindersOn: true, clientTz: "Africa/Lagos", cart: { lines: [{ ticket_type_id: TT, qty: 2 }] },
    cartTotalMinor: 5275000, currency: "NGN", eventId: "49620000-0000-4000-8000-0000000000ea", eventDateId: null,
    brandId: "49620000-0000-4000-8000-0000000000f9", paid: false, flagOn: true, remindersEnabled: true,
    eventTitle: "Harmattan Nights", eventTimezone: "Africa/Lagos", eventLive: true, occurrenceStart: "2026-12-27T18:00:00Z",
    soldOut: false, quoteError: null, unsubscribed: false, canSend: true, hostMessageAfterPrevious: false,
    remindersSentThisRecord: 0, remindersSentToAddress7d: 0, reminder2DueAt: "2026-12-21T11:00:00Z",
    brandName: "Harmattan Club", brandSlug: "harmattan-club", brandContactEmail: null, discount: null,
    ticketNames: { [TT]: "General" }, ...over,
  };
}

function deps(dlv?: RemindDeps["deliverability"]) {
  const marks: Array<[string, string, string | null, string | null | undefined]> = [];
  const sends: Array<{ from: string; to: string }> = [];
  const d: RemindDeps = {
    isServiceBearer: () => true,
    claimDue: () => Promise.resolve([ctx()]),
    mark: (id, state, reason, dueAt) => {
      marks.push([id, state, reason, dueAt]);
      return Promise.resolve();
    },
    beginSend: () => Promise.resolve(true),
    signUnsubscribe: () => Promise.resolve("u.sig"),
    sendEmail: (input) => {
      sends.push({ from: input.from, to: input.to });
      return Promise.resolve({ ok: true });
    },
    hasProviderKey: () => true,
    webOrigin: "https://host.usemingla.com",
    now: () => NOW,
    randomToken: () => "t".repeat(43),
    sha256Hex: () => Promise.resolve("a".repeat(64)),
    log: () => {},
    ...(dlv === undefined ? {} : { deliverability: dlv }),
  };
  return { d, marks, sends };
}
const post = () => new Request("https://x/", { method: "POST" });

Deno.test("R-0 no deliverability dep: unchanged (sent from campaigns.)", async () => {
  const h = deps();
  await runRemind(post(), h.d);
  assertEquals(h.sends, [{ from: "Harmattan Club <harmattanclub@campaigns.usemingla.com>", to: "ada@harmattan-guest.test" }]);
});

Deno.test("R-1 a blocked address is skipped with its reason and never emailed or counted", async () => {
  const recorded: string[] = [];
  const h = deps({
    blocked: () => Promise.resolve("undeliverable"),
    domain: () => Promise.resolve("campaigns.usemingla.com"),
    record: (_b, e) => {
      recorded.push(e);
      return Promise.resolve();
    },
  });
  await runRemind(post(), h.d);
  assertEquals(h.sends.length, 0);
  assertEquals(h.marks[0].slice(1, 3), ["skipped_rule", "undeliverable"]);
  assertEquals(recorded, []);
});

Deno.test("R-2 a guard read failure sends nothing and the reminder waits 5 minutes", async () => {
  const h = deps({
    blocked: () => Promise.reject(new Error("down")),
    domain: () => Promise.resolve("campaigns.usemingla.com"),
    record: () => Promise.resolve(),
  });
  await runRemind(post(), h.d);
  assertEquals(h.sends.length, 0);
  assertEquals(h.marks[0], [ctx().messageId, "scheduled", null, "2026-12-20T12:05:00.000Z"]);
});

Deno.test("R-3 reminders follow the brand's tier and are counted (record-only), never deferred", async () => {
  const recorded: Array<[string, string]> = [];
  const h = deps({
    blocked: () => Promise.resolve(null),
    domain: () => Promise.resolve("updates.usemingla.com"),
    record: (_b, e, domain) => {
      recorded.push([e, domain]);
      return Promise.resolve();
    },
  });
  await runRemind(post(), h.d);
  assertEquals(h.sends, [{ from: "Harmattan Club <harmattanclub@updates.usemingla.com>", to: "ada@harmattan-guest.test" }]);
  assertEquals(recorded, [["ada@harmattan-guest.test", "updates.usemingla.com"]]);
  // A failed count never blocks or undoes the send.
  const broken = deps({
    blocked: () => Promise.resolve(null),
    domain: () => Promise.resolve("campaigns.usemingla.com"),
    record: () => Promise.reject(new Error("ledger down")),
  });
  const res = await runRemind(post(), broken.d);
  assertEquals((await res.json()).sent, 1);
});
