/**
 * issue #4677 B — the sender behind "We've told the team".
 *
 * Loaded lazily by the app root's reporter (never in the boot bundle). For each
 * error a host was shown with a reference it:
 *   1. reports to Sentry through reportNonFatal, grouped by code + screen, with
 *      brand / user / route / app version as context and NO message text;
 *   2. calls the authenticated `report_app_error(p_payload jsonb)` RPC, which
 *      opens or bumps one From-the-app request in Admin Work.
 * Both are fire-and-forget: every failure is swallowed here, so reporting can
 * never block or change the host's screen (the reference is already shown).
 */

import { Platform } from "react-native";
import Constants from "expo-constants";

import { reportNonFatal } from "./reportNonFatal";
import type { UserFacingErrorReport } from "./userFacingErrorReporter";

export interface UserFacingErrorContext {
  route: string;
  brandId: string | null;
  userId: string | null;
}

export interface ReportAppErrorPayload {
  reference: string;
  code: string;
  screen: string;
  route: string;
  brand_id: string | null;
  app_version: string | null;
  platform: string;
  surface: "host";
}

/** The RPC payload. Never message text. */
export function buildReportAppErrorPayload(
  report: UserFacingErrorReport,
  context: UserFacingErrorContext,
): ReportAppErrorPayload {
  return {
    reference: report.reference,
    code: report.code,
    screen: report.screen,
    route: context.route,
    brand_id: context.brandId,
    app_version: Constants.expoConfig?.version ?? null,
    platform: Platform.OS,
    surface: "host",
  };
}

type RpcClient = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<unknown>;
};

export async function sendUserFacingErrorReport(
  report: UserFacingErrorReport,
  context: UserFacingErrorContext,
  client?: RpcClient,
): Promise<void> {
  const payload = buildReportAppErrorPayload(report, context);
  try {
    reportNonFatal(
      "user-facing-error",
      new Error(`user_facing_error:${report.code}`),
      { ...payload, user_id: context.userId },
      ["user_facing_error", report.code, report.screen],
    );
  } catch {
    // reportNonFatal is throw-proof; belt and braces.
  }
  try {
    const rpcClient =
      client ??
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      (require("../services/supabase") as typeof import("../services/supabase")).supabase;
    await rpcClient.rpc("report_app_error", { p_payload: payload });
  } catch {
    // The RPC is best effort; the host already has the reference.
  }
}
