// issue #4921 — one Sentry report per failed cover video url per JS session.
//
// Import-free: the shared package never imports Sentry. Each app's
// app/_layout.tsx registers a reporter once, after Sentry.init
// (`setCoverVideoFailureReporter`). State lives on globalThis, like
// videoPlayerReloadRelease.ts, so a second module instance still shares it.
//
// Privacy: only { host, mediaType, retryCount, surface, platform } is sent. The
// full url (path, query, credentials) never leaves this file.

export interface CoverVideoFailureFields {
  host: string;
  mediaType: "video";
  retryCount: number;
  surface: string;
  platform: string;
}

export type CoverVideoFailureReporter = (fields: CoverVideoFailureFields) => void;

interface CoverVideoFailureState {
  reporter: CoverVideoFailureReporter | null;
  reported: Set<string>;
}

const STATE_KEY = "__minglaCoverVideoFailureReport__";

function state(): CoverVideoFailureState {
  const holder = globalThis as unknown as Record<string, CoverVideoFailureState | undefined>;
  let current = holder[STATE_KEY];
  if (current === undefined) {
    current = { reporter: null, reported: new Set() };
    holder[STATE_KEY] = current;
  }
  return current;
}

/** Registers (or, with null, removes) the app's reporter. */
export function setCoverVideoFailureReporter(
  reporter: CoverVideoFailureReporter | null,
): void {
  state().reporter = reporter;
}

/** The host part of an http(s) url, or "unknown". Never returns credentials or a path. */
export function coverVideoUrlHost(url: string): string {
  const match = /^https?:\/\/([^/?#]+)/i.exec(url);
  if (match === null) return "unknown";
  const authority = match[1];
  const at = authority.lastIndexOf("@");
  const host = at >= 0 ? authority.slice(at + 1) : authority;
  return host.length > 0 ? host : "unknown";
}

/**
 * Reports a final cover video failure. Returns true when a report was sent.
 * Once per url per JS session. Never throws: a failing reporter is contained.
 * No reporter registered returns false (and does not use up the url's one report).
 */
export function reportCoverVideoFailure(input: {
  url: string;
  retryCount: number;
  surface: string;
  platform: string;
}): boolean {
  try {
    const current = state();
    const reporter = current.reporter;
    if (reporter === null) return false;
    if (typeof input.url !== "string" || input.url.length === 0) return false;
    if (current.reported.has(input.url)) return false;
    current.reported.add(input.url);
    reporter({
      host: coverVideoUrlHost(input.url),
      mediaType: "video",
      retryCount: input.retryCount,
      surface: input.surface,
      platform: input.platform,
    });
    return true;
  } catch {
    // Reporting must never break the cover. The url stays marked reported so a
    // throwing reporter is not called again for it.
    return false;
  }
}

/** Test-only: forget the reporter and every reported url. */
export function resetCoverVideoFailureReportForTests(): void {
  const holder = globalThis as unknown as Record<string, CoverVideoFailureState | undefined>;
  holder[STATE_KEY] = undefined;
}
