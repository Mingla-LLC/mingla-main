/**
 * #4736 (S5) — sends a phone's secure setup failure report: one Sentry event
 * and one analytics event (through `trackBrandSetup`, passed in). Called only
 * by `reportSecureSetupFailure` in brandSetupAnalytics. Web has its own file
 * (`.web.ts`): web never sends this report, and the update runtime and this
 * body stay out of the web boot chunk.
 */
import type { SecureSetupFailureReport } from "./secureSetupFailureReportType";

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

export function sendSecureSetupFailureReport(
  report: SecureSetupFailureReport,
  track: (event: "brand_setup_secure_setup_failed", props: Record<string, string | number | boolean | null>) => void,
): void {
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
  track("brand_setup_secure_setup_failed", {
    brand_id: report.brandId,
    platform: report.platform,
    source: report.surface,
    step: report.reason,
    seconds_from_open: seconds,
  });
}
