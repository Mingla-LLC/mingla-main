/**
 * #4389 — brand setup, door and Ari analytics through the app's existing
 * analytics client (AppsFlyer, `logAppsFlyerEvent`); no new SDK. Properties
 * carry ids and states only: never names, bank details or other PII.
 *
 * The client loads when the first event is sent, so a screen that imports this
 * module does not pull the AppsFlyer and Supabase clients in with it.
 */

export const BRAND_SETUP_EVENTS = [
  "brand_setup_step_viewed",
  "brand_setup_step_completed",
  "brand_setup_free_only_chosen",
  "brand_setup_bank_now_chosen",
  "brand_draft_discarded",
  "brand_draft_continued",
  "ttp_home_card_shown",
  "ttp_home_card_cta",
  "ttp_home_card_not_now",
  "take_payment_opened",
  "take_payment_method_chosen",
  "ari_brand_switched",
  "door_sale_completed",
  "door_mode_opened",
  // #4736 — the phone could not open secure setup (reportSecureSetupFailure).
  "brand_setup_secure_setup_failed",
] as const;

export type BrandSetupEvent = (typeof BRAND_SETUP_EVENTS)[number];

type Value = string | number | boolean | null | undefined;

/** Allowed property keys: ids and states only. */
const ALLOWED_KEYS = new Set([
  "step", "brand_id", "resumed", "from_step", "had_payment_setup", "platform",
  "source", "method", "while_streaming", "seconds_from_open",
]);

export function trackBrandSetup(event: BrandSetupEvent, props: Record<string, Value>): void {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(props)) {
    if (!ALLOWED_KEYS.has(k) || v === undefined || v === null) continue;
    clean[k] = String(v);
  }
  // Analytics must never break setup; failures surface in the console.
  void import("../../services/appsFlyerService")
    .then(({ logAppsFlyerEvent }) => logAppsFlyerEvent(event, clean))
    .catch((error: unknown) => console.warn("[brandSetupAnalytics] event failed", event, error));
}

/**
 * #4736 (S5) — every time a phone cannot open secure setup (load error,
 * timeout, unsafe settings, module missing, switch off), one Sentry event and
 * one analytics event. Only these fields: never the client secret, session
 * link, account ids, brand name, email or the SDK's own free text.
 */
export interface SecureSetupFailureReport {
  surface: "onboarding" | "partner_onboarding" | "account_management" | "tax" | "partner_management";
  reason: "injection_unsafe" | "load_timeout" | "native_unavailable" | "sdk_load_error" | "flag_off" | "session_unavailable" | "offline";
  platform: string;
  brandId: string | null;
  secondsFromOpen: number | null;
  attempt: number;
}

const readBuildFacts = (): { app_version: string | null; update_id: string | null } => {
  let appVersion: string | null = null;
  let updateId: string | null = null;
  try {
    // Lazy on purpose: a module-scope expo import breaks the render suites.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const constants = require("expo-constants") as { default?: { expoConfig?: { version?: string } } };
    appVersion = constants.default?.expoConfig?.version ?? null;
  } catch (error) {
    console.warn("[brandSetupAnalytics] app version unreadable", error);
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const updates = require("expo-updates") as { updateId?: string | null };
    updateId = typeof updates.updateId === "string" ? updates.updateId : null;
  } catch (error) {
    console.warn("[brandSetupAnalytics] update id unreadable", error);
  }
  return { app_version: appVersion, update_id: updateId };
};

export function reportSecureSetupFailure(report: SecureSetupFailureReport): void {
  const seconds = report.secondsFromOpen === null ? null : Math.round(report.secondsFromOpen);
  const facts = readBuildFacts();
  void import("../../diagnostics/sentry")
    .then(({ captureException }) => {
      captureException(new Error("connect_secure_setup_failed"), {
        tags: {
          surface: report.surface,
          reason: report.reason,
          platform: report.platform,
          app_version: facts.app_version ?? "unknown",
          update_id: facts.update_id ?? "embedded",
        },
        extra: { seconds_from_open: seconds, attempt: report.attempt },
      });
    })
    .catch((error: unknown) => console.warn("[brandSetupAnalytics] secure setup report failed", error));
  trackBrandSetup("brand_setup_secure_setup_failed", {
    brand_id: report.brandId,
    platform: report.platform,
    source: report.surface,
    step: report.reason,
    seconds_from_open: seconds,
  });
}
