/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 B1–B3 — a share that can never succeed says so, and a slow one stops waiting.
 *
 *   400 → `invalid` (final, no Retry) · 429 → `rate_limited` (final) ·
 *   a create that never answers → `timeout` at 8 s (retryable) ·
 *   a fetch that never reached the server → `network` (retryable) ·
 *   a late success after the timeout fills the cache, so Retry makes no request.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS-ON-REVERT: restore the old `reasonForStatus` (400/429 → 'unknown') or
 * delete the 8 s `Promise.race` in prepareFromNetwork and this suite fails.
 */
jest.mock("@mingla/sharing", () => jest.requireActual("../../../../packages/sharing/index.js"), { virtual: true });
jest.mock("react-native", () => ({ Platform: { OS: "ios" }, Share: { share: jest.fn() } }), { virtual: true });
const mockInvoke = jest.fn();
jest.mock("../supabase", () => ({ supabase: { functions: { invoke: (...args: unknown[]) => mockInvoke(...args) } } }));
jest.mock("../contentShareController", () => ({ openUnifiedContentShare: jest.fn() }));
jest.mock("../mixpanelService", () => ({ mixpanelService: { track: jest.fn() } }));
jest.mock("../appsFlyerService", () => ({ logAppsFlyerEvent: jest.fn() }));
jest.mock("../referralEarningsService", () => ({ fetchBuyerReferralLink: jest.fn(async () => null) }));

const adapter = require("../contentShareAdapter");

const CREATED = {
  shortCode: "Aa0Bb1Cc2Dd3Ee4F", version: 1, message: "Come along https://usemingla.com/s/Aa0Bb1Cc2Dd3Ee4F",
  facts: { schemaVersion: 1, kind: "place", title: "Lantern Room" }, media: null, destination: { kind: "place", placeId: "g1" },
};
const statusError = (status: number) => ({ data: null, error: { name: "FunctionsHttpError", context: { status } } });
const reasonOf = async (promise: Promise<unknown>) => {
  try { await promise; return "resolved"; } catch (error) { return (error as { reason?: string }).reason; }
};
let identityCounter = 0;
const freshIdentity = () => ({ placePoolId: `pool-${++identityCounter}` });

describe("#4832 share failure reasons", () => {
  beforeEach(() => {
    adapter.resetContentSharePrepareCacheForTests();
    mockInvoke.mockReset();
  });
  afterEach(() => jest.useRealTimers());

  it("maps a 400 to `invalid` and remembers it, so the card fails at once without another create", async () => {
    mockInvoke.mockResolvedValue(statusError(400));
    const identity = freshIdentity();
    expect(await reasonOf(adapter.prepareContentShare("place", identity))).toBe("invalid");
    expect(await reasonOf(adapter.prepareContentShare("place", identity))).toBe("invalid");
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });

  it("maps 429 to `rate_limited`, 410 to `not_public`, 503 to `unavailable`, 500 to `unknown`", async () => {
    for (const [status, reason] of [[429, "rate_limited"], [410, "not_public"], [404, "not_public"], [401, "unauthorized"], [503, "unavailable"], [500, "unknown"]] as const) {
      mockInvoke.mockResolvedValueOnce(statusError(status));
      expect(await reasonOf(adapter.prepareContentShare("place", freshIdentity()))).toBe(reason);
    }
  });

  it("names a request that never reached the server `network`", async () => {
    mockInvoke.mockResolvedValueOnce({ data: null, error: { name: "FunctionsFetchError", message: "Failed to send a request" } });
    expect(await reasonOf(adapter.prepareContentShare("place", freshIdentity()))).toBe("network");
    mockInvoke.mockRejectedValueOnce(Object.assign(new TypeError("Network request failed")));
    expect(await reasonOf(adapter.prepareContentShare("place", freshIdentity()))).toBe("network");
  });

  it("stops waiting at 8 s with `timeout`; the late success fills the cache so Retry is instant", async () => {
    jest.useFakeTimers();
    let answer: (value: unknown) => void = () => undefined;
    mockInvoke.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const identity = freshIdentity();
    const first = reasonOf(adapter.prepareContentShare("place", identity));
    await jest.advanceTimersByTimeAsync(adapter.CONTENT_SHARE_PREPARE_TIMEOUT_MS);
    expect(await first).toBe("timeout");
    expect(adapter.CONTENT_SHARE_PREPARE_TIMEOUT_MS).toBe(8000);

    answer({ data: CREATED, error: null });
    await jest.advanceTimersByTimeAsync(0);
    const retried = await adapter.prepareContentShare("place", identity);
    expect(retried.shortCode).toBe(CREATED.shortCode);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });

  it("does not cache retryable failures: a second attempt makes a real request", async () => {
    mockInvoke.mockResolvedValueOnce(statusError(503)).mockResolvedValueOnce({ data: CREATED, error: null });
    const identity = freshIdentity();
    expect(await reasonOf(adapter.prepareContentShare("place", identity))).toBe("unavailable");
    expect((await adapter.prepareContentShare("place", identity)).shortCode).toBe(CREATED.shortCode);
    expect(mockInvoke).toHaveBeenCalledTimes(2);
  });
});
