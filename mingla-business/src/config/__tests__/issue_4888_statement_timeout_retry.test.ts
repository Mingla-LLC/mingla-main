/**
 * #4888 A3 — retry unit: a statement timeout (Postgres 57014, HTTP 504, or a
 * 500 whose body carries 57014) is NOT retried; every other 5xx keeps today's
 * policy (3 attempts). The brands-list predicate (retryOnAuthNotAttached)
 * carries the same carve-out.
 *
 * Fails on revert of A3: 57014 / 504 would return `true` (retried).
 */

import { describe, expect, jest, test } from "@jest/globals";

jest.mock("../../services/supabase", () => ({ supabase: {} }));
jest.mock("../../context/AuthContext", () => ({ useAuth: () => ({}) }));
jest.mock("../../services/brandsService", () => ({
  BrandsAuthSessionNotAttachedError: class BrandsAuthSessionNotAttachedError extends Error {
    constructor() {
      super("not attached");
      this.name = "BrandsAuthSessionNotAttachedError";
    }
  },
}));
jest.mock("../../diagnostics/sentry", () => ({ captureException: () => undefined }));

import { defaultQueryRetry, isStatementTimeoutError, queryClient } from "../queryClient";
import { retryOnAuthNotAttached } from "../../hooks/useBrands";

const postgrest57014 = Object.assign(new Error("canceling statement due to statement timeout"), {
  code: "57014",
  details: null,
  hint: null,
});
const gateway504 = Object.assign(new Error("Gateway Timeout"), { status: 504 });
const fn504 = Object.assign(new Error("Edge Function returned a non-2xx status code"), {
  context: { status: 504 },
});
const http500With57014 = Object.assign(new Error("Internal Server Error"), {
  status: 500,
  body: '{"code":"57014","message":"canceling statement due to statement timeout"}',
});
const plain500 = Object.assign(new Error("Internal Server Error"), { status: 500 });
const plain503 = Object.assign(new Error("Service Unavailable"), { status: 503 });
const network = new TypeError("Network request failed");

const timeouts = { postgrest57014, gateway504, fn504, http500With57014 };
const retriable = { plain500, plain503, network };

describe("#4888 A3 statement timeouts are not retried", () => {
  test.each(Object.entries(timeouts))("%s is a statement timeout", (_n, err) => {
    expect(isStatementTimeoutError(err)).toBe(true);
  });

  test.each(Object.entries(retriable))("%s is not a statement timeout", (_n, err) => {
    expect(isStatementTimeoutError(err)).toBe(false);
  });

  test.each(Object.entries(timeouts))("default policy: %s gets no retry", (_n, err) => {
    expect(defaultQueryRetry(0, err)).toBe(false);
  });

  test.each(Object.entries(retriable))("default policy: %s keeps 3 attempts", (_n, err) => {
    expect(defaultQueryRetry(0, err)).toBe(true);
    expect(defaultQueryRetry(1, err)).toBe(true);
    expect(defaultQueryRetry(2, err)).toBe(false);
  });

  test("the app QueryClient uses that policy", () => {
    const retry = queryClient.getDefaultOptions().queries?.retry as (n: number, e: unknown) => boolean;
    expect(retry(0, postgrest57014)).toBe(false);
    expect(retry(0, gateway504)).toBe(false);
    expect(retry(0, plain500)).toBe(true);
  });

  test.each(Object.entries(timeouts))("brands list: %s gets no retry", (_n, err) => {
    expect(retryOnAuthNotAttached(0, err)).toBe(false);
  });

  test("brands list: other 5xx and the not-attached transient keep their budgets", () => {
    expect(retryOnAuthNotAttached(0, plain500)).toBe(true);
    expect(retryOnAuthNotAttached(2, plain500)).toBe(false);
    const { BrandsAuthSessionNotAttachedError } = jest.requireMock(
      "../../services/brandsService",
    ) as { BrandsAuthSessionNotAttachedError: new () => Error };
    expect(retryOnAuthNotAttached(3, new BrandsAuthSessionNotAttachedError())).toBe(true);
  });
});
