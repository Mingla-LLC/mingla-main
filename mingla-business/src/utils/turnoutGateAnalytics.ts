/**
 * #4856: every rendered gate state is reported (L-4). "ready" = eligible with
 * nothing in flight; "offline" and "unsupported" are no longer folded into
 * "failed". The host-estimate state ("demand_read") is gone with the estimate.
 */
export type TurnoutGateAnalyticsState =
  | "fresh"
  | "ran"
  | "ready"
  | "running"
  | "failed"
  | "offline"
  | "unsupported"
  | "rate_limited"
  | "blocked";

export const shouldTrackGatePublishedAnyway = (
  state: TurnoutGateAnalyticsState,
): boolean =>
  state === "running" ||
  state === "failed" ||
  state === "offline" ||
  state === "unsupported" ||
  state === "rate_limited" ||
  state === "blocked";
