/**
 * #4764 Phase 1 — the sign-in steps as one hook: choices → email → code, the
 * resend timer, the one notice the screen shows, and Android back (F8).
 * The screen components only render what this returns.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard } from "react-native";

import { authFlowErrorCode } from "../../../utils/authFlowError";
import { HapticFeedback } from "../../../utils/hapticFeedback";
import { describeReportedError } from "../../../utils/paidPublishGuards";
// #4238 W3-4: host web sign-up started (browser only; a no-op on native).
import { fireHostSignUpStarted } from "../../../analytics/webAnalytics";
import {
  isSendableEmail,
  noticeForFailure,
  type WelcomeNotice,
  type WelcomeStep,
} from "./welcomeNotices";

export const RESEND_COOLDOWN_MS = 60_000;

/**
 * #4677 — an email-code failure engineering must hear about: a rate limit
 * (a project-wide email cap locks every host out) or a reason nobody mapped.
 * The screen still shows its own note; this only reports.
 */
export function reportEmailCodeFailure(error: unknown, action: "send" | "resend" | "verify"): void {
  const code = authFlowErrorCode(error);
  if (code !== "rate_limited" && code !== "unknown" && code !== null) return;
  const reported = code === "rate_limited" ? "rate_limited" : undefined;
  if (action === "send") {
    describeReportedError({ cause: error, screen: "sign_in_send_code", fallback: "", code: reported });
  } else if (action === "resend") {
    describeReportedError({ cause: error, screen: "sign_in_resend_code", fallback: "", code: reported });
  } else {
    describeReportedError({ cause: error, screen: "sign_in_verify_code", fallback: "", code: reported });
  }
}

type AuthResult = void | { error: Error | null };

export type WelcomeFlowHandlers = {
  onGoogleSignIn: () => Promise<AuthResult>;
  onAppleSignIn: () => Promise<AuthResult>;
  onEmailSignIn: (email: string) => Promise<{ error: Error | null }>;
  onVerifyEmailOtp: (email: string, code: string) => Promise<{ error: Error | null }>;
};

export type ProviderKind = "apple" | "google";

export type WelcomeFlow = {
  step: WelcomeStep;
  email: string;
  emailSendable: boolean;
  /** Show "Check the email address." under the field (after it lost focus). */
  emailHint: boolean;
  code: string;
  sending: boolean;
  verifying: boolean;
  providerBusy: ProviderKind | null;
  notice: WelcomeNotice | null;
  resendSecondsLeft: number;
  setNotice: (notice: WelcomeNotice | null) => void;
  signInWith: (kind: ProviderKind) => Promise<void>;
  startEmail: () => void;
  setEmail: (value: string) => void;
  blurEmail: () => void;
  sendCode: () => Promise<void>;
  setCode: (value: string) => void;
  resendCode: () => Promise<void>;
  changeEmail: () => void;
  /** Go one step back. Returns false on the first step (nothing to undo). */
  back: () => boolean;
  /** Jump to a step (web history). The code step needs an email in memory. */
  showStep: (step: WelcomeStep) => void;
};

export function useWelcomeFlow(
  handlers: WelcomeFlowHandlers,
  now: () => number = Date.now,
): WelcomeFlow {
  const [step, setStep] = useState<WelcomeStep>("choices");
  const [email, setEmailValue] = useState("");
  const [emailBlurred, setEmailBlurred] = useState(false);
  const [code, setCodeValue] = useState("");
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [providerBusy, setProviderBusy] = useState<ProviderKind | null>(null);
  const [notice, setNotice] = useState<WelcomeNotice | null>(null);
  const [codeSentAt, setCodeSentAt] = useState<number | null>(null);
  const [resendCooldownEnd, setResendCooldownEnd] = useState<number | null>(null);
  const [resendSecondsLeft, setResendSecondsLeft] = useState(0);
  const mountedRef = useRef(true);
  // Synchronous guards: two taps inside one render must not send twice.
  const sendingRef = useRef(false);
  const verifyingRef = useRef(false);
  const providerRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (resendCooldownEnd === null) {
      setResendSecondsLeft(0);
      return;
    }
    const tick = (): void => {
      const remaining = Math.max(0, Math.ceil((resendCooldownEnd - now()) / 1000));
      setResendSecondsLeft(remaining);
      if (remaining === 0) setResendCooldownEnd(null);
    };
    tick();
    const interval = setInterval(tick, 500);
    return () => clearInterval(interval);
  }, [resendCooldownEnd, now]);

  const emailSendable = isSendableEmail(email);

  const signInWith = useCallback(
    async (kind: ProviderKind): Promise<void> => {
      if (providerRef.current) return;
      providerRef.current = true;
      HapticFeedback.buttonPress();
      setProviderBusy(kind);
      setNotice(null);
      fireHostSignUpStarted();
      try {
        const result = await (kind === "apple" ? handlers.onAppleSignIn() : handlers.onGoogleSignIn());
        const error = result ? result.error : null;
        if (error && mountedRef.current) {
          setNotice(noticeForFailure(error, { action: "provider", codeSentAt: null, now: now() }));
        }
      } catch (error: unknown) {
        if (mountedRef.current) {
          setNotice(noticeForFailure(error, { action: "provider", codeSentAt: null, now: now() }));
        }
      } finally {
        providerRef.current = false;
        if (mountedRef.current) setProviderBusy(null);
      }
    },
    [handlers, now],
  );

  const startEmail = useCallback((): void => {
    HapticFeedback.buttonPress();
    setNotice(null);
    setEmailBlurred(false);
    setStep("email");
  }, []);

  const setEmail = useCallback((value: string): void => {
    setEmailValue(value);
    setNotice(null);
  }, []);

  const blurEmail = useCallback((): void => setEmailBlurred(true), []);

  const send = useCallback(
    async (action: "send" | "resend"): Promise<void> => {
      if (sendingRef.current) return;
      if (!isSendableEmail(email)) {
        setEmailBlurred(true);
        return;
      }
      sendingRef.current = true;
      HapticFeedback.buttonPress();
      setSending(true);
      setNotice(null);
      if (action === "send") fireHostSignUpStarted();
      try {
        const { error } = await handlers.onEmailSignIn(email);
        if (!mountedRef.current) return;
        if (error) {
          reportEmailCodeFailure(error, action);
          setNotice(noticeForFailure(error, { action, codeSentAt, now: now() }));
          return;
        }
        const sentAt = now();
        setCodeSentAt(sentAt);
        setResendCooldownEnd(sentAt + RESEND_COOLDOWN_MS);
        setCodeValue("");
        setStep("code");
      } finally {
        sendingRef.current = false;
        if (mountedRef.current) setSending(false);
      }
    },
    [codeSentAt, email, handlers, now],
  );

  const sendCode = useCallback(() => send("send"), [send]);

  const verify = useCallback(
    async (value: string): Promise<void> => {
      if (verifyingRef.current) return;
      verifyingRef.current = true;
      HapticFeedback.buttonPress();
      setVerifying(true);
      setNotice(null);
      let failed = false;
      try {
        const { error } = await handlers.onVerifyEmailOtp(email, value);
        if (error) {
          failed = true;
          reportEmailCodeFailure(error, "verify");
          if (mountedRef.current) {
            setNotice(noticeForFailure(error, { action: "verify", codeSentAt, now: now() }));
            setCodeValue("");
          }
        }
        // Success: AuthContext's SIGNED_IN listener sets the user and the route
        // moves on; the screen keeps showing "Signing you in…" until then.
      } catch (error: unknown) {
        failed = true;
        reportEmailCodeFailure(error, "verify");
        if (mountedRef.current) {
          setNotice(noticeForFailure(error, { action: "verify", codeSentAt, now: now() }));
          setCodeValue("");
        }
      } finally {
        verifyingRef.current = false;
        if (failed && mountedRef.current) setVerifying(false);
      }
    },
    [codeSentAt, email, handlers, now],
  );

  const setCode = useCallback(
    (value: string): void => {
      const digits = value.replace(/\D/g, "").slice(0, 6);
      setCodeValue(digits);
      if (digits.length > 0) setNotice(null);
      if (digits.length === 6) void verify(digits);
    },
    [verify],
  );

  const resendCode = useCallback(async (): Promise<void> => {
    if (resendSecondsLeft > 0) return;
    await send("resend");
  }, [resendSecondsLeft, send]);

  const changeEmail = useCallback((): void => {
    HapticFeedback.buttonPress();
    setNotice(null);
    setCodeValue("");
    setStep("email");
  }, []);

  const back = useCallback((): boolean => {
    if (verifyingRef.current) return true;
    if (step === "code") {
      setNotice(null);
      setCodeValue("");
      setStep("email");
      return true;
    }
    if (step === "email") {
      Keyboard.dismiss();
      setNotice(null);
      setStep("choices");
      return true;
    }
    return false;
  }, [step]);

  const showStep = useCallback(
    (next: WelcomeStep): void => {
      setNotice(null);
      if (next === "code" && !isSendableEmail(email)) {
        setStep("email");
        return;
      }
      if (next === "choices") Keyboard.dismiss();
      setStep(next);
    },
    [email],
  );

  return {
    step,
    email,
    emailSendable,
    emailHint: emailBlurred && email.trim() !== "" && !emailSendable,
    code,
    sending,
    verifying,
    providerBusy,
    notice,
    resendSecondsLeft,
    setNotice,
    signInWith,
    startEmail,
    setEmail,
    blurEmail,
    sendCode,
    setCode,
    resendCode,
    changeEmail,
    back,
    showStep,
  };
}
