/**
 * #4856 L-1 / L-3 / SC-10:
 *   - a rejected intelligence chunk is never silent: Sentry (area turnout_intel)
 *     and `intel_load_failed`, while the creator's children stay rendered;
 *   - web forwards `intel_*` analytics to the consent-gated web PostHog owner;
 *   - a free offering's full report shows no Revenue, Profit or ROAS.
 */
import React from "react";

const mockCaptureException = jest.fn();
const mockCapture = jest.fn();
const mockCaptureWeb = jest.fn();
jest.mock("../../../diagnostics/sentry", () => ({
  captureException: (...a: unknown[]) => mockCaptureException(...a),
}));
jest.mock("../../../services/postHogService", () => ({
  postHogService: { capture: (...a: unknown[]) => mockCapture(...a) },
}));
jest.mock("../../../analytics/webAnalytics", () => ({
  captureWeb: (...a: unknown[]) => mockCaptureWeb(...a),
  captureWebSearchOutcome: jest.fn(),
}));

import { Text } from "react-native";
import { TurnoutIntelLoadBoundary } from "../createDeferredTurnoutIntelProvider";
import { EventsReportSections } from "../EventsReportSections";
import { postHogService as webPostHog } from "../../../services/postHogService.web";
import type { TurnoutReport } from "../../../types/growthTools";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (work: () => void) => void;
  create: (node: React.ReactElement) => { toJSON: () => unknown };
};
const text = (value: unknown): string => {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(text).join(" ");
  if (value !== null && typeof value === "object" && "children" in value) {
    return text((value as { children?: unknown }).children);
  }
  return "";
};

const Boom = (): React.ReactElement => {
  throw new Error("chunk failed");
};

describe("#4856 logging and report", () => {
  it("a failed intelligence load reports to Sentry and analytics; the creator stays", () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let tree: { toJSON: () => unknown } | null = null;
    act(() => {
      tree = create(
        <>
          <Text>Save draft</Text>
          <TurnoutIntelLoadBoundary wizard="rsvp">
            <Boom />
          </TurnoutIntelLoadBoundary>
        </>,
      );
    });
    spy.mockRestore();
    expect(text((tree as unknown as { toJSON: () => unknown }).toJSON())).toContain("Save draft");
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(mockCaptureException.mock.calls[0][1]).toEqual({ tags: { area: "turnout_intel" } });
    expect(mockCapture).toHaveBeenCalledWith("intel_load_failed", expect.objectContaining({ wizard: "rsvp" }));
  });

  it("web forwards intel_* events (undefined dropped) and nothing else", () => {
    webPostHog.capture("intel_run_started", { wizard: "rsvp", band_low: undefined, cached: false });
    webPostHog.capture("some_other_event", { a: 1 });
    expect(mockCaptureWeb).toHaveBeenCalledTimes(1);
    expect(mockCaptureWeb).toHaveBeenCalledWith("intel_run_started", { wizard: "rsvp", cached: false });
  });

  it("a free offering's report has no Revenue, Profit or ROAS", () => {
    const report = {
      event: { ticket_price: 0, currency: "NGN" },
      forecast: { total_low: 20, total_high: 30, capacity: 40, confidence: "medium" },
      plan: {
        kind: "paid_optimized",
        recommended_budget: 0,
        scenarios: [{ label: "Lean", budget: 10, total_attendees: 25, pct_capacity: 62, revenue: 0, profit: -10, roas: 0 }],
      },
      meta: { generated_at: new Date().toISOString() },
    } as unknown as TurnoutReport;
    let tree: { toJSON: () => unknown } | null = null;
    act(() => {
      tree = create(<EventsReportSections report={report} />);
    });
    const t = text((tree as unknown as { toJSON: () => unknown }).toJSON());
    expect(t).toContain("25 attendees");
    expect(t).not.toMatch(/Revenue|Profit|ROAS/);
  });

  it("an open-ended report shows Ari's range in the offering's unit", () => {
    const report = {
      forecast: { expected_low: 30, expected_high: 45, unit: "signups", capacity: null, confidence: "low", why: "Based on similar events in Lagos" },
      meta: { generated_at: new Date().toISOString() },
    } as unknown as TurnoutReport;
    let tree: { toJSON: () => unknown } | null = null;
    act(() => {
      tree = create(<EventsReportSections report={report} />);
    });
    const t = text((tree as unknown as { toJSON: () => unknown }).toJSON());
    expect(t).toContain("Ari expects about 30–45 sign-ups");
    expect(t).toContain("EARLY READ");
  });
});
