export const visitToPaidRate = (
  bookings: number,
  pageViews: number,
): number | null =>
  pageViews > 0 ? Math.round((bookings / pageViews) * 1000) / 10 : null;

export const visibleDelta = (
  current: number,
  prior: number,
  currentThresholdCount: number,
  priorThresholdCount: number,
  threshold: number,
): number | null => {
  if (
    currentThresholdCount < threshold ||
    priorThresholdCount < threshold ||
    prior <= 0
  ) {
    return null;
  }
  return Math.round(((current - prior) / prior) * 1000) / 10;
};

/**
 * #4037 decision 7 — a visible delta always keeps its sign. Only a rise uses
 * the positive treatment; a decline or no change uses the neutral secondary
 * treatment. Declines are never hidden.
 */
export type TrafficDeltaTone = "positive" | "neutral";

export const trafficDeltaTone = (delta: number): TrafficDeltaTone =>
  delta > 0 ? "positive" : "neutral";

export const formatTrafficDelta = (delta: number): string =>
  `${delta > 0 ? "+" : ""}${delta.toFixed(1)}%`;

export const trafficDeltaAccessibilityLabel = (delta: number): string =>
  delta === 0
    ? "No change versus prior period"
    : `${delta > 0 ? "Up" : "Down"} ${Math.abs(delta)} percent versus prior period`;

/**
 * #3645 — the Home Visits tile counts paid sales only. Free claims (100% codes,
 * free tickets, going RSVPs) get their own line instead of inflating the rate.
 * Either count missing (an older server) hides both lines: no made-up number.
 */
export interface VisitsConversionLines {
  boughtLine: string | null;
  freeLine: string | null;
}

export const visitsConversionLines = (
  paidBookings: number | null | undefined,
  freeClaims: number | null | undefined,
  pageViews: number,
): VisitsConversionLines => {
  if (
    paidBookings === null || paidBookings === undefined ||
    freeClaims === null || freeClaims === undefined
  ) {
    return { boughtLine: null, freeLine: null };
  }
  const rate = visitToPaidRate(paidBookings, pageViews);
  const boughtLine = paidBookings === 0 && freeClaims > 0
    ? "No paid sales yet"
    : `${rate === null ? "—" : rate.toFixed(1)}% bought`;
  const freeLine = freeClaims > 0
    ? `${new Intl.NumberFormat("en-GB").format(freeClaims)} free ${freeClaims === 1 ? "ticket" : "tickets"} claimed`
    : null;
  return { boughtLine, freeLine };
};
