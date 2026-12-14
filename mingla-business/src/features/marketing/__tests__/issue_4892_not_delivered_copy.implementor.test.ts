/**
 * #4892 — the "Didn't get it" words: the approved line for every reason a
 * host can cause, one "our side" line for the rest, never a code on screen.
 *
 * Run: npx jest src/features/marketing/__tests__/issue_4892_not_delivered_copy.implementor.test.ts --maxWorkers=2
 *
 * MINGLA-INVARIANT: I-4892-EVERY-SEND-REASON-HAS-WORDS | issue #4892 | Every failure reason marketing-send, the SMS adapter or the push send can write is either in NOT_DELIVERED_REASON_COPY or in NOT_DELIVERED_SYSTEM_CODES; a new code with neither fails this drift test.
 *
 * FAILS ON REVERT: drop a line from the copy map, change approved wording,
 * or add a failure_reason to the send code without classifying it here.
 */
import { readFileSync } from "fs";
import path from "path";

import {
  NOT_DELIVERED_BOUNCE_LINE,
  NOT_DELIVERED_OUR_SIDE_LINE,
  NOT_DELIVERED_REASON_COPY,
  NOT_DELIVERED_SYSTEM_CODES,
  notDeliveredReasonLine,
  notDeliveredTitle,
} from "../notDeliveredReasonCopy";
import { partialSendLine } from "../../../services/marketing/campaignSendCopy";

const EDGE = path.join(__dirname, "../../../../../supabase/functions");
const read = (rel: string): string => readFileSync(path.join(EDGE, rel), "utf8");

/** Every snake_case reason code the send path can write on a message row. */
function codesWrittenBySend(): Set<string> {
  const codes = new Set<string>();
  const add = (source: string, re: RegExp) => {
    for (const match of source.matchAll(re)) {
      for (const literal of match[0].matchAll(/"([a-z]+(?:_[a-z]+)+)"/g)) codes.add(literal[1]);
    }
  };
  const send = read("marketing-send/index.ts");
  // failure_reason: "x" and failure_reason: something ?? "x".
  add(send, /failure_reason:\s*[^,\n]*"[a-z_]+"/g);
  // The disposition's fail reasons and the price/switch skip.
  add(send, /reason:\s*"[a-z_]+"/g);
  add(send, /\?\s*"sms_[a-z_]+"/g);
  add(send, /export const SMS_INVALID_RECIPIENT = "[a-z_]+"/g);
  add(read("_shared/smsPriceBook.ts"), /export const SMS_UNPRICED_COUNTRY = "[a-z_]+"/g);
  // What the SMS adapter reports (written as failure_reason by the send).
  add(read("_shared/adapters/smsAdapter.ts"), /error:\s*"[a-z_]+"/g);
  // The push send's per-recipient reasons.
  add(read("marketing-send/pushCampaign.ts"), /reason\s*=\s*[^;\n]*/g);
  return codes;
}

describe("#4892 the approved reason wording (design page, 14 Dec 2026)", () => {
  it.each([
    ["unknown_timezone", "We couldn't work out this guest's local time, so we held the text to respect quiet hours."],
    ["quiet_hours_unreachable", "Their local quiet hours didn't open in time."],
    ["sms_unpriced_country", "We can't text numbers in their country yet."],
    ["invalid_recipient", "Their phone number doesn't look right."],
    ["country_unresolved", "Their phone number doesn't look right."],
    ["recipient_opted_out", "They've turned off texts from you."],
    ["no_device", "They don't have the Mingla app, so push couldn't reach them."],
    ["resend_bounce:MailboxFull", "Their inbox is full. Email didn't land."],
    ["provider_failed", "Something went wrong on our side. We didn't charge you for it."],
    ["interrupted_send_unconfirmed", "Something went wrong on our side. We didn't charge you for it."],
  ])("%s reads the approved line", (code, line) => {
    expect(notDeliveredReasonLine(code)).toBe(line);
  });

  it("any other bounce reads as bounced; an unknown or missing code reads as our side", () => {
    expect(notDeliveredReasonLine("resend_bounce:General")).toBe(NOT_DELIVERED_BOUNCE_LINE);
    expect(notDeliveredReasonLine("resend_422:invalid_from")).toBe(NOT_DELIVERED_OUR_SIDE_LINE);
    expect(notDeliveredReasonLine(null)).toBe(NOT_DELIVERED_OUR_SIDE_LINE);
    expect(notDeliveredReasonLine("brand_new_code")).toBe(NOT_DELIVERED_OUR_SIDE_LINE);
  });

  it("never puts a code on screen", () => {
    for (const code of [...Object.keys(NOT_DELIVERED_REASON_COPY), ...NOT_DELIVERED_SYSTEM_CODES]) {
      const line = notDeliveredReasonLine(code);
      expect(line).not.toMatch(/[a-z]+_[a-z]+/);
      if (/[_:]/.test(code)) expect(line).not.toContain(code);
    }
  });

  it("titles the section with the count", () => {
    expect(notDeliveredTitle(2)).toBe("Didn't get it · 2");
  });
});

describe("#4892 drift: every reason the send writes has words", () => {
  const written = codesWrittenBySend();

  it("finds the send's reasons (the extraction itself works)", () => {
    for (const code of [
      "invalid_recipient", "sms_unpriced_country", "quiet_hours_unreachable",
      "interrupted_send_unconfirmed", "country_unresolved", "no_device", "can_send_denied", "provider_failed",
    ]) {
      expect(written).toContain(code);
    }
  });

  it("each one is either a host reason with its own line or a known system code", () => {
    // Whole-campaign outcomes (results and marketing_campaigns.failure_reason),
    // never a recipient's reason: their words are campaignFailureCopy's.
    const campaignLevel = ["campaign_failed", "form_closed"];
    const classified = new Set([
      ...Object.keys(NOT_DELIVERED_REASON_COPY), ...NOT_DELIVERED_SYSTEM_CODES, ...campaignLevel,
    ]);
    const unclassified = [...written].filter((code) => !classified.has(code)).sort();
    expect(unclassified).toEqual([]);
  });

  it("a code is never in both lists", () => {
    const both = NOT_DELIVERED_SYSTEM_CODES.filter((code) => code in NOT_DELIVERED_REASON_COPY);
    expect(both).toEqual([]);
  });

  it("the send no longer writes unknown_timezone (its line is for older rows only)", () => {
    expect(written).not.toContain("unknown_timezone");
  });
});

describe("#4892 the partial-send line", () => {
  it("never blames the provider and points to the report", () => {
    expect(partialSendLine(5, 2)).toBe("Sent to 5 people. 2 people didn't get it. See who in Campaigns.");
    expect(partialSendLine(1, 1)).toBe("Sent to 1 person. 1 person didn't get it. See who in Campaigns.");
    expect(partialSendLine(5, 2)).not.toMatch(/provider/i);
  });
});
