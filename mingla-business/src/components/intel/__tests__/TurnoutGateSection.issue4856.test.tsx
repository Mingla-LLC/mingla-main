/**
 * #4856 — the review-step card (design v3): every state row, no host estimate
 * anywhere, EARLY READ for low confidence, no number for "insufficient",
 * "ready" is a Check row (never progress), "Set a limit" opens capacity.
 */
import React from "react";

import { TurnoutGateSection } from "../TurnoutGateSection";
import { PrePublishGateSheet } from "../PrePublishGateSheet";

type Intel = Record<string, unknown>;
let mockIntel: Intel | null = null;

jest.mock("../TurnoutIntelContext", () => ({
  useTurnoutIntel: () => mockIntel,
}));
jest.mock("../../ui/GlassCard", () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) =>
    React.createElement("GlassCard", null, children),
}));
jest.mock("../../ui/Sheet", () => ({
  Sheet: ({ visible, children }: { visible: boolean; children: React.ReactNode }) =>
    visible ? React.createElement("Sheet", null, children) : null,
}));
jest.mock("../../ui/Button", () => ({
  Button: ({ label }: { label: string }) => React.createElement("Button", null, label),
}));
jest.mock("../../ui/Icon", () => ({
  Icon: () => React.createElement("Icon"),
}));
jest.mock("../IntelProgress", () => ({
  IntelProgress: () => React.createElement("IntelProgress"),
}));
const mockCapture = jest.fn();
jest.mock("../../../services/postHogService", () => ({
  postHogService: { capture: (...a: unknown[]) => mockCapture(...a) },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (work: () => void) => void;
  create: (node: React.ReactElement) => {
    toJSON: () => unknown;
    unmount: () => void;
    root: { findAll: (p: (n: { type: unknown; props: Record<string, unknown> }) => boolean) => Array<{ props: Record<string, unknown> }> };
  };
};

const text = (value: unknown): string => {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(text).join(" ");
  if (value !== null && typeof value === "object" && "children" in value) {
    return text((value as { children?: unknown }).children);
  }
  return "";
};

const futureDate = (): string => {
  const d = new Date();
  d.setDate(d.getDate() + 20);
  return d.toISOString().slice(0, 10);
};

const base = (over: Intel = {}): Intel => ({
  state: "result",
  report: null,
  input: {
    title: "Harmattan Club social",
    category: "Networking",
    city: "Lagos",
    venue_name: "Harmattan Club",
    date: futureDate(),
    indoor_outdoor: "indoor",
    ticket_price: 0,
    offering_type: "rsvp",
    budget: 0,
    audience_size: null,
    lineup: null,
  },
  blockReason: null,
  wizard: "rsvp",
  gateFailureCount: 0,
  updateFailureCount: 0,
  fresh: true,
  inputKey: "k",
  sessionHonesty: null,
  run: jest.fn(),
  navigateTo: jest.fn(),
  openReport: jest.fn(),
  gateState: jest.fn(() => "fresh"),
  gateAnalyticsProps: jest.fn(() => ({ gate_state: "fresh" })),
  ...over,
});

const render = (node: React.ReactElement = <TurnoutGateSection />) => {
  let r: ReturnType<typeof create> | null = null;
  act(() => {
    r = create(node);
  });
  return r as unknown as ReturnType<typeof create>;
};

const ESTIMATE_COPY = /About how many|Custom headcount|Skip estimate|Use custom estimate|your estimate/i;

describe("#4856 compact turnout card", () => {
  afterEach(() => {
    mockIntel = null;
    mockCapture.mockReset();
  });

  test("ready never renders progress: one Check row that runs one check", () => {
    const run = jest.fn();
    mockIntel = base({ state: "ready", report: null, run, gateState: () => "ready" });
    const r = render();
    expect(text(r.toJSON())).toContain("Turnout check ready");
    expect(r.root.findAll((n) => n.type === "IntelProgress")).toHaveLength(0);
    expect(r.root.findAll((n) => n.props.testID === "turnout-gate-running")).toHaveLength(0);
    const check = r.root.findAll((n) => typeof n.type === "string" && n.props.accessibilityLabel === "Check");
    act(() => (check[0].props.onPress as () => void)());
    expect(run).toHaveBeenCalledWith("gate");
  });

  test.each([
    ["offline", "Offline · checks when you're back"],
    ["rate_limited", "Today's checks used · back tomorrow"],
    ["error-hidden", "Check didn't finish · publish anyway"],
    ["unsupported", "Turnout for open-ended RSVPs · on its way"],
    ["running", "Ari is checking turnout · step 1 of 4"],
  ])("%s → its one slim row", (state, copy) => {
    mockIntel = base({ state, report: null });
    expect(text(render().toJSON())).toContain(copy);
  });

  test("blocked rows name the field and open it", () => {
    const navigateTo = jest.fn();
    mockIntel = base({ blockReason: "missing_city", state: "idle", navigateTo });
    const r = render();
    expect(text(r.toJSON())).toContain("Add a city to check turnout");
    const btn = r.root.findAll((n) => typeof n.type === "string" && n.props.accessibilityLabel === "Add city");
    act(() => (btn[0].props.onPress as () => void)());
    expect(navigateTo).toHaveBeenCalledWith(2, "city");
  });

  test("open-ended RSVP: Ari's range in sign-ups, EARLY READ when low, Set a limit opens capacity", () => {
    const navigateTo = jest.fn();
    mockIntel = base({
      navigateTo,
      report: {
        forecast: {
          expected_low: 30, expected_high: 45, unit: "signups", capacity: null,
          confidence: "low", basis: "comparables", why: "Based on similar events in Lagos",
        },
        fixes: [{ title: "Post a teaser this week" }],
        competitors: [],
        meta: { research_source: "grounded", generated_at: new Date().toISOString() },
      },
    });
    const r = render();
    const t = text(r.toJSON());
    expect(t).toContain("~30–45");
    expect(t).toContain("sign-ups");
    expect(t).toContain("EARLY READ");
    expect(t).toContain("Based on similar events in Lagos");
    expect(t).not.toMatch(ESTIMATE_COPY);
    expect(t).not.toContain("BEFORE YOU PUBLISH");
    const limit = r.root.findAll((n) => typeof n.type === "string" && n.props.testID === "turnout-gate-set-limit");
    act(() => (limit[0].props.onPress as () => void)());
    expect(navigateTo).toHaveBeenCalledWith(4, "capacity");
  });

  test("with a capacity: band of N plus the fit chip; MODELED when not low", () => {
    mockIntel = base({
      input: { ...(base().input as Intel), capacity: 40 },
      report: {
        forecast: {
          total_low: 36, total_high: 40, capacity: 40, expected_low: 36, expected_high: 44,
          unit: "signups", confidence: "medium", basis: "brand_history", history: { n: 3 },
          capacity_outlook: "likely_full",
        },
        fixes: [],
        meta: { research_source: "grounded", generated_at: new Date().toISOString() },
      },
    });
    const t = text(render().toJSON());
    expect(t).toContain("36–40");
    expect(t).toContain("of 40 sign-ups");
    expect(t).toContain("MODELED");
    expect(t).toContain("Likely to fill up");
    expect(t).toContain("Based on your last 3 RSVPs");
    expect(t).not.toContain("Set a limit");
  });

  test("insufficient data renders no number at all, but keeps the details", () => {
    mockIntel = base({
      report: {
        forecast: null,
        forecast_status: "insufficient_data",
        fixes: [{ title: "Post a teaser this week" }],
        competitors: [{ name: "Lagos Lights", platform: "Eventbrite" }],
        meta: { research_source: "fallback", generated_at: new Date().toISOString() },
      },
    });
    const t = text(render().toJSON());
    expect(t).toContain("Not enough to go on yet");
    expect(t).toContain("Ari learns from your first few RSVPs");
    expect(t).toContain("1 clash");
    expect(t).not.toMatch(/\d+–\d+/);
    expect(t).not.toMatch(/MODELED|EARLY READ|%/);
  });

  test("every rendered state is reported once (L-4)", () => {
    mockIntel = base({ state: "offline", report: null, gateState: () => "offline" });
    render();
    expect(mockCapture).toHaveBeenCalledWith("intel_gate_shown", expect.anything());
  });

  test("experience publish sheet: no headcount sheet, straight to Ari's read", () => {
    mockIntel = base({
      wizard: "experience",
      input: { ...(base().input as Intel), offering_type: "experience" },
      report: {
        forecast: { expected_low: 6, expected_high: 10, unit: "guests_per_session", capacity: null, confidence: "low", basis: "benchmark" },
        fixes: [],
        meta: { research_source: "grounded", generated_at: new Date().toISOString() },
      },
    });
    const t = text(render(<PrePublishGateSheet visible onClose={jest.fn()} onPublish={jest.fn()} />).toJSON());
    expect(t).toContain("~6–10");
    expect(t).toContain("guests per session");
    expect(t).toContain("Publish now");
    expect(t).not.toMatch(ESTIMATE_COPY);
    expect(t).not.toContain("Set a limit");
  });
});

describe("#4856 light theme and motion", () => {
  afterEach(() => {
    mockIntel = null;
  });
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { TurnoutCompactCard } = require("../TurnoutCompactCard") as typeof import("../TurnoutCompactCard");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { color } = require("../../../constants/designSystem") as typeof import("../../../constants/designSystem");

  test("scheme light paints the paper card and ink text; dark (default) keeps glass", () => {
    mockIntel = base({ state: "ready", report: null, gateState: () => "ready" });
    const lightTree = JSON.stringify(render(<TurnoutCompactCard scheme="light" />).toJSON());
    expect(lightTree).toContain(color.paperUi.card);
    expect(lightTree).toContain(color.paperUi.text1);
    expect(lightTree).not.toContain("GlassCard");
    const darkTree = JSON.stringify(render(<TurnoutCompactCard />).toJSON());
    expect(darkTree).toContain("GlassCard");
    expect(darkTree).not.toContain(color.paperUi.card);
  });

  test("running renders the shimmer; details expand and collapse", () => {
    mockIntel = base({ state: "running", report: null, gateState: () => "running" });
    const running = render();
    expect(running.root.findAll((n) => n.props.testID === "turnout-shimmer").length).toBeGreaterThan(0);
    mockIntel = base({
      report: {
        forecast: { expected_low: 30, expected_high: 45, unit: "signups", capacity: null, confidence: "low", basis: "benchmark" },
        fixes: [{ title: "Post a teaser this week" }],
        meta: { research_source: "grounded", generated_at: new Date().toISOString() },
      },
    });
    const r = render();
    const details = () => r.root.findAll((n) => typeof n.type === "string" && n.props.testID === "turnout-gate-details")[0];
    expect(r.root.findAll((n) => n.props.testID === "turnout-gate-expanded")).toHaveLength(0);
    act(() => (details().props.onPress as () => void)());
    expect(r.root.findAll((n) => n.props.testID === "turnout-gate-expanded").length).toBeGreaterThan(0);
    act(() => (details().props.onPress as () => void)());
    expect(r.root.findAll((n) => n.props.testID === "turnout-gate-expanded")).toHaveLength(0);
  });
});
