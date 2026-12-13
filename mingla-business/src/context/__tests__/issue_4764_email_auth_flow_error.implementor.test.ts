// MINGLA-INVARIANT: I-4764-EMAIL-AUTH-SEAM | issue #4764 | AuthContext's signInWithEmail and verifyEmailOtp return an AuthFlowError carrying the classified code, while .message stays the pre-#4764 English sentence that the Till's WhoIsSelling shows.
/**
 * #4764 Phase 1 (F4) — the seam between Supabase and the sign-in screen.
 *
 * Follows the house pattern of the #1881 / #1044 suites: the REAL
 * `signInWithEmail` and `verifyEmailOtp` useCallback bodies are sliced out of
 * AuthContext.tsx and executed (transpiled by the TypeScript compiler, never
 * reimplemented) with an injected Supabase. The classifiers injected are the
 * real exports of utils/authFlowError.ts.
 *
 * fails-on-revert: return `new Error(message)` again (code lost), stop passing
 * the Supabase error as `cause`, or change the old sentences the Till reads.
 */
import fs from "node:fs";
import path from "node:path";

import { describe, expect, jest, test } from "@jest/globals";
import ts from "typescript";

import {
  AuthFlowError,
  EMAIL_SHAPE,
  classifySendCodeError,
  classifyVerifyCodeError,
  type AuthFlowErrorCode,
} from "../../utils/authFlowError";

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "AuthContext.tsx"), "utf8");
const TILL_SOURCE = fs.readFileSync(
  path.join(__dirname, "..", "..", "components", "venue", "till", "WhoIsSelling.tsx"),
  "utf8",
);

const RATE_LIMIT_SENTENCE = "Too many attempts. Wait a minute before trying again.";
const CODE_REJECTED_SENTENCE = "That code didn't match or has expired. Try again.";

/** The arrow function passed to `useCallback(` for one AuthContext callback. */
const sliceCallback = (start: string, end: string): string => {
  const from = SOURCE.indexOf(start);
  const to = SOURCE.indexOf(end, from + start.length);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  const chunk = SOURCE.slice(from, to);
  const match = chunk.match(/useCallback\(\n(\s+async [\s\S]*?),\n\s+\[\],\n\s+\);/);
  expect(match).not.toBeNull();
  return match![1];
};

/** The module-level reviewer predicate, also sliced from the real source. */
const reviewerPredicate = (): string => {
  const match = SOURCE.match(
    /(const REVIEWER_EMAIL = "[^"]+";\nconst isReviewerEmail = \(email: string\): boolean =>\n[^;]+;)/,
  );
  expect(match).not.toBeNull();
  return match![1];
};

type EmailResult = Promise<{ error: Error | null }>;

const compile = <F>(arrow: string, deps: Record<string, unknown>): F => {
  const program = `${reviewerPredicate()}\nconst __callback = ${arrow};`;
  const js = ts.transpileModule(program, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const names = Object.keys(deps);
  const factory = new Function(...names, `${js}\nreturn __callback;`) as (...args: unknown[]) => F;
  return factory(...names.map((name) => deps[name]));
};

const supabaseError = (fields: { code?: string; status?: number; message: string; name?: string }) =>
  Object.assign(new Error(fields.message), fields);

const makeHarness = (options: { otpError?: unknown; verifyError?: unknown; invoke?: unknown } = {}) => {
  const signInWithOtp = jest.fn(async (_args: unknown) => ({ error: options.otpError ?? null }));
  const verifyOtp = jest.fn(async (_args: unknown) => ({ error: options.verifyError ?? null }));
  const setSession = jest.fn(async (_args: unknown) => ({ error: null }));
  const invoke = jest.fn(async (_name: string, _args: unknown) => options.invoke ?? { data: null, error: new Error("no") });
  const deps = {
    supabase: { auth: { signInWithOtp, verifyOtp, setSession }, functions: { invoke } },
    AuthFlowError,
    EMAIL_SHAPE,
    classifySendCodeError,
    classifyVerifyCodeError,
  };
  const signInWithEmail = compile<(email: string) => EmailResult>(
    sliceCallback("const signInWithEmail = useCallback", "const verifyEmailOtp = useCallback"),
    deps,
  );
  const verifyEmailOtp = compile<(email: string, code: string) => EmailResult>(
    sliceCallback("const verifyEmailOtp = useCallback", "const signOut = useCallback"),
    deps,
  );
  return { signInWithEmail, verifyEmailOtp, signInWithOtp, verifyOtp, invoke, setSession };
};

const expectFlowError = (
  result: { error: Error | null },
  code: AuthFlowErrorCode,
  message: string,
): AuthFlowError => {
  expect(result.error).toBeInstanceOf(AuthFlowError);
  const error = result.error as AuthFlowError;
  expect(error.code).toBe(code);
  expect(error.message).toBe(message);
  return error;
};

describe("#4764 signInWithEmail returns AuthFlowError", () => {
  test("empty address -> email_empty, Supabase not called", async () => {
    const h = makeHarness();
    expectFlowError(await h.signInWithEmail("   "), "email_empty", "Enter your email address.");
    expect(h.signInWithOtp).not.toHaveBeenCalled();
  });

  test("half an address -> email_invalid, Supabase not called", async () => {
    const h = makeHarness();
    expectFlowError(await h.signInWithEmail("seth@"), "email_invalid", "That doesn't look like a valid email.");
    expect(h.signInWithOtp).not.toHaveBeenCalled();
  });

  test("success sends the trimmed, lower-cased address", async () => {
    const h = makeHarness();
    expect(await h.signInWithEmail("  Seth@UseMingla.com ")).toEqual({ error: null });
    expect(h.signInWithOtp).toHaveBeenCalledTimes(1);
    expect(h.signInWithOtp).toHaveBeenCalledWith({
      email: "seth@usemingla.com",
      options: { shouldCreateUser: true },
    });
  });

  test.each([
    ["rate-limit code with no wording", { code: "over_email_send_rate_limit", status: 400, message: "Request refused" }],
    ["429 with no code", { status: 429, message: "Request refused" }],
    ["older server's wording", { message: "Email rate limit exceeded" }],
  ])("%s -> rate_limited with the old sentence", async (_label, fields) => {
    const cause = supabaseError(fields);
    const h = makeHarness({ otpError: cause });
    const error = expectFlowError(
      await h.signInWithEmail("seth@usemingla.com"),
      "rate_limited",
      RATE_LIMIT_SENTENCE,
    );
    expect((error as { cause?: unknown }).cause).toBe(cause);
  });

  test.each([
    ["offline", "offline", { name: "AuthRetryableFetchError", status: 0, message: "Failed to fetch" }],
    ["invalid address (server)", "email_invalid", { code: "email_address_invalid", status: 400, message: "Email address is invalid" }],
    ["anything else", "unknown", { code: "unexpected_failure", status: 500, message: "Database error saving new user" }],
  ] as [string, AuthFlowErrorCode, { code?: string; status?: number; message: string; name?: string }][])(
    "%s -> %s, message is Supabase's own (as before)",
    async (_label, code, fields) => {
      const cause = supabaseError(fields);
      const h = makeHarness({ otpError: cause });
      const error = expectFlowError(await h.signInWithEmail("seth@usemingla.com"), code, fields.message);
      expect((error as { cause?: unknown }).cause).toBe(cause);
    },
  );

  test("the reviewer address never sends an email", async () => {
    const h = makeHarness();
    expect(await h.signInWithEmail("AppReview@usemingla.com")).toEqual({ error: null });
    expect(h.signInWithOtp).not.toHaveBeenCalled();
  });
});

describe("#4764 verifyEmailOtp returns AuthFlowError", () => {
  test("a code that is not 6 digits -> code_format, Supabase not called", async () => {
    const h = makeHarness();
    expectFlowError(
      await h.verifyEmailOtp("seth@usemingla.com", "12345"),
      "code_format",
      "Enter the 6-digit code from your email.",
    );
    expect(h.verifyOtp).not.toHaveBeenCalled();
  });

  test("success checks the trimmed code against the lower-cased address", async () => {
    const h = makeHarness();
    expect(await h.verifyEmailOtp(" Seth@UseMingla.com ", " 123456 ")).toEqual({ error: null });
    expect(h.verifyOtp).toHaveBeenCalledWith({ email: "seth@usemingla.com", token: "123456", type: "email" });
  });

  test.each([
    ["otp_expired with no wording", { code: "otp_expired", status: 403, message: "Request refused" }],
    ["older server's wording", { status: 403, message: "Token has expired or is invalid" }],
  ])("%s -> code_rejected with the old sentence", async (_label, fields) => {
    const cause = supabaseError(fields);
    const h = makeHarness({ verifyError: cause });
    const error = expectFlowError(
      await h.verifyEmailOtp("seth@usemingla.com", "123456"),
      "code_rejected",
      CODE_REJECTED_SENTENCE,
    );
    expect((error as { cause?: unknown }).cause).toBe(cause);
  });

  test.each([
    ["rate limit", "rate_limited", { code: "over_request_rate_limit", status: 429, message: "Request rate limit reached" }],
    ["offline", "offline", { name: "AuthRetryableFetchError", status: 0, message: "Network request failed" }],
    ["anything else", "unknown", { code: "unexpected_failure", status: 500, message: "Database error" }],
  ] as [string, AuthFlowErrorCode, { code?: string; status?: number; message: string; name?: string }][])(
    "%s -> %s, message is Supabase's own (as before)",
    async (_label, code, fields) => {
      const cause = supabaseError(fields);
      const h = makeHarness({ verifyError: cause });
      const error = expectFlowError(await h.verifyEmailOtp("seth@usemingla.com", "123456"), code, fields.message);
      expect((error as { cause?: unknown }).cause).toBe(cause);
    },
  );

  test("a refused reviewer code reads exactly like a wrong code", async () => {
    const h = makeHarness({ invoke: { data: null, error: new Error("bad code") } });
    expectFlowError(
      await h.verifyEmailOtp("appreview@usemingla.com", "anything"),
      "code_rejected",
      CODE_REJECTED_SENTENCE,
    );
    expect(h.verifyOtp).not.toHaveBeenCalled();
  });
});

describe("#4764 the Till still reads .message", () => {
  test("WhoIsSelling shows signInWithEmail's .message", () => {
    expect(TILL_SOURCE).toMatch(/await auth\.signInWithEmail\(email\)/);
    expect(TILL_SOURCE).toMatch(/error: error\?\.message \?\? null/);
  });
});
