// Issue #4637 — one model-call deadline policy for every Ari answer call.

export const ARI_MODEL_CALL_MAX_MS = 25_000;
export const ARI_MODEL_COMMIT_RESERVE_MS = 6_000;
export const ARI_MODEL_RETRY_MIN_REMAINING_MS = 8_000;

export interface AriModelCallBudget {
  timeoutMs: number;
  turnRemainingMs: number;
  canRetry: boolean;
}

export function ariModelCallBudget(args: {
  turnStartedAtMs: number;
  turnDeadlineMs: number;
  nowMs?: number;
}): AriModelCallBudget {
  const nowMs = args.nowMs ?? Date.now();
  const elapsedMs = Math.max(0, nowMs - args.turnStartedAtMs);
  const turnRemainingMs = Math.max(0, args.turnDeadlineMs - elapsedMs);
  const availableForCall = Math.max(
    0,
    turnRemainingMs - ARI_MODEL_COMMIT_RESERVE_MS,
  );
  return {
    timeoutMs: Math.min(ARI_MODEL_CALL_MAX_MS, availableForCall),
    turnRemainingMs,
    canRetry: turnRemainingMs >= ARI_MODEL_RETRY_MIN_REMAINING_MS,
  };
}

export function ariModelCallSignal(
  budget: Pick<AriModelCallBudget, "timeoutMs">,
): AbortSignal {
  return budget.timeoutMs > 0
    ? markAriSignalDeadline(
      AbortSignal.timeout(budget.timeoutMs),
      Date.now() + budget.timeoutMs,
    )
    : AbortSignal.abort(new DOMException("Ari model deadline", "TimeoutError"));
}

// Ari multi-model (#4599): a job's signal carries when it will fire, so the
// model router can split the time that is left across the models in a chain
// and keep enough for the Gemini model that ends it.
const signalDeadlines = new WeakMap<AbortSignal, number>();

/** Record when `signal` will abort (epoch ms); returns the same signal. */
export function markAriSignalDeadline(
  signal: AbortSignal,
  deadlineAtMs: number,
): AbortSignal {
  signalDeadlines.set(signal, deadlineAtMs);
  return signal;
}

/** When `signal` will abort, if its creator recorded it. */
export function ariSignalDeadline(
  signal: AbortSignal | undefined,
): number | undefined {
  return signal ? signalDeadlines.get(signal) : undefined;
}

// #4599 W1 (I-ARI-PROVIDER-ABORT-RECORDED): why a cut-off model attempt
// stopped, for API Health and the model-route log. A router or adapter links
// each signal it composes to the signal it came from, so the code can tell
// the attempt's own time cap from the job's deadline and from a Stop.
const signalParents = new WeakMap<AbortSignal, AbortSignal>();

/** Record that `child` was composed from `parent`; returns `child`. */
export function linkAriSignal(
  child: AbortSignal,
  parent: AbortSignal | undefined,
): AbortSignal {
  if (parent && parent !== child) signalParents.set(child, parent);
  return child;
}

export type AriAbortCode = "timeout" | "deadline" | "aborted";

/**
 * Why an aborted `signal` fired:
 * - "deadline": the job's own deadline signal (one marked with
 *   markAriSignalDeadline: the turn, intent or claim-check budget) fired;
 * - "timeout": a time cap fired, such as a router's per-model share;
 * - "aborted": anything else, such as the host's Stop or a lost attempt.
 */
export function ariAbortCode(signal: AbortSignal): AriAbortCode {
  const reason = signal.reason;
  let current: AbortSignal | undefined = signal;
  while (current) {
    if (
      signalDeadlines.has(current) && current.aborted &&
      current.reason === reason
    ) return "deadline";
    const parent = signalParents.get(current);
    current = parent && parent.aborted && parent.reason === reason
      ? parent
      : undefined;
  }
  return reason instanceof DOMException && reason.name === "TimeoutError"
    ? "timeout"
    : "aborted";
}

/**
 * #4599 W2: the API Health marker on every Ari model attempt that Ari itself
 * cut off. api-health-probe leaves rows carrying it out of the generic fail
 * rate (a Stop or a planned failover is not an outage), while other callers'
 * timeouts on the same service (growth tools on Gemini) keep counting.
 */
export const ARI_CUTOFF_HEALTH_MARKER = "ari_cutoff";

/** The API Health error for a cut-off attempt: its code and the marker. */
export function ariCutoffHealthError(
  signal: AbortSignal,
  tag?: string,
): { code: AriAbortCode; text: string } {
  return {
    code: ariAbortCode(signal),
    text: tag ? `${tag} ${ARI_CUTOFF_HEALTH_MARKER}` : ARI_CUTOFF_HEALTH_MARKER,
  };
}
