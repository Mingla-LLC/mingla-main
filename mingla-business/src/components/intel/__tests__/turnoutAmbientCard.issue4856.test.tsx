/**
 * #4856 — the ambient turnout card after `eligible` was removed (H-3):
 *   - "ready" (nothing in flight) and "unsupported" render nothing (no spinner);
 *   - an open-ended result (no capacity band) renders nothing — the read shows
 *     on the review card instead;
 *   - a result with a capacity band still renders as before;
 *   - "running" still shows progress.
 */
import React from "react";
import { afterEach, describe, expect, jest, test } from "@jest/globals";

let mockIntel: Record<string, unknown> | null = null;
jest.mock("react-native", () => {
  const actual = jest.requireActual("react-native") as Record<string, unknown>;
  const identity = (t: number): number => t;
  return { ...actual, Easing: { out: () => identity, cubic: identity, quad: identity } };
});
jest.mock("../TurnoutIntelContext", () => ({
  useTurnoutIntel: () => mockIntel,
}));
jest.mock("../../ui/Button", () => ({
  Button: ({ label }: { label: string }) => React.createElement("Button", null, label),
}));
jest.mock("../IntelProgress", () => ({
  IntelProgress: () => React.createElement("Progress"),
  INTEL_RESULT_MIN_HEIGHT: 0,
}));
jest.mock("../IntelCard", () => ({
  IntelCard: ({ children }: { children: React.ReactNode }) =>
    React.createElement("IntelCard", null, children),
}));
jest.mock("../IntelDriverChip", () => ({
  IntelDriverChip: ({ label }: { label: string }) => React.createElement("Chip", null, label),
}));
jest.mock("../../ui/Icon", () => ({ Icon: () => React.createElement("Icon") }));
jest.mock("../../../services/postHogService", () => ({
  postHogService: { capture: jest.fn() },
}));

// eslint-disable-next-line import/first
import { TurnoutForecastCardContent } from "../TurnoutForecastCardContent";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (work: () => void) => void;
  create: (node: React.ReactElement) => { toJSON: () => unknown; unmount: () => void };
};

const render = (): unknown => {
  let tree: { toJSON: () => unknown } | null = null;
  act(() => {
    tree = create(<TurnoutForecastCardContent surface={"when" as never} />);
  });
  // Read after act: React commits the render when act exits.
  return (tree as unknown as { toJSON: () => unknown }).toJSON();
};

const intel = (over: Record<string, unknown>): Record<string, unknown> => ({
  state: "result",
  report: null,
  input: { currency: "NGN", ticket_price: 0, date: "2027-03-20" },
  blockReason: null,
  wizard: "rsvp",
  gateFailureCount: 0,
  updateFailureCount: 0,
  fresh: true,
  inputKey: "k",
  result: { runId: "r" },
  run: jest.fn(),
  openReport: jest.fn(),
  ...over,
});

describe("#4856 ambient turnout card", () => {
  afterEach(() => {
    mockIntel = null;
  });

  test.each(["ready", "unsupported"])("%s renders nothing (no idle spinner)", (state) => {
    mockIntel = intel({ state });
    expect(render()).toBeNull();
  });

  test("an open-ended result renders nothing here", () => {
    mockIntel = intel({
      report: { forecast: { expected_low: 30, expected_high: 45, capacity: null, unit: "signups" }, meta: {} },
    });
    expect(render()).toBeNull();
  });

  test("a capacity band still renders, and running still shows progress", () => {
    mockIntel = intel({
      report: { forecast: { total_low: 20, total_high: 30, capacity: 40, confidence: "medium" }, meta: { research_source: "grounded" } },
    });
    expect(render()).not.toBeNull();
    mockIntel = intel({ state: "running" });
    expect(JSON.stringify(render())).toContain("Progress");
  });
});
