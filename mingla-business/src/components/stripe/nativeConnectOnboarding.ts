/**
 * #4389 (decision S-11) — which surface the Host app uses for the payment
 * partner's secure setup on a phone: the NATIVE in-app screen or today's
 * pop-up browser sheet.
 *
 * Invariant I-4389-NATIVE-CONNECT-KILL-SWITCH | issue #4389, amended #4736 | The native secure setup screen opens only when the server switch biz_native_connect_onboarding is on for the phone's platform (or a local, non-EAS dev override), the native module is linked, and the screen has not reported a load error. On a phone every other case is "unavailable" and shows the in-app failure state (never a browser); only web uses the hosted page. Enforced by issue_4389_native_connect_onboarding.implementor.test.ts.
 *
 * Pure: no React, no native imports, so every fallback branch is unit-tested.
 */

/** #4736 — a phone never gets "browser": it is native or the in-app failure state. */
export type ConnectOnboardingSurface = "native" | "unavailable" | "browser";

export interface NativeConnectReleaseAnswer {
  iphone: boolean;
  android: boolean;
}

/** The terms, privacy and collection settings shared with the web page. */
export const CONNECT_ONBOARDING_TERMS_URL =
  "https://www.usemingla.com/terms-of-service/" as const;
export const CONNECT_ONBOARDING_PRIVACY_URL =
  "https://www.usemingla.com/privacy-policy/" as const;
export const CONNECT_ONBOARDING_COLLECTION_OPTIONS = {
  fields: "eventually_due",
  futureRequirements: "include",
} as const;

/** Server switch, read per platform. Unknown platforms and no answer are off. */
export const nativeConnectFlagLive = (
  os: string,
  answer: NativeConnectReleaseAnswer | null | undefined,
): boolean => {
  if (os === "ios") return answer?.iphone === true;
  if (os === "android") return answer?.android === true;
  return false;
};

export interface ConnectOnboardingSurfaceInput {
  os: string;
  /** The server switch for this platform (already resolved). */
  flagLive: boolean;
  /** Local, non-EAS dev override baked in by app.config.js. */
  devForce: boolean;
  /** The native module and view are linked into this binary. */
  moduleAvailable: boolean;
  /** The native screen already failed to load once in this attempt. */
  loadFailed: boolean;
}

export const decideConnectOnboardingSurface = (
  input: ConnectOnboardingSurfaceInput,
): ConnectOnboardingSurface => {
  if (input.os !== "ios" && input.os !== "android") return "browser";
  if (!input.moduleAvailable) return "unavailable";
  if (input.loadFailed) return "unavailable";
  if (!input.flagLive && !input.devForce) return "unavailable";
  return "native";
};

/**
 * #4736 — why the phone could not open the native secure setup. "flag_off"
 * and "native_unavailable" show the paused state; the rest show the failure
 * state with Try again.
 */
export type SecureSetupFailureReason =
  | "injection_unsafe"
  | "load_timeout"
  | "native_unavailable"
  | "sdk_load_error"
  | "flag_off"
  // #4736 rework 3 — the session could not be minted (403, network): not an SDK error.
  | "session_unavailable"
  // #4736 rework 4 — the phone is offline: our own state, no web view.
  | "offline";

/** Which phone surface failed (reporting field, never shown). */
export type SecureSetupSurface =
  | "onboarding"
  | "partner_onboarding"
  | "account_management"
  | "tax"
  | "partner_management";

/** Why decideConnectOnboardingSurface said "unavailable" (module first, as it decides). */
export const unavailableSurfaceReason = (
  input: ConnectOnboardingSurfaceInput,
): SecureSetupFailureReason => {
  if (!input.moduleAvailable) return "native_unavailable";
  if (input.loadFailed) return "sdk_load_error";
  return "flag_off";
};

/** Maps an onLoadError payload (ours or the SDK's) to a reporting reason. */
export const secureSetupFailureReason = (event: unknown): SecureSetupFailureReason => {
  if (typeof event === "object" && event !== null && "error" in event) {
    const type = (event as { error?: { type?: unknown } }).error?.type;
    if (type === "injection_unsafe") return "injection_unsafe";
    if (type === "load_timeout") return "load_timeout";
    if (type === "native_unavailable") return "native_unavailable";
  }
  return "sdk_load_error";
};

/**
 * #4736 (I-4736-CONNECT-INJECTION-SAFE) — react-native-webview hands the
 * native screen's settings to the page as ``return `<JSON>`;`` (a JavaScript
 * template literal, RNCWebView.java / RNCWebViewImpl.m). Inside a template
 * literal `\"` becomes `"`, `\\` collapses, a backtick ends the literal and
 * `${` starts an expression, and raw control characters are rewritten. Any of
 * these in a string makes the page's JSON.parse throw before anything mounts:
 * a silent blank screen. This returns the path of every string (or key) that
 * carries one; an empty list means the object survives the injection.
 */
const INJECTION_HAZARD = /["\\`\u0000-\u001f]|\$\{/;

export const findWebViewInjectionHazards = (value: unknown, path = "$"): string[] => {
  if (typeof value === "string") return INJECTION_HAZARD.test(value) ? [path] : [];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => findWebViewInjectionHazards(item, `${path}[${index}]`));
  }
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).flatMap(([key, item]) => [
      ...(INJECTION_HAZARD.test(key) ? [`${path}.<key>`] : []),
      ...findWebViewInjectionHazards(item, `${path}.${key}`),
    ]);
  }
  return [];
};

/**
 * The settings the native screen hands to the web view, in the SDK's own
 * shape (EmbeddedComponent.tsx `injectedJavaScriptObject`, 0.65.1): the
 * appearance plus the onboarding component's props. Checked by the guard
 * before the screen mounts, and replayed by the #4736 regression test.
 */
export const buildNativeConnectInjectedObject = (
  appearance: unknown,
): {
  initParams: { appearance: unknown };
  initComponentProps: Record<string, unknown>;
  appInfo: Record<string, unknown>;
} => ({
  initParams: { appearance },
  initComponentProps: {
    setFullTermsOfServiceUrl: CONNECT_ONBOARDING_TERMS_URL,
    setRecipientTermsOfServiceUrl: CONNECT_ONBOARDING_TERMS_URL,
    setPrivacyPolicyUrl: CONNECT_ONBOARDING_PRIVACY_URL,
    setCollectionOptions: CONNECT_ONBOARDING_COLLECTION_OPTIONS,
  },
  appInfo: {},
});

/**
 * What leaving the secure setup (native screen or browser sheet) from brand
 * setup means. "finished" goes on to "You're all set" (F4, which reads the
 * account live); "closed-early" returns to Get paid with K1 "Only free events
 * for now?".
 *
 * #4389 P2 — "needs information" used to count as finished, so closing the
 * secure setup early never showed K1. Only details that are submitted (or
 * pending verification) finish the visit now.
 */
export type NativeConnectExit = "finished" | "closed-early";

export const classifyNativeConnectExit = (
  outcome:
    | "complete-active"
    | "complete-verifying"
    | "needs-information"
    | "failed-stripe"
    | "session-expired",
): NativeConnectExit =>
  outcome === "complete-active" || outcome === "complete-verifying" || outcome === "failed-stripe"
    ? "finished"
    : "closed-early";

/**
 * The live account read after the secure setup closes (`refresh_status`,
 * the same read F4 makes). Submitted — nothing due, or pending verification —
 * finishes; anything still due, or nothing started, is an early close.
 */
export const setupExitFromRefreshState = (
  state: "submitted" | "action_needed" | "not_started",
): NativeConnectExit => (state === "submitted" ? "finished" : "closed-early");

/**
 * #4389 (iPhone 15 recording, 22:59) — after "Account onboarded" the host sat
 * ~37 s on "Checking your payout status…" with only Cancel: the exit first ran
 * the 15-attempt status settle (it keeps polling while Stripe reports pending
 * verification, which is normal right after submitting) and only then read
 * refresh_status. From brand setup the live read alone decides, bounded; a
 * failed or slow read falls back to ONE status read, never the long settle.
 */
export const SETUP_EXIT_LIVE_READ_TIMEOUT_MS = 20000;

type SetupOutcome = Parameters<typeof classifyNativeConnectExit>[0];

export const decideBrandSetupExit = async (deps: {
  readLive: () => Promise<"submitted" | "action_needed" | "not_started">;
  readStatusOnce: () => Promise<SetupOutcome>;
  timeoutMs?: number;
  onFallback?: (reason: unknown) => void;
}): Promise<NativeConnectExit> => {
  const timeoutMs = deps.timeoutMs ?? SETUP_EXIT_LIVE_READ_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const state = await Promise.race([
      deps.readLive(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("setup_exit_live_read_timeout")), timeoutMs);
      }),
    ]);
    return setupExitFromRefreshState(state);
  } catch (reason) {
    deps.onFallback?.(reason);
    try {
      return classifyNativeConnectExit(await deps.readStatusOnce());
    } catch (fallbackReason) {
      deps.onFallback?.(fallbackReason);
      // F4 reads the account again and has its own "Couldn't check right now"
      // state with Try again; K1 would wrongly say nothing was done.
      return "finished";
    }
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
};

/** Extracts a readable message from the SDK's onLoadError payload. */
export const nativeConnectLoadErrorMessage = (event: unknown): string => {
  if (typeof event === "object" && event !== null && "error" in event) {
    const error = (event as { error?: { message?: unknown; type?: unknown } }).error;
    const message = typeof error?.message === "string" ? error.message : "";
    if (message.length > 0) return message;
    if (typeof error?.type === "string" && error.type.length > 0) return error.type;
  }
  return "load_error";
};

/**
 * #4736 (OD-1 b) — the settings the native PAYOUTS screen hands to the web
 * view (EmbeddedComponent.tsx, 0.65.1): the appearance only; the payouts
 * component passes no component props. Same guard as onboarding.
 */
export const buildNativePayoutsInjectedObject = (
  appearance: unknown,
): { initParams: { appearance: unknown }; appInfo: Record<string, unknown> } => ({
  initParams: { appearance },
  appInfo: {},
});
