// #4931: the words of every automatic alert moved into one table. The four fixtures hold what each
// sender really said before the move, recorded from the code as it was. Nothing may differ by a character.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { setEnv } from "./issue_4931_env.ts";
import { renderCategoryMessage } from "../../notifyTemplates.ts";
import { getTranslatedNotification, hasOwnWords } from "../../push-translations.ts";
import { ALERT_WORDS, alertRow, ALERTS, detailsIn, fill, NOT_ALERTS, wordsFor } from "../alerts.ts";
import { PUSH_KINDS } from "../pushKinds.ts";
import { say, saidWords } from "../words.ts";
import rendered from "./fixtures/issue_4931_rendered_words.json" with { type: "json" };
import rsvp from "./fixtures/issue_4931_rsvp_words.json" with { type: "json" };
import said from "./fixtures/issue_4931_said_words.json" with { type: "json" };
import translated from "./fixtures/issue_4931_translated_words.json" with { type: "json" };

// deno-lint-ignore no-explicit-any
type Loose = any;
const speak = say as (alert: string, outcome: string, details: Record<string, string>) => ReturnType<typeof say>;

/** The samples were recorded on 24 December, and some say "tomorrow". */
function onTheDay<T>(run: () => T): T {
  const Real = Date, day = Real.parse("2026-12-24T12:00:00Z");
  globalThis.Date = class extends Real {
    // deno-lint-ignore constructor-super
    constructor(...a: unknown[]) { super(...(a.length ? a : [day]) as [number]); }
    static override now() { return day; }
  } as DateConstructor;
  try { return run(); } finally { globalThis.Date = Real; }
}

/** The words a message carries must make the very same sentence again, or an edit would lose a detail. */
function again(alert: string, words: unknown, want: { title: string; body: string }) {
  const carried = saidWords(words);
  assert(carried, `${alert} carries its words`);
  const now = speak(alert, carried.outcome, carried.details);
  assertEquals([now.title, now.body], [want.title, want.body], `${alert} said again`);
}

Deno.test("messages rendered from the queue read exactly as before", () => {
  for (const { kind, payload, title, body, email, sms } of rendered as Loose[]) {
    const now = onTheDay(() => renderCategoryMessage(kind, payload));
    assertEquals({ title: now.push.title, body: now.push.body, email: now.email, sms: now.sms }, { title, body, email, sms }, kind);
    if (now.push.words) again(kind, now.push.words, { title, body });
  }
});

Deno.test("messages a function sends itself read exactly as before", () => {
  for (const { alert, outcome, details, title, body } of said as Loose[]) {
    const now = speak(alert, outcome, details);
    assertEquals([now.title, now.body], [title, body], `${alert} ${outcome}`);
  }
});

Deno.test("RSVP and ticket messages read exactly as before", async () => {
  const { copyFor } = await import("../../../rsvp-notify/copy.ts") as Loose;
  for (const { template, case: name, payload, title, body } of rsvp.copy as Loose[]) {
    const now = copyFor(template, payload, "https://usemingla.com/x");
    assertEquals([now.title, now.body], [title, body], `${template} ${name}`);
    if (now.words) again(template === "rsvp_guest_reminder" ? "rsvp_pass" : template, now.words, { title, body });
  }
  const { buildGuestInviteCopy, buildGuestReminderCopy } = await import("../../../rsvp-notify/guestInvite.ts") as Loose;
  setEnv({ MINGLA_FOOTER_ADDRESS: "1 Test Street" }); // the update's email is made too, and needs a sender address
  const { buildEventUpdateDispatch } = await import("../../../rsvp-notify/eventUpdate.ts") as Loose;
  const { buildEventCancelledDispatch } = await import("../../../rsvp-notify/eventCancelled.ts") as Loose;
  for (const old of rsvp.other as Loose[]) {
    const now = old.from === "invite"
      ? buildGuestInviteCopy({ template: old.template, inviter: "Ada O.", title: "Rooftop Sundown", date: "Sat 26 Dec", link: "usemingla.com/c/x" })
      : old.from === "reminder"
      ? buildGuestReminderCopy({ inviter: "Ada O.", title: "Rooftop Sundown", link: "usemingla.com/c/x" })
      : old.from === "cancelled"
      ? await buildEventCancelledDispatch({ facts: old.facts, eventId: "e1", opensInApp: true }, { money: old.money }, "push", null, new Date("2026-12-24T12:00:00Z"))
      : old.from === "update"
      ? await buildEventUpdateDispatch(old.context, {}, null, false)
      : null;
    if (old.from === "update") again("rsvp_event_updated", now.words, old);
    if (now) assertEquals([now.title, now.body], [old.title, old.body], JSON.stringify(old));
  }
});

// The database leaves a withheld address out of the message (migration 20290319104995). Nothing here
// may put it back.
Deno.test("an RSVP that is not approved never says a withheld address", async () => {
  const { copyFor } = await import("../../../rsvp-notify/copy.ts") as Loose;
  const base = { eventName: "Rooftop Sundown", dateLine: "Sat 26 Dec, 7:00 PM", brandName: "Harmattan Club", status: "going" };
  const waiting = copyFor("rsvp_pass", { ...base, approvalStatus: "pending" }, "https://usemingla.com/x");
  assert(!JSON.stringify(waiting).includes("Lantern"));
  assert(!/undefined|null|\{/.test(waiting.body), waiting.body);
  again("rsvp_pass", waiting.words, waiting);
  const going = copyFor("rsvp_pass", { ...base, approvalStatus: "approved", venueLine: "Lantern Room, Lagos" }, "https://usemingla.com/x");
  assertEquals(going.body.replace("Lantern Room, Lagos\n\n", ""), waiting.body);
});

Deno.test("every translated alert reads exactly as before, in English and Spanish", () => {
  for (const { kind, language, title, body } of translated.words) {
    assertEquals(getTranslatedNotification(kind, language, translated.data as Record<string, string>), { title, body }, `${kind} ${language}`);
    assertEquals(hasOwnWords(kind, language), language === "es", `${kind} ${language}`);
  }
  assertEquals(hasOwnWords("friend_request_received", "fr"), false, "a language that borrows English has no words of its own");
});

Deno.test("an empty detail takes its space along, and a missing one is refused", () => {
  const text = "You're in {for event}. Doors {time}.";
  assertEquals(fill(text, { "for event": "for Sundown", time: "8 PM" }), "You're in for Sundown. Doors 8 PM.");
  assertEquals(fill(text, { "for event": "", time: "8 PM" }), "You're in. Doors 8 PM.");
  assertEquals(fill(text, { time: "8 PM" }), null);
  assertEquals(fill("{name} said", { name: "{time} $& \\1" }), "{time} $& \\1 said", "a detail is never read as words");
});

Deno.test("every push kind is one alert, with words or a reason, and a sample for every detail", () => {
  const kinds = ALERTS.flatMap((a) => a.kinds);
  assertEquals(kinds.length, new Set(kinds).size, "a kind belongs to one alert");
  const missing = Object.keys(PUSH_KINDS).filter((k) => !kinds.includes(k) && !(k in NOT_ALERTS));
  assertEquals(missing, [], "add a row for these in _shared/push/alerts/");
  assertEquals(Object.keys(ALERT_WORDS).filter((k) => !ALERTS.some((a) => a.id === k)), [], "words without an alert");
  ALERTS.forEach((alert, sort) => {
    const row = alertRow(alert, sort);
    assertEquals(Boolean(row.fixed_reason), !wordsFor(alert.id), `${alert.id}: words in the table, or a reason`);
    for (const w of row.originals ?? []) {
      if (!("details" in w)) continue;
      assert(w.title && w.body, `${alert.id}: words`);
      assert(w.title.length <= 65, `${alert.id}: title`);
      assert(w.body.length <= 300, `${alert.id}: message`);
      for (const { name, sample } of w.details) assert(sample, `${alert.id}: no sample for {${name}}`);
      assertEquals(detailsIn(w.title, w.body).length, w.details.length);
    }
  });
});
