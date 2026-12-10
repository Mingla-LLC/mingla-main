// MINGLA-INVARIANT: I-4764-WELCOME-FLOW | issue #4764 | The sign-in flow sends a code only for a sendable address and only once per tap, verifies once on the sixth digit, tells wrong from expired by the latest successful send, holds resend for 60 s, and shows every provider failure inline.
// @ts-nocheck -- react-test-renderer ships no types here (same harness as issue_4420_sign_in_errors_web).
/**
 * #4764 Phase 1 — `useWelcomeFlow` is the whole sign-in state machine behind
 * the rebuilt screen. It is mounted here in a tiny host component with
 * react-test-renderer (react-native mocked down to `Keyboard`, the house
 * harness), with an injected clock so the 60 s resend hold and the one-hour
 * code lifetime are exact.
 *
 * fails-on-revert: F2 (send with a half address), the double-tap guard, the
 * one-shot verify, F3 (wrong vs expired, and which send counts), the resend
 * hold, F5 (provider errors inline), the sign-up-started analytics, and the
 * #4677 report rules each have a test that goes red.
 */
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

jest.mock("react-native", () => ({ Keyboard: { dismiss: jest.fn() } }));
jest.mock("../../../../utils/hapticFeedback", () => ({ HapticFeedback: { buttonPress: jest.fn() } }));
jest.mock("../../../../analytics/webAnalytics", () => ({ fireHostSignUpStarted: jest.fn() }));
jest.mock("../../../../utils/paidPublishGuards", () => ({ describeReportedError: jest.fn(() => "") }));

import { fireHostSignUpStarted } from "../../../../analytics/webAnalytics";
import { describeReportedError } from "../../../../utils/paidPublishGuards";
import { AuthFlowError, type AuthFlowErrorCode } from "../../../../utils/authFlowError";
import { EMAIL_CODE_LIFETIME_MS } from "../welcomeNotices";
import {
  RESEND_COOLDOWN_MS,
  reportEmailCodeFailure,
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

describe("#4764 #4677 reportEmailCodeFailure", () => {
  test.each([
    ["send", new AuthFlowError("rate_limited", "x"), "sign_in_send_code", "rate_limited"],
    ["resend", new AuthFlowError("rate_limited", "x"), "sign_in_resend_code", "rate_limited"],
    ["verify", new AuthFlowError("rate_limited", "x"), "sign_in_verify_code", "rate_limited"],
    ["send", new Error("plain"), "sign_in_send_code", undefined],
    ["resend", new Error("plain"), "sign_in_resend_code", undefined],
    ["verify", new Error("plain"), "sign_in_verify_code", undefined],
    ["send", new AuthFlowError("unknown", "x"), "sign_in_send_code", undefined],
  ] as ["send" | "resend" | "verify", Error, string, string | undefined][])(
    "%s %p -> reported as %s",
    (action, error, screen, code) => {
      reportEmailCodeFailure(error, action);
      expect(reportMock).toHaveBeenCalledTimes(1);
      expect(reportMock).toHaveBeenCalledWith({ cause: error, screen, fallback: "", code });
    },
  );

  test.each([["code_rejected"], ["offline"], ["email_invalid"], ["code_format"], ["cancelled"]] as [AuthFlowErrorCode][])(
    "%s is not reported",
    (code) => {
      reportEmailCodeFailure(new AuthFlowError(code, "x"), "verify");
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
});
