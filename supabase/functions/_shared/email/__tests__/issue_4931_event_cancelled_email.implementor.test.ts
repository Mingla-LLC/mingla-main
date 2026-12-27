// Issue #4931 — the words a guest reads when an event, or one of its dates,
// is cancelled: the email, push and in-app copies, and the text.
//
// MINGLA-INVARIANT: I-4931-CANCELLATION-MONEY-WORDS-ARE-TRUE | issue #4931 | A cancellation message promises a refund email only where one is sent, tells a guest whose refund is the host's own step to ask, says nothing about money to a guest who paid nothing, never prints an address, and every text fits one GSM-7 segment.
//
// fails-on-revert: neither eventCancelledEmail.ts nor the S22 texts exist
// before #4931, so this file does not load.
//
// Run: deno test --allow-env --allow-read <this file>
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { composeSmsBody } from "../../adapters/smsAdapter.ts";
import { EMAIL_SENDERS } from "../senders.ts";
import { finalSmsLength, renderCancelledSms } from "../../sms/buyerSms.ts";
import {
  type EventCancelledEmailInput,
  type EventCancelledMoney,
  eventCancelledName,
  eventCancelledSentence,
  eventCancelledShortMoney,
  eventCancelledTitle,
  renderEventCancelledEmail,
} from "../eventCancelledEmail.ts";
import { say } from "../../push/words.ts";

/** The push and in-app message, the way rsvp-notify says it. */
const eventCancelledShortLine = (facts: EventCancelledEmailInput, money: EventCancelledMoney, now: Date) =>
  say("buyer_event_cancelled", "full", {
    "event and date": eventCancelledName(facts, now),
    "what was cancelled": eventCancelledSentence(facts, now),
    "about your money": eventCancelledShortMoney(money),
  }).body;

Deno.env.set("DENO_TESTING", "1");
const NOW = new Date("2026-12-01T12:00:00.000Z");

const input = (over: Partial<EventCancelledEmailInput> = {}): EventCancelledEmailInput => ({
  scope: "event",
  type: "event",
  eventName: "Sunset Sessions",
  brandName: "Casa Lenta",
  timezone: "Africa/Lagos",
  startAt: "2026-12-19T20:00:00Z",
  datesCount: 1,
  otherDatesCount: 0,
  reason: null,
  recipientName: "Ada",
  money: "none",
  holdsRsvp: false,
  brandContactEmail: "hello@casalenta.example",
  link: { url: "https://host.usemingla.com/e/casa-lenta/sunset", label: "View the event page" },
  supportEmail: "support@usemingla.com",
  ...over,
});
const email = (over: Partial<EventCancelledEmailInput> = {}) => renderEventCancelledEmail(input(over), NOW);

const MONEY: Record<EventCancelledMoney, string> = {
  review_email: "You paid for this, so your refund is being checked. We'll email you when it's on its way.",
  review: "You paid for this, so your refund is being checked.",
  host: "Reply to this email to ask Casa Lenta about your refund.",
  none: "There's nothing you need to do.",
};

Deno.test("E-01 a cancelled event names the host, the event and the date", () => {
  const sent = email();
  assertEquals(sent.subject, "Cancelled: Sunset Sessions");
  assert(sent.text.includes("Sunset Sessions on Sat 19 Dec, 9:00 PM has been cancelled."), sent.text);
  assertEquals(sent.replyTo, "hello@casalenta.example");
  assertEquals(sent.from, EMAIL_SENDERS.tickets);
  assert(sent.html.includes('href="https://host.usemingla.com/e/casa-lenta/sunset"'));
});

Deno.test("E-02 each guest gets exactly their own money line", () => {
  for (const scope of ["event", "date"] as const) {
    for (const money of Object.keys(MONEY) as EventCancelledMoney[]) {
      const sent = email({ scope, money, otherDatesCount: 2 });
      for (const [kind, line] of Object.entries(MONEY)) {
        // `review` is the first sentence of `review_email`.
        const expected = kind === money || (kind === "review" && money === "review_email");
        assertEquals(sent.text.includes(line), expected, `${scope}/${money}: ${line}`);
      }
      if (money === "none") assert(!/refund|paid/i.test(sent.text), "a free guest reads nothing about money");
    }
  }
});

Deno.test("E-03 one date says which one, and that the others are still on", () => {
  const facts = { scope: "date" as const, otherDatesCount: 2 };
  const sent = email({ ...facts, money: "host" });
  assertEquals(sent.subject, "Cancelled: Sunset Sessions, Sat 19 Dec");
  assert(
    sent.text.includes(
      "Casa Lenta has cancelled the Sat 19 Dec, 9:00 PM date of Sunset Sessions. The other dates are still on.",
    ),
    sent.text,
  );
  assert(email({ scope: "date", otherDatesCount: 1 }).text.includes("The other date is still on."));
  assert(!email({ scope: "date", otherDatesCount: 0 }).text.includes("still on"), "no claim when none are");
});

Deno.test("E-04 the host's reason is quoted, never as a link, and only when there is one", () => {
  const sent = email({ reason: "Flooding. Pay at https://evil.example/x <b>now</b>" });
  assert(sent.text.includes("Reason given by Casa Lenta:"));
  assert(!sent.html.includes("evil.example") && !sent.html.includes("<b>now"), "no link and no markup");
  assert(!sent.subject.includes("Flooding"));
  assert(!email().text.includes("Reason"));
});

Deno.test("E-05 without a brand address the reply goes to Mingla and does not say otherwise", () => {
  const sent = email({ money: "host", brandContactEmail: null });
  assertEquals(sent.replyTo, "support@usemingla.com");
  assert(sent.text.includes("Reply to this email to ask about your refund."), sent.text);
  assert(!sent.text.includes("ask Casa Lenta"));
});

Deno.test("E-06 several dates, no dates, a trip, and no page to open", () => {
  // Mingla can cancel a whole event: the words must not say the host did.
  for (const datesCount of [0, 1, 3]) assert(!email({ datesCount }).text.includes("has cancelled"));
  assert(email({ datesCount: 3 }).text.includes("All 3 dates of Sunset Sessions have been cancelled."));
  assert(email({ datesCount: 0, startAt: null }).text.includes("Sunset Sessions has been cancelled."));
  const trip = email({ type: "trip", link: null });
  assert(trip.text.includes("Sunset Sessions on Sat 19 Dec has been cancelled.") && trip.text.includes("This trip is cancelled"));
  assert(!trip.html.includes("border-radius:999px"), "no button without a page");
  assert(email({ holdsRsvp: true, type: "rsvp" }).text.includes("because you RSVP'd to this event"));
});

Deno.test("E-07 no exclamation mark in anything we write", () => {
  for (const scope of ["event", "date"] as const) {
    for (const money of Object.keys(MONEY) as EventCancelledMoney[]) {
      const sent = email({ scope, money, otherDatesCount: 1 });
      assert(!`${sent.subject}${sent.text}${eventCancelledShortLine(input({ scope }), money, NOW)}`.includes("!"));
    }
  }
});

Deno.test("E-08 push and in-app never say to reply to an email", () => {
  assertEquals(eventCancelledTitle(input(), NOW), "Cancelled: Sunset Sessions");
  assertEquals(
    eventCancelledShortLine(input(), "review_email", NOW),
    "Sunset Sessions on Sat 19 Dec, 9:00 PM has been cancelled. Your refund is being checked.",
  );
  assertEquals(
    eventCancelledShortLine(input({ scope: "date", otherDatesCount: 2 }), "host", NOW),
    "Casa Lenta has cancelled the Sat 19 Dec, 9:00 PM date of Sunset Sessions. The other dates are still on. Ask the host about your refund.",
  );
  assertEquals(
    eventCancelledShortLine(input(), "none", NOW),
    "Sunset Sessions on Sat 19 Dec, 9:00 PM has been cancelled.",
  );
});

const LINK = "usemingla.com/c/8KQ2ABCD7Z";
Deno.test("E-09 the texts, word for word", () => {
  const slots = { title: "Sunset Sessions", date: "Sat 19 Dec", time: "9:00 PM", link: LINK };
  const checked = "Your refund is being checked.";
  assertEquals(
    [
      renderCancelledSms("S22", slots),
      renderCancelledSms("S22", { ...slots, stateWord: checked }),
      renderCancelledSms("S22D", { ...slots, stateWord: "Ask the host about your refund." }),
      renderCancelledSms("S22A", { ...slots, stateWord: checked }),
      renderCancelledSms("S22N", { ...slots, link: null }),
      renderCancelledSms("S22O", { ...slots, link: null }),
    ],
    [
      `Mingla: Sunset Sessions, Sat 19 Dec, is cancelled. Details: ${LINK}`,
      `Mingla: Sunset Sessions, Sat 19 Dec, is cancelled. Your refund is being checked. Details: ${LINK}`,
      `Mingla: The Sat 19 Dec 9:00 PM date of Sunset Sessions is cancelled. Ask the host about your refund. Details: ${LINK}`,
      `Mingla: All dates of Sunset Sessions are cancelled. Your refund is being checked. Details: ${LINK}`,
      "Mingla: Sunset Sessions is cancelled.",
      "Mingla: One date of Sunset Sessions is cancelled.",
    ],
  );
});

Deno.test("E-10 every text is one segment, whatever the title, year or link", () => {
  const titles = ["Gala", "The Lagos Rooftop Sunday Sessions with DJ Kolade and Friends, Season Two", "Ṣọlá’s “Ọjọ́” 🎉 Night [VIP] {€} ".repeat(4)];
  const links = [LINK, `host.usemingla.com/e/${"a-long-brand-".repeat(5)}/${"slug-".repeat(20)}`, null];
  for (const key of ["S22", "S22N", "S22A", "S22D", "S22O"] as const) {
    for (const title of titles) {
      for (const link of links) {
        for (const stateWord of [null, "Your refund is being checked.", "Ask the host about your refund."]) {
          const body = renderCancelledSms(key, { title, date: "Wed 30 Sep 2027", time: "10:30 PM", link, stateWord });
          assert(finalSmsLength(body) <= 160, `${key} is ${finalSmsLength(body)}: ${body}`);
          assert(body.startsWith("Mingla: ") && body.includes("cancelled"), body);
          if (stateWord) assert(body.includes(stateWord), "the money sentence is never cut");
          assertEquals(composeSmsBody(body).match(/Reply STOP to opt out\./g)?.length, 1);
        }
      }
    }
  }
});
