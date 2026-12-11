// #4847 M6 (Spec 7/8 SC-33, SC-34): booking reminders are system automations.
// Their words come from the automation (booking_reminder_claim returns them), not
// from code; a reminder for a booking not yet confirmed carries a Confirm link.
//
// FAILS-ON-REVERT: before P3 the subject and line are fixed in code (WORDS) and the
// email has no Confirm link.
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { reminderEmail, type ReminderJob } from "./index.ts";

const JOB: ReminderJob = {
  id: "48470000-0000-4000-8000-000000000340",
  booking_id: "48470000-0000-4000-8000-000000000341",
  kind: "24h",
  name: "Tunde Bello",
  email: "tunde@lantern.example",
  call_at: "2026-12-16T15:00:00.000Z",
  booker_time_zone: "Africa/Lagos",
  meet_url: "https://meet.google.com/abc-defg-hij",
  venue: "Lantern Room",
  audience: "host",
};
const TOKEN = "b2".repeat(32);

Deno.test("SC-33 the subject and line are the system automation's words", () => {
  const email = reminderEmail({
    ...JOB,
    subject: "See you tomorrow at Mingla",
    lead: "Your Mingla call is tomorrow.",
  });
  assertEquals(email.subject, "See you tomorrow at Mingla");
  assertStringIncludes(email.html, "See you tomorrow at Mingla");
  assertStringIncludes(email.text, "Your Mingla call is tomorrow.");
  assert(!email.text.includes("about a day away"), "not the words in code");
});

Deno.test("SC-34 an unconfirmed booking's reminder carries the Confirm link; a confirmed one does not", () => {
  Deno.env.set("SUPABASE_URL", "https://project.supabase.co");
  const email = reminderEmail({
    ...JOB,
    subject: "s",
    lead: "l",
    confirm_token: TOKEN,
  });
  const url =
    `https://project.supabase.co/functions/v1/growth-tools-book?confirm=${TOKEN}`;
  assertStringIncludes(email.html, "Confirm I'll be there");
  assertStringIncludes(email.html, url);
  assertStringIncludes(email.text, url);
  const confirmed = reminderEmail({
    ...JOB,
    subject: "s",
    lead: "l",
    confirm_token: null,
  });
  assert(!confirmed.html.includes("confirm="));
  const junk = reminderEmail({
    ...JOB,
    subject: "s",
    lead: "l",
    confirm_token: "javascript:alert(1)",
  });
  assert(!junk.html.includes("confirm="), "only a real token makes a link");
});
