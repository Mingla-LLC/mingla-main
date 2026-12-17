/**
 * #4928 S3 — the Unfinished page's words (design §3, spec §4.5), pure.
 *
 *   C1  status chips: Reminders stopped · Unsubscribed · Reachable by SMS only · Reminder 1 in N min
 *       · Reminder 2 sent · Waiting
 *   C2  "left {when}, at {step}", the cart line and "Name not given"
 *   C3  Reachable by, the timeline labels and times
 *   C4  the parser keeps only the listed keys (a stray email or phone never survives)
 *
 * FAILS-ON-REVERT: drop the "unsubscribed" branch in statusChip and C1 reads "Reminder 1 in 20 min".
 */
import { describe, expect, test } from "@jest/globals";

import {
  agoLabel,
  cartSummary,
  leftLine,
  personInitials,
  personName,
  reachableLine,
  rowSubline,
  statusChip,
  timelineLabel,
  timelineTime,
} from "../unfinishedCopy";
import { parseUnfinishedPage, parseUnfinishedPerson, type UnfinishedPerson } from "../../../services/unfinishedCheckoutService";

const NOW = new Date(2026, 11, 16, 18, 45).getTime();
const at = (mins: number): string => new Date(NOW + mins * 60_000).toISOString();
const person = (over: Partial<UnfinishedPerson> = {}): UnfinishedPerson => ({
  id: "p1",
  name: "Ken Example",
  cartLines: [{ label: "VIP seat", qty: 1 }],
  totalMinor: 4725000,
  currency: "NGN",
  step: "details",
  leftAt: at(-40),
  status: "waiting",
  reachableBy: ["push", "email", "sms"],
  nextReminder: { kind: "reminder_1", dueAt: at(20) },
  lastReminder: null,
  timeline: [],
  ...over,
});

describe("#4928 S3 — Unfinished copy", () => {
  test("C1 status chips, in the design's order of precedence", () => {
    expect(statusChip(person(), NOW)).toEqual({ label: "Reminder 1 in 20 min", tone: "neutral" });
    expect(statusChip(person({ status: "stopped" }), NOW).label).toBe("Reminders stopped");
    expect(statusChip(person({ status: "unsubscribed", reachableBy: ["sms"] }), NOW).label).toBe("Unsubscribed");
    expect(statusChip(person({ reachableBy: ["sms"], nextReminder: null }), NOW).label).toBe("Reachable by SMS only");
    expect(statusChip(person({ reachableBy: ["push", "sms"], nextReminder: null }), NOW).label).toBe(
      "Reachable by push and SMS only",
    );
    expect(statusChip(person({ reachableBy: [], nextReminder: null }), NOW).label).toBe("No way to reach them");
    expect(
      statusChip(person({ nextReminder: null, lastReminder: { kind: "reminder_2", sentAt: at(-5) } }), NOW),
    ).toEqual({ label: "Reminder 2 sent", tone: "warn" });
    expect(statusChip(person({ nextReminder: { kind: "reminder_2", dueAt: at(60 * 23) } }), NOW).label).toBe(
      "Reminder 2 in 23 h",
    );
    expect(statusChip(person({ nextReminder: { kind: "reminder_1", dueAt: at(-1) } }), NOW).label).toBe(
      "Reminder 1 due now",
    );
    expect(statusChip(person({ nextReminder: null }), NOW).label).toBe("Waiting");
  });

  test("C2 left line, cart line and names", () => {
    expect(rowSubline(person(), NOW)).toBe("1 × VIP seat · left 40 min ago, at Your details");
    expect(leftLine(person({ step: "payment", leftAt: at(-60 * 26) }), NOW)).toBe("Left yesterday, at Payment");
    expect(agoLabel(at(-60 * 72), NOW)).toBe("3 days ago");
    expect(agoLabel(at(-3 * 60), NOW)).toBe("3 h ago");
    expect(cartSummary([{ label: "VIP seat", qty: 1 }, { label: "General", qty: 2 }])).toBe("1 × VIP seat, 2 × General");
    expect(personName(person({ name: null }))).toBe("Name not given");
    expect(personInitials(person())).toBe("KE");
    expect(personInitials(person({ name: null }))).toBe("+");
  });

  test("C3 reachable by, timeline labels and times", () => {
    expect(reachableLine(["push", "email", "sms"])).toBe("Push, email, SMS");
    expect(reachableLine(["sms"])).toBe("SMS");
    expect(reachableLine([])).toBe("No way to reach them");
    expect(timelineLabel({ at: at(0), kind: "started" })).toBe("Started checkout");
    expect(timelineLabel({ at: at(0), kind: "left", step: "payment" })).toBe("Stopped on Payment");
    expect(timelineLabel({ at: at(0), kind: "reminder_1", state: "due" })).toBe("Reminder 1 (due)");
    expect(timelineLabel({ at: at(0), kind: "reminder_2", state: "sent" })).toBe("Reminder 2 sent");
    expect(timelineLabel({ at: at(0), kind: "reminders_stopped" })).toBe("Reminders stopped");
    expect(timelineLabel({ at: at(0), kind: "unsubscribed" })).toBe("Unsubscribed");
    expect(timelineTime(at(-43), NOW)).toBe("6:02 pm");
    expect(timelineTime(at(60 * 24), NOW)).toBe("Tomorrow 6:45 pm");
    expect(timelineTime(at(-60 * 24), NOW)).toBe("Yesterday 6:45 pm");
  });

  test("C4 the parser copies only the listed keys", () => {
    const parsed = parseUnfinishedPerson({
      ...person(),
      email: "ken@example.test",
      phone: "+2348031234567",
      phone_e164: "+2348031234567",
      reachableBy: ["email", "whatsapp", "sms"],
      timeline: [{ at: at(0), kind: "started", email: "ken@example.test" }, { at: at(0), kind: "bogus" }],
    });
    expect(parsed).not.toBeNull();
    expect(Object.keys(parsed as object).sort()).toEqual(
      ["cartLines", "currency", "id", "lastReminder", "leftAt", "name", "nextReminder", "reachableBy", "status", "step", "timeline", "totalMinor"],
    );
    expect(JSON.stringify(parsed)).not.toMatch(/@|8031234567/);
    expect(parsed?.reachableBy).toEqual(["email", "sms"]);
    expect(parsed?.timeline).toEqual([{ at: at(0), kind: "started" }]);
    expect(parseUnfinishedPage({ rows: [{ nope: true }], nextCursor: 5, flagOn: "yes" })).toEqual({
      rows: [],
      nextCursor: null,
      flagOn: false,
    });
  });
});
