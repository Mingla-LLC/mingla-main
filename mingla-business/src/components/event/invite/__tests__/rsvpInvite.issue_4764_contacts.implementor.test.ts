/**
 * #4764 contacts (app phase, W) — the invite link's states and refusals, the
 * submit carrying inviteToken, and the RSVP Guest list only unlock.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const invoke = jest.fn<(name: string, opts: { body: Record<string, unknown> }) => Promise<unknown>>();
jest.mock("../../../../services/supabase", () => ({
  supabase: { functions: { invoke: (n: string, o: { body: Record<string, unknown> }) => invoke(n, o) } },
}));
jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));
jest.mock("../../../../services/appsFlyerService", () => ({ logAppsFlyerEvent: () => undefined }));
jest.mock("@mingla/offering-rendering/rsvpGuestParse", () => ({ parseSubmittedGuests: () => [] }), { virtual: true });
const detailFromPayload = jest.fn<(p: unknown) => Promise<unknown>>();
jest.mock("../../../../services/publicEventsService", () => ({
  publicEventDetailFromRsvpPayload: (p: unknown) => detailFromPayload(p),
}));

import {
  parseInviteOpen,
  brandPagePath,
} from "../rsvpInviteModel";
import { inviteSubmitOutcome, readInviteTokenParam } from "../rsvpInviteRoute";
import { openRsvpInvite } from "../../../../services/rsvpInviteService";
import { submitPublicRsvp } from "../../../../services/rsvpEvents";
import {
  canSelectPrivateVisibility,
  RSVP_PRIVATE_HELPER,
  TICKETED_PRIVATE_LOCKED_HELPER,
} from "../../../../services/privateEventAccessService";

const TOKEN = "a".repeat(43);
const httpError = (status: number, body: unknown) => ({
  message: "Edge Function returned a non-2xx status code",
  context: { status, clone: () => ({ json: async () => body, text: async () => JSON.stringify(body) }) },
});

beforeEach(() => { invoke.mockReset(); detailFromPayload.mockReset(); });

describe("readInviteTokenParam", () => {
  test("accepts a base64url token, refuses junk and repeats", () => {
    expect(readInviteTokenParam(TOKEN)).toBe(TOKEN);
    expect(readInviteTokenParam([TOKEN])).toBe(TOKEN);
    expect(readInviteTokenParam([TOKEN, TOKEN])).toBeNull();
    expect(readInviteTokenParam("short")).toBeNull();
    expect(readInviteTokenParam("a b".repeat(20))).toBeNull();
    expect(readInviteTokenParam(undefined)).toBeNull();
  });
});

describe("parseInviteOpen", () => {
  test("ok with each proof", () => {
    for (const proof of ["phone", "email", "account"] as const) {
      expect(parseInviteOpen(200, { state: "ok", inviteId: "i1", eventId: "e1", proof, rsvp: { id: "e1" } }))
        .toEqual({ kind: "ok", inviteId: "i1", eventId: "e1", proof, rsvp: { id: "e1" } });
    }
  });
  test("ok missing parts is invalid, never admitting", () => {
    expect(parseInviteOpen(200, { state: "ok", inviteId: "i1", eventId: "e1", proof: "sms", rsvp: {} }).kind).toBe("invalid");
    expect(parseInviteOpen(200, { state: "ok", inviteId: "i1", eventId: "e1", proof: "phone" }).kind).toBe("invalid");
  });
  test("ordinary, invalid, 503/500, network", () => {
    expect(parseInviteOpen(200, { state: "ordinary", brandSlug: "lantern-room", eventSlug: "x", eventType: "rsvp" }))
      .toEqual({ kind: "ordinary", brandSlug: "lantern-room", eventSlug: "x" });
    expect(parseInviteOpen(404, { state: "invalid" })).toEqual({ kind: "invalid" });
    expect(parseInviteOpen(503, { error: "invite_unavailable" })).toEqual({ kind: "unavailable", connection: false });
    expect(parseInviteOpen(500, { error: "invite_open_failed" })).toEqual({ kind: "unavailable", connection: false });
    expect(parseInviteOpen(0, null)).toEqual({ kind: "unavailable", connection: true });
    expect(parseInviteOpen(200, { state: "weird" }).kind).toBe("invalid");
  });
});

describe("inviteSubmitOutcome", () => {
  test("maps the three refusals and inactive", () => {
    expect(inviteSubmitOutcome("rsvp_invite_sign_in_required")).toBe("hand_off");
    expect(inviteSubmitOutcome("rsvp_invite_not_yours")).toBe("wrong_number");
    expect(inviteSubmitOutcome("rsvp_invite_required")).toBe("not_invited");
    expect(inviteSubmitOutcome("rsvp_not_open")).toBe("inactive");
    expect(inviteSubmitOutcome("rsvp_write_failed")).toBe("none");
  });
  test("brand page path only for a plain slug", () => {
    expect(brandPagePath("lantern-room")).toBe("/b/lantern-room");
    expect(brandPagePath("../x")).toBeNull();
    expect(brandPagePath(null)).toBeNull();
  });
});

describe("openRsvpInvite", () => {
  test("sends op invite_open with the token only", async () => {
    invoke.mockResolvedValue({ data: { state: "ordinary", brandSlug: "b", eventSlug: "e" }, error: null });
    const state = await openRsvpInvite(TOKEN);
    expect(invoke).toHaveBeenCalledWith("public-submit-rsvp", { body: { op: "invite_open", inviteToken: TOKEN } });
    expect(state.kind).toBe("ordinary");
  });
  test("ok -> the existing public page detail; no detail -> invalid", async () => {
    const detail = { event: { id: "e1" }, brand: { displayName: "Lantern Room" } };
    invoke.mockResolvedValue({ data: { state: "ok", inviteId: "i1", eventId: "e1", proof: "phone", rsvp: { id: "e1" } }, error: null });
    detailFromPayload.mockResolvedValueOnce(detail);
    expect(await openRsvpInvite(TOKEN)).toEqual({ kind: "ok", inviteId: "i1", eventId: "e1", detail });
    expect(detailFromPayload).toHaveBeenCalledWith({ id: "e1" });
    detailFromPayload.mockResolvedValueOnce(null);
    expect((await openRsvpInvite(TOKEN)).kind).toBe("invalid");
  });
  test("404 -> invalid, 503 -> unavailable, throw -> connection", async () => {
    invoke.mockResolvedValueOnce({ data: null, error: httpError(404, { state: "invalid" }) });
    expect((await openRsvpInvite(TOKEN)).kind).toBe("invalid");
    invoke.mockResolvedValueOnce({ data: null, error: httpError(503, { error: "invite_unavailable" }) });
    expect(await openRsvpInvite(TOKEN)).toEqual({ kind: "unavailable", connection: false });
    invoke.mockRejectedValueOnce(new Error("offline"));
    expect(await openRsvpInvite(TOKEN)).toEqual({ kind: "unavailable", connection: true });
  });
});

describe("submit carries inviteToken", () => {
  test("submitPublicRsvp sends inviteToken when given", async () => {
    invoke.mockResolvedValue({ data: { status: "going", rsvpId: "r1" }, error: null });
    await submitPublicRsvp({ eventId: "e1", rsvpStatus: "going", inviteToken: TOKEN });
    expect(invoke.mock.calls[0][1].body).toMatchObject({ eventId: "e1", inviteToken: TOKEN });
  });
  test("ordinary submit without a token sends no inviteToken key value", async () => {
    invoke.mockResolvedValue({ data: { status: "going", rsvpId: "r1" }, error: null });
    await submitPublicRsvp({ eventId: "e1", rsvpStatus: "going" });
    expect(invoke.mock.calls[0][1].body.inviteToken).toBeUndefined();
    expect(JSON.parse(JSON.stringify(invoke.mock.calls[0][1].body))).not.toHaveProperty("inviteToken");
  });
  test("each refusal code reaches the caller as the thrown message", async () => {
    for (const code of ["rsvp_invite_required", "rsvp_invite_sign_in_required", "rsvp_invite_not_yours"]) {
      invoke.mockResolvedValueOnce({ data: null, error: httpError(code.includes("sign_in") ? 401 : 403, { error: code }) });
      await expect(submitPublicRsvp({ eventId: "e1", inviteToken: TOKEN, rsvpStatus: "going" }))
        .rejects.toThrow(code);
    }
  });
});

describe("C3 visibility unlock", () => {
  test("RSVP Private selectable, ticketed locked", () => {
    expect(canSelectPrivateVisibility("rsvp")).toBe(true);
    expect(canSelectPrivateVisibility("event")).toBe(false);
    expect(canSelectPrivateVisibility()).toBe(false);
    expect(RSVP_PRIVATE_HELPER).toBe("Only guests you invite can open it.");
    expect(TICKETED_PRIVATE_LOCKED_HELPER).toBe("Coming later for ticketed events. RSVP events can use it now.");
  });
});
