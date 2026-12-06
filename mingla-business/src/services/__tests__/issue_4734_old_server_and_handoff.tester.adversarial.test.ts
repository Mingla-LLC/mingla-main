/* eslint-disable import/first */
/**
 * #4734 tester adversarial: the Host app's support services against servers
 * that answer in ways the implementor suite does not try. A new app talking
 * to an OLD support-claim (no teammates action, and a hand-off body it reads
 * as a plain claim) must never report a hand-off; an old support-send (no
 * `replayed`) must still deliver; refusals must never show an email; and a
 * thrown network error must never escape a hand-off.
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

const ME = "4734ad00-0000-4000-a000-000000000001";
const ADA = "4734ad00-0000-4000-a000-000000000002";
const httpError = (status: number, body: unknown): FunctionsHttpError =>
  new FunctionsHttpError({ status, json: async () => body } as unknown as Response);

beforeEach(() => {
  invokeMock.mockReset();
  refreshMock.mockReset();
});

describe("new app, old support-claim", () => {
  test("the teammates list throws on the old server's 400, so the sheet shows its error", async () => {
    invokeMock.mockResolvedValue({ data: null, error: httpError(400, { error: "ticketId_required" }) });
    await expect(listSupportTeammates()).rejects.toThrow("support_teammates_400");
  });

  test("an old server that reads the hand-off body as a plain claim is never a hand-off", async () => {
    invokeMock.mockResolvedValue({
      data: { ok: true, ticket_id: "t1", assigned_staff_id: ME, status: "claimed", took_over_from_name: null },
      error: null,
    });
    await expect(handSupportTicket("t1", ADA)).resolves.toEqual({ ok: false, code: "error", cause: "hand_off_unconfirmed" });
  });

  test("handed_off naming someone other than the picked teammate is not trusted", async () => {
    invokeMock.mockResolvedValue({ data: { status: "handed_off", assigned_staff_id: ME, handed_to_name: "Ada" }, error: null });
    expect((await handSupportTicket("t1", ADA)).ok).toBe(false);
  });

  test("a malformed teammates answer throws instead of showing an empty rota", async () => {
    invokeMock.mockResolvedValue({ data: { ok: true, teammates: "nope" }, error: null });
    await expect(listSupportTeammates()).rejects.toThrow("support_teammates_failed");
  });
});

describe("refusals and failures", () => {
  test("a teammate or holder name that is an email is never shown", async () => {
    invokeMock.mockResolvedValueOnce({
      data: { ok: true, teammates: [{ user_id: ADA, name: "ada@mingla.test", available: true }, { name: "no id" }] },
      error: null,
    });
    expect(await listSupportTeammates()).toEqual([{ userId: ADA, name: "Someone else", available: true }]);
    invokeMock.mockResolvedValueOnce({ data: null, error: httpError(409, { error: "claimed_by_other", holder_name: "zara@mingla.test" }) });
    expect(await handSupportTicket("t1", ADA)).toEqual({ ok: false, code: "held", holderName: "Someone else" });
  });

  test("a closed chat on hand-off is an error, not 'someone has this'", async () => {
    invokeMock.mockResolvedValue({ data: null, error: httpError(409, { error: "ticket_closed" }) });
    expect(await handSupportTicket("t1", ADA)).toEqual({ ok: false, code: "error", cause: "ticket_closed" });
  });

  test("a thrown network error never escapes a hand-off", async () => {
    invokeMock.mockRejectedValue(new TypeError("Network request failed"));
    const res = await handSupportTicket("t1", ADA);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.code).toBe("error");
  });

  test("held_by_other with an email or blank holder reads Someone else", async () => {
    for (const holder of ["zara@mingla.test", "   "]) {
      invokeMock.mockResolvedValueOnce({ data: null, error: httpError(409, { error: "held_by_other", holder_name: holder }) });
      const err = await sendSupportMessage("t1", "hi", { actorMode: "staff", requestKey: "outbox:abc12345", holderCheck: true }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SupportSendError);
      expect((err as SupportSendError).code).toBe("held_by_other");
      expect((err as SupportSendError).holderName).toBe("Someone else");
      expect((err as SupportSendError).message).not.toContain("@");
    }
  });

  test("request_key_conflict is a failed send, never 'this request is closed'", async () => {
    invokeMock.mockResolvedValue({ data: null, error: httpError(409, { error: "request_key_conflict" }) });
    const err = await sendSupportMessage("t1", "hi", { actorMode: "staff", requestKey: "outbox:abc12345" }).catch((e: unknown) => e);
    expect((err as SupportSendError).code).toBe("failed");
  });
});

describe("new app, old support-send", () => {
  test("an answer without `replayed` still delivers the message id", async () => {
    invokeMock.mockResolvedValue({
      data: { ok: true, ticket_id: "t1", message_id: "m-old", is_internal: false, status: "open", previous_status: "open", reopened: false },
      error: null,
    });
    const res = await sendSupportMessage("t1", "hi", { actorMode: "staff", requestKey: "outbox:abc12345", holderCheck: true });
    expect(res.messageId).toBe("m-old");
  });

  test("a requester never sends holderCheck, even false-y variants", async () => {
    invokeMock.mockResolvedValue({ data: { ok: true, message_id: "m1" }, error: null });
    await sendSupportMessage("t1", "hi", { actorMode: "requester", holderCheck: true });
    await sendSupportMessage("t1", "hi", { actorMode: "staff", holderCheck: false });
    const bodies = invokeMock.mock.calls.map((c) => (c[1] as { body: Record<string, unknown> }).body);
    expect(bodies.every((b) => !("holderCheck" in b))).toBe(true);
  });
});
