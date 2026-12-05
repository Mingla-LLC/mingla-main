/**
 * #4736 regression (MINGLA-BUSINESS-4J): the typed-name brand delete never sent
 * its request on any production build, because `deleteBrandClosingPayments`
 * passed no token and the direct edge call refused to send without one.
 *
 * FAILS-ON-REVERT: drop the token from `deleteBrandClosingPayments` (or from
 * `softDeleteBrand` / `useSoftDeleteBrand`) and test 1 throws
 * BusinessAuthNotReadyError before the fetch mock is ever called.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const mockSupabaseFetch = jest.fn<(url: string, init: RequestInit) => Promise<Response>>();
const mockFallbackInvoke = jest.fn();
const mockGetSession = jest.fn<() => Promise<{ data: { session: { access_token?: string } | null } }>>();

jest.mock("../supabase", () => ({
  laneEdgeEndpoint: {
    functionsUrl: "https://project.supabase.co/functions/v1",
    anonKey: "anon-4736",
    headers: {},
  },
  supabaseFetch: (url: string, init: RequestInit) => mockSupabaseFetch(url, init),
  supabase: {
    functions: { invoke: (...args: unknown[]) => mockFallbackInvoke(...args) },
    auth: { getSession: () => mockGetSession() },
  },
}));

import {
  BRAND_DELETE_AUTH_NOT_READY_MESSAGE,
  BRAND_DELETE_SESSION_TIMEOUT_MS,
  deleteBrandClosingPayments,
} from "../brandSetupService";

const okResponse = (): Response =>
  new Response(JSON.stringify({ ok: true, stripe: "closed", paystack: "none" }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

const authHeader = (): unknown =>
  (mockSupabaseFetch.mock.calls[0]?.[1]?.headers as Record<string, string> | undefined)?.Authorization;

beforeEach(() => {
  mockSupabaseFetch.mockReset();
  mockFallbackInvoke.mockReset();
  mockGetSession.mockReset();
});

describe("#4736 typed-name brand delete sends with the session token", () => {
  test("1 — AuthContext's token goes on the request; the session lookup is not needed", async () => {
    mockSupabaseFetch.mockResolvedValue(okResponse());
    await expect(deleteBrandClosingPayments("brand-1", "Lantern Room", "session-tok")).resolves.toEqual({
      ok: true,
      stripe: "closed",
      paystack: "none",
    });
    expect(mockSupabaseFetch).toHaveBeenCalledTimes(1);
    expect(mockSupabaseFetch.mock.calls[0]?.[0]).toBe("https://project.supabase.co/functions/v1/brand-delete");
    expect(authHeader()).toBe("Bearer session-tok");
    expect(mockSupabaseFetch.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ brand_id: "brand-1", confirm_name: "Lantern Room" }),
    );
    expect(mockGetSession).not.toHaveBeenCalled();
  });

  test("2 — no session token in hand: the bounded session lookup supplies one and the request still goes", async () => {
    mockSupabaseFetch.mockResolvedValue(okResponse());
    mockGetSession.mockResolvedValue({ data: { session: { access_token: "client-tok" } } });
    await expect(deleteBrandClosingPayments("brand-1", "Lantern Room", null)).resolves.toMatchObject({ ok: true });
    expect(mockGetSession).toHaveBeenCalledTimes(1);
    expect(authHeader()).toBe("Bearer client-tok");
  });

  test("3 — neither source has a token: a clear, retryable error and nothing is sent", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null } });
    await expect(deleteBrandClosingPayments("brand-1", "Lantern Room", null)).rejects.toMatchObject({
      name: "BusinessAuthNotReadyError",
      message: BRAND_DELETE_AUTH_NOT_READY_MESSAGE,
    });
    expect(BRAND_DELETE_AUTH_NOT_READY_MESSAGE).toBe(
      "We couldn't confirm you're signed in. Nothing was deleted. Try again.",
    );
    expect(mockSupabaseFetch).not.toHaveBeenCalled();
    expect(mockFallbackInvoke).not.toHaveBeenCalled();
  });

  test("3b — the auth client never answers: the wait is bounded and nothing is sent", async () => {
    jest.useFakeTimers();
    try {
      mockGetSession.mockReturnValue(new Promise(() => undefined));
      const pending = deleteBrandClosingPayments("brand-1", "Lantern Room", null);
      const settled = expect(pending).rejects.toMatchObject({ message: BRAND_DELETE_AUTH_NOT_READY_MESSAGE });
      await jest.advanceTimersByTimeAsync(BRAND_DELETE_SESSION_TIMEOUT_MS);
      await settled;
      expect(mockSupabaseFetch).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  test("4 — a server refusal (money still owed) comes back as a blocker, not an error", async () => {
    mockSupabaseFetch.mockResolvedValue(new Response(
      JSON.stringify({ error: "delete_blocked", blockers: [{ code: "payment_account_balance" }] }),
      { status: 409, headers: { "Content-Type": "application/json" } },
    ));
    await expect(deleteBrandClosingPayments("brand-1", "Lantern Room", "session-tok")).resolves.toEqual({
      ok: false,
      error: "delete_blocked",
      blockers: [{ code: "payment_account_balance" }],
    });
  });
});
