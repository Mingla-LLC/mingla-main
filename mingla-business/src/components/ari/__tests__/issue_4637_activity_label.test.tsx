import React from "react";
import { activityLabelForEvent } from "../ariActivityLabel";
import { ariWorkTrailElapsedMs, parseAriWorkTrail } from "../ariTurnModel";
// #4599 — the trail line now lives in the turn header (AriWorkTrail retired).
import { AriTurnHeader } from "../AriTurnHeader";

jest.mock("../AriOrb", () => ({ AriOrb: "AriOrb" }));
jest.mock("lucide-react-native", () => ({
  Check: "Check",
  ChevronRight: "ChevronRight",
  X: "X",
}));
import { isOrdinaryTurnActivityVisible } from "../../../services/ariTurnView";

interface TestInstance {
  props: Record<string, unknown>;
  findAll(predicate: (node: TestInstance) => boolean): TestInstance[];
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  act(callback: () => void): void;
  create(element: React.ReactElement): {
    root: TestInstance;
    toJSON(): unknown;
    unmount(): void;
  };
};
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("#4637 Ari activity detail", () => {
  it("uses client copy for known keys, server fallback for unknown, and legacy event copy without detail", () => {
    expect(
      activityLabelForEvent("workspace_read_started", {
        v: 1,
        step_key: "read",
        label_key: "checking_discounts",
        label: "Untrusted replacement",
      }),
    ).toBe("Checking discount codes…");
    expect(
      activityLabelForEvent("workspace_read_started", {
        v: 1,
        step_key: "read",
        label_key: "checking_events",
        label: "Finding your events",
        subject: "Rooftop Nights",
      }),
    ).toBe("Checking your events for Rooftop Nights…");
    expect(
      activityLabelForEvent("workspace_read_started", {
        v: 1,
        step_key: "read",
        label_key: "future.read",
        label: "Checking the new record",
      }),
    ).toBe("Checking the new record");
    expect(activityLabelForEvent("workspace_read_started")).toBe(
      "Ari is checking your workspace…",
    );
    expect(
      activityLabelForEvent("approved_action_started", {
        v: 1,
        step_key: "card",
        label_key: "preparing_card",
        label: "Working on the discount",
      }),
    ).toBe("Working on the discount…");
  });

  it("accepts only a bounded durable trail", () => {
    expect(
      parseAriWorkTrail({
        v: 1,
        steps: [
          {
            label_key: "checking_events",
            label: "Finding your events",
            outcome: "ok",
          },
        ],
        checked_count: 1,
        elapsed_ms: 2_300,
      })?.checked_count,
    ).toBe(1);
    expect(
      parseAriWorkTrail({
        v: 1,
        steps: Array.from({ length: 9 }, () => ({
          label_key: "checking_settings",
          label: "Checking your records",
          outcome: "ok",
        })),
        checked_count: 9,
        elapsed_ms: 1,
      }),
    ).toBeNull();
  });

  it("uses paced wall time and expands the work trail only on request", () => {
    const trail = {
      v: 1 as const,
      steps: [
        {
          label_key: "checking_events",
          label: "Finding your events",
          outcome: "ok" as const,
        },
      ],
      checked_count: 1,
      elapsed_ms: 400,
    };
    expect(
      ariWorkTrailElapsedMs({
        ownerCreatedAt: "2026-11-28T00:00:00.000Z",
        assistantCreatedAt: "2026-11-28T00:00:05.700Z",
        fallbackMs: trail.elapsed_ms,
      }),
    ).toBe(5_700);
    let renderer!: ReturnType<typeof TestRenderer.create>;
    TestRenderer.act(() => {
      renderer = TestRenderer.create(
        <AriTurnHeader
          live={null}
          hasText
          streaming={false}
          persistedTrail={trail}
          persistedElapsedMs={5_700}
        />,
      );
    });
    expect(JSON.stringify(renderer.toJSON())).toContain("in 6 seconds");
    expect(JSON.stringify(renderer.toJSON())).toContain("Checked 1 thing · 6s");
    expect(JSON.stringify(renderer.toJSON())).toContain("ChevronRight");
    expect(JSON.stringify(renderer.toJSON())).not.toContain(
      "Finding your events",
    );
    const toggle = renderer.root.findAll(
      (node) =>
        node.props.accessibilityRole === "button" &&
        typeof node.props.onPress === "function",
    )[0];
    TestRenderer.act(() => (toggle.props.onPress as () => void)());
    expect(JSON.stringify(renderer.toJSON())).toContain("Finding your events");
    expect(toggle.props.accessibilityState).toEqual({ expanded: true });
    TestRenderer.act(() => renderer.unmount());
  });

  it("keeps a completed turn mounted while its real-step queue drains", () => {
    expect(
      isOrdinaryTurnActivityVisible({
        delivery: "sent",
        accepted: true,
        attemptStatus: "completed",
        attemptNumber: 1,
        events: [],
        presentationPending: true,
      }),
    ).toBe(true);
    expect(
      isOrdinaryTurnActivityVisible({
        delivery: "sent",
        accepted: true,
        attemptStatus: "completed",
        attemptNumber: 1,
        events: [],
        presentationPending: false,
      }),
    ).toBe(false);
  });
});
