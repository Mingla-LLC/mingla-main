/**
 * #1881 implementor happy-path guard. These tests slice and execute the real
 * AuthContext classifier and provider callbacks; no production logic is copied.
 *
 * #4764 F5: the Host sign-in screen shows ONE inline note on every platform, so
 * AuthContext never shows a native Alert. Every failure now comes back as an
 * `AuthFlowError` whose `.code` the welcome screen turns into words. Where this
 * suite used to assert the Alert copy, it now asserts that `Alert.alert` is
 * never called AND the exact returned notice code. The #1881 retry behaviour
 * (three exchanges max, the delays, one provider call, the picker never
 * replayed, cancellation stopping retries) is unchanged and still asserted.
 */
import fs from "node:fs";
import path from "node:path";
import { AuthFlowError, type AuthFlowErrorCode } from "../../utils/authFlowError";

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "AuthContext.tsx"), "utf8");

const stripComments = (value: string): string =>
  value.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const between = (start: string, end: string): string => {
  const from = SOURCE.indexOf(start);
  const to = SOURCE.indexOf(end, from + start.length);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  return SOURCE.slice(from, to);
};

const classifierBody = (): string => {
  const match = SOURCE.match(
    /const classifyAuthFailure = \([\s\S]*?\): AuthFailureClass => \{\n([\s\S]*?)\n\};/,
  );
  expect(match).not.toBeNull();
  return match![1];
};

const classify = (
  errName: unknown,
  errCode: unknown,
  errStatus: unknown,
  errMessage: unknown,
  platformOS: string,
): string => {
  const compiled = new Function(
    "errName",
    "errCode",
    "errStatus",
    "errMessage",
    "platformOS",
    `"use strict";${classifierBody()}`,
  ) as (...args: unknown[]) => string;
  return compiled(errName, errCode, errStatus, errMessage, platformOS);
};

const eraseFunctionTypes = (value: string): string =>
  value
    .replace(/catch \(err: unknown\)/g, "catch (err)")
    .replace(/\(err as \{[^}]*\}\)/g, "(err)");

const callbackBody = (start: string, end: string): string => {
  const chunk = between(start, end);
  const match = chunk.match(
    /useCallback\(async \(\): Promise<\{ error: Error \| null \}> => \{\n([\s\S]*)\n {2}\}, \[\]\);/,
  );
  expect(match).not.toBeNull();
  return eraseFunctionTypes(match![1]);
};

const googleBody = (): string =>
  callbackBody(
    "const signInWithGoogle = useCallback",
    "const signInWithApple = useCallback",
  );

const appleBody = (): string =>
  callbackBody(
    "const signInWithApple = useCallback",
    "const signInWithEmail = useCallback",
  );

const compileCallback = (
  body: string,
  deps: Record<string, unknown>,
): (() => Promise<{ error: Error | null }>) => {
  const names = Object.keys(deps);
  const factory = new Function(
    ...names,
    `"use strict"; return async function () {\n${body}\n};`,
  ) as (...args: unknown[]) => () => Promise<{ error: Error | null }>;
  return factory(...names.map((name) => deps[name]));
};

const statusCodes = Object.freeze({
  SIGN_IN_CANCELLED: "12501",
  IN_PROGRESS: "ASYNC_OP_IN_PROGRESS",
  PLAY_SERVICES_NOT_AVAILABLE: "PLAY_SERVICES_NOT_AVAILABLE",
  SIGN_IN_REQUIRED: "4",
  NULL_PRESENTER: "NULL_PRESENTER",
});

const shouldReportAuthFailure = (code: unknown): boolean =>
  typeof code !== "string" ||
  ![
    statusCodes.SIGN_IN_CANCELLED,
    statusCodes.IN_PROGRESS,
    statusCodes.PLAY_SERVICES_NOT_AVAILABLE,
    "ERR_REQUEST_CANCELED",
  ].includes(code);

const authError = (
  name: string,
  status: number | undefined,
  message = "transport failed",
): Error & { status?: number; code?: string } => {
  const error = new Error(message) as Error & { status?: number; code?: string };
  error.name = name;
  error.status = status;
  return error;
};

/**
 * The new contract in one place: the callback returned an `AuthFlowError` with
 * exactly this code. A plain `Error` (the pre-#4764 shape) fails here.
 */
const expectNotice = (
  result: { error: Error | null },
  code: AuthFlowErrorCode,
): AuthFlowError => {
  expect(result.error).toBeInstanceOf(AuthFlowError);
  const error = result.error as AuthFlowError;
  expect(error.name).toBe("AuthFlowError");
  expect(error.code).toBe(code);
  return error;
};

interface HarnessOptions {
  readonly platform?: "android" | "ios" | "web";
  readonly exchanges?: readonly { data: unknown; error: unknown }[];
  readonly providerError?: Error & { code?: string };
  readonly existingSession?: unknown;
  readonly activeRef?: { current: boolean };
  readonly appState?: { currentState: string | null };
  readonly webClientId?: unknown;
  readonly appleAvailable?: boolean;
  readonly webOAuthError?: { message: string } | null;
}

const makeGoogleHarness = (options: HarnessOptions = {}) => {
  const platform = options.platform ?? "android";
  const alert = jest.fn();
  const report = jest.fn();
  const signIn = options.providerError
    ? jest.fn(async () => Promise.reject(options.providerError))
    : jest.fn(async () => ({ type: "success", data: { user: { id: "g1" } } }));
  const exchanges = [...(options.exchanges ?? [{ data: { session: { user: { id: "u1" } } }, error: null }])];
  const signInWithIdToken = jest.fn(async (_credentials: { provider: string; token: string }) =>
    exchanges.shift() ?? { data: null, error: new Error("unexpected exchange") },
  );
  const getSession = jest.fn(async () => ({
    data: { session: options.existingSession ?? null },
  }));
  const oauth = jest.fn(async () => ({ error: options.webOAuthError ?? null }));
  const GoogleSignin = {
    hasPlayServices: jest.fn(async () => true),
    hasPreviousSignIn: jest.fn(async () => false),
    signOut: jest.fn(async () => undefined),
    signIn,
    getTokens: jest.fn(async () => ({ idToken: "google-token" })),
  };
  const deps: Record<string, unknown> = {
    Platform: { OS: platform, Version: platform === "ios" ? "18.2" : 34 },
    AppState: options.appState ?? { currentState: "active" },
    // Still injected as a spy: a native Alert coming back on any path is caught
    // by `alert` being called, not hidden by a missing global.
    Alert: { alert },
    GoogleSignin,
    supabase: {
      auth: { signInWithIdToken, getSession, signInWithOAuth: oauth },
    },
    buildWebRedirectTo: () => "https://biz.usemingla.com/auth/callback",
    webClientId:
      "webClientId" in options
        ? options.webClientId
        : "123-client.apps.googleusercontent.com",
    statusCodes,
    shouldReportAuthFailure,
    reportNonFatal: report,
    classifyAuthFailure: classify,
    TRANSPORT_RETRY_MAX_ATTEMPTS: 2,
    TRANSPORT_RETRY_DELAYS_MS: Object.freeze([400, 1200]),
    authLifetimeActiveRef: options.activeRef ?? { current: true },
    AuthFlowError,
  };
  return {
    run: compileCallback(googleBody(), deps),
    alert,
    report,
    signIn,
    providerCall: signIn,
    signInWithIdToken,
    getSession,
    oauth,
    GoogleSignin,
    token: "google-token",
  };
};

const makeAppleHarness = (options: HarnessOptions = {}) => {
  const platform = options.platform ?? "ios";
  const alert = jest.fn();
  const report = jest.fn();
  const signInAsync = options.providerError
    ? jest.fn(async () => Promise.reject(options.providerError))
    : jest.fn(async () => ({ identityToken: "apple-token", fullName: null }));
  const exchanges = [...(options.exchanges ?? [{ data: { session: { user: { id: "u1" } } }, error: null }])];
  const signInWithIdToken = jest.fn(async (_credentials: { provider: string; token: string }) =>
    exchanges.shift() ?? { data: null, error: new Error("unexpected exchange") },
  );
  const oauth = jest.fn(async () => ({ error: options.webOAuthError ?? null }));
  const isAvailableAsync = jest.fn(async () => options.appleAvailable ?? true);
  const deps: Record<string, unknown> = {
    Platform: { OS: platform, Version: platform === "ios" ? "18.2" : 34 },
    AppState: options.appState ?? { currentState: "active" },
    Alert: { alert },
    AppleAuthentication: {
      isAvailableAsync,
      signInAsync,
      AppleAuthenticationScope: { FULL_NAME: "full", EMAIL: "email" },
    },
    supabase: {
      auth: { signInWithIdToken, signInWithOAuth: oauth },
      from: jest.fn(() => ({
        update: jest.fn(() => ({ eq: jest.fn(async () => undefined) })),
      })),
    },
    buildWebRedirectTo: () => "https://biz.usemingla.com/auth/callback",
    shouldReportAuthFailure,
    reportNonFatal: report,
    classifyAuthFailure: classify,
    TRANSPORT_RETRY_MAX_ATTEMPTS: 2,
    TRANSPORT_RETRY_DELAYS_MS: Object.freeze([400, 1200]),
    authLifetimeActiveRef: options.activeRef ?? { current: true },
    AuthFlowError,
  };
  return {
    run: compileCallback(appleBody(), deps),
    alert,
    report,
    signInAsync,
    providerCall: signInAsync,
    signInWithIdToken,
    oauth,
    isAvailableAsync,
    token: "apple-token",
  };
};

describe("#1881 classifier and the #4764 no-Alert boundary", () => {
  it("SC-1/2/3 — exact classifier matrix keeps unknown and iOS Google codes permanent", () => {
    expect(classify("AuthRetryableFetchError", undefined, 0, "x", "android")).toBe("transient-transport-offline");
    expect(classify("AuthRetryableFetchError", undefined, undefined, "x", "ios")).toBe("transient-transport-offline");
    expect(classify("AuthRetryableFetchError", undefined, 504, "x", "android")).toBe("transient-transport-remote");
    for (const code of ["7", "8", "15"]) {
      expect(classify("Error", code, undefined, "x", "android")).toBe("transient-provider");
      expect(classify("Error", code, undefined, "x", "ios")).toBe("permanent");
    }
    for (const code of ["10", "14", "12500", "getTokens", "NULL_PRESENTER", undefined, 8, {}]) {
      expect(classify("Error", code, undefined, "x", "android")).toBe("permanent");
    }
    expect(classify("Error", undefined, undefined, "Network request failed", "ios")).toBe("transient-transport-offline");
    expect(classify("Error", undefined, undefined, "prefix Network request failed", "ios")).toBe("permanent");
  });

  it("SC-2/8 — executable classifier has no nonexistent SDK names and loop is counter bounded", () => {
    expect(stripComments(classifierBody())).not.toMatch(/statusCodes\.(INTERNAL_ERROR|NETWORK_ERROR|TIMEOUT)/);
    const executable = stripComments(SOURCE);
    expect(executable.match(/transportRetryAttempts < TRANSPORT_RETRY_MAX_ATTEMPTS/g)).toHaveLength(2);
    expect(executable.match(/transportRetryAttempts \+= 1/g)).toHaveLength(2);
    expect(executable.match(/if \(retryCancelled\(\)\)/g)).toHaveLength(4);
    expect(executable.match(/GoogleSignin\.signIn\(\)/g)).toHaveLength(1);
    expect(executable.match(/AppleAuthentication\.signInAsync\(/g)).toHaveLength(1);
  });

  it("SC-11 (#4764 F5) — AuthContext imports no Alert and no failure-copy registry; no sign-in body names Alert", () => {
    const executable = stripComments(SOURCE);
    const rnImport = executable.match(/import \{([^}]*)\} from "react-native";/);
    expect(rnImport).not.toBeNull();
    expect(rnImport![1]).not.toMatch(/\bAlert\b/);
    expect(executable).not.toMatch(/\bAlert\.alert\s*\(/);
    expect(executable).not.toMatch(/authFailureCopy|resolveAuthFailureCopy/);
    for (const body of [googleBody(), appleBody()]) {
      expect(stripComments(body)).not.toMatch(/\bAlert\b/);
      expect(stripComments(body)).toMatch(/new AuthFlowError\(/);
    }
  });
});

describe("#1881 real provider callbacks", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it.each(["google", "apple"] as const)("SC-4 — %s status-0 exchange retries once then succeeds with no notice and no capture", async (provider) => {
    const options = {
      exchanges: [
        { data: null, error: authError("AuthRetryableFetchError", 0) },
        { data: { session: { user: { id: "u1" } } }, error: null },
      ],
    };
    const harness = provider === "google" ? makeGoogleHarness(options) : makeAppleHarness(options);
    const pending = harness.run();
    await jest.advanceTimersByTimeAsync(400);
    await expect(pending).resolves.toEqual({ error: null });
    expect(harness.signInWithIdToken).toHaveBeenCalledTimes(2);
    expect(harness.signInWithIdToken.mock.calls[0][0]).toEqual(harness.signInWithIdToken.mock.calls[1][0]);
    expect(harness.alert).not.toHaveBeenCalled();
    expect(harness.report).not.toHaveBeenCalled();
  });

  it.each(["google", "apple"] as const)("SC-5/7/13 — %s exhausts at three exchanges, one provider call, notice code retry_exhausted, no Alert and one capture", async (provider) => {
    const failures = [
      authError("AuthRetryableFetchError", 504, "first"),
      authError("AuthRetryableFetchError", 504, "second"),
      authError("AuthRetryableFetchError", 504, "third"),
    ];
    const exchanges = failures.map((error) => ({ data: null, error }));
    const harness = provider === "google"
      ? makeGoogleHarness({ exchanges })
      : makeAppleHarness({ exchanges });
    const pending = harness.run();
    await jest.advanceTimersByTimeAsync(1600);
    const result = await pending;
    expect(harness.signInWithIdToken).toHaveBeenCalledTimes(3);
    expect(harness.providerCall).toHaveBeenCalledTimes(1);
    expect(harness.alert).not.toHaveBeenCalled();
    const notice = expectNotice(result, "retry_exhausted");
    // The last exchange's error is the one carried, untouched.
    expect(notice.cause).toBe(failures[2]);
    expect(notice.message).toBe("third");
    expect(harness.report).toHaveBeenCalledTimes(1);
  });

  it.each(["google", "apple"] as const)("SC-5 — %s status-0 failures that exhaust the retries say retry_exhausted, not offline", async (provider) => {
    const failure = () => ({ data: null, error: authError("AuthRetryableFetchError", 0) });
    const harness = provider === "google"
      ? makeGoogleHarness({ exchanges: [failure(), failure(), failure()] })
      : makeAppleHarness({ exchanges: [failure(), failure(), failure()] });
    const pending = harness.run();
    await jest.advanceTimersByTimeAsync(1600);
    const result = await pending;
    expect(harness.signInWithIdToken).toHaveBeenCalledTimes(3);
    expect(harness.alert).not.toHaveBeenCalled();
    expectNotice(result, "retry_exhausted");
  });

  it.each(["google", "apple"] as const)("SC-6/11 — %s unknown exchange error is provider_failed, un-retried, and never carries the id token", async (provider) => {
    const secret = "https://gqnoajqerqhnvulmnyvv.supabase.co/blob/secret";
    const original = new Error(secret);
    const harness = provider === "google"
      ? makeGoogleHarness({ exchanges: [{ data: null, error: original }] })
      : makeAppleHarness({ exchanges: [{ data: null, error: original }] });
    const result = await harness.run();
    expect(harness.signInWithIdToken).toHaveBeenCalledTimes(1);
    expect(harness.alert).not.toHaveBeenCalled();
    const notice = expectNotice(result, "provider_failed");
    expect(notice.cause).toBe(original);
    // The screen picks its words from `code`; the code itself is never raw text.
    expect(notice.code).not.toContain(secret);
    expect(notice.message).not.toContain(harness.token);
    expect(notice.code).not.toContain(harness.token);
    expect(harness.report).toHaveBeenCalledTimes(1);
  });

  it("SC-2/7 — Android provider code 8 is provider_failed and never replays picker", async () => {
    const providerError = Object.assign(new Error("raw GMS text"), { code: "8" });
    const harness = makeGoogleHarness({ providerError });
    const result = await harness.run();
    expect(harness.signIn).toHaveBeenCalledTimes(1);
    expect(harness.signInWithIdToken).not.toHaveBeenCalled();
    expect(harness.alert).not.toHaveBeenCalled();
    const notice = expectNotice(result, "provider_failed");
    expect(notice.cause).toBe(providerError);
    expect(harness.report).toHaveBeenCalledTimes(1);
  });

  it.each(["before", "after"] as const)("SC-9 — cancellation %s delay returns cancelled (never a failure notice) while preserving capture", async (checkpoint) => {
    const activeRef = { current: checkpoint !== "before" };
    const appState = { currentState: "active" };
    const failure = authError("AuthRetryableFetchError", 0);
    const harness = makeGoogleHarness({
      exchanges: [{ data: null, error: failure }, { data: null, error: failure }],
      activeRef,
      appState,
    });
    const pending = harness.run();
    if (checkpoint === "after") {
      appState.currentState = "background";
      await jest.advanceTimersByTimeAsync(400);
    }
    const result = await pending;
    expect(harness.signInWithIdToken).toHaveBeenCalledTimes(1);
    expect(harness.alert).not.toHaveBeenCalled();
    const notice = expectNotice(result, "cancelled");
    expect(notice.cause).toBe(failure);
    expect(harness.report).toHaveBeenCalledTimes(1);
  });

  it("SC-9 — Apple retry abandoned by a backgrounded app also returns cancelled", async () => {
    const appState = { currentState: "active" };
    const failure = authError("AuthRetryableFetchError", 504);
    const harness = makeAppleHarness({
      exchanges: [{ data: null, error: failure }, { data: null, error: failure }],
      appState,
    });
    const pending = harness.run();
    appState.currentState = "background";
    await jest.advanceTimersByTimeAsync(400);
    const result = await pending;
    expect(harness.signInWithIdToken).toHaveBeenCalledTimes(1);
    expect(harness.alert).not.toHaveBeenCalled();
    expect(expectNotice(result, "cancelled").cause).toBe(failure);
    expect(harness.report).toHaveBeenCalledTimes(1);
  });

  it("SC-9 — inactive never cancels and background is read fresh", async () => {
    const appState = { currentState: "inactive" };
    const failure = () => ({ data: null, error: authError("AuthRetryableFetchError", 0) });
    const harness = makeAppleHarness({
      appState,
      exchanges: [failure(), { data: { session: { user: { id: "u1" } } }, error: null }],
    });
    const pending = harness.run();
    await jest.advanceTimersByTimeAsync(400);
    await expect(pending).resolves.toEqual({ error: null });
    expect(harness.signInWithIdToken).toHaveBeenCalledTimes(2);
    expect(harness.alert).not.toHaveBeenCalled();
  });

  it("SC-10 — Google existing-user reconciliation remains a distinct second exchange", async () => {
    const existing = new Error("already exists");
    const session = { user: { id: "existing" } };
    const harness = makeGoogleHarness({
      exchanges: [
        { data: null, error: existing },
        { data: { session, user: session.user }, error: null },
      ],
    });
    const pending = harness.run();
    await jest.advanceTimersByTimeAsync(200);
    await expect(pending).resolves.toEqual({ error: null });
    expect(harness.signInWithIdToken).toHaveBeenCalledTimes(2);
    expect(harness.getSession).toHaveBeenCalledTimes(1);
    expect(harness.alert).not.toHaveBeenCalled();
  });

  it.each(["google", "apple"] as const)("SC-14 — %s web path redirects before any native provider behavior", async (provider) => {
    const harness = provider === "google"
      ? makeGoogleHarness({ platform: "web" })
      : makeAppleHarness({ platform: "web" });
    await expect(harness.run()).resolves.toEqual({ error: null });
    expect(harness.oauth).toHaveBeenCalledTimes(1);
    expect(harness.signInWithIdToken).not.toHaveBeenCalled();
    expect(harness.providerCall).not.toHaveBeenCalled();
    expect(harness.alert).not.toHaveBeenCalled();
  });

  it.each(["google", "apple"] as const)("SC-14 (#4764) — %s web redirect refusal is provider_failed carrying the Supabase error", async (provider) => {
    const webOAuthError = { message: "redirect refused" };
    const harness = provider === "google"
      ? makeGoogleHarness({ platform: "web", webOAuthError })
      : makeAppleHarness({ platform: "web", webOAuthError });
    const notice = expectNotice(await harness.run(), "provider_failed");
    expect(notice.message).toBe("redirect refused");
    expect(notice.cause).toBe(webOAuthError);
    expect(harness.providerCall).not.toHaveBeenCalled();
    expect(harness.report).not.toHaveBeenCalled();
    expect(harness.alert).not.toHaveBeenCalled();
  });
});

describe("#4764 F5 — native guards return provider_unavailable, never an Alert", () => {
  it.each([undefined, null, ""])("Google with no web client id (%p) is provider_unavailable before the picker", async (webClientId) => {
    // #4764 Phase 1: iPhone here; the Android case below checks the platform fields.
    const harness = makeGoogleHarness({ platform: "ios", webClientId });
    const notice = expectNotice(await harness.run(), "provider_unavailable");
    expect(notice.message).toBe("Google Sign-In not configured");
    expect(harness.alert).not.toHaveBeenCalled();
    expect(harness.signIn).not.toHaveBeenCalled();
    expect(harness.GoogleSignin.hasPlayServices).not.toHaveBeenCalled();
    expect(harness.GoogleSignin.hasPreviousSignIn).not.toHaveBeenCalled();
    // #4764 Phase 1: this used to be a native Alert and report nothing. With
    // the quiet inline "not available" note, a build shipped without the
    // client id must reach engineering: exactly one report, with the same
    // error the screen gets.
    expect(harness.report).toHaveBeenCalledTimes(1);
    expect(harness.report).toHaveBeenCalledWith(
      "auth.signInWithGoogle.native",
      notice,
      {
        provider: "google",
        code: "not_configured",
        platform: "ios",
        osVersion: "18.2",
        webClientIdSuffix: "unset",
      },
      ["auth-signin", "google", "not_configured"],
    );
  });

  it("Google with no web client id on Android reports its own platform and OS version", async () => {
    // #4764 Phase 1: the report carries the platform it happened on.
    const harness = makeGoogleHarness({ platform: "android", webClientId: undefined });
    const notice = expectNotice(await harness.run(), "provider_unavailable");
    expect(harness.signIn).not.toHaveBeenCalled();
    expect(harness.GoogleSignin.hasPlayServices).not.toHaveBeenCalled();
    expect(harness.report).toHaveBeenCalledTimes(1);
    expect(harness.report.mock.calls[0][1]).toBe(notice);
    expect(harness.report.mock.calls[0][2]).toEqual(
      expect.objectContaining({ platform: "android", osVersion: "34", webClientIdSuffix: "unset" }),
    );
    expect(harness.alert).not.toHaveBeenCalled();
  });

  it("Apple off iOS (Android) is provider_unavailable before the Apple sheet", async () => {
    const harness = makeAppleHarness({ platform: "android" });
    const notice = expectNotice(await harness.run(), "provider_unavailable");
    expect(notice.message).toBe("Apple only on iOS");
    expect(harness.alert).not.toHaveBeenCalled();
    expect(harness.isAvailableAsync).not.toHaveBeenCalled();
    expect(harness.signInAsync).not.toHaveBeenCalled();
    expect(harness.report).not.toHaveBeenCalled();
  });

  it("Apple unavailable on this iOS device is provider_unavailable before the Apple sheet", async () => {
    const harness = makeAppleHarness({ appleAvailable: false });
    const notice = expectNotice(await harness.run(), "provider_unavailable");
    expect(notice.message).toBe("Apple not available");
    expect(harness.alert).not.toHaveBeenCalled();
    expect(harness.isAvailableAsync).toHaveBeenCalledTimes(1);
    expect(harness.signInAsync).not.toHaveBeenCalled();
    expect(harness.report).not.toHaveBeenCalled();
  });
});
