/* eslint-disable import/first */
/**
 * #4734: the support services' new fields. sendSupportMessage sends the
 * request key on every try and the holder check on staff sends only, and
 * reads held_by_other (nothing posted) with the holder's name.
 * listSupportTeammates and handSupportTicket speak support-claim's new bodies;
 * a hand-off counts only when the server names the target as the new holder.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const invokeMock = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const refreshMock = jest.fn<(...args: unknown[]) => Promise<unknown>>();

jest.mock("../supabase", () => ({
  supabase: {
    rpc: jest.fn(),
    functions: { invoke: (...args: unknown[]) => invokeMock(...args) },
    auth: { refreshSession: (...args: unknown[]) => refreshMock(...args) },
    from: jest.fn(),
  },
}));

import { FunctionsHttpError } from "@supabase/supabase-js";

import { SupportSendError, sendSupportMessage } from "../supportService";
import { handSupportTicket, listSupportTeammates } from "../supportStaffService";

const httpError = (status: number, body: unknown): FunctionsHttpError =>
  new FunctionsHttpError({ status, json: async () => body } as unknown as Response);
const bodyOf = (call: number): Record<string, unknown> =>
  (invokeMock.mock.calls[call][1] as { body: Record<string, unknown> }).body;

beforeEach(() => {
  invokeMock.mockReset();
  refreshMock.mockReset();
});

describe("sendSupportMessage: request key and holder check", () => {
  test("a staff send carries the key and the holder check", async () => {
    invokeMock.mockResolvedValue({ data: { ok: true, message_id: "m1", replayed: false }, error: null });
    const res = await sendSupportMessage("t1", "hi", { actorMode: "staff", requestKey: "outbox:abc12345", holderCheck: true });
    expect(res.messageId).toBe("m1");
    expect(bodyOf(0)).toEqual({ ticketId: "t1", content: "hi", actorMode: "staff", requestKey: "outbox:abc12345", holderCheck: true });
  });

  test("a host send carries the key but never the holder check", async () => {
    invokeMock.mockResolvedValue({ data: { ok: true, message_id: "m1" }, error: null });
    await sendSupportMessage("t1", "hi", { actorMode: "requester", requestKey: "outbox:abc12345", holderCheck: true });
    expect(bodyOf(0)).toEqual({ ticketId: "t1", content: "hi", actorMode: "requester", requestKey: "outbox:abc12345" });
  });

  test("without the new options the body is today's", async () => {
    invokeMock.mockResolvedValue({ data: { ok: true, message_id: "m1" }, error: null });
    await sendSupportMessage("t1", "hi", { actorMode: "staff" });
    expect(bodyOf(0)).toEqual({ ticketId: "t1", content: "hi", actorMode: "staff" });
  });

  test("a replayed key gives back the first message's id", async () => {
    invokeMock.mockResolvedValue({ data: { ok: true, message_id: "m-first", replayed: true }, error: null });
    expect((await sendSupportMessage("t1", "hi", { requestKey: "outbox:abc12345" })).messageId).toBe("m-first");
  });

  test("held_by_other is its own refusal with the holder's name, never read as closed", async () => {
    invokeMock.mockResolvedValue({ data: null, error: httpError(409, { error: "held_by_other", holder_name: "Ada Obi" }) });
    const err = await sendSupportMessage("t1", "hi", { actorMode: "staff", requestKey: "outbox:abc12345", holderCheck: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SupportSendError);
    expect((err as SupportSendError).code).toBe("held_by_other");
    expect((err as SupportSendError).holderName).toBe("Ada Obi");
  });

  test("a holder name that looks like an email is never shown", async () => {
    invokeMock.mockResolvedValue({ data: null, error: httpError(409, { error: "held_by_other", holder_name: "ada@usemingla.com" }) });
    const err = (await sendSupportMessage("t1", "hi", { actorMode: "staff", holderCheck: true }).catch((e: unknown) => e)) as SupportSendError;
    expect(err.holderName).toBe("Someone else");
  });

  test("P4: request_key_conflict reads as the failed bubble's 'Not sent.', never the raw code", async () => {
    invokeMock.mockResolvedValue({ data: null, error: httpError(409, { error: "request_key_conflict" }) });
    const err = (await sendSupportMessage("t1", "hi", { requestKey: "outbox:abc12345" }).catch((e: unknown) => e)) as SupportSendError;
    expect(err).toBeInstanceOf(SupportSendError);
    expect(err.code).toBe("failed");
    expect(err.message).toBe("Not sent.");
    expect(err.message).not.toContain("request_key_conflict");
  });
});

describe("listSupportTeammates", () => {
  test("reads the rota; names are never emails", async () => {
    invokeMock.mockResolvedValue({
      data: { ok: true, teammates: [{ user_id: "u1", name: "Ada Obi", available: true }, { user_id: "u2", name: "z@x.com", available: false }, { name: "no id" }] },
      error: null,
    });
    expect(await listSupportTeammates()).toEqual([
      { userId: "u1", name: "Ada Obi", available: true },
      { userId: "u2", name: "Someone else", available: false },
    ]);
    expect(bodyOf(0)).toEqual({ action: "teammates" });
  });

  test("an older server (400) or a 403 throws, so the sheet shows its error", async () => {
    invokeMock.mockResolvedValue({ data: null, error: httpError(400, { error: "ticketId_required" }) });
    await expect(listSupportTeammates()).rejects.toThrow("support_teammates_400");
    invokeMock.mockResolvedValue({ data: null, error: httpError(403, { error: "Forbidden" }) });
    await expect(listSupportTeammates()).rejects.toThrow("support_teammates_403");
  });
});

describe("handSupportTicket", () => {
  test("handed_off with the target as holder is a hand-off", async () => {
    invokeMock.mockResolvedValue({ data: { ok: true, status: "handed_off", assigned_staff_id: "u1", handed_to_name: "Ada Obi" }, error: null });
    expect(await handSupportTicket("t1", "u1")).toEqual({ ok: true, name: "Ada Obi" });
    expect(bodyOf(0)).toEqual({ ticketId: "t1", handTo: "u1" });
  });

  test("already_theirs counts too", async () => {
    invokeMock.mockResolvedValue({ data: { ok: true, status: "already_theirs", assigned_staff_id: "u1", handed_to_name: "Ada Obi" }, error: null });
    expect((await handSupportTicket("t1", "u1")).ok).toBe(true);
  });

  test("an answer that does not name the target as holder is not a hand-off", async () => {
    invokeMock.mockResolvedValue({ data: { ok: true, status: "claimed", assigned_staff_id: "me" }, error: null });
    expect(await handSupportTicket("t1", "u1")).toEqual({ ok: false, code: "error", cause: "hand_off_unconfirmed" });
    invokeMock.mockResolvedValue({ data: { ok: true, status: "handed_off", assigned_staff_id: "u9" }, error: null });
    expect((await handSupportTicket("t1", "u1")).ok).toBe(false);
  });

  test("409 claimed_by_other names who has it", async () => {
    invokeMock.mockResolvedValue({ data: null, error: httpError(409, { error: "claimed_by_other", holder_name: "Zara Bello" }) });
    expect(await handSupportTicket("t1", "u1")).toEqual({ ok: false, code: "held", holderName: "Zara Bello" });
  });

  test("other refusals carry the server's code for the wording owner", async () => {
    invokeMock.mockResolvedValue({ data: null, error: httpError(400, { error: "teammate_unavailable" }) });
    expect(await handSupportTicket("t1", "u1")).toEqual({ ok: false, code: "error", cause: "teammate_unavailable" });
    invokeMock.mockRejectedValue(new Error("offline"));
    expect((await handSupportTicket("t1", "u1")).ok).toBe(false);
  });
});
