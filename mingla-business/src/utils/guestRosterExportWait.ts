/**
 * issue #3281 — waiting for a guest export file.
 *
 * The export worker is kicked once a minute, so a job can sit for up to a
 * minute before anyone picks it up, and then the file still has to be built.
 * The page used to ask 15 times, 2 s apart (30 s), and then tell the host to
 * tap Export again: a normal pick-up (one took 49 s in production) looked
 * like a stuck export. This waits past the worker's tick instead, says so
 * once along the way, and stops asking when the host leaves the page.
 *
 * Pure: the status call, the clock and the sleep are passed in.
 */

/** How often the page asks whether the file is ready. */
export const GUEST_ROSTER_EXPORT_POLL_MS = 2_000;
/** The worker's one-minute tick plus time to build and sign the file. */
export const GUEST_ROSTER_EXPORT_WAIT_MS = 90_000;
/** When the page tells the host it is still working. */
export const GUEST_ROSTER_EXPORT_STILL_WAITING_MS = 30_000;

/** How long the page waits for the server to accept a new export request. */
export const GUEST_ROSTER_EXPORT_REQUEST_TIMEOUT_MS = 15_000;
/** How long one status ask may take before it counts as missed. */
export const GUEST_ROSTER_EXPORT_ASK_TIMEOUT_MS = 10_000;
/** How many asks in a row may fail before the wait gives up with an error. */
export const GUEST_ROSTER_EXPORT_MAX_MISSED_ASKS = 3;

export const GUEST_ROSTER_EXPORT_STILL_WAITING_MESSAGE =
  "Still preparing the export. Keep this page open.";

export type GuestRosterExportWaitResult =
  | { kind: "ready"; signedUrl: string; omittedPersonCount: unknown }
  | { kind: "failed" }
  | { kind: "timeout" }
  | { kind: "cancelled" };

export interface GuestRosterExportWaitInput {
  jobId: string;
  getStatus: (jobId: string) => Promise<Record<string, unknown>>;
  /** True once the host has left the page; checked before and after each call. */
  isCancelled?: () => boolean;
  /** Called once, the first time the wait passes the still-waiting mark. */
  onStillWaiting?: () => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  pollMs?: number;
  waitMs?: number;
  stillWaitingMs?: number;
  askTimeoutMs?: number;
}

/**
 * One status ask, given up after askTimeoutMs. The app's function calls wait
 * on the sign-in lock with no bound, so an ask can hang for ever; unanswered,
 * it would freeze Export until the page is reopened. A timed-out ask counts
 * as a missed ask.
 */
const askOnce = (
  getStatus: (jobId: string) => Promise<Record<string, unknown>>,
  jobId: string,
  askTimeoutMs: number,
): Promise<Record<string, unknown>> =>
  withGuestRosterExportTimeout(() => getStatus(jobId), askTimeoutMs, "guest_roster_export_status_timeout");

/**
 * Runs one request and gives up on it after timeoutMs, rejecting with an
 * Error whose message is `code`. The request itself is not aborted (the
 * shared client offers no handle); its late answer is dropped.
 */
export function withGuestRosterExportTimeout<T>(
  run: () => Promise<T>,
  timeoutMs: number,
  code: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(code)), timeoutMs);
    run().then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error: unknown) => { clearTimeout(timer); reject(error); },
    );
  });
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Asks for the job's status until the file is ready, the job failed, the wait
 * is over, or the host left. A status call that fails is asked again; three
 * failures in a row are the caller's error to show.
 */
export async function waitForGuestRosterExport(
  input: GuestRosterExportWaitInput,
): Promise<GuestRosterExportWaitResult> {
  const sleep = input.sleep ?? defaultSleep;
  const now = input.now ?? Date.now;
  const pollMs = input.pollMs ?? GUEST_ROSTER_EXPORT_POLL_MS;
  const waitMs = input.waitMs ?? GUEST_ROSTER_EXPORT_WAIT_MS;
  const stillWaitingMs = input.stillWaitingMs ?? GUEST_ROSTER_EXPORT_STILL_WAITING_MS;
  const askTimeoutMs = input.askTimeoutMs ?? GUEST_ROSTER_EXPORT_ASK_TIMEOUT_MS;
  const cancelled = (): boolean => input.isCancelled?.() === true;
  const startedAt = now();
  let toldStillWaiting = false;
  let missedInARow = 0;
  for (;;) {
    if (cancelled()) return { kind: "cancelled" };
    let status: Record<string, unknown> | null = null;
    try {
      status = await askOnce(input.getStatus, input.jobId, askTimeoutMs);
      missedInARow = 0;
    } catch (error) {
      // One dropped request in a 90 s wait must not throw the job away (the
      // next tap would start a second audited export). Three in a row is an
      // outage: the caller shows its error.
      missedInARow += 1;
      if (missedInARow >= GUEST_ROSTER_EXPORT_MAX_MISSED_ASKS) throw error;
    }
    if (cancelled()) return { kind: "cancelled" };
    // An expired file is gone for good: the next tap must start a new export.
    if (status?.status === "failed" || status?.status === "expired") return { kind: "failed" };
    if (status?.status === "ready" && typeof status.signedUrl === "string" && status.signedUrl.length > 0) {
      return { kind: "ready", signedUrl: status.signedUrl, omittedPersonCount: status.omittedPersonCount };
    }
    const elapsed = now() - startedAt;
    if (elapsed + pollMs > waitMs) return { kind: "timeout" };
    if (!toldStillWaiting && elapsed + pollMs >= stillWaitingMs) {
      toldStillWaiting = true;
      input.onStillWaiting?.();
    }
    await sleep(pollMs);
  }
}
