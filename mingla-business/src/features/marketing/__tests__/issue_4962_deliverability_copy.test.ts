// #4962 — the words the Host app says about how email leaves Mingla. Pure.
import {
  CANT_RECEIVE_NOTE,
  EMAIL_BOUNCED_DETAIL,
  HOLD_REASSURE,
  OPENS_NOTE,
  OPTED_OUT_LABEL,
  WARNING_BODY,
  WARNING_TIPS,
  formatEtaClock,
  formatEtaFinish,
  formatPacedDuration,
  holdTitle,
  listHealthExplainer,
  listHealthGroupLabel,
  pacedFooterCaption,
  pacedReviewBlock,
  pacedSentNote,
  pausedMeta,
  progressFraction,
  reportExtraCells,
  reportProgressStatus,
  sendProgressKind,
  sendingMeta,
  sentFromLine,
  STOP_CONFIRM,
  STOP_KEEP,
  STOP_TITLE,
  stopDialogBody,
  stoppedMeta,
  stoppedMetaA11y,
  warningTitle,
} from "../deliverabilityCopy";
import type { CampaignSendProgress } from "../../../services/marketing/emailDeliverabilityService";

const NOW = new Date("2026-12-19T13:00:00").getTime();
const at = (hhmm: string, day = "2026-12-19"): string => new Date(`${day}T${hhmm}:00`).toISOString();

const progress = (over: Partial<CampaignSendProgress> = {}): CampaignSendProgress => ({
  sent: 1240,
  total: 3800,
  waitingPaced: 2560,
  waitingHeld: 0,
  skippedUndeliverable: 12,
  notSentEventStarted: 0,
  notSentStopped: 0,
  pacedAt: at("10:00"),
  heldAt: null,
  stoppedAt: null,
  eta: at("16:10"),
  ...over,
});

describe("duration words", () => {
  it("minutes, hours, days; 'the next day or so' only without an estimate", () => {
    expect(formatPacedDuration(at("13:40"), NOW)).toBe("about 40 minutes");
    expect(formatPacedDuration(at("13:03"), NOW)).toBe("about 5 minutes");
    expect(formatPacedDuration(at("16:00"), NOW)).toBe("about 3 hours");
    expect(formatPacedDuration(at("14:00"), NOW)).toBe("about 1 hour");
    expect(formatPacedDuration(at("08:00", "2026-12-20"), NOW)).toBe("about a day");
    expect(formatPacedDuration(at("08:00", "2026-12-22"), NOW)).toBe("about 3 days");
    expect(formatPacedDuration(null, NOW)).toBe("over the next day or so");
  });
  it("a paced finish is a clock today and a day (no clock) another day", () => {
    expect(formatEtaFinish(at("16:10"), NOW)).toMatch(/4:10/);
    const later = formatEtaFinish(at("08:00", "2026-12-22"), NOW);
    expect(later).toMatch(/Tue/);
    expect(later).toMatch(/Dec 22|22 Dec/);
    expect(later).not.toMatch(/:/);
    expect(formatEtaFinish(null, NOW)).toBeNull();
  });
  it("a clock for today, a date for another day, nothing without an estimate", () => {
    expect(formatEtaClock(at("16:10"), NOW)).toMatch(/4:10/);
    expect(formatEtaClock(at("16:10"), NOW)).not.toMatch(/Dec/);
    expect(formatEtaClock(at("16:10", "2026-12-21"), NOW)).toMatch(/Dec 21/);
    expect(formatEtaClock(null, NOW)).toBeNull();
  });
});

describe("1 · a big send says how it will go out, once", () => {
  const paced = { willPace: true, sendableNow: 500, eta: at("16:00") };
  it("the footer caption shows only when the server says it will pace", () => {
    expect(pacedFooterCaption(paced, NOW)).toBe("Big send: goes out over about 3 hours, most engaged guests first.");
    expect(pacedFooterCaption({ willPace: false, sendableNow: 214, eta: null }, NOW)).toBeNull();
    expect(pacedFooterCaption(undefined, NOW)).toBeNull();
    expect(pacedFooterCaption(null, NOW)).toBeNull();
  });
  it("#4972 a send that runs into another day names the same finish day as the Ready to send block", () => {
    const long = { willPace: true, sendableNow: 100, eta: at("08:00", "2026-12-22") };
    const caption = pacedFooterCaption(long, NOW);
    const block = pacedReviewBlock(long, NOW);
    expect(caption).toMatch(/^Big send: goes out gradually, finishing by about Tue.*22.*, most engaged guests first\.$/);
    expect(caption).not.toMatch(/next day or so/);
    const finish = formatEtaFinish(long.eta, NOW) as string;
    expect(caption).toContain(finish);
    expect(block?.deliveryLabel).toBe(`Now, finishing by about ${finish}`);
    expect(block?.body).toBe(
      `This goes out over about 3 days so inboxes keep trusting it. Your most engaged guests get it first. Expected to finish by about ${finish}.`,
    );
  });
  it("no estimate never reads 'over over'", () => {
    const none = { willPace: true, sendableNow: 100, eta: null };
    expect(pacedFooterCaption(none, NOW)).toBe("Big send: goes out over the next day or so, most engaged guests first.");
    expect(pacedReviewBlock(none, NOW)?.body).toBe(
      "This goes out over the next day or so, so inboxes keep trusting it. Your most engaged guests get it first.",
    );
  });
  it("#4972 the Sent sheet says a paced send goes out gradually and when it finishes", () => {
    const long = { willPace: true, sendableNow: 100, eta: at("08:00", "2026-12-22") };
    expect(pacedSentNote(long, NOW)).toBe(
      `It goes out gradually, most engaged guests first, finishing by about ${formatEtaFinish(long.eta, NOW)}.`,
    );
    expect(pacedSentNote({ willPace: false, sendableNow: 5, eta: null }, NOW)).toBeNull();
    expect(pacedSentNote(undefined, NOW)).toBeNull();
  });
  it("a scheduled send names when it starts", () => {
    expect(pacedFooterCaption(paced, NOW, "Fri 10:00 AM")).toBe(
      "Big send: goes out over about 3 hours from Fri 10:00 AM, most engaged guests first.",
    );
  });
  it("the review block", () => {
    const block = pacedReviewBlock(paced, NOW);
    expect(block?.title).toBe("Big send, sent gradually");
    expect(block?.body).toMatch(/^This goes out over about 3 hours so inboxes keep trusting it\. Your most engaged guests get it first\. Expected to finish by about /);
    expect(block?.deliveryLabel).toMatch(/^Now, finishing by about /);
    expect(pacedReviewBlock({ willPace: false, sendableNow: 5, eta: null }, NOW)).toBeNull();
  });
  it("never says tier, updates, probation or a threshold", () => {
    const all = [pacedFooterCaption(paced, NOW), pacedReviewBlock(paced, NOW)?.body, WARNING_BODY, ...WARNING_TIPS].join(" ");
    expect(all).not.toMatch(/tier|updates|probation|threshold/i);
  });
});

describe("2 · honest progress", () => {
  it("kind", () => {
    expect(sendProgressKind(progress())).toBe("sending");
    expect(sendProgressKind(progress({ waitingPaced: 0, sent: 3800 }))).toBe("finished");
    expect(sendProgressKind(progress({ waitingPaced: 0, waitingHeld: 40, heldAt: at("12:00") }))).toBe("paused");
    expect(sendProgressKind(progress({ pacedAt: null, waitingPaced: 0 }))).toBe("none");
    expect(sendProgressKind(null)).toBe("none");
  });
  it("the card line replaces 'Scheduled for'", () => {
    const line = sendingMeta(progress(), NOW);
    expect(line).toMatch(/^Sending · 1,240 of 3,800 · done by about 4:10/);
    expect(line).not.toMatch(/Scheduled/);
    expect(sendingMeta(progress({ eta: null }), NOW)).toBe("Sending · 1,240 of 3,800 · the rest over the next day or so");
    // #4972: a send held to a daily allowance finishes on another day; never a bare time.
    const days = sendingMeta(progress({ eta: at("08:00", "2026-12-22") }), NOW);
    expect(days).toBe(`Sending · 1,240 of 3,800 · done by about ${formatEtaFinish(at("08:00", "2026-12-22"), NOW)}`);
    expect(days).toMatch(/Tue/);
  });
  it("paused lines", () => {
    expect(pausedMeta(null)).toBe("Paused · sends when the review is done");
    expect(pausedMeta(progress({ sent: 0 }))).toBe("Paused · sends when the review is done");
    expect(pausedMeta(progress())).toBe("Paused · 1,240 of 3,800 sent · sends when the review is done");
  });
  it("the bar is a fraction of what is sent", () => {
    expect(progressFraction(progress())).toBeCloseTo(0.326, 2);
    expect(progressFraction(progress({ total: 0 }))).toBe(0);
    expect(progressFraction(progress({ sent: 9999 }))).toBe(1);
  });
  it("the report status block", () => {
    const sending = reportProgressStatus(progress(), NOW);
    expect(sending?.headline).toBe("Sending gradually");
    expect(sending?.detail).toMatch(/^1,240 of 3,800 sent · the rest by about 4:10/);
    expect(sending?.detail).toMatch(/Most engaged guests went first\.$/);
    const done = reportProgressStatus(progress({ waitingPaced: 0, sent: 3800 }), NOW, at("13:18"), at("16:06"));
    expect(done?.detail).toMatch(/^Went out gradually between 1:18.* and 4:06/);
    expect(reportProgressStatus(progress({ pacedAt: null, waitingPaced: 0 }), NOW)).toBeNull();
  });
  it("extra cells: waiting, can't receive, and event-started only above zero", () => {
    expect(reportExtraCells(progress()).map((c) => [c.label, c.value])).toEqual([
      ["Waiting to send", 2560],
      ["Can't receive email", 12],
    ]);
    expect(reportExtraCells(progress({ notSentEventStarted: 4 })).some((c) => c.label === "Not sent, event started")).toBe(true);
    expect(reportExtraCells(progress({ waitingPaced: 0, skippedUndeliverable: 0 }))).toEqual([]);
    expect(reportExtraCells(null)).toEqual([]);
  });
});

describe("D13 · clicks lead, opens are an estimate", () => {
  it("the Apple note and the can't-receive note", () => {
    expect(OPENS_NOTE).toBe(
      "Opens are an estimate. Apple Mail and some privacy settings open every email automatically, so clicks are the better sign people read it.",
    );
    expect(CANT_RECEIVE_NOTE).toMatch(/bounced before, so Mingla skipped them/);
  });
  it("Sent from: the real address, no tier word, nothing when unknown", () => {
    expect(sentFromLine("Harmattan Club", "harmattanclub@campaigns.usemingla.com")).toBe(
      "Sent from Harmattan Club <harmattanclub@campaigns.usemingla.com>",
    );
    expect(sentFromLine(null, "x@updates.usemingla.com")).toBe("Sent from x@updates.usemingla.com");
    expect(sentFromLine("Harmattan Club", null)).toBeNull();
    expect(sentFromLine("Harmattan Club", "  ")).toBeNull();
  });
});

describe("3 · health", () => {
  it("the warning says which thing tripped, never who", () => {
    expect(warningTitle("unsubscribe")).toBe("Your recent emails are getting more unsubscribes than usual.");
    expect(warningTitle("fatigue")).toBe("Your recent emails are getting more unsubscribes than usual.");
    expect(warningTitle("bounce")).toBe("Your recent emails are getting more bounces than usual.");
    expect(warningTitle("complaint")).toBe("Your recent emails are getting a few spam reports.");
    expect(WARNING_TIPS).toHaveLength(3);
  });
  it("the pause names the brand, reassures, and shows no address or phone", () => {
    expect(holdTitle("Harmattan Club")).toBe("Email campaigns are paused while Mingla reviews Harmattan Club.");
    expect(holdTitle(null)).toBe("Email campaigns are paused while Mingla reviews your account.");
    expect(HOLD_REASSURE).toBe("Ticket emails, texts and push still go out.");
    const words = [holdTitle("Harmattan Club"), HOLD_REASSURE, WARNING_BODY].join(" ");
    expect(words).not.toMatch(/@|\d{3}[ -]\d{3}|support@/);
  });
});

describe("4 · list cleaning: counts, never who", () => {
  it("the explainer and the group label", () => {
    expect(listHealthExplainer(12)).toBe(
      "12 addresses bounced, so Mingla stops emailing them automatically. You can still reach them by text or push.",
    );
    expect(listHealthExplainer(1)).toMatch(/^1 address bounced, so Mingla stops emailing it/);
    expect(listHealthGroupLabel(12, 31)).toBe("Email list: 12 can't receive email, 31 opted out");
  });
  it("a spam complaint reads as opted out; nothing says 'reported spam' on a person", () => {
    expect(OPTED_OUT_LABEL).toBe("Opted out");
    expect(EMAIL_BOUNCED_DETAIL).not.toMatch(/spam|complain/i);
    expect(listHealthExplainer(3)).not.toMatch(/spam|complain/i);
  });
});

describe("stop sending (design 2)", () => {
  it("the dialog: title, real counts, Keep sending / Stop sending", () => {
    expect([STOP_TITLE, STOP_KEEP, STOP_CONFIRM]).toEqual(["Stop sending?", "Keep sending", "Stop sending"]);
    expect(stopDialogBody(progress())).toBe("1,240 people already got it. The other 2,560 won't.");
    expect(stopDialogBody(progress({ sent: 1, total: 3 }))).toBe("1 person already got it. The other 2 won't.");
    expect(stopDialogBody(null)).toBe("The people who already got it keep it. Nobody else will get it.");
  });
  it("a stopped campaign: its own kind, row meta and report status", () => {
    const stopped = progress({ waitingPaced: 0, notSentStopped: 2560, stoppedAt: at("12:00"), eta: null });
    expect(sendProgressKind(stopped)).toBe("stopped");
    expect(stoppedMeta(stopped)).toBe("Stopped · 1,240 of 3,800 sent");
    expect(stoppedMeta(null, 900)).toBe("Stopped · 900 sent");
    expect(stoppedMeta(null, 0)).toBe("Stopped");
    expect(stoppedMetaA11y("Rooftop", stopped)).toBe("Stopped campaign Rooftop, 1,240 of 3,800 sent");
    expect(reportProgressStatus(stopped, NOW)).toEqual({ headline: "Stopped", detail: "1,240 of 3,800 sent." });
  });
});
