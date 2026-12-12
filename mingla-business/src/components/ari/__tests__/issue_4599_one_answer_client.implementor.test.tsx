/**
 * #4599 one checked answer — the client half (design contract "how one Ari
 * turn is shown").
 *
 * (a) the "fixing_answer" step label (one vs n details) and its orb state;
 * (b) the done line with fixed / left-out counts, and the trail fields parse;
 * (c) the scope line text for one, two and many brands;
 * (d) the rendition protocol accepts a short count_label and ignores a bad one;
 * (e) the theme resolver: web follows the device, native stays dark unless the
 *     build says "automatic", and nothing turns light while the gate is off;
 * (f) the stopped user row says the message is still here, and the real
 *     MessageList renders Send again on it (and the retired chip is gone).
 *
 * fails-on-base: every import below except ariActivityLabel /
 * parseAriWorkTrail / parseAriRendition is new, and on base "fixing_answer"
 * falls through to the server label, the trail drops fixed_count, count_label
 * is stripped, and a stopped row says "Sent".
 */
import React from "react";

import { activityLabelForEvent, fixingAnswerLabel } from "../ariActivityLabel";
import {
  ARI_TURN_COPY,
  ariScopeButtonLabel,
  ariScopeText,
  ariStepIsCounted,
  ariStepIsFixing,
  ariTrailAccessibilityLabel,
  ariTrailFixCounts,
  ariTrailLine,
  ariTrailSegments,
  ariUserRowMeta,
  parseAriScope,
  parseAriWorkTrail,
} from "../ariTurnModel";
import {
  ARI_DARK_THEME,
  ARI_LIGHT_THEME,
  ARI_LIGHT_THEME_LIVE,
  resolveAriScheme,
} from "../ariTheme";
import { parseAriRendition } from "../renditions/ariRenditionProtocol";
import type { AriActivityEvent } from "../../../services/ariTurnService";
import type { AgentMessage } from "../../../services/agentChatService";

(
  globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
(
  globalThis as unknown as { requestAnimationFrame: (cb: () => void) => number }
).requestAnimationFrame = (cb) => {
  cb();
  return 0;
};

// The FlatList emulator the #4599 turn suites use: cells in visual order.
jest.mock("react-native", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require("react");
  const base = jest.requireActual("react-native");
  const FlatList = (props: Record<string, unknown>): React.ReactElement => {
    const data = ((props.data as unknown[]) ?? []).slice();
    const renderItem = props.renderItem as (info: {
      item: unknown;
      index: number;
    }) => React.ReactNode;
    const keyExtractor = props.keyExtractor as (
      item: unknown,
      i: number,
    ) => string;
    const ref = props.ref as { current: unknown } | undefined;
    if (ref && typeof ref === "object") {
      ref.current = { scrollToOffset: () => undefined };
    }
    const visual = props.inverted ? data.reverse() : data;
    return ReactModule.createElement(
      "FlatList",
      null,
      visual.map((item: unknown, index: number) =>
        ReactModule.createElement(
          "Cell",
          { key: keyExtractor(item, index) },
          renderItem({ item, index }),
        ),
      ),
    );
  };
  return { ...base, FlatList };
});
jest.mock("../AriOrb", () => ({ AriOrb: "AriOrb" }));
jest.mock("../renditions/AriRenditionPreview", () => ({
  AriRenditionCard: "RenditionCardStub",
}));
jest.mock("../../../services/lazyHostAdPlanService", () => ({
  loadHostAdPlanService: async () => ({ loadHostAdSetup: async () => null }),
}));
jest.mock("../../ui/CoverPickerSheet", () => ({
  CoverPickerSheet: "CoverPickerSheet",
}));
jest.mock("../../ui/GlassChrome", () => ({
  GlassChrome: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("../ToolEditForm", () => ({
  ToolEditForm: "ToolEditForm",
  isToolProposalEditable: () => true,
}));
jest.mock("../../../hooks/useBrands", () => ({
  useBrandCascadePreview: () => ({ data: null, isLoading: false }),
}));
jest.mock("../../../diagnostics/reportNonFatal", () => ({
  reportNonFatal: jest.fn(),
}));
jest.mock("lucide-react-native", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require("react");
  const icon = (name: string) => () =>
    ReactModule.createElement(`Icon.${name}`);
  return new Proxy(
    {},
    { get: (_target, name) => icon(String(name)) },
  ) as Record<string, unknown>;
});
jest.mock("../ariAnswerIcons", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require("react");
  const icon = (name: string) => () =>
    ReactModule.createElement(`Icon.${name}`);
  return {
    Copy: icon("Copy"),
    Info: icon("Info"),
    Share2: icon("Share2"),
    ThumbsDown: icon("ThumbsDown"),
    ThumbsUp: icon("ThumbsUp"),
  };
});

function fixingEvent(total?: number): AriActivityEvent {
  return {
    id: "e-fix",
    sequence: 4,
    attempt_number: 1,
    event_type: "verification_started",
    created_at: "2026-12-12T10:00:04.000Z",
    detail: {
      v: 1,
      step_key: "verify",
      label_key: "fixing_answer",
      label: "Server words never shown",
      ...(total === undefined ? {} : { total }),
    },
  } as AriActivityEvent;
}

describe("(a) the fixing step", () => {
  it("says one detail when total is absent or 1, and N details above 1", () => {
    expect(fixingAnswerLabel(undefined)).toBe("Fixing one detail…");
    expect(fixingAnswerLabel(1)).toBe("Fixing one detail…");
    expect(fixingAnswerLabel(3)).toBe("Fixing 3 details…");
    expect(fixingAnswerLabel(0)).toBe("Fixing one detail…");
    expect(fixingAnswerLabel("2")).toBe("Fixing one detail…");
    expect(
      activityLabelForEvent("verification_started", fixingEvent().detail),
    ).toBe("Fixing one detail…");
    expect(
      activityLabelForEvent("verification_started", fixingEvent(2).detail),
    ).toBe("Fixing 2 details…");
  });

  it("is the revise step and is never counted as a checked thing", () => {
    expect(ariStepIsFixing(fixingEvent(2))).toBe(true);
    expect(ariStepIsCounted(fixingEvent(2))).toBe(false);
    expect(ariStepIsFixing(null)).toBe(false);
  });
});

describe("(b) the done line", () => {
  it("adds fixed F and L left out between the count and the seconds", () => {
    expect(ariTrailLine(3, 12)).toBe("Checked 3 things · 12s");
    expect(ariTrailLine(3, 12, { fixed: 1, leftOut: 0 })).toBe(
      "Checked 3 things · fixed 1 · 12s",
    );
    expect(ariTrailLine(2, 15, { fixed: 0, leftOut: 1 })).toBe(
      "Checked 2 things · 1 left out · 15s",
    );
    expect(ariTrailLine(2, 9, { fixed: 2, leftOut: 1 })).toBe(
      "Checked 2 things · fixed 2 · 1 left out · 9s",
    );
    expect(ariTrailLine(0, 4)).toBe("Answered in 4s");
  });

  it("marks only the fix pieces for the fix colour", () => {
    const fixPieces = ariTrailSegments(3, 12, { fixed: 1, leftOut: 1 })
      .filter((segment) => segment.fix)
      .map((segment) => segment.text);
    expect(fixPieces).toEqual(["fixed 1", "1 left out"]);
  });

  it("speaks the fixes", () => {
    expect(
      ariTrailAccessibilityLabel(3, 12, false, { fixed: 1, leftOut: 0 }),
    ).toBe("Checked 3 things, fixed 1 detail in 12 seconds. Show steps");
  });

  it("parses the new trail fields, drops bad ones alone, and hides fix steps", () => {
    const trail = parseAriWorkTrail({
      v: 1,
      steps: [
        {
          label_key: "checking_events",
          label: "Checked your events",
          outcome: "ok",
        },
        {
          label_key: "fixing_answer",
          label: "Fixing one detail",
          outcome: "ok",
        },
      ],
      checked_count: 1,
      elapsed_ms: 12_000,
      fixed_count: 1,
      left_out_count: -2,
      fixes: [
        {
          label: "Fixed 1 detail before answering: your brand total (76)",
          kind: "fixed",
        },
        { label: "", kind: "fixed" },
        { label: "Bad kind", kind: "rewritten" },
      ],
    });
    expect(trail).not.toBeNull();
    expect(trail?.steps.map((step) => step.label_key)).toEqual([
      "checking_events",
    ]);
    expect(trail?.fixed_count).toBe(1);
    expect(trail?.left_out_count).toBeUndefined();
    expect(trail?.fixes).toEqual([
      {
        label: "Fixed 1 detail before answering: your brand total (76)",
        kind: "fixed",
      },
    ]);
    expect(ariTrailFixCounts(trail)).toEqual({ fixed: 1, leftOut: 0 });
  });

  it("an old trail (no fix fields) reads exactly as before", () => {
    const trail = parseAriWorkTrail({
      v: 1,
      steps: [
        { label_key: "checking_events", label: "Checked", outcome: "ok" },
      ],
      checked_count: 1,
      elapsed_ms: 3_000,
    });
    expect(trail).toEqual({
      v: 1,
      steps: [
        { label_key: "checking_events", label: "Checked", outcome: "ok" },
      ],
      checked_count: 1,
      elapsed_ms: 3_000,
    });
    expect(ariTrailFixCounts(trail)).toEqual({ fixed: 0, leftOut: 0 });
  });
});

describe("(c) the scope line", () => {
  const message = "Check all 76 brands for events this weekend";
  it("names one or two brands, and counts three or more", () => {
    const one = parseAriScope({
      checked: ["Harmattan Club"],
      total: 76,
      message,
    });
    const two = parseAriScope({
      checked: ["Harmattan Club", "Lantern Room"],
      total: 76,
      message,
    });
    const many = parseAriScope({
      checked: ["A", "B", "C"],
      total: 76,
      message,
    });
    expect(one && ariScopeText(one)).toBe("Checked Harmattan Club only");
    expect(two && ariScopeText(two)).toBe(
      "Checked Harmattan Club and Lantern Room only",
    );
    expect(many && ariScopeText(many)).toBe("Checked 3 of your 76 brands");
    expect(one && ariScopeButtonLabel(one)).toBe("Check all 76");
  });

  it("ignores a scope that is complete, empty or malformed", () => {
    expect(parseAriScope({ checked: ["A"], total: 1, message })).toBeNull();
    expect(parseAriScope({ checked: [], total: 5, message })).toBeNull();
    expect(parseAriScope({ checked: ["A"], total: 5, message: "" })).toBeNull();
    expect(parseAriScope({ checked: ["A", 7], total: 5, message })).toBeNull();
    expect(parseAriScope(null)).toBeNull();
  });
});

describe("(d) the rendition count label", () => {
  const base = {
    schema_version: 2,
    rendition_id: "brands:list",
    kind: "result",
    title: "Your brands",
    body: "You have 76 brands.",
    blocks: [],
  };
  it("keeps a short count label", () => {
    const parsed = parseAriRendition({ ...base, count_label: "50 of 76" });
    expect(parsed?.schema_version === 2 && parsed.count_label).toBe("50 of 76");
  });
  it("ignores a long or non-string count label and keeps the card", () => {
    const long = parseAriRendition({ ...base, count_label: "x".repeat(25) });
    const wrong = parseAriRendition({ ...base, count_label: 50 });
    expect(long).not.toBeNull();
    expect(wrong).not.toBeNull();
    expect(long && "count_label" in long).toBe(false);
    expect(wrong && "count_label" in wrong).toBe(false);
  });
});

describe("(e) the Ari theme resolver", () => {
  it("web follows the device; native stays dark unless the build is automatic", () => {
    expect(resolveAriScheme("web", "light", null, true)).toBe("light");
    expect(resolveAriScheme("web", "dark", null, true)).toBe("dark");
    // app.json "light" today: every phone reports light; Ari stays dark.
    expect(resolveAriScheme("ios", "light", "light", true)).toBe("dark");
    expect(resolveAriScheme("android", "light", null, true)).toBe("dark");
    expect(resolveAriScheme("ios", "light", "automatic", true)).toBe("light");
    expect(resolveAriScheme("android", "dark", "automatic", true)).toBe("dark");
  });

  it("resolves dark everywhere while the light rollout gate is off", () => {
    expect(ARI_LIGHT_THEME_LIVE).toBe(false);
    expect(resolveAriScheme("web", "light", "automatic")).toBe("dark");
  });

  it("dark is today's graphite; light is paper with text2 for tertiary text", () => {
    expect(ARI_DARK_THEME).toMatchObject({
      canvas: "#0f0f11",
      text1: "#f5f5f7",
      fixText: "#f39a55",
    });
    expect(ARI_LIGHT_THEME).toMatchObject({
      canvas: "#f6f5f2",
      card: "#ffffff",
      text1: "#111110",
      text2: "#5f5b53",
      text3: "#5f5b53",
      line: "rgba(10, 10, 10, 0.10)", // the existing paper hairline token (color.lineOnPaper)
      lineStrong: "rgba(17, 17, 16, 0.16)",
      fixText: "#9a470a",
    });
  });
});

describe("(f) the stopped user row", () => {
  it("says the message is still here only when the turn stopped before text", () => {
    expect(ARI_TURN_COPY.stillHere).toBe("Your message is still here");
    expect(ARI_TURN_COPY.sendAgain).toBe("Send again");
    expect(ariUserRowMeta("stopped", false)).toBe("stopped");
    expect(ariUserRowMeta("stopped", true)).toBe("sent");
    expect(ariUserRowMeta("sent", false)).toBe("sent");
    expect(ariUserRowMeta("sending", false)).toBe("sending");
    expect(ariUserRowMeta("failed", false)).toBeNull();
    expect(ariUserRowMeta(undefined, false)).toBeNull();
  });

  it("renders Send again on the real thread and re-sends through the retry path", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { MessageList } =
      require("../MessageList") as typeof import("../MessageList");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const TestRenderer = require("react-test-renderer") as {
      act(callback: () => void): void;
      create(element: React.ReactElement): {
        root: {
          findAll(
            predicate: (node: { props: Record<string, unknown> }) => boolean,
          ): { props: Record<string, unknown> }[];
        };
        toJSON(): unknown;
      };
    };
    const onRetryTurn = jest.fn();
    const userRow: AgentMessage = {
      id: "local-1",
      conversation_id: "c1",
      role: "user",
      content: {
        text: "Make a weekend promo for Detty December",
        local_delivery: "stopped",
        local_error: "Ari stopped. Your message is still here.",
      },
      client_turn_id: "turn-1",
      tool_calls: null,
      tool_results: null,
      created_at: "2026-12-12T10:00:00.000Z",
    } as AgentMessage;
    let tree: ReturnType<typeof TestRenderer.create> | undefined;
    TestRenderer.act(() => {
      tree = TestRenderer.create(
        <MessageList
          messages={[userRow]}
          pendingAction={null}
          isExecuting={false}
          onConfirm={async () => ({ ok: true })}
          onCancel={() => undefined}
          onRetryTurn={onRetryTurn}
        />,
      );
    });
    const json = JSON.stringify(tree?.toJSON());
    expect(json).toContain("Your message is still here");
    expect(json).not.toContain('"Sent"');
    expect(json).not.toContain("Corrected");
    const button = tree?.root.findAll(
      (node) => node.props.testID === "ari-send-again" && !!node.props.onPress,
    )[0];
    expect(button?.props.accessibilityLabel).toBe(
      "Send again: Make a weekend promo for Detty December",
    );
    TestRenderer.act(() => {
      (button?.props.onPress as () => void)();
    });
    expect(onRetryTurn).toHaveBeenCalledWith("turn-1");
  });
});

describe("the answer turn, rendered", () => {
  it("shows the fix count in the done line and the scope line with Check all on the latest answer", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { MessageList } =
      require("../MessageList") as typeof import("../MessageList");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const TestRenderer = require("react-test-renderer") as {
      act(callback: () => void): void;
      create(element: React.ReactElement): {
        root: {
          findAll(
            predicate: (node: { props: Record<string, unknown> }) => boolean,
          ): { props: Record<string, unknown> }[];
        };
        toJSON(): unknown;
      };
    };
    const onSendPrompt = jest.fn();
    const messages = [
      {
        id: "u1",
        conversation_id: "c1",
        role: "user",
        content: { text: "Which of my brands have events this weekend?" },
        client_turn_id: "t1",
        tool_calls: null,
        tool_results: null,
        created_at: "2026-12-12T10:00:00.000Z",
      },
      {
        id: "a1",
        conversation_id: "c1",
        role: "assistant",
        content: {
          text: "Harmattan Club has one thing on this weekend.",
          structured: {
            work_trail: {
              v: 1,
              steps: [
                {
                  label_key: "checking_events",
                  label: "Checked your events for Harmattan Club",
                  outcome: "ok",
                },
              ],
              checked_count: 1,
              elapsed_ms: 12_000,
              fixed_count: 1,
              fixes: [
                {
                  label:
                    "Fixed 1 detail before answering: your brand total (76)",
                  kind: "fixed",
                },
              ],
            },
            scope: {
              checked: ["Harmattan Club"],
              total: 76,
              message: "Check all 76 brands for events this weekend",
            },
          },
        },
        client_turn_id: "t1",
        tool_calls: null,
        tool_results: null,
        created_at: "2026-12-12T10:00:12.000Z",
      },
    ] as AgentMessage[];
    let tree: ReturnType<typeof TestRenderer.create> | undefined;
    TestRenderer.act(() => {
      tree = TestRenderer.create(
        <MessageList
          messages={messages}
          pendingAction={null}
          isExecuting={false}
          onConfirm={async () => ({ ok: true })}
          onCancel={() => undefined}
          onSendPrompt={onSendPrompt}
        />,
      );
    });
    const json = JSON.stringify(tree?.toJSON());
    expect(json).toContain("Checked 1 thing");
    expect(json).toContain("fixed 1");
    expect(json).toContain("Checked Harmattan Club only");
    const checkAll = tree?.root.findAll(
      (node) =>
        node.props.testID === "ari-scope-check-all" && !!node.props.onPress,
    )[0];
    expect(checkAll?.props.accessibilityLabel).toBe("Check all 76 brands");
    TestRenderer.act(() => {
      (checkAll?.props.onPress as () => void)();
    });
    expect(onSendPrompt).toHaveBeenCalledWith(
      "Check all 76 brands for events this weekend",
    );
  });
});
