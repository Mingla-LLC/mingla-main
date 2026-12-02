/**
 * issue #4677 B — the slot for reports of errors a host was SHOWN ("We've told
 * the team").
 *
 * The wording owner (utils/paidPublishGuards.ts) calls `reportUserFacingError`
 * once per reference when it shows the plain fallback. The app root installs
 * the sender (Sentry via reportNonFatal + the report_app_error RPC, loaded
 * lazily); pure callers and tests run with none. Throw-proof, and never
 * message text: a report is the reference, a code and the screen.
 *
 * This module imports NOTHING on purpose. Screens import the wording owner, so
 * anything here loads with every screen: Sentry, react-native and Supabase are
 * reached only through the installed reporter, on use (render suites cannot
 * load the Sentry SDK at module scope).
 */

export interface UserFacingErrorReport {
  reference: string;
  code: string;
  screen: string;
}

let userFacingErrorReporter: ((report: UserFacingErrorReport) => void) | null = null;

/** Installed once at the app root; `null` uninstalls (tests). */
export function installUserFacingErrorReporter(
  reporter: ((report: UserFacingErrorReport) => void) | null,
): void {
  userFacingErrorReporter = reporter;
}

export function reportUserFacingError(report: UserFacingErrorReport): void {
  try {
    userFacingErrorReporter?.(report);
  } catch {
    // Silent by design (#1044): reporting never changes what the host sees.
  }
}
