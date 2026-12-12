import React from "react";

import { PrePublishGateSheet } from "../PrePublishGateSheet";
import { TurnoutGateSection } from "../TurnoutGateSection";

// #4856: the host headcount estimate is gone (Ari works out turnout itself);
// this suite now pins the compact card's accessibility on both gates.
let blockReason: string | null = null;
let wizard: "event" | "experience" = "experience";

const mockIntel = {
  state: "result",
  report: {
    forecast: {
      total_low: 24,
      total_high: 36,
      capacity: 40,
      confidence: "medium",
    },
    fixes: [
      {
        title: "Move the start time",
        why: "The current time suppresses demand",
        change: "Start one hour later",
      },
    ],
    factors: [],
    competitors: [{ name: "Other show" }],
    demand_read: "Demand is strongest after work.",
    meta: {
      generated_at: new Date().toISOString(),
      research_source: "grounded",
    },
  },
  input: {
    title: "Gallery preview",
    category: "Art",
    city: "Lagos",
    venue_name: "Art Roost",
    date: "2027-08-29",
    indoor_outdoor: "indoor",
    ticket_price: 25,
    capacity: 40,
    offering_type: "experience",
    budget: 0,
    audience_size: null,
    lineup: null,
  },
  get blockReason(): string | null {
    return blockReason;
  },
  get wizard(): "event" | "experience" {
    return wizard;
  },
  gateFailureCount: 0,
  fresh: true,
  inputKey: "one",
  sessionHonesty: null,
  run: jest.fn(),
  navigateTo: jest.fn(),
  openReport: jest.fn(),
  gateState: jest.fn(() => "fresh"),
  gateAnalyticsProps: jest.fn(() => ({ wizard, gate_state: "fresh" })),
};

jest.mock("../TurnoutIntelContext", () => ({
  useTurnoutIntel: () => mockIntel,
}));
jest.mock("../../ui/Sheet", () => ({
  Sheet: ({ visible, children }: { visible: boolean; children: React.ReactNode }) =>
    visible ? React.createElement("Sheet", null, children) : null,
}));
jest.mock("../../ui/GlassCard", () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) =>
    React.createElement("GlassCard", null, children),
}));
jest.mock("../../ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) =>
    React.createElement(
      "Button",
      {
        accessible: true,
        accessibilityRole: "button",
        accessibilityLabel: label,
        onPress,
      },
      label,
    ),
}));
jest.mock("../../ui/Icon", () => ({
  Icon: () => React.createElement("Icon"),
}));
jest.mock("../../../services/postHogService", () => ({
  postHogService: { capture: jest.fn() },
}));

interface TestNode {
  type: unknown;
  props: Record<string, unknown>;
  findAll: (predicate: (node: TestNode) => boolean) => TestNode[];
  findByProps: (props: Record<string, unknown>) => TestNode;
  findAllByType: (type: string) => TestNode[];
}

interface TestRenderer {
  root: TestNode;
  toJSON: () => unknown;
  unmount: () => void;
}

// The repository intentionally omits @types/react-test-renderer.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (work: () => void) => void;
  create: (node: React.ReactElement) => TestRenderer;
};

const render = (node: React.ReactElement): TestRenderer => {
  let renderer: TestRenderer | null = null;
  act(() => {
    renderer = create(node);
  });
  if (renderer === null) throw new Error("renderer did not mount");
  return renderer;
};

const textContent = (value: unknown): string => {
  if (typeof value === "string" || typeof value === "number") {
    return String(value);
  }
  if (Array.isArray(value)) return value.map(textContent).join("");
  if (value !== null && typeof value === "object" && "children" in value) {
    return textContent((value as { children?: unknown }).children);
  }
  return "";
};

const expectCompactCardA11y = (renderer: TestRenderer): void => {
  const row = renderer.root.findByProps({ testID: "turnout-gate-reco-fix" });
  const copy = row.findAll(
    (n) => n.props.accessibilityLabel === "Info: Move the start time",
  );
  expect(copy.length).toBeGreaterThan(0);
  const buttons = row.findAll(
    (n) =>
      typeof n.type === "string" &&
      n.props.accessibilityRole === "button",
  );
  expect(buttons).toHaveLength(1);
  expect(buttons[0].props.accessibilityLabel).toBe("Review when");
  const pill = renderer.root.findByProps({ testID: "turnout-gate-pill" });
  expect(String(pill.props.accessibilityLabel)).toContain("not a promise");
  const details = renderer.root.findByProps({ testID: "turnout-gate-details" });
  expect(details.props.accessibilityState).toEqual({ expanded: false });
  const text = textContent(renderer.toJSON());
  expect(text).not.toMatch(/estimate|About how many|Custom headcount|Skip/i);
};

describe("#1742 / #4856 compact turnout card accessibility", () => {
  afterEach(() => {
    blockReason = null;
    wizard = "experience";
  });

  it("Experience sheet: fix copy and its one action are separate focus stops; no headcount prompt", () => {
    const renderer = render(
      <PrePublishGateSheet visible onClose={jest.fn()} onPublish={jest.fn()} />,
    );
    expectCompactCardA11y(renderer);
    act(() => renderer.unmount());
  });

  it("Event/RSVP review card: same focus stops, pill carries its disclaimer", () => {
    wizard = "event";
    const renderer = render(<TurnoutGateSection />);
    expectCompactCardA11y(renderer);
    expect(textContent(renderer.toJSON())).not.toContain("BEFORE YOU PUBLISH");
    act(() => renderer.unmount());
  });
});
