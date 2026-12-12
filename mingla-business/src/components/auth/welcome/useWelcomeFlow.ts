/**
 * #4764 Phase 1 — the sign-in steps as one hook: choices → email → code, the
 * resend timer, the one notice the screen shows, and Android back (F8).
 * The screen components only render what this returns.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard } from "react-native";

import { AuthFlowError, authFlowErrorCode } from "../../../utils/authFlowError";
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
import { noticeBodyText } from "./welcomeCopy";

export const RESEND_COOLDOWN_MS = 60_000;

/**
 * The code a sign-in failure is reported under. AuthFlowError's own "unknown"
 * would read as a Postgres code (pg_unknown), so an unmapped failure carries
 * the Supabase reason it wrapped (`auth_<code>`), or `auth_unknown`.
 */
export function reportedAuthCode(error: unknown): string {
  const code = authFlowErrorCode(error);
  if (code !== null && code !== "unknown") return code;
  const cause = error instanceof AuthFlowError ? error.cause : error;
  const raw =
    cause !== null && typeof cause === "object" ? (cause as { code?: unknown }).code : undefined;
  return typeof raw === "string" && /^[A-Za-z0-9_]{2,48}$/.test(raw)
    ? `auth_${raw.toLowerCase()}`
    : "auth_unknown";
}

/**
 * #4677 — an email-code failure engineering must hear about: a rate limit
 * (a project-wide email cap locks every host out) or a reason nobody mapped.
 * Returns the body the host sees for an unmapped failure (the note's words
 * plus "We've told the team. Reference X."), so support can match it; null
 * when the screen's own note says it all.
 */
export function reportEmailCodeFailure(
  error: unknown,
  action: "send" | "resend" | "verify",
  fallback: string,
): string | null {
  const code = authFlowErrorCode(error);
  if (code !== "rate_limited" && code !== "unknown" && code !== null) return null;
  const screen =
    action === "send"
      ? "sign_in_send_code"
      : action === "resend"
        ? "sign_in_resend_code"
        : "sign_in_verify_code";
  const body = describeReportedError({ cause: error, screen, fallback, code: reportedAuthCode(error) });
  return code === "rate_limited" ? null : body;
}

type AuthResult = void | { error: Error | null };

export type WelcomeFlowHandlers = {
  onGoogleSignIn: () => Promise<AuthResult>;
  onAppleSignIn: () => Promise<AuthResult>;
  onEmailSignIn: (email: string) => Promise<{ error: Error | null }>;
  onVerifyEmailOtp: (email: string, code: string) => Promise<{ error: Error | null }>;
  /** The code was accepted (web: the screen takes its history entries back). */
  onCodeVerified?: () => void;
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
  /**
   * The expired note's Send a new code: sends a fresh code whatever the
   * Resend countdown says, so the host is never left waiting (Seth, #4764
   * 7653065561). The server's own send limit still answers (rateLimited).
   */
  sendNewCode: () => Promise<void>;
  changeEmail: () => void;
  /** Go one step back. Returns false on the first step (nothing to undo). */
  back: () => boolean;
  /**
   * Jump to a step (web history). Returns the step shown: nothing moves while
   * a code is being checked, and the code step needs the address the code
   * was sent to (else the email step).
   */
  showStep: (step: WelcomeStep) => WelcomeStep;
};

/** An unmapped failure's note carries the reference it was reported under. */
function withReference(
  notice: WelcomeNotice | null,
  error: unknown,
  action: "send" | "resend" | "verify",
): WelcomeNotice | null {
  const fallback = notice ? noticeBodyText(notice.key) : "";
  const body = reportEmailCodeFailure(error, action, fallback);
  return notice && body !== null ? { ...notice, body } : notice;
}

export function useWelcomeFlow(
  handlers: WelcomeFlowHandlers,
  now: () => number = Date.now,
): WelcomeFlow {
  const [step, setStepState] = useState<WelcomeStep>("choices");
  // Every real step change bumps stepVisit, so a send that started on one
  // visit to a step can tell the person has since left it (even if they came
  // back) and drop its late answer instead of forcing the code step open.
  const stepRef = useRef<WelcomeStep>("choices");
  const stepVisitRef = useRef(0);
  const setStep = useCallback((next: WelcomeStep): void => {
    if (next !== stepRef.current) {
      stepRef.current = next;
      stepVisitRef.current += 1;
    }
    setStepState(next);
  }, []);
  const [email, setEmailValue] = useState("");
  const [emailBlurred, setEmailBlurred] = useState(false);
  const [code, setCodeValue] = useState("");
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [providerBusy, setProviderBusy] = useState<ProviderKind | null>(null);
  const [notice, setNotice] = useState<WelcomeNotice | null>(null);
  const [codeSentAt, setCodeSentAt] = useState<number | null>(null);
  // The address the last code went to: the code step only ever verifies it.
  const [sentTo, setSentTo] = useState<string | null>(null);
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
  }, [setStep]);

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
      const visit = stepVisitRef.current;
      try {
        const { error } = await handlers.onEmailSignIn(email);
        if (!mountedRef.current) return;
        // The person left this step while the code was sending: its answer
        // no longer belongs on screen (a code may still arrive; Send code on
        // the email step sends a fresh one).
        if (stepVisitRef.current !== visit) return;
        if (error) {
          setNotice(withReference(noticeForFailure(error, { action, codeSentAt, now: now() }), error, action));
          return;
        }
        const sentAt = now();
        // A fresh code: no earlier note about the old one may stay up.
        setNotice(null);
        setSentTo(email);
        setCodeSentAt(sentAt);
        setResendCooldownEnd(sentAt + RESEND_COOLDOWN_MS);
        setCodeValue("");
        setStep("code");
      } finally {
        sendingRef.current = false;
        if (mountedRef.current) setSending(false);
      }
    },
    [codeSentAt, email, handlers, now, setStep],
  );

  const sendCode = useCallback(() => send("send"), [send]);

  const verify = useCallback(
    async (value: string): Promise<void> => {
      if (verifyingRef.current) return;
      // A new code is on its way: the typed one is about to be replaced, and
      // its answer would be judged against the old send time, bringing back
      // "Code expired" after the new code arrives (#4764 follow-up review).
      // The field stays focused (no keyboard drop). The ignored code is
      // cleared now, so a failed send never leaves a full six-digit field the
      // host must edit before retrying (Copilot, #4865).
      if (sendingRef.current) {
        setCodeValue("");
        return;
      }
      verifyingRef.current = true;
      HapticFeedback.buttonPress();
      setVerifying(true);
      setNotice(null);
      let failed = false;
      try {
        const { error } = await handlers.onVerifyEmailOtp(email, value);
        if (error) {
          failed = true;
          const notice = withReference(noticeForFailure(error, { action: "verify", codeSentAt, now: now() }), error, "verify");
          if (mountedRef.current) {
            setNotice(notice);
            setCodeValue("");
          }
        } else {
          // Success: AuthContext's SIGNED_IN listener sets the user and the
          // route moves on; the screen keeps showing "Signing you in…".
          handlers.onCodeVerified?.();
        }
      } catch (error: unknown) {
        failed = true;
        const notice = withReference(noticeForFailure(error, { action: "verify", codeSentAt, now: now() }), error, "verify");
        if (mountedRef.current) {
          setNotice(notice);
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

  const sendNewCode = useCallback(() => send("resend"), [send]);

  const changeEmail = useCallback((): void => {
    HapticFeedback.buttonPress();
    setNotice(null);
    setCodeValue("");
    setStep("email");
  }, [setStep]);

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
  }, [setStep, step]);

  const showStep = useCallback(
    (next: WelcomeStep): WelcomeStep => {
      if (verifyingRef.current) return "code";
      setNotice(null);
      const shown = next === "code" && (sentTo === null || email !== sentTo) ? "email" : next;
      if (shown === "choices") Keyboard.dismiss();
      if (shown !== "code") setCodeValue("");
      setStep(shown);
      return shown;
    },
    [email, sentTo, setStep],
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
    sendNewCode,
    changeEmail,
    back,
    showStep,
  };
}
