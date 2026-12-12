/**
 * #1881 tester-owned adversarial guard.
 *
 * This deliberately does not recreate the implementor callback harness. It
 * attacks the two real native catch blocks directly: it slices them out of
 * AuthContext.tsx, executes them, and drives the failure class and the retry
 * counter as free inputs, so every class × counter edge is reached.
 *
 * #4764 F5: the Host sign-in screen shows ONE inline note on every platform,
 * chosen from a code. AuthContext no longer shows a native Alert, so the old
 * guards that pinned the pre-port AuthContext patch byte-for-byte and the
 * Alert copy-key registry are replaced by an exhaustive table: for every
 * failure class × retry counter edge, on both providers, the returned
 * `AuthFlowError.code` is exactly the expected one and `Alert.alert` is never
 * called. The branch order (cancel → Play Services → abandoned retry →
 * classifier) is pinned by running the earlier branches against every later
 * input.
 */
import fs from "node:fs";
import path from "node:path";
import { AuthFlowError, type AuthFlowErrorCode } from "../../utils/authFlowError";

const REPO_ROOT = path.resolve(__dirname, "../../../..");
const AUTH_CONTEXT_PATH = "mingla-business/src/context/AuthContext.tsx";

const SOURCE = fs.readFileSync(
  path.join(REPO_ROOT, AUTH_CONTEXT_PATH),
  "utf8",
);

const stripComments = (value: string): string =>
  value.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const between = (start: string, end: string): string => {
  const from = SOURCE.indexOf(start);
  const to = SOURCE.indexOf(end);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  return SOURCE.slice(from, to);
};

const catchBody = (chunk: string): string => {
  const match = chunk.match(
    /\} catch \(err: unknown\) \{\n([\s\S]*)\n {4}\}\n {2}\}, \[\]\);/,
  );
  expect(match).not.toBeNull();
  return match![1].replace(/\(err as \{[^}]*\}\)/g, "(err)");
};

const PROVIDERS = {
  google: () =>
    catchBody(
      between(
        "const signInWithGoogle = useCallback",
        "const signInWithApple = useCallback",
      ),
    ),
  apple: () =>
    catchBody(
      between(
        "const signInWithApple = useCallback",
        "const signInWithEmail = useCallback",
      ),
    ),
} as const;

type Provider = keyof typeof PROVIDERS;

const STATUS_CODES = Object.freeze({
  SIGN_IN_CANCELLED: "12501",
  IN_PROGRESS: "ASYNC_OP_IN_PROGRESS",
  PLAY_SERVICES_NOT_AVAILABLE: "PLAY_SERVICES_NOT_AVAILABLE",
  SIGN_IN_REQUIRED: "4",
  NULL_PRESENTER: "NULL_PRESENTER",
});

const FAILURE_CLASSES = [
  "permanent",
  "transient-transport-offline",
  "transient-transport-remote",
  "transient-provider",
] as const;
type FailureClass = (typeof FAILURE_CLASSES)[number];

const COUNTERS = [
  ["-1", -1],
  ["0", 0],
  ["1", 1],
  ["2", 2],
  ["MAX_SAFE_INTEGER", Number.MAX_SAFE_INTEGER],
  ["NaN", Number.NaN],
] as const;
type CounterLabel = (typeof COUNTERS)[number][0];

/**
 * The whole #4764 notice mapping, written out row by row (not recomputed from
 * the product ternary): permanent always says provider_failed; any failure
 * after a transport retry says retry_exhausted; otherwise offline is offline
 * and everything else is provider_failed.
 */
const EXPECTED: Record<FailureClass, Record<CounterLabel, AuthFlowErrorCode>> = {
  permanent: {
    "-1": "provider_failed",
    "0": "provider_failed",
    "1": "provider_failed",
    "2": "provider_failed",
    MAX_SAFE_INTEGER: "provider_failed",
    NaN: "provider_failed",
  },
  "transient-transport-offline": {
    "-1": "offline",
    "0": "offline",
    "1": "retry_exhausted",
    "2": "retry_exhausted",
    MAX_SAFE_INTEGER: "retry_exhausted",
    NaN: "offline",
  },
  "transient-transport-remote": {
    "-1": "provider_failed",
    "0": "provider_failed",
    "1": "retry_exhausted",
    "2": "retry_exhausted",
    MAX_SAFE_INTEGER: "retry_exhausted",
    NaN: "provider_failed",
  },
  "transient-provider": {
    "-1": "provider_failed",
    "0": "provider_failed",
    "1": "retry_exhausted",
    "2": "retry_exhausted",
    MAX_SAFE_INTEGER: "retry_exhausted",
    NaN: "provider_failed",
  },
};

/** Every code a native catch block may return. Anything else is a leak. */
const CATCH_CODES: ReadonlySet<AuthFlowErrorCode> = new Set<AuthFlowErrorCode>([
  "cancelled",
  "provider_unavailable",
  "provider_failed",
  "offline",
  "retry_exhausted",
]);

interface RunInput {
  readonly failureClass?: FailureClass;
  readonly transportRetryAttempts?: number;
  readonly retryAbandoned?: boolean;
}

const runCatch = (provider: Provider, err: unknown, input: RunInput = {}) => {
  const alert = jest.fn();
  const report = jest.fn();
  const classifyAuthFailure = jest.fn(() => input.failureClass ?? "permanent");
  const deps: Record<string, unknown> = {
    Alert: { alert },
    statusCodes: STATUS_CODES,
    shouldReportAuthFailure: () => true,
    reportNonFatal: report,
    Platform: { OS: provider === "apple" ? "ios" : "android", Version: 34 },
    webClientId: "123-client.apps.googleusercontent.com",
    retryAbandoned: input.retryAbandoned ?? false,
    transportRetryAttempts: input.transportRetryAttempts ?? 0,
    classifyAuthFailure,
    AuthFlowError,
  };
  const names = Object.keys(deps);
  const make = new Function(
    ...names,
    `"use strict"; return function (err) {\n${PROVIDERS[provider]()}\n};`,
  ) as (...injected: unknown[]) => (err: unknown) => { error: Error | null };
  const result = make(...names.map((name) => deps[name]))(err);
  return { result, alert, report, classifyAuthFailure };
};

const expectNotice = (
  result: { error: Error | null },
  code: AuthFlowErrorCode,
): AuthFlowError => {
  expect(result.error).toBeInstanceOf(AuthFlowError);
  expect((result.error as AuthFlowError).code).toBe(code);
  return result.error as AuthFlowError;
};

const withCode = (message: string, code: unknown): Error =>
  Object.assign(new Error(message), { code });

describe("#1881 tester adversarial: load-bearing lines outside the retry rewrite", () => {
  it("keeps web redirect and existing-user reconciliation present", () => {
    // These load-bearing lines are intentionally outside #1881's behavioral
    // rewrite, and the implementor retry harness does not validate the
    // redirect payload, so they are pinned here.
    expect(SOURCE.match(/redirectTo: buildWebRedirectTo\(\),/g)).toHaveLength(2);
    expect(SOURCE).toContain(
      "const { data: sessionData } = await supabase.auth.getSession();",
    );
  });

  it("(#4764 F5) AuthContext has no native Alert and no failure-copy registry anywhere", () => {
    const executable = stripComments(SOURCE);
    const rnImport = executable.match(/import \{([^}]*)\} from "react-native";/);
    expect(rnImport).not.toBeNull();
    expect(rnImport![1]).not.toMatch(/\bAlert\b/);
    expect(executable).not.toMatch(/\bAlert\b/);
    expect(executable).not.toMatch(/authFailureCopy|resolveAuthFailureCopy/);
    expect(executable).not.toMatch(/statusCodes\.(?:INTERNAL_ERROR|NETWORK_ERROR|TIMEOUT)/);
  });
});

describe("#1881 tester adversarial: exhaustive notice-code boundary (#4764 F5)", () => {
  it.each(["google", "apple"] as const)(
    "%s — every failure class × retry counter edge returns exactly the table's code and never an Alert",
    (provider) => {
      const seen = new Set<AuthFlowErrorCode>();
      for (const failureClass of FAILURE_CLASSES) {
        for (const [label, transportRetryAttempts] of COUNTERS) {
          const err = withCode(`raw ${failureClass} ${label}`, "SOME_CODE");
          const { result, alert, classifyAuthFailure } = runCatch(provider, err, {
            failureClass,
            transportRetryAttempts,
          });
          const notice = expectNotice(result, EXPECTED[failureClass][label]);
          expect(alert).not.toHaveBeenCalled();
          expect(classifyAuthFailure).toHaveBeenCalledTimes(1);
          expect(notice.cause).toBe(err);
          expect(notice.message).toBe(err.message);
          seen.add(notice.code);
        }
      }
      // The table reaches all three failure notices and nothing else.
      expect([...seen].sort()).toEqual(["offline", "provider_failed", "retry_exhausted"]);
    },
  );

  it.each(["google", "apple"] as const)(
    "%s — an abandoned retry is cancelled for every class × counter edge, before the classifier runs",
    (provider) => {
      for (const failureClass of FAILURE_CLASSES) {
        for (const [, transportRetryAttempts] of COUNTERS) {
          const err = withCode("abandoned", "SOME_CODE");
          const { result, alert, classifyAuthFailure } = runCatch(provider, err, {
            failureClass,
            transportRetryAttempts,
            retryAbandoned: true,
          });
          expect(expectNotice(result, "cancelled").cause).toBe(err);
          expect(alert).not.toHaveBeenCalled();
          expect(classifyAuthFailure).not.toHaveBeenCalled();
        }
      }
    },
  );

  it.each([
    ["google", STATUS_CODES.SIGN_IN_CANCELLED, "cancelled"],
    ["google", STATUS_CODES.PLAY_SERVICES_NOT_AVAILABLE, "provider_unavailable"],
    ["apple", "ERR_REQUEST_CANCELED", "cancelled"],
  ] as const)(
    "%s — provider code %s wins over every class × counter × abandoned edge: %s",
    (provider, code, expected) => {
      for (const failureClass of FAILURE_CLASSES) {
        for (const [, transportRetryAttempts] of COUNTERS) {
          for (const retryAbandoned of [false, true]) {
            const err = withCode("provider said no", code);
            const { result, alert, classifyAuthFailure } = runCatch(provider, err, {
              failureClass,
              transportRetryAttempts,
              retryAbandoned,
            });
            expect(expectNotice(result, expected).cause).toBe(err);
            expect(alert).not.toHaveBeenCalled();
            expect(classifyAuthFailure).not.toHaveBeenCalled();
          }
        }
      }
    },
  );

  it("the Google-only cancel/Play-Services codes are ordinary failures on the Apple path", () => {
    for (const code of [STATUS_CODES.SIGN_IN_CANCELLED, STATUS_CODES.PLAY_SERVICES_NOT_AVAILABLE]) {
      const { result, alert } = runCatch("apple", withCode("x", code), {
        failureClass: "permanent",
      });
      expectNotice(result, "provider_failed");
      expect(alert).not.toHaveBeenCalled();
    }
  });

  it("admits only the closed catch code set and defeats the full raw-error leak corpus", () => {
    const hostileCorpus = [
      "https://gqnoajqerqhnvulmnyvv.supabase.co/auth/v1/token",
      "blob:nodedata:5f2d-secret",
      "AuthRetryableFetchError",
      "AuthApiError",
      "DEVELOPER_ERROR",
      "NETWORK_ERROR",
      "INTERNAL_ERROR",
      "TIMEOUT",
      "status=504",
      '"code":"refresh_token_not_found"',
      "Unacceptable audience in id_token",
      "audienceHint",
      "getTokens",
      "12500",
      "undefined",
      "[object Object]",
      "\nstack: secret-stack-frame",
      "eyJhbGciOiJIUzI1NiJ9.payload.sig",
      "person@example.com",
    ];
    for (const provider of ["google", "apple"] as const) {
      for (const hostile of hostileCorpus) {
        for (const failureClass of FAILURE_CLASSES) {
          for (const [, transportRetryAttempts] of COUNTERS) {
            for (const err of [withCode(hostile, hostile), hostile, { code: hostile }]) {
              const { result, alert } = runCatch(provider, err, {
                failureClass,
                transportRetryAttempts,
              });
              expect(result.error).toBeInstanceOf(AuthFlowError);
              const code = (result.error as AuthFlowError).code;
              expect(CATCH_CODES.has(code)).toBe(true);
              expect(code).not.toContain(hostile);
              expect(alert).not.toHaveBeenCalled();
            }
          }
        }
      }
    }
  });
});
