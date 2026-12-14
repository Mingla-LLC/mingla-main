/**
 * #4599 — the Ari turn, rendered (approved design contract #4637 §1, §5, A1.1).
 *
 * One turn is one vertical unit: header (one orb + live step, later the
 * "Checked N things · Ns" trail) ABOVE unboxed prose, then the action row on
 * the latest answer only. This suite mounts the REAL MessageList, turn header,
 * ChatBubble, action row, InputBar and ToolProposalCard and reads what they
 * render. Only leaf boundaries are stubbed (the orb's animation, icons, the
 * rendition card, the brand hooks).
 *
 * fails-on-base (run against the pre-#4599 components, see the evidence on
 * #4599): (a) two orbs and the activity box BELOW the streaming answer;
 * (b)/(f)/(g) no header/trail before the prose, a 0-step trail renders nothing;
 * (c) the "▍" cursor and "Was this useful?"; (d) no action row; (e) no Stop in
 * the composer; (h) Cancel + Edit + Confirm in one row; (i) a card with no
 * prose above it.
 */
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { StyleSheet } from "react-native";

(
  globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// ─────────────────────── the FlatList emulator ──────────────────────────────
// Cells render in VISUAL order (the list is inverted, so data is reversed).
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
  return {
    ...base,
    FlatList,
    Share: { share: jest.fn(async () => ({ action: "sharedAction" })) },
  };
});

jest.mock("../AriOrb", () => ({
  AriOrb: (props: { state?: string }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("AriOrbStub", { state: props.state }),
}));
jest.mock("lucide-react-native", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require("react");
  const icon = (name: string) => () =>
    ReactModule.createElement(`Icon.${name}`);
  return {
    AlertTriangle: icon("AlertTriangle"),
    ArrowUp: icon("ArrowUp"),
    Check: icon("Check"),
    ChevronRight: icon("ChevronRight"),
    Copy: icon("Copy"),
    Pencil: icon("Pencil"),
    Play: icon("Play"),
    Plus: icon("Plus"),
    RotateCw: icon("RotateCw"),
    Share2: icon("Share2"),
    ThumbsDown: icon("ThumbsDown"),
    ThumbsUp: icon("ThumbsUp"),
    X: icon("X"),
  };
});
jest.mock("../renditions/AriRenditionPreview", () => ({
  AriRenditionCard: (props: { rendition: { title: string } }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("RenditionCardStub", {
      title: props.rendition.title,
    }),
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

interface Instance {
  type: unknown;
  props: Record<string, unknown>;
  parent: Instance | null;
  children: (Instance | string)[];
  findAll(predicate: (node: Instance) => boolean): Instance[];
}
// The repository intentionally omits @types/react-test-renderer.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  act(work: () => void | Promise<void>): Promise<void> | void;
  create(node: React.ReactElement): {
    root: Instance;
    update(node: React.ReactElement): void;
    unmount(): void;
  };
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { MessageList } = require("../MessageList") as {
  MessageList: React.ComponentType<Record<string, unknown>>;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { InputBar } = require("../InputBar") as {
  InputBar: React.ComponentType<Record<string, unknown>>;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ToolProposalCard } = require("../ToolProposalCard") as {
  ToolProposalCard: React.ComponentType<Record<string, unknown>>;
};

const globalWithRaf = globalThis as unknown as {
  requestAnimationFrame?: (cb: (t: number) => void) => number;
};
globalWithRaf.requestAnimationFrame ??= (cb) => {
  cb(0);
  return 0;
};

/** Every string and orb marker in TREE order (= visual top-to-bottom). */
function sequence(root: Instance): string[] {
  const out: string[] = [];
  const walk = (node: Instance | string): void => {
    if (typeof node === "string") {
      out.push(node);
      return;
    }
    if (node.type === "AriOrbStub")
      out.push(`<orb:${String(node.props.state)}>`);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}
const text = (root: Instance): string => sequence(root).join(" ");
const byLabel = (root: Instance, label: string): Instance[] =>
  root.findAll(
    (node) =>
      typeof node.type !== "string" &&
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === "function",
  );

const TURN = "ct-4599";
const T0 = Date.parse("2026-11-30T10:00:00.000Z");
const user = (id: string, body: string, turn = TURN, atMs = T0) => ({
  id,
  conversation_id: "c1",
  role: "user",
  content: { text: body },
  client_turn_id: turn,
  tool_calls: null,
  tool_results: null,
  created_at: new Date(atMs).toISOString(),
});
const answer = (
  id: string,
  body: string,
  extra: Record<string, unknown> = {},
  turn = TURN,
  atMs = T0 + 6_000,
) => ({
  id,
  conversation_id: "c1",
  role: "assistant",
  content: { text: body, ...extra },
  client_turn_id: turn,
  tool_calls: null,
  tool_results: null,
  created_at: new Date(atMs).toISOString(),
});
const event = (sequenceNo: number, labelKey: string, subject?: string) => ({
  id: `ev-${sequenceNo}`,
  attempt_number: 1,
  sequence: sequenceNo,
  event_type: "workspace_read_started",
  created_at: new Date(T0 + sequenceNo * 100).toISOString(),
  detail: {
    v: 1,
    step_key: `step-${sequenceNo}`,
    label_key: labelKey,
    label: labelKey,
    ...(subject ? { subject } : {}),
  },
});
const liveTurn = (overrides: Record<string, unknown> = {}) => ({
  clientTurnId: TURN,
  accepted: true,
  delivery: "sending",
  event: null,
  events: [] as unknown[],
  errorCode: null,
  errorMessage: null,
  reconciling: false,
  startedAt: Date.now(),
  stoppable: true,
  ...overrides,
});
const baseThread = {
  pendingAction: null,
  isExecuting: false,
  onConfirm: async () => ({ ok: true }),
  onCancel: () => undefined,
  conversationId: "c1",
};

async function mount(
  element: React.ReactElement,
): Promise<ReturnType<typeof TestRenderer.create>> {
  let renderer!: ReturnType<typeof TestRenderer.create>;
  await TestRenderer.act(async () => {
    renderer = TestRenderer.create(element);
  });
  return renderer;
}

afterEach(() => {
  jest.useRealTimers();
});

describe("#4599 one Ari turn", () => {
  it("(a) streaming: exactly one orb in the turn and no activity box below the answer", async () => {
    const live = liveTurn({ events: [event(1, "checking_sales")] });
    const renderer = await mount(
      React.createElement(MessageList, {
        ...baseThread,
        messages: [
          user("u1", "How are sales?"),
          answer("local-stream-ct-4599-1", "Sales are up this week", {
            local_streaming: true,
          }),
        ],
        activeTurn: live,
      }),
    );
    const seq = sequence(renderer.root);
    expect(seq.filter((entry) => entry.startsWith("<orb:"))).toEqual([
      "<orb:write>",
    ]);
    const answerAt = seq.indexOf("Sales are up this week");
    expect(answerAt).toBeGreaterThan(-1);
    // Nothing of the working state draws under the streaming answer.
    const after = seq.slice(answerAt + 1).join(" ");
    expect(after).not.toMatch(/Ari is|finishing|Stop|Checking/);
    TestRenderer.act(() => renderer.unmount());
  });

  it("(b) the trail line renders BEFORE the prose", async () => {
    const renderer = await mount(
      React.createElement(MessageList, {
        ...baseThread,
        messages: [
          user("u1", "Sales for Rooftop Social?"),
          answer("a1", "You sold 86 tickets.", {
            structured: {
              work_trail: {
                v: 1,
                steps: [
                  {
                    label_key: "checking_events",
                    label: "Finding Rooftop Social",
                    outcome: "ok",
                  },
                  {
                    label_key: "checking_sales",
                    label: "Checking ticket sales",
                    outcome: "ok",
                  },
                ],
                checked_count: 2,
                elapsed_ms: 5_700,
              },
            },
          }),
        ],
      }),
    );
    const seq = sequence(renderer.root);
    const trail = seq.indexOf("Checked 2 things · 6s");
    const prose = seq.indexOf("You sold 86 tickets.");
    expect(trail).toBeGreaterThan(-1);
    expect(prose).toBeGreaterThan(trail);
    expect(seq.indexOf("<orb:idle>")).toBeLessThan(trail);
    // Closed by default; a tap opens the steps (slot B).
    expect(text(renderer.root)).not.toContain("Finding Rooftop Social");
    await TestRenderer.act(async () => {
      (
        renderer.root.findAll(
          (node) =>
            typeof node.type !== "string" &&
            node.props.accessibilityRole === "button" &&
            typeof node.props.accessibilityLabel === "string" &&
            (node.props.accessibilityLabel as string).startsWith(
              "Checked 2 things",
            ),
        )[0].props.onPress as () => void
      )();
    });
    expect(text(renderer.root)).toContain("Finding Rooftop Social");
    TestRenderer.act(() => renderer.unmount());
  });

  it("(c) no fake cursor while streaming and no 'Was this useful?'", async () => {
    const renderer = await mount(
      React.createElement(MessageList, {
        ...baseThread,
        onFeedback: async () => undefined,
        messages: [
          user("u1", "Hi"),
          answer("local-stream-ct-4599-1", "Writing now", {
            local_streaming: true,
          }),
        ],
        activeTurn: liveTurn(),
      }),
    );
    expect(text(renderer.root)).not.toContain("▍");
    TestRenderer.act(() =>
      renderer.update(
        React.createElement(MessageList, {
          ...baseThread,
          onFeedback: async () => undefined,
          messages: [user("u1", "Hi"), answer("a1", "Done writing")],
          activeTurn: null,
        }),
      ),
    );
    expect(text(renderer.root)).not.toContain("Was this useful?");
    expect(text(renderer.root)).not.toContain("▍");
    TestRenderer.act(() => renderer.unmount());
  });

  it("(d) the five labelled actions show on the latest answer only", async () => {
    const onFeedback = jest.fn(async () => undefined);
    const renderer = await mount(
      React.createElement(MessageList, {
        ...baseThread,
        onFeedback,
        onTryAgainAnswer: () => undefined,
        messages: [
          user("u1", "First question", "ct-1", T0),
          answer("a1", "First answer", {}, "ct-1", T0 + 2_000),
          user("u2", "Second question", "ct-2", T0 + 10_000),
          answer("a2", "Second answer", {}, "ct-2", T0 + 12_000),
        ],
      }),
    );
    for (const label of [
      "Copy answer",
      "Share answer",
      "Good answer",
      "Not a good answer",
      "Try again",
    ]) {
      expect(byLabel(renderer.root, label)).toHaveLength(1);
    }
    const toolbar = renderer.root.findAll(
      (node) =>
        typeof node.type !== "string" &&
        node.props.accessibilityRole === "toolbar",
    );
    expect(toolbar).toHaveLength(1);
    // The row sits after the LATEST answer, not the first.
    const seq = sequence(renderer.root);
    expect(seq.indexOf("Second answer")).toBeGreaterThan(
      seq.indexOf("First answer"),
    );
    await TestRenderer.act(async () => {
      (byLabel(renderer.root, "Good answer")[0].props.onPress as () => void)();
    });
    expect(onFeedback).toHaveBeenCalledWith("a2", "positive", undefined);
    TestRenderer.act(() => renderer.unmount());
  });

  it("(f) a 0-step turn reads 'Answered in Ns', not tappable", async () => {
    const renderer = await mount(
      React.createElement(MessageList, {
        ...baseThread,
        messages: [
          user("u1", "Thanks!", TURN, T0),
          answer(
            "a1",
            "Any time.",
            {
              structured: {
                work_trail: {
                  v: 1,
                  steps: [],
                  checked_count: 0,
                  elapsed_ms: 1_800,
                },
              },
            },
            TURN,
            T0 + 1_800,
          ),
        ],
      }),
    );
    expect(text(renderer.root)).toContain("Answered in 2s");
    expect(text(renderer.root)).not.toContain("Checked 0");
    expect(
      renderer.root.findAll(
        (node) =>
          typeof node.type !== "string" &&
          typeof node.props.accessibilityLabel === "string" &&
          (node.props.accessibilityLabel as string).startsWith("Answered in") &&
          typeof node.props.onPress === "function",
      ),
    ).toHaveLength(0);
    TestRenderer.act(() => renderer.unmount());
  });

  it("(g) finished steps sit above the header, then fold when the first words arrive", async () => {
    jest.useFakeTimers();
    const live = liveTurn({
      events: [
        event(1, "checking_events", "Rooftop Social"),
        event(2, "checking_sales"),
        event(3, "checking_orders"),
      ],
    });
    const thread = (messages: unknown[]) =>
      React.createElement(MessageList, {
        ...baseThread,
        messages,
        activeTurn: live,
      });
    let renderer!: ReturnType<typeof TestRenderer.create>;
    TestRenderer.act(() => {
      renderer = TestRenderer.create(thread([user("u1", "Who bought?")]));
    });
    // Each real step dwells 1.2 s (the #4637 pace), so walk the clock.
    for (let i = 0; i < 3; i += 1) {
      TestRenderer.act(() => {
        jest.advanceTimersByTime(1_300);
      });
    }
    let seq = sequence(renderer.root);
    const header = seq.indexOf("Looking at ticket orders");
    expect(header).toBeGreaterThan(-1);
    expect(seq.indexOf("Checking your events for Rooftop Social")).toBeLessThan(
      header,
    );
    expect(seq.indexOf("Checking ticket sales")).toBeLessThan(header);
    expect(seq.filter((entry) => entry.startsWith("<orb:"))).toEqual([
      "<orb:read>",
    ]);

    TestRenderer.act(() =>
      renderer.update(
        thread([
          user("u1", "Who bought?"),
          answer("local-stream-ct-4599-1", "Twelve people bought", {
            local_streaming: true,
          }),
        ]),
      ),
    );
    seq = sequence(renderer.root);
    expect(seq.join(" ")).not.toContain("Checking ticket sales");
    expect(seq.join(" ")).toMatch(/Checked 3 things · \d+s/);
    expect(seq.indexOf("Twelve people bought")).toBeGreaterThan(
      seq.findIndex((entry) => /Checked 3 things/.test(entry)),
    );
    TestRenderer.act(() => renderer.unmount());
  });

  it("(i) an answer with no prose and a card is not blank: the card's sentence leads", async () => {
    const renderer = await mount(
      React.createElement(MessageList, {
        ...baseThread,
        messages: [
          user("u1", "Show my events"),
          answer("a1", "", {
            structured: {
              rendition: {
                schema_version: 1,
                rendition_id: "events:empty",
                kind: "empty",
                title: "No events yet",
                body: "You have no upcoming events.",
              },
            },
          }),
        ],
      }),
    );
    const seq = sequence(renderer.root);
    const prose = seq.indexOf("You have no upcoming events.");
    expect(prose).toBeGreaterThan(-1);
    const card = renderer.root.findAll(
      (node) => node.type === "RenditionCardStub",
    );
    expect(card).toHaveLength(1);
    expect(seq.filter((entry) => entry.startsWith("<orb:"))).toHaveLength(1);
    TestRenderer.act(() => renderer.unmount());
  });
});

describe("#4599 composer while Ari works", () => {
  it("(e) Send becomes Stop, the field stays editable, Enter never sends, Stop calls stop", async () => {
    const onSend = jest.fn(() => true);
    const onStop = jest.fn();
    const onChangeText = jest.fn();
    const renderer = await mount(
      React.createElement(InputBar, {
        onSend,
        onStop,
        working: true,
        value: "and next week?",
        onChangeText,
      }),
    );
    const stop = byLabel(renderer.root, "Stop Ari");
    expect(stop).toHaveLength(1);
    expect(byLabel(renderer.root, "Send message to Ari")).toHaveLength(0);
    const input = renderer.root.findAll(
      (node) =>
        node.type === "TextInput" ||
        (node.props.accessibilityLabel === "Ask Ari" &&
          "editable" in node.props),
    )[0];
    expect(input.props.editable).toBe(true);
    await TestRenderer.act(async () => {
      (input.props.onKeyPress as (event: unknown) => void)({
        nativeEvent: { key: "Enter", shiftKey: false },
        preventDefault: () => undefined,
      });
    });
    expect(onSend).not.toHaveBeenCalled();
    expect(onChangeText).not.toHaveBeenCalled();
    await TestRenderer.act(async () => {
      (stop[0].props.onPress as () => void)();
    });
    expect(onStop).toHaveBeenCalledTimes(1);
    // Turn over: the same button is Send again.
    TestRenderer.act(() =>
      renderer.update(
        React.createElement(InputBar, {
          onSend,
          onStop,
          working: false,
          value: "and next week?",
          onChangeText,
        }),
      ),
    );
    expect(byLabel(renderer.root, "Send message to Ari")).toHaveLength(1);
    TestRenderer.act(() => renderer.unmount());
  });

  it("(e) the screen shows the working hint and hands the composer Stop", () => {
    const screen = fs.readFileSync(
      path.join(__dirname, "../../../screens/ari/AriChatScreen.tsx"),
      "utf8",
    );
    expect(screen).toContain("{ARI_TURN_COPY.composerHint}");
    expect(screen).toMatch(/working=\{ariWorking\}/);
    expect(screen).not.toContain("Ari is finishing your last message.");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ARI_TURN_COPY } = require("../ariTurnModel") as {
      ARI_TURN_COPY: { composerHint: string };
    };
    expect(ARI_TURN_COPY.composerHint).toBe(
      "Ari is working. You can type your next message.",
    );
  });
});

describe("#4599 A1.1 proposal card", () => {
  // #4599 compact card (design section 6): one row, Cancel as muted text on
  // the left, then Edit (outline) and the primary. At most one primary and
  // one outline button; Cancel is text, never a third pill.
  it("(h) Cancel is text, Edit the one outline, and the primary names its result", async () => {
    const renderer = await mount(
      React.createElement(ToolProposalCard, {
        toolName: "create_event",
        args: { title: "Rooftop Social", start_at: "2026-12-14T19:00:00Z" },
        isExecuting: false,
        onConfirm: async () => ({ ok: true }),
        onCancel: () => undefined,
        proposalId: "33333333-3333-4333-8333-333333333333",
      }),
    );
    const cancel = byLabel(renderer.root, "Cancel proposal")[0];
    expect(cancel).toBeDefined();
    // Climb to the row that holds Cancel and count its buttons.
    let row: Instance | null = cancel.parent;
    while (row && typeof row.type !== "string") row = row.parent;
    const buttons = (row as Instance).findAll(
      (node) =>
        typeof node.type !== "string" &&
        node.props.accessibilityRole === "button" &&
        typeof node.props.onPress === "function",
    );
    expect(buttons.length).toBeLessThanOrEqual(3);
    const edit = byLabel(renderer.root, "Edit proposal");
    expect(edit).toHaveLength(1);
    const outlined = buttons.filter((node) => {
      const style = typeof node.props.style === "function"
        ? (node.props.style as (s: { pressed: boolean }) => unknown)({ pressed: false })
        : node.props.style;
      return (StyleSheet.flatten(style as never) as { borderWidth?: number } | undefined)?.borderWidth === 1;
    });
    expect(outlined).toEqual([edit[0]]);
    expect(text(row as Instance)).not.toMatch(/\bConfirm\b/);
    TestRenderer.act(() => renderer.unmount());
  });
});

describe("#4599 waiting clock and next prompts (pure rules)", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const model = require("../ariTurnModel") as typeof import("../ariTurnModel");

  it("counts quiet / long wait / no word from the LAST event and the hard timeout from send (A1.2)", () => {
    const sent = 0;
    const at = (nowMs: number, lastEventAtMs: number) =>
      model.ariWaitPhase({ nowMs, sentAtMs: sent, lastEventAtMs });
    expect(at(4_000, 0)).toMatchObject({ quiet: false, elapsedSeconds: null });
    expect(at(5_000, 0)).toMatchObject({ quiet: true, longWait: false });
    // A paced hold on an early answer: steps keep arriving, so no quiet line,
    // but the seconds counter still counts from send.
    expect(at(12_000, 11_000)).toMatchObject({
      quiet: false,
      longWait: false,
      elapsedSeconds: 12,
    });
    expect(at(15_000, 0)).toMatchObject({ longWait: true, noWord: false });
    expect(at(20_000, 0)).toMatchObject({
      noWord: true,
      longWait: false,
      quiet: false,
    });
    expect(at(45_000, 44_000)).toMatchObject({ timedOut: true, noWord: false });
    // Keep waiting restarts the long-wait clock.
    expect(
      model.ariWaitPhase({
        nowMs: 16_000,
        sentAtMs: 0,
        lastEventAtMs: 0,
        longWaitDismissedAtMs: 15_500,
      }).longWait,
    ).toBe(false);
  });

  it("renders only server-sent suggested prompts, max three, as one sideways row", async () => {
    expect(model.parseAriSuggestedPrompts(undefined)).toEqual([]);
    expect(
      model.parseAriSuggestedPrompts([
        { label: "Sales this week", prompt: "Show sales this week" },
        { label: "Make a code", prompt: "Make a 10% code", fill_only: true },
        { label: "", prompt: "dropped" },
        { label: "Four", prompt: "4" },
        { label: "Five", prompt: "5" },
      ]),
    ).toEqual([
      {
        label: "Sales this week",
        prompt: "Show sales this week",
        fillOnly: false,
      },
      { label: "Make a code", prompt: "Make a 10% code", fillOnly: true },
      { label: "Four", prompt: "4", fillOnly: false },
    ]);
    const onSendPrompt = jest.fn();
    const renderer = await mount(
      React.createElement(MessageList, {
        ...baseThread,
        onSendPrompt,
        messages: [
          user("u1", "Hi"),
          answer("a1", "Hello.", {
            structured: {
              suggested_prompts: [
                { label: "Sales this week", prompt: "Show sales this week" },
              ],
            },
          }),
        ],
      }),
    );
    const chip = byLabel(renderer.root, "Sales this week");
    expect(chip).toHaveLength(1);
    let scroller: Instance | null = chip[0].parent;
    while (scroller && scroller.props.horizontal !== true)
      scroller = scroller.parent;
    expect(scroller?.props.horizontal).toBe(true);
    await TestRenderer.act(async () => {
      (chip[0].props.onPress as () => void)();
    });
    expect(onSendPrompt).toHaveBeenCalledWith("Show sales this week");
    TestRenderer.act(() => renderer.unmount());
  });
});
