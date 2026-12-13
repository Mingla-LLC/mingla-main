// MINGLA-INVARIANT: I-4764-WELCOME-FLOW | issue #4764 | The sign-in flow sends a code only for a sendable address and only once per tap, verifies once on the sixth digit, tells wrong from expired by the latest successful send, holds resend for 60 s, and shows every provider failure inline.
// @ts-nocheck -- react-test-renderer ships no types here (same harness as issue_4420_sign_in_errors_web).
/**
 * #4764 Phase 1 — `useWelcomeFlow` is the whole sign-in state machine behind
 * the rebuilt screen. It is mounted here in a tiny host component with
 * react-test-renderer (react-native mocked down to `Keyboard`, the house
 * harness), with an injected clock so the 60 s resend hold and the ten-minute
 * code lifetime are exact.
 *
 * fails-on-revert: F2 (send with a half address), the double-tap guard, the
 * one-shot verify, F3 (wrong vs expired, and which send counts), the resend
 * hold, F5 (provider errors inline), the sign-up-started analytics, and the
 * #4677 report rules (which failures, under which code, and the reference
 * body the host sees), showStep's guards (nothing moves while verifying, the
 * code step only for the address the code went to) and onCodeVerified each
 * have a test that goes red.
 */
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

jest.mock("react-native", () => ({ Keyboard: { dismiss: jest.fn() } }));
jest.mock("../../../../utils/hapticFeedback", () => ({ HapticFeedback: { buttonPress: jest.fn() } }));
jest.mock("../../../../analytics/webAnalytics", () => ({ fireHostSignUpStarted: jest.fn() }));
jest.mock("../../../../utils/paidPublishGuards", () => ({
  describeReportedError: jest.fn(
    (input: { fallback: string }) => `${input.fallback} We've told the team. Reference TEST42.`,
  ),
}));

import { fireHostSignUpStarted } from "../../../../analytics/webAnalytics";
import { describeReportedError } from "../../../../utils/paidPublishGuards";
import { AuthFlowError, type AuthFlowErrorCode } from "../../../../utils/authFlowError";
import { EMAIL_CODE_LIFETIME_MS } from "../welcomeNotices";
import {
  RESEND_COOLDOWN_MS,
  reportEmailCodeFailure,
  reportedAuthCode,
  useWelcomeFlow,
  type WelcomeFlow,
  type WelcomeFlowHandlers,
} from "../useWelcomeFlow";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fireMock = fireHostSignUpStarted as unknown as jest.Mock;
const reportMock = describeReportedError as unknown as jest.Mock;

type Result = { error: Error | null };
const ok = (): Promise<Result> => Promise.resolve({ error: null });

const T0 = 1_800_000_000_000;
let clock = T0;
const now = (): number => clock;

const makeHandlers = (overrides: Partial<WelcomeFlowHandlers> = {}) => {
  const handlers = {
    onGoogleSignIn: jest.fn<WelcomeFlowHandlers["onGoogleSignIn"]>(ok),
    onAppleSignIn: jest.fn<WelcomeFlowHandlers["onAppleSignIn"]>(ok),
    onEmailSignIn: jest.fn<WelcomeFlowHandlers["onEmailSignIn"]>(ok),
    onVerifyEmailOtp: jest.fn<WelcomeFlowHandlers["onVerifyEmailOtp"]>(ok),
  };
  Object.assign(handlers, overrides);
  return handlers;
};

let latest: WelcomeFlow;
let renderer: TestRenderer.ReactTestRenderer | null = null;

function Host({ handlers }: { handlers: WelcomeFlowHandlers }): null {
  latest = useWelcomeFlow(handlers, now);
  return null;
}

const mount = async (handlers: WelcomeFlowHandlers) => {
  await act(async () => {
    renderer = TestRenderer.create(<Host handlers={handlers} />);
  });
};

const flow = (): WelcomeFlow => latest;
const told = (fallback: string): string => `${fallback} We've told the team. Reference TEST42.`;

const step = async (fn: (f: WelcomeFlow) => unknown) => {
  await act(async () => {
    await fn(flow());
  });
};

/** Move the injected clock and let the resend ticker run. */
const advanceTo = async (time: number) => {
  clock = time;
  await act(async () => {
    jest.advanceTimersByTime(500);
  });
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

/** choices -> email -> a sent code, at clock T0. */
const reachCode = async (handlers: WelcomeFlowHandlers, email = "seth@usemingla.com") => {
  await mount(handlers);
  await step((f) => f.startEmail());
  await step((f) => f.setEmail(email));
  await step((f) => f.sendCode());
  expect(flow().step).toBe("code");
};

const rejected = () =>
  Promise.resolve({ error: new AuthFlowError("code_rejected", "That code didn't match or has expired. Try again.") });

beforeEach(() => {
  jest.useFakeTimers();
  clock = T0;
  fireMock.mockClear();
  reportMock.mockClear();
});

afterEach(async () => {
  if (renderer) {
    const current = renderer;
    await act(async () => {
      current.unmount();
    });
    renderer = null;
  }
  jest.useRealTimers();
});

describe("#4764 F2 Send code", () => {
  test("does nothing for a half address, sends once for a whole one", async () => {
    const handlers = makeHandlers();
    await mount(handlers);
    await step((f) => f.startEmail());
    await step((f) => f.setEmail("seth@"));
    expect(flow().emailSendable).toBe(false);
    await step((f) => f.sendCode());
    expect(handlers.onEmailSignIn).not.toHaveBeenCalled();
    expect(flow().step).toBe("email");
    expect(flow().emailHint).toBe(true);

    await step((f) => f.setEmail("seth@usemingla.com"));
    expect(flow().emailSendable).toBe(true);
    await step((f) => f.sendCode());
    expect(handlers.onEmailSignIn).toHaveBeenCalledTimes(1);
    expect(handlers.onEmailSignIn).toHaveBeenCalledWith("seth@usemingla.com");
    expect(flow().step).toBe("code");
  });

  test("two taps in one tick send once", async () => {
    const pending = deferred<Result>();
    const handlers = makeHandlers({ onEmailSignIn: jest.fn<WelcomeFlowHandlers["onEmailSignIn"]>(() => pending.promise) });
    await mount(handlers);
    await step((f) => f.startEmail());
    await step((f) => f.setEmail("seth@usemingla.com"));
    await act(async () => {
      const f = flow();
      const first = f.sendCode();
      const second = f.sendCode();
      pending.resolve({ error: null });
      await Promise.all([first, second]);
    });
    expect(handlers.onEmailSignIn).toHaveBeenCalledTimes(1);
  });
});

describe("#4764 verify", () => {
  test("fires once, on the sixth digit", async () => {
    const pending = deferred<Result>();
    const handlers = makeHandlers({ onVerifyEmailOtp: jest.fn<WelcomeFlowHandlers["onVerifyEmailOtp"]>(() => pending.promise) });
    await reachCode(handlers);
    await step((f) => f.setCode("12345"));
    expect(handlers.onVerifyEmailOtp).not.toHaveBeenCalled();
    await step((f) => f.setCode("12-34-56"));
    expect(flow().code).toBe("123456");
    expect(handlers.onVerifyEmailOtp).toHaveBeenCalledTimes(1);
    expect(handlers.onVerifyEmailOtp).toHaveBeenCalledWith("seth@usemingla.com", "123456");
    expect(flow().verifying).toBe(true);
    await step((f) => f.setCode("123456"));
    expect(handlers.onVerifyEmailOtp).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve({ error: null });
      await pending.promise;
    });
    expect(handlers.onVerifyEmailOtp).toHaveBeenCalledTimes(1);
  });

  test("a wrong code says codeWrong and clears the code", async () => {
    const handlers = makeHandlers({ onVerifyEmailOtp: jest.fn<WelcomeFlowHandlers["onVerifyEmailOtp"]>(rejected) });
    await reachCode(handlers);
    await step((f) => f.setCode("111111"));
    expect(flow().notice).toEqual({ key: "codeWrong", tone: "error" });
    expect(flow().code).toBe("");
    expect(flow().verifying).toBe(false);
    expect(flow().step).toBe("code");
  });

  test("a rejected code past its lifetime says codeExpired", async () => {
    const handlers = makeHandlers({ onVerifyEmailOtp: jest.fn<WelcomeFlowHandlers["onVerifyEmailOtp"]>(rejected) });
    await reachCode(handlers);
    await advanceTo(T0 + EMAIL_CODE_LIFETIME_MS);
    await step((f) => f.setCode("111111"));
    expect(flow().notice).toEqual({ key: "codeExpired", tone: "error", action: "sendNewCode" });
  });
});

describe("#4764 follow-up: Send a new code never waits for the countdown (Seth, 7653917460)", () => {
  test("N-1 during the Resend countdown resendCode is held but sendNewCode sends", async () => {
    const handlers = makeHandlers();
    await reachCode(handlers);
    expect(flow().resendSecondsLeft).toBeGreaterThan(0);
    await step((f) => f.resendCode());
    expect(handlers.onEmailSignIn).toHaveBeenCalledTimes(1);
    await step((f) => f.sendNewCode());
    expect(handlers.onEmailSignIn).toHaveBeenCalledTimes(2);
    expect(handlers.onEmailSignIn).toHaveBeenLastCalledWith("seth@usemingla.com");
    expect(flow().step).toBe("code");
  });

  test("N-2 from the expired note: a new code restarts the lifetime (expired -> wrong)", async () => {
    const handlers = makeHandlers({ onVerifyEmailOtp: jest.fn<WelcomeFlowHandlers["onVerifyEmailOtp"]>(rejected) });
    await reachCode(handlers);
    await advanceTo(T0 + EMAIL_CODE_LIFETIME_MS);
    await step((f) => f.setCode("111111"));
    expect(flow().notice?.action).toBe("sendNewCode");
    await step((f) => f.sendNewCode());
    expect(handlers.onEmailSignIn).toHaveBeenCalledTimes(2);
    expect(flow().notice).toBeNull();
    await step((f) => f.setCode("222222"));
    expect(flow().notice).toEqual({ key: "codeWrong", tone: "error" });
  });

  test("N-4 a new code is not a sign-up start: no host_sign_up_started", async () => {
    const handlers = makeHandlers();
    await reachCode(handlers);
    fireMock.mockClear();
    await step((f) => f.sendNewCode());
    expect(handlers.onEmailSignIn).toHaveBeenCalledTimes(2);
    expect(fireMock).not.toHaveBeenCalled();
  });

  test("N-5 a code typed while the new code is sending is not checked, and no expired note outlives the send", async () => {
    let finishSend!: (value: { error: null }) => void;
    let calls = 0;
    const handlers = makeHandlers({
      onEmailSignIn: jest.fn<WelcomeFlowHandlers["onEmailSignIn"]>(() => {
        calls += 1;
        return calls === 1 ? Promise.resolve({ error: null }) : new Promise((resolve) => { finishSend = resolve; });
      }),
      onVerifyEmailOtp: jest.fn<WelcomeFlowHandlers["onVerifyEmailOtp"]>(rejected),
    });
    await reachCode(handlers);
    await advanceTo(T0 + EMAIL_CODE_LIFETIME_MS);
    await step((f) => f.setCode("111111"));
    expect(flow().notice?.key).toBe("codeExpired");
    expect(handlers.onVerifyEmailOtp).toHaveBeenCalledTimes(1);
    await step((f) => { void f.sendNewCode(); });
    expect(flow().sending).toBe(true);
    // The old code, typed (or autofilled) while the new one is on its way.
    await step((f) => f.setCode("222222"));
    expect(handlers.onVerifyEmailOtp).toHaveBeenCalledTimes(1);
    expect(flow().notice).toBeNull();
    await step(() => finishSend({ error: null }));
    expect(flow().sending).toBe(false);
    expect(flow().notice).toBeNull();
    expect(flow().code).toBe("");
  });

  test("N-8 a code ignored during a send that then fails leaves the field empty, and the next code verifies", async () => {
    let finishSend!: (value: { error: AuthFlowError }) => void;
    let calls = 0;
    const handlers = makeHandlers({
      onEmailSignIn: jest.fn<WelcomeFlowHandlers["onEmailSignIn"]>(() => {
        calls += 1;
        return calls === 1 ? Promise.resolve({ error: null }) : new Promise((resolve) => { finishSend = resolve as never; });
      }),
      onVerifyEmailOtp: jest.fn<WelcomeFlowHandlers["onVerifyEmailOtp"]>(rejected),
    });
    await reachCode(handlers);
    await step((f) => { void f.sendNewCode(); });
    await step((f) => f.setCode("222222"));
    expect(handlers.onVerifyEmailOtp).not.toHaveBeenCalled();
    expect(flow().code).toBe("");
    await step(() => finishSend({ error: new AuthFlowError("offline", "offline") }));
    expect(flow().notice).toEqual({ key: "offline", tone: "error" });
    expect(flow().code).toBe("");
    await step((f) => f.setCode("333333"));
    expect(handlers.onVerifyEmailOtp).toHaveBeenCalledTimes(1);
  });

  test("N-6 a successful send clears a note that appeared while it ran", async () => {
    let finishSend!: (value: { error: null }) => void;
    let calls = 0;
    const handlers = makeHandlers({
      onEmailSignIn: jest.fn<WelcomeFlowHandlers["onEmailSignIn"]>(() => {
        calls += 1;
        return calls === 1 ? Promise.resolve({ error: null }) : new Promise((resolve) => { finishSend = resolve; });
      }),
    });
    await reachCode(handlers);
    await step((f) => { void f.sendNewCode(); });
    await step((f) => f.setNotice({ key: "offline", tone: "error" }));
    await step(() => finishSend({ error: null }));
    expect(flow().notice).toBeNull();
  });

  test.each([
    [599_999, "codeWrong"],
    [600_000, "codeExpired"],
    [900_000, "codeExpired"],
  ])("N-7 a code %i ms old reads %s (absolute times, production's 600 s)", async (age, key) => {
    const handlers = makeHandlers({ onVerifyEmailOtp: jest.fn<WelcomeFlowHandlers["onVerifyEmailOtp"]>(rejected) });
    await reachCode(handlers);
    await advanceTo(T0 + (age as number));
    await step((f) => f.setCode("111111"));
    expect(flow().notice?.key).toBe(key);
  });

  test("N-3 a refused new code is never silent: the server's answer shows", async () => {
    let calls = 0;
    const handlers = makeHandlers({
      onEmailSignIn: jest.fn<WelcomeFlowHandlers["onEmailSignIn"]>(() => {
        calls += 1;
        return Promise.resolve({ error: calls === 1 ? null : new AuthFlowError("rate_limited", "rate limited") });
      }),
    });
    await reachCode(handlers);
    await step((f) => f.sendNewCode());
    expect(handlers.onEmailSignIn).toHaveBeenCalledTimes(2);
    expect(flow().notice).toEqual({ key: "rateLimited", tone: "error" });
  });
});

describe("#4764 F3 which send counts", () => {
  test("a successful resend restarts the lifetime (expired -> wrong)", async () => {
    const handlers = makeHandlers({ onVerifyEmailOtp: jest.fn<WelcomeFlowHandlers["onVerifyEmailOtp"]>(rejected) });
    await reachCode(handlers);
    await advanceTo(T0 + EMAIL_CODE_LIFETIME_MS + 1);
    await step((f) => f.setCode("111111"));
    expect(flow().notice?.key).toBe("codeExpired");
    await step((f) => f.resendCode());
    expect(handlers.onEmailSignIn).toHaveBeenCalledTimes(2);
    await step((f) => f.setCode("222222"));
    expect(flow().notice).toEqual({ key: "codeWrong", tone: "error" });
  });

  test("a failed resend does not (still expired)", async () => {
    let calls = 0;
    const handlers = makeHandlers({
      onEmailSignIn: jest.fn<WelcomeFlowHandlers["onEmailSignIn"]>(() => {
        calls += 1;
        return Promise.resolve({ error: calls === 1 ? null : new AuthFlowError("offline", "offline") });
      }),
      onVerifyEmailOtp: jest.fn<WelcomeFlowHandlers["onVerifyEmailOtp"]>(rejected),
    });
    await reachCode(handlers);
    await advanceTo(T0 + EMAIL_CODE_LIFETIME_MS + 1);
    await step((f) => f.resendCode());
    expect(handlers.onEmailSignIn).toHaveBeenCalledTimes(2);
    expect(flow().notice).toEqual({ key: "offline", tone: "error" });
    await step((f) => f.setCode("222222"));
    expect(flow().notice).toEqual({ key: "codeExpired", tone: "error", action: "sendNewCode" });
  });
});

describe("#4764 resend hold", () => {
  test("the hold is 60 s", () => {
    expect(RESEND_COOLDOWN_MS).toBe(60_000);
  });

  test("blocked while seconds are left, allowed at 60 s", async () => {
    const handlers = makeHandlers();
    await reachCode(handlers);
    expect(flow().resendSecondsLeft).toBe(60);
    await advanceTo(T0 + 1_000);
    expect(flow().resendSecondsLeft).toBe(59);
    await step((f) => f.resendCode());
    expect(handlers.onEmailSignIn).toHaveBeenCalledTimes(1);
    await advanceTo(T0 + 59_000);
    expect(flow().resendSecondsLeft).toBe(1);
    await step((f) => f.resendCode());
    expect(handlers.onEmailSignIn).toHaveBeenCalledTimes(1);
    await advanceTo(T0 + 60_000);
    expect(flow().resendSecondsLeft).toBe(0);
    await step((f) => f.resendCode());
    expect(handlers.onEmailSignIn).toHaveBeenCalledTimes(2);
    expect(flow().resendSecondsLeft).toBe(60);
  });
});

describe("#4764 back", () => {
  test("code -> email -> choices -> false", async () => {
    const handlers = makeHandlers();
    await reachCode(handlers);
    let result: boolean | undefined;
    await step((f) => {
      result = f.back();
    });
    expect(result).toBe(true);
    expect(flow().step).toBe("email");
    expect(flow().email).toBe("seth@usemingla.com");
    await step((f) => {
      result = f.back();
    });
    expect(result).toBe(true);
    expect(flow().step).toBe("choices");
    await step((f) => {
      result = f.back();
    });
    expect(result).toBe(false);
    expect(flow().step).toBe("choices");
  });
});

describe("#4764 F5 provider failures show inline", () => {
  test("cancelled -> the neutral cancelled note", async () => {
    const handlers = makeHandlers({
      onGoogleSignIn: jest.fn<WelcomeFlowHandlers["onGoogleSignIn"]>(() =>
        Promise.resolve({ error: new AuthFlowError("cancelled", "Sign-in cancelled") }),
      ),
    });
    await mount(handlers);
    await step((f) => f.signInWith("google"));
    expect(flow().notice).toEqual({ key: "cancelled", tone: "neutral" });
    expect(flow().providerBusy).toBeNull();
  });

  test("provider_failed returned (native) -> providerFailed", async () => {
    const handlers = makeHandlers({
      onAppleSignIn: jest.fn<WelcomeFlowHandlers["onAppleSignIn"]>(() =>
        Promise.resolve({ error: new AuthFlowError("provider_failed", "Apple refused") }),
      ),
    });
    await mount(handlers);
    await step((f) => f.signInWith("apple"));
    expect(handlers.onAppleSignIn).toHaveBeenCalledTimes(1);
    expect(flow().notice).toEqual({ key: "providerFailed", tone: "error" });
  });

  test("a thrown failure -> providerFailed", async () => {
    const handlers = makeHandlers({
      onGoogleSignIn: jest.fn<WelcomeFlowHandlers["onGoogleSignIn"]>(() => Promise.reject(new Error("boom"))),
    });
    await mount(handlers);
    await step((f) => f.signInWith("google"));
    expect(flow().notice).toEqual({ key: "providerFailed", tone: "error" });
  });

  test("a void result (web redirect started) shows nothing", async () => {
    const handlers = makeHandlers({
      onGoogleSignIn: jest.fn<WelcomeFlowHandlers["onGoogleSignIn"]>(() => Promise.resolve()),
    });
    await mount(handlers);
    await step((f) => f.signInWith("google"));
    expect(flow().notice).toBeNull();
  });
});

describe("#4764 sign-up started (#4238 W3-4)", () => {
  test("once per provider tap", async () => {
    const handlers = makeHandlers();
    await mount(handlers);
    await step((f) => f.signInWith("google"));
    expect(fireMock).toHaveBeenCalledTimes(1);
    await step((f) => f.signInWith("apple"));
    expect(fireMock).toHaveBeenCalledTimes(2);
  });

  test("once on the first send, not on resend, not on a half address", async () => {
    const handlers = makeHandlers();
    await mount(handlers);
    await step((f) => f.startEmail());
    await step((f) => f.setEmail("seth@"));
    await step((f) => f.sendCode());
    expect(fireMock).not.toHaveBeenCalled();
    await step((f) => f.setEmail("seth@usemingla.com"));
    await step((f) => f.sendCode());
    expect(fireMock).toHaveBeenCalledTimes(1);
    await advanceTo(T0 + RESEND_COOLDOWN_MS);
    await step((f) => f.resendCode());
    expect(handlers.onEmailSignIn).toHaveBeenCalledTimes(2);
    expect(fireMock).toHaveBeenCalledTimes(1);
  });
});

describe("#4764 #4677 reportedAuthCode", () => {
  test.each([
    [new AuthFlowError("rate_limited", "x"), "rate_limited"],
    [new AuthFlowError("code_rejected", "x"), "code_rejected"],
    [new AuthFlowError("offline", "x"), "offline"],
    [new AuthFlowError("unknown", "x"), "auth_unknown"],
    [new AuthFlowError("unknown", "x", { cause: { code: "unexpected_failure" } }), "auth_unexpected_failure"],
    [new AuthFlowError("unknown", "x", { cause: { code: "Over_Something_42" } }), "auth_over_something_42"],
    [new AuthFlowError("unknown", "x", { cause: { code: "has spaces" } }), "auth_unknown"],
    [new AuthFlowError("unknown", "x", { cause: { code: "a" } }), "auth_unknown"],
    [new AuthFlowError("unknown", "x", { cause: { code: "x".repeat(49) } }), "auth_unknown"],
    [new AuthFlowError("unknown", "x", { cause: { code: 500 } }), "auth_unknown"],
    [new AuthFlowError("unknown", "x", { cause: "unexpected_failure" }), "auth_unknown"],
    [Object.assign(new Error("supabase"), { code: "session_not_found" }), "auth_session_not_found"],
    [new Error("plain"), "auth_unknown"],
    [null, "auth_unknown"],
    ["text", "auth_unknown"],
  ] as [unknown, string][])("%p -> %s", (error, code) => {
    expect(reportedAuthCode(error)).toBe(code);
  });

  test("an unmapped failure never reads as a Postgres code", () => {
    for (const error of [new AuthFlowError("unknown", "x"), new Error("plain"), undefined]) {
      expect(reportedAuthCode(error)).not.toMatch(/^pg_/);
    }
  });
});

describe("#4764 #4677 reportEmailCodeFailure", () => {
  test.each([
    ["send", new AuthFlowError("rate_limited", "x"), "sign_in_send_code", "rate_limited", false],
    ["resend", new AuthFlowError("rate_limited", "x"), "sign_in_resend_code", "rate_limited", false],
    ["verify", new AuthFlowError("rate_limited", "x"), "sign_in_verify_code", "rate_limited", false],
    ["send", new Error("plain"), "sign_in_send_code", "auth_unknown", true],
    ["resend", new Error("plain"), "sign_in_resend_code", "auth_unknown", true],
    ["verify", new Error("plain"), "sign_in_verify_code", "auth_unknown", true],
    ["send", new AuthFlowError("unknown", "x"), "sign_in_send_code", "auth_unknown", true],
    [
      "verify",
      new AuthFlowError("unknown", "x", { cause: { code: "unexpected_failure" } }),
      "sign_in_verify_code",
      "auth_unexpected_failure",
      true,
    ],
  ] as ["send" | "resend" | "verify", Error, string, string, boolean][])(
    "%s %p -> reported on %s as %s",
    (action, error, screen, code, hostSeesReference) => {
      const body = reportEmailCodeFailure(error, action, "Try again.");
      expect(reportMock).toHaveBeenCalledTimes(1);
      expect(reportMock).toHaveBeenCalledWith({ cause: error, screen, fallback: "Try again.", code });
      // A rate limit is reported but its own note says it all (no reference).
      expect(body).toBe(hostSeesReference ? told("Try again.") : null);
    },
  );

  test.each([["code_rejected"], ["offline"], ["email_invalid"], ["code_format"], ["cancelled"]] as [AuthFlowErrorCode][])(
    "%s is not reported and has no reference body",
    (code) => {
      expect(reportEmailCodeFailure(new AuthFlowError(code, "x"), "verify", "Try again.")).toBeNull();
      expect(reportMock).not.toHaveBeenCalled();
    },
  );

  test("in the flow: a wrong code is not reported, a rate limit is", async () => {
    let verifyError: Error = new AuthFlowError("code_rejected", "x");
    const handlers = makeHandlers({
      onVerifyEmailOtp: jest.fn<WelcomeFlowHandlers["onVerifyEmailOtp"]>(() => Promise.resolve({ error: verifyError })),
    });
    await reachCode(handlers);
    await step((f) => f.setCode("111111"));
    expect(reportMock).not.toHaveBeenCalled();
    verifyError = new AuthFlowError("rate_limited", "x");
    await step((f) => f.setCode("222222"));
    expect(reportMock).toHaveBeenCalledTimes(1);
    expect(reportMock.mock.calls[0][0]).toMatchObject({ screen: "sign_in_verify_code", code: "rate_limited" });
    expect(flow().notice).toEqual({ key: "rateLimited", tone: "error" });
  });

  test("in the flow: an unmapped verify failure's note carries the reference body", async () => {
    const error = new AuthFlowError("unknown", "x", { cause: { code: "unexpected_failure" } });
    const handlers = makeHandlers({
      onVerifyEmailOtp: jest.fn<WelcomeFlowHandlers["onVerifyEmailOtp"]>(() => Promise.resolve({ error })),
    });
    await reachCode(handlers);
    await step((f) => f.setCode("111111"));
    expect(reportMock).toHaveBeenCalledWith({
      cause: error,
      screen: "sign_in_verify_code",
      fallback: "Try again.",
      code: "auth_unexpected_failure",
    });
    expect(flow().notice).toEqual({ key: "verifyFailed", tone: "error", body: told("Try again.") });
  });

  test("in the flow: a thrown verify failure is reported and carries the body", async () => {
    const handlers = makeHandlers({
      onVerifyEmailOtp: jest.fn<WelcomeFlowHandlers["onVerifyEmailOtp"]>(() => Promise.reject(new Error("boom"))),
    });
    await reachCode(handlers);
    await step((f) => f.setCode("111111"));
    expect(reportMock).toHaveBeenCalledTimes(1);
    expect(reportMock.mock.calls[0][0]).toMatchObject({ screen: "sign_in_verify_code", code: "auth_unknown" });
    expect(flow().notice).toEqual({ key: "verifyFailed", tone: "error", body: told("Try again.") });
    expect(flow().verifying).toBe(false);
  });

  test("in the flow: an unmapped send failure carries the sendFailed body; a resend one its own screen", async () => {
    let calls = 0;
    const handlers = makeHandlers({
      onEmailSignIn: jest.fn<WelcomeFlowHandlers["onEmailSignIn"]>(() => {
        calls += 1;
        return Promise.resolve({ error: calls === 2 ? null : new Error("plain") });
      }),
    });
    await mount(handlers);
    await step((f) => f.startEmail());
    await step((f) => f.setEmail("seth@usemingla.com"));
    await step((f) => f.sendCode());
    expect(flow().step).toBe("email");
    expect(flow().notice).toEqual({ key: "sendFailed", tone: "error", body: told("Try again.") });
    expect(reportMock.mock.calls[0][0]).toMatchObject({ screen: "sign_in_send_code", code: "auth_unknown" });
    await step((f) => f.sendCode());
    expect(flow().step).toBe("code");
    await advanceTo(T0 + RESEND_COOLDOWN_MS);
    await step((f) => f.resendCode());
    expect(reportMock).toHaveBeenCalledTimes(2);
    expect(reportMock.mock.calls[1][0]).toMatchObject({ screen: "sign_in_resend_code", code: "auth_unknown" });
    expect(flow().notice?.body).toBe(told("Try again."));
  });
});

describe("#4764 F13 showStep", () => {
  const show = async (target: "choices" | "email" | "code") => {
    let shown: string | undefined;
    await step((f) => {
      shown = f.showStep(target);
    });
    return shown;
  };

  test("the code step needs a code: with nothing sent it shows the email step", async () => {
    await mount(makeHandlers());
    expect(await show("code")).toBe("email");
    expect(flow().step).toBe("email");
  });

  test("the code step needs the address the code went to", async () => {
    await reachCode(makeHandlers());
    expect(await show("email")).toBe("email");
    await step((f) => f.setEmail("other@usemingla.com"));
    expect(await show("code")).toBe("email");
    expect(flow().step).toBe("email");
    await step((f) => f.setEmail("seth@usemingla.com"));
    expect(await show("code")).toBe("code");
    expect(flow().step).toBe("code");
  });

  test("a failed send to a new address does not unlock the code step for it", async () => {
    let calls = 0;
    const handlers = makeHandlers({
      onEmailSignIn: jest.fn<WelcomeFlowHandlers["onEmailSignIn"]>(() => {
        calls += 1;
        return Promise.resolve({ error: calls === 1 ? null : new AuthFlowError("offline", "x") });
      }),
    });
    await reachCode(handlers);
    await show("email");
    await step((f) => f.setEmail("other@usemingla.com"));
    await step((f) => f.sendCode());
    expect(flow().step).toBe("email");
    expect(await show("code")).toBe("email");
  });

  test("leaving the code step clears the digits and the note; choices too", async () => {
    const handlers = makeHandlers({ onVerifyEmailOtp: jest.fn<WelcomeFlowHandlers["onVerifyEmailOtp"]>(rejected) });
    await reachCode(handlers);
    await step((f) => f.setCode("111111"));
    expect(flow().notice?.key).toBe("codeWrong");
    await step((f) => f.setCode("123"));
    expect(await show("email")).toBe("email");
    expect(flow().code).toBe("");
    expect(flow().notice).toBeNull();
    expect(await show("code")).toBe("code");
    await step((f) => f.setCode("45"));
    expect(await show("choices")).toBe("choices");
    expect(flow().code).toBe("");
    expect(flow().email).toBe("seth@usemingla.com");
  });

  test("nothing moves while the code is being checked", async () => {
    const pending = deferred<Result>();
    const handlers = makeHandlers({ onVerifyEmailOtp: jest.fn<WelcomeFlowHandlers["onVerifyEmailOtp"]>(() => pending.promise) });
    await reachCode(handlers);
    await step((f) => f.setCode("123456"));
    expect(flow().verifying).toBe(true);
    for (const target of ["choices", "email", "code"] as const) {
      expect(await show(target)).toBe("code");
      expect(flow().step).toBe("code");
      expect(flow().code).toBe("123456");
    }
    await act(async () => {
      pending.resolve({ error: null });
      await pending.promise;
    });
  });
});

describe("#4764 F13 onCodeVerified", () => {
  test("called once when the code is accepted", async () => {
    const onCodeVerified = jest.fn();
    const handlers = { ...makeHandlers(), onCodeVerified };
    await reachCode(handlers);
    await step((f) => f.setCode("123456"));
    expect(handlers.onVerifyEmailOtp).toHaveBeenCalledTimes(1);
    expect(onCodeVerified).toHaveBeenCalledTimes(1);
    // The screen keeps "Signing you in…" until the route moves on.
    expect(flow().verifying).toBe(true);
  });

  test("not before the server has answered", async () => {
    const pending = deferred<Result>();
    const onCodeVerified = jest.fn();
    const handlers = {
      ...makeHandlers({ onVerifyEmailOtp: jest.fn<WelcomeFlowHandlers["onVerifyEmailOtp"]>(() => pending.promise) }),
      onCodeVerified,
    };
    await reachCode(handlers);
    await step((f) => f.setCode("123456"));
    expect(onCodeVerified).not.toHaveBeenCalled();
    await act(async () => {
      pending.resolve({ error: null });
      await pending.promise;
    });
    expect(onCodeVerified).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["returned", () => Promise.resolve({ error: new AuthFlowError("code_rejected", "x") })],
    ["thrown", () => Promise.reject(new Error("boom"))],
  ] as [string, () => Promise<Result>][])("never on a %s failure", async (_label, impl) => {
    const onCodeVerified = jest.fn();
    const handlers = { ...makeHandlers({ onVerifyEmailOtp: jest.fn<WelcomeFlowHandlers["onVerifyEmailOtp"]>(impl) }), onCodeVerified };
    await reachCode(handlers);
    await step((f) => f.setCode("111111"));
    expect(onCodeVerified).not.toHaveBeenCalled();
  });

  test("optional: a success without it still works", async () => {
    await reachCode(makeHandlers());
    await step((f) => f.setCode("123456"));
    expect(flow().verifying).toBe(true);
    expect(flow().notice).toBeNull();
  });
});

describe("#4764 PR review: a late Send code answer after leaving the step", () => {
  /** Starts Send code on the email step and leaves its answer pending. */
  const startPendingSend = async () => {
    const pending = deferred<Result>();
    const handlers = makeHandlers({ onEmailSignIn: jest.fn<WelcomeFlowHandlers["onEmailSignIn"]>(() => pending.promise) });
    await mount(handlers);
    await step((f) => f.startEmail());
    await step((f) => f.setEmail("seth@usemingla.com"));
    let sending!: Promise<void>;
    await act(async () => {
      sending = flow().sendCode();
    });
    expect(flow().sending).toBe(true);
    const answer = async (result: Result) => {
      await act(async () => {
        pending.resolve(result);
        await sending;
      });
    };
    return { handlers, answer };
  };

  test("control: staying on the email step, the answer opens the code step", async () => {
    const { answer } = await startPendingSend();
    await answer({ error: null });
    expect(flow().step).toBe("code");
  });

  test("back to the choices: a late success keeps the choices", async () => {
    const { answer } = await startPendingSend();
    await step((f) => f.back());
    expect(flow().step).toBe("choices");
    await answer({ error: null });
    expect(flow().step).toBe("choices");
    expect(flow().sending).toBe(false);
  });

  test("leave and come back to the email step: a late success keeps the email step", async () => {
    const { answer } = await startPendingSend();
    await step((f) => f.back());
    await step((f) => f.startEmail());
    expect(flow().step).toBe("email");
    await answer({ error: null });
    expect(flow().step).toBe("email");
    expect(flow().email).toBe("seth@usemingla.com");
    expect(flow().sending).toBe(false);
  });

  test("the left step's code is not remembered: Forward to the code step still needs a send", async () => {
    const { answer } = await startPendingSend();
    await step((f) => f.back());
    await answer({ error: null });
    let shown: string | undefined;
    await step((f) => {
      shown = f.showStep("code");
    });
    expect(shown).toBe("email");
  });

  test("a late failure after leaving shows no notice", async () => {
    const { answer } = await startPendingSend();
    await step((f) => f.back());
    await answer({ error: new Error("boom") });
    expect(flow().step).toBe("choices");
    expect(flow().notice).toBeNull();
  });

  test("re-showing the same step is not leaving it: the answer still opens the code step", async () => {
    const { answer } = await startPendingSend();
    await step((f) => {
      f.showStep("email");
    });
    await answer({ error: null });
    expect(flow().step).toBe("code");
  });

  test("Resend, then Change email: a late success keeps the email step", async () => {
    const pending = deferred<Result>();
    const onEmailSignIn = jest
      .fn<WelcomeFlowHandlers["onEmailSignIn"]>()
      .mockImplementationOnce(ok)
      .mockImplementationOnce(() => pending.promise);
    const handlers = makeHandlers({ onEmailSignIn });
    await reachCode(handlers);
    await advanceTo(T0 + 61_000);
    let resending!: Promise<void>;
    await act(async () => {
      resending = flow().resendCode();
    });
    expect(onEmailSignIn).toHaveBeenCalledTimes(2);
    await step((f) => f.changeEmail());
    expect(flow().step).toBe("email");
    await act(async () => {
      pending.resolve({ error: null });
      await resending;
    });
    expect(flow().step).toBe("email");
  });

  test("after the dropped answer, Send code works again", async () => {
    const pending = deferred<Result>();
    const onEmailSignIn = jest
      .fn<WelcomeFlowHandlers["onEmailSignIn"]>()
      .mockImplementationOnce(() => pending.promise)
      .mockImplementation(ok);
    await mount(makeHandlers({ onEmailSignIn }));
    await step((f) => f.startEmail());
    await step((f) => f.setEmail("seth@usemingla.com"));
    let sending!: Promise<void>;
    await act(async () => {
      sending = flow().sendCode();
    });
    await step((f) => f.back());
    await step((f) => f.startEmail());
    await act(async () => {
      pending.resolve({ error: null });
      await sending;
    });
    await step((f) => f.sendCode());
    expect(onEmailSignIn).toHaveBeenCalledTimes(2);
    expect(flow().step).toBe("code");
  });
});
