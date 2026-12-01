/**
 * #4599 tester (adversarial): the ONE orb of a turn is never remounted from
 * "Sending…" through streaming to the committed answer, including the moment
 * the optimistic owner row and the local stream draft are replaced by their
 * committed rows and the live turn clears. A remount would replay the orb's
 * entrance and break the one-orb contract (§1.1). Copied harness from the
 * implementor suite; the angle (identity across row replacement) is new.
 */
import React from "react";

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

const orbMounts = { count: 0 };
jest.mock("../AriOrb", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require("react");
  return {
    AriOrb: (props: { state?: string }) => {
      ReactModule.useEffect(() => {
        orbMounts.count += 1;
      }, []);
      return ReactModule.createElement("AriOrbStub", { state: props.state });
    },
  };
});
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

describe("#4599 tester: one orb identity across the whole turn", () => {
  it("mounts the orb once from sending to the committed answer", async () => {
    orbMounts.count = 0;
    const optimisticUser = user(`local-turn-${TURN}`, "How are sales?");
    const committedUser = user("u1", "How are sales?");
    const render = (
      messages: unknown[],
      activeTurn: unknown,
    ): React.ReactElement =>
      React.createElement(MessageList, {
        ...baseThread,
        messages,
        activeTurn,
      });
    const renderer = await mount(
      render([optimisticUser], liveTurn({ accepted: false })),
    );
    const orbs = (): string[] =>
      sequence(renderer.root).filter((entry) => entry.startsWith("<orb:"));
    expect(orbs()).toHaveLength(1);
    const steps: Array<[unknown[], unknown]> = [
      [[committedUser], liveTurn({ events: [event(1, "checking_sales")] })],
      [
        [
          committedUser,
          answer("local-stream-ct-4599-1", "Sales are up", {
            local_streaming: true,
          }),
        ],
        liveTurn({ events: [event(1, "checking_sales")] }),
      ],
      [
        [committedUser, answer("a1", "Sales are up this week.")],
        liveTurn({
          events: [event(1, "checking_sales")],
          delivery: "sent",
          presentationTerminal: true,
        }),
      ],
      [[committedUser, answer("a1", "Sales are up this week.")], null],
    ];
    for (const [messages, activeTurn] of steps) {
      await TestRenderer.act(async () => {
        renderer.update(render(messages, activeTurn));
      });
      expect(orbs()).toHaveLength(1);
    }
    expect(orbMounts.count).toBe(1);
    TestRenderer.act(() => renderer.unmount());
  });
});
