/** #4764 — text-everyone kit (fake data only). */
jest.mock("react-native", () => ({ Platform: { OS: "ios" }, Linking: { openURL: jest.fn(async () => true) } }));
jest.mock("../../../../services/supabase", () => ({ supabase: { functions: { invoke: jest.fn() }, rpc: jest.fn() } }));

import { Linking } from "react-native";
import { splitInviteChannels } from "../inviteChannelSplit";
import { buildSmsComposerUrl, canOfferTextFromMyPhone, openTextFromMyPhone } from "../textFromMyPhone";
import { deriveConfirmSheetState } from "../inviteConfirmModel";
import { deriveProgressView, finishToastMessage } from "../inviteProgressModel";
import { sendSplitInvites, type SendDeps } from "../sendTextInvites";
import { InviteSendError, INVITE_TEXT_LIMIT_CODE } from "../../../../services/offeringInviteSendService";
import { stopAllInviteSendTrackers, trackInviteSend } from "../inviteSendTracker";
import { LEAVE_SCREEN } from "../textEveryoneCopy";

const people = (n: number, noPhoneEvery = 0) =>
  Array.from({ length: n }, (_, i) => ({
    brandPersonId: `p${i}`,
    hasPhone: !(noPhoneEvery > 0 && i % noPhoneEvery === 0),
    hasEmail: true,
    hasAccount: false,
  }));
const allowance = (remaining: number) => ({ cap: 250, used: 250 - remaining, remaining, resetsAt: null, limitSource: "default" });

describe("#4764 channel split", () => {
  it("60 left of 248 with phones: 60 SMS, 188 email + push", () => {
    const s = splitInviteChannels(people(248), 60);
    expect(s.sms.ids).toHaveLength(60);
    expect(s.sms.ids[0]).toBe("p0");
    expect(s.sms.channels).toEqual(["sms", "email", "push"]);
    expect(s.other.ids).toHaveLength(188);
    expect(s.other.channels).toEqual(["email", "push"]);
    expect(s.overLimitCount).toBe(188);
  });
  it("people with no phone never take an SMS slot", () => {
    const s = splitInviteChannels(people(10, 2), 3); // p0,p2,p4,p6,p8 have no phone
    expect(s.sms.ids).toEqual(["p1", "p3", "p5"]);
    expect(s.noPhoneCount).toBe(5);
    expect(s.other.ids).toEqual(["p0", "p2", "p4", "p6", "p7", "p8", "p9"]);
    expect(s.overLimitCount).toBe(2);
  });
  it("everyone fits under the allowance", () => {
    const s = splitInviteChannels(people(5), 60);
    expect(s.textCount).toBe(5);
    expect(s.otherCount).toBe(0);
    expect(s.overLimitCount).toBe(0);
  });
  it("turning off Email and Push for the rest leaves them unsent", () => {
    const s = splitInviteChannels(people(5), 2, { emailRest: false, pushRest: false });
    expect(s.other.ids).toEqual([]);
    expect(s.other.channels).toEqual([]);
  });
});

describe("#4764 text from my phone", () => {
  it("builds the iOS and Android sms: URL", () => {
    expect(buildSmsComposerUrl("ios", "+1 (555) 000-0001", "Hi & bye")).toBe("sms:+15550000001&body=Hi%20%26%20bye");
    expect(buildSmsComposerUrl("android", "+2348000000001", "Hi there")).toBe("sms:+2348000000001?body=Hi%20there");
  });
  it("opens Messages via Linking", async () => {
    await openTextFromMyPhone("+15550000001", "Hello");
    expect(Linking.openURL).toHaveBeenCalledWith("sms:+15550000001&body=Hello");
  });
  it("offered for limit / SMS off / DND, never for opt-outs alone", () => {
    expect(canOfferTextFromMyPhone({ overLimitCount: 3 })).toBe(true);
    expect(canOfferTextFromMyPhone({ overLimitCount: 0, skipReasonCounts: { sms_country_disabled: 2 } })).toBe(true);
    expect(canOfferTextFromMyPhone({ overLimitCount: 0, skipReasonCounts: { dnd: 1 } })).toBe(true);
    expect(canOfferTextFromMyPhone({ overLimitCount: 0, skipReasonCounts: { opted_out: 4, suppressed: 2 } })).toBe(false);
  });
});

describe("#4764 confirm sheet states", () => {
  it("normal", () => {
    const s = deriveConfirmSheetState({ people: people(40), allowance: allowance(100), isDraft: false, eventName: "Fake Night" });
    expect(s.kind).toBe("normal");
    expect(s.primaryLabel).toBe("Send");
    expect(s.count).toBe("40 people");
    expect(s.allowance).toBe("Texts left this month 100 → 60");
    expect(s.overLimit).toBeNull();
    expect(s.publishNote).toBeNull();
  });
  it("over limit", () => {
    const s = deriveConfirmSheetState({ people: people(248), allowance: allowance(60), isDraft: false, eventName: "Fake Night" });
    expect(s.kind).toBe("overLimit");
    expect(s.overLimit).toEqual({
      line: "Mingla can text 60 now. Send the other 188 by Email, Push or Text from my phone.",
      textNow: "Text 60 now",
      emailRest: "Email the other 188",
      pushRest: "Push the other 188",
    });
    expect(s.allowance).toBe("Texts left this month 60 → 0");
  });
  it("draft: Send on publish", () => {
    const s = deriveConfirmSheetState({ people: people(4), allowance: allowance(100), isDraft: true, eventName: "Fake Night" });
    expect(s.kind).toBe("draft");
    expect(s.primaryLabel).toBe("Send on publish");
    expect(s.publishNote).toBe("Texts go out the moment Fake Night is published.");
  });
});

describe("#4764 progress", () => {
  const prog = (state: "sending" | "done", sent: number, failed = 0, skipped = 0) => ({
    state,
    groupStatus: null,
    selectedCount: 248,
    channels: { sms: { total: 60, queued: 0, sent: 0, failed: 0, skipped: 0 }, email: { total: 248, queued: 248 - sent, sent, failed, skipped } },
  });
  it("Sent {done} of {total}", () => {
    const v = deriveProgressView(prog("sending", 120));
    expect(v?.line).toBe("Sent 120 of 248");
    expect(v?.finished).toBe(false);
    expect(LEAVE_SCREEN).toBe("You can leave this screen. Sending keeps going.");
  });
  it("part-failed and finish toast", () => {
    const v = deriveProgressView(prog("done", 240, 3, 5));
    expect(v?.failedLine).toBe("3 couldn't send");
    expect(finishToastMessage(v!)).toBe("240 sent · 8 skipped");
    expect(finishToastMessage(deriveProgressView(prog("done", 248))!)).toBe("248 invites sent.");
  });
  it("not_found shows nothing", () => {
    expect(deriveProgressView({ state: "not_found", groupStatus: null, selectedCount: 0, channels: {} })).toBeNull();
  });
  it("the tracker keeps polling without a screen and toasts once on done", async () => {
    jest.useFakeTimers();
    const results = [prog("sending", 10), prog("done", 248)];
    const fetch = jest.fn(async () => results.shift() ?? prog("done", 248));
    const toast = jest.fn();
    trackInviteSend("ev-1", "req-1", { fetch, toast, intervalMs: 3000 });
    trackInviteSend("ev-1", "req-1", { fetch, toast, intervalMs: 3000 }); // idempotent
    await jest.advanceTimersByTimeAsync(3000);
    expect(toast).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(3000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(toast).toHaveBeenCalledWith("248 invites sent.", "ev-1");
    stopAllInviteSendTrackers();
    jest.useRealTimers();
  });
});

describe("#4764 send in two groups", () => {
  const deps = (executeImpl?: SendDeps["execute"]) => {
    let n = 0;
    const previews: Array<{ ids: number; channels: string[] }> = [];
    const d: SendDeps = {
      preview: jest.fn(async (input) => {
        previews.push({ ids: input.brandPersonIds.length, channels: input.channels });
        return { ok: true, previewId: `pv${previews.length}`, skipReasonCounts: { sms_country_disabled: 1 } } as never;
      }),
      execute: executeImpl ?? jest.fn(async () => ({ ok: true })),
      newRequestId: () => `req-${++n}`,
    };
    return { d, previews };
  };
  it("SMS group then email/push group; progress follows the SMS group", async () => {
    const { d, previews } = deps();
    const r = await sendSplitInvites("ev-1", splitInviteChannels(people(248), 60), d);
    expect(previews).toEqual([
      { ids: 60, channels: ["sms", "email", "push"] },
      { ids: 188, channels: ["email", "push"] },
    ]);
    expect(r.clientRequestId).toBe("req-1");
    expect(r.smsRequestIds).toEqual(["req-1"]);
    expect(r.otherRequestIds).toEqual(["req-2"]);
    expect(r.skipReasonCounts).toEqual({ sms_country_disabled: 2 });
  });
  it("over 500 in a group is chunked at the server cap", async () => {
    const { d, previews } = deps();
    await sendSplitInvites("ev-1", splitInviteChannels(people(700), 0), d);
    expect(previews.map((p) => p.ids)).toEqual([500, 200]);
  });
  it("invite_text_monthly_limit_exceeded is surfaced, never swallowed", async () => {
    const { d } = deps(jest.fn(async () => {
      throw new InviteSendError(INVITE_TEXT_LIMIT_CODE, { cap: 250, used: 250 });
    }));
    const err = await sendSplitInvites("ev-1", splitInviteChannels(people(10), 10), d).catch((e) => e);
    expect(err).toBeInstanceOf(InviteSendError);
    expect(err.code).toBe(INVITE_TEXT_LIMIT_CODE);
    expect(err.cap).toBe(250);
  });
});
