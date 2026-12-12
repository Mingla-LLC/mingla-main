// #4599 tester retest 1 (adversarial): the one-card rule keeps the legacy row
// when the turn has no read card (title unresolved) or only a proposal card.
import React from "react";

import type { AgentMessage } from "../../../services/agentChatService";

type Node = { type: unknown; props: Record<string, unknown> };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  act: (callback: () => void) => void;
  create: (node: React.ReactElement) => {
    root: { findAll: (predicate: (node: Node) => boolean) => Node[] };
    unmount: () => void;
  };
};

jest.mock("react-native", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require("react");
  return {
    FlatList: ({
      data,
      renderItem,
    }: {
      data: unknown[];
      renderItem: (args: { item: unknown }) => React.ReactNode;
    }) =>
      ReactModule.createElement(
        "flat-list",
        null,
        ...data.map((item, index) =>
          ReactModule.createElement(
            ReactModule.Fragment,
            { key: index },
            renderItem({ item }),
          ),
        ),
      ),
    Pressable: ({ children, ...props }: { children?: React.ReactNode }) =>
      ReactModule.createElement("pressable", props, children),
    StyleSheet: { create: (styles: unknown) => styles },
    Text: ({ children, ...props }: { children?: React.ReactNode }) =>
      ReactModule.createElement("text", props, children),
    View: ({ children, ...props }: { children?: React.ReactNode }) =>
      ReactModule.createElement("view", props, children),
  };
});
jest.mock("lucide-react-native", () => ({ Check: () => null }));
jest.mock("../../../constants/designSystem", () => {
  const token: object = new Proxy(
    {},
    { get: (_t, key) => (key === Symbol.toPrimitive ? () => 0 : token) },
  );
  return {
    color: token,
    space: token,
    type: token,
    edge: token,
    materials: token,
    scrim: token,
    shadow: token,
    size: token,
    ariPalette: token,
    // [TEST-MOD-APPROVED #4599] the Ari theme (ariTheme.ts) and the scope
    // line read these at module load.
    ariScheme: { dark: token, light: token },
    durations: token,
    ariThread: {
      gapGroup: 4,
      gapTurn: 10,
      orbGap: 8,
      ribbonPadH: 10,
      ribbonPadV: 5,
      tertiaryText: "grey",
    },
    glass: { tint: { profileBase: "x" }, border: { profileBase: "x" } },
    radius: { full: 999 },
    semantic: { error: "red", success: "green", successTint: "green" },
    spacing: { xs: 4, sm: 8, md: 16, xl: 32 },
    typography: { bodySm: { fontSize: 13 }, caption: { fontSize: 12 } },
  };
});
jest.mock("../AriTurnHeader", () => ({ AriTurnHeader: () => null }));
jest.mock("../AriAnswerActions", () => ({
  AriAnswerActions: () => null,
  AriNextPrompts: () => null,
}));
jest.mock("../ChatBubble", () => ({
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  ChatBubble: () => require("react").createElement("chat-bubble"),
}));
jest.mock("../ToolProposalCard", () => ({ ToolProposalCard: () => null }));
jest.mock("../ResponseCard", () => ({
  ResponseCard: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("response-card", props),
}));
jest.mock("../AriAttachmentCards", () => ({
  AriSentAttachments: () => null,
  AriAttachmentTray: () => null,
}));
jest.mock("../QuickReplyChips", () => ({ QuickReplyChips: () => null }));
jest.mock("../ClarifyingCard", () => ({ ClarifyingCard: () => null }));
jest.mock("../MultiSelectPrompt", () => ({ MultiSelectPrompt: () => null }));
jest.mock("../renditions/AriRenditionPreview", () => ({
  AriRenditionCard: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("rendition-card", props),
}));

const { MessageList } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("../MessageList") as typeof import("../MessageList");

beforeAll(() => {
  (
    globalThis as typeof globalThis & {
      requestAnimationFrame: (callback: () => void) => number;
    }
  ).requestAnimationFrame = () => 1;
});

const EVENT = "62135e70-9d1d-4fb9-a5b3-2827f703c9fb";
const RECONCILIATION = {
  event_id: EVENT,
  event_title: "Live payment test (team only)",
  sold_count: 4,
  revenue_cents_by_currency: { NGN: 30000 },
  refunded_cents_by_currency: { NGN: 0 },
  net_revenue_cents_by_currency: { NGN: 30000 },
  revenue_cents: 30000,
  refunded_cents: 0,
  net_revenue_cents: 30000,
  currency: "NGN",
  currencies: ["NGN"],
};

const base = {
  conversation_id: "c1",
  tool_calls: null,
  tool_results: null,
  created_at: "2026-12-01T11:08:04Z",
};

function cards(messages: AgentMessage[]): {
  responses: number;
  renditions: number;
} {
  let renderer!: ReturnType<typeof TestRenderer.create>;
  TestRenderer.act(() => {
    renderer = TestRenderer.create(
      <MessageList
        messages={messages}
        pendingAction={null}
        isExecuting={false}
        onConfirm={async () => ({ ok: true })}
        onCancel={() => undefined}
      />,
    );
  });
  const counts = {
    responses: renderer.root.findAll((node) => node.type === "response-card")
      .length,
    renditions: renderer.root.findAll((node) => node.type === "rendition-card")
      .length,
  };
  TestRenderer.act(() => renderer.unmount());
  return counts;
}

const toolRow = (
  turn: string,
  n: number,
  tool: string,
  result: unknown,
  outcome = "executed",
) =>
  ({
    ...base,
    id: `${turn}-tool-${n}`,
    role: "tool",
    content: {},
    client_turn_id: turn,
    tool_results: { tool_name: tool, result, outcome },
  }) as unknown as AgentMessage;
const ari = (turn: string, rendition: Record<string, unknown> | null) =>
  ({
    ...base,
    id: `${turn}-ari`,
    role: "assistant",
    content: {
      text: "Answer.",
      ...(rendition ? { structured: { rendition } } : {}),
    },
    client_turn_id: turn,
  }) as unknown as AgentMessage;
const user = (turn: string) =>
  ({
    ...base,
    id: `${turn}-user`,
    role: "user",
    content: { text: "Q" },
    client_turn_id: turn,
  }) as unknown as AgentMessage;

const OTHER = "97150470-b078-49b9-b724-6d294b2c7aea";
const SALES_CARD = {
  schema_version: 2,
  rendition_id: "read:get_event_order_reconciliation",
  kind: "result",
  title: "Live payment test (team only)",
  body: "Ticket sales · from orders",
  state: "ready",
  blocks: [
    {
      type: "metrics",
      version: 1,
      id: "event-sales",
      items: [
        { id: "sold", label: "Tickets sold", value: "4" },
        { id: "net-ngn", label: "Net revenue", value: "₦300" },
      ],
    },
  ],
};
const DETTY = {
  ...RECONCILIATION,
  event_id: OTHER,
  event_title: "Detty December Weekend",
  sold_count: 2,
};
/** The production 1 Dec 11:08 Detty turn: an older read card with the field dump. */
const OLD_DUMP = {
  schema_version: 2,
  rendition_id: "read:get_event_order_reconciliation",
  kind: "result",
  eyebrow: "Mingla workspace",
  title: "Here are the matching records from your Mingla workspace.",
  body: "Here are the matching records from your Mingla workspace.",
  state: "ready",
  blocks: [
    {
      type: "key_value",
      version: 1,
      id: "facts",
      rows: [
        { label: "Sold Count", value: "2" },
        { label: "NGN", value: "0" },
        { label: "NGN", value: "0" },
        { label: "NGN", value: "0" },
      ],
    },
  ],
};

describe("#4599 tester: the one-card rule never hides information", () => {
  test("a sales read with no card (title unresolved) keeps its row", () => {
    const messages = [
      user("t1"),
      toolRow("t1", 1, "get_event_order_reconciliation", RECONCILIATION),
      ari("t1", null),
    ];
    expect(cards(messages)).toEqual({ responses: 1, renditions: 0 });
  });

  test("a proposal card in the same turn never hides the sales row", () => {
    const proposal = {
      schema_version: 2,
      rendition_id: "proposal:update_event",
      kind: "proposal",
      title: "Update Live payment test",
      body: "Check, then confirm.",
      state: "ready",
      blocks: [{ type: "paragraph", version: 1, id: "p", text: "x" }],
    };
    const messages = [
      user("t1"),
      toolRow("t1", 1, "get_event_order_reconciliation", RECONCILIATION),
      ari("t1", proposal),
    ];
    expect(cards(messages)).toEqual({ responses: 1, renditions: 1 });
  });
  test("the answering sales read is hidden under its card (one card)", () => {
    const messages = [
      user("t1"),
      toolRow("t1", 1, "get_event_order_reconciliation", RECONCILIATION),
      ari("t1", SALES_CARD),
    ];
    expect(cards(messages)).toEqual({ responses: 0, renditions: 1 });
  });

  test("two sales reads in one turn: the earlier event keeps its row", () => {
    const messages = [
      user("t1"),
      toolRow("t1", 1, "get_event_order_reconciliation", DETTY),
      toolRow("t1", 2, "get_event_order_reconciliation", RECONCILIATION),
      ari("t1", SALES_CARD),
    ];
    expect(cards(messages)).toEqual({ responses: 1, renditions: 1 });
  });

  test("an older stored turn with the field-dump read card keeps its labelled row", () => {
    const messages = [
      user("t1"),
      toolRow("t1", 1, "get_event_order_reconciliation", DETTY),
      ari("t1", OLD_DUMP),
    ];
    expect(cards(messages)).toEqual({ responses: 1, renditions: 1 });
  });

  test("an analytics read under a generic read card (shapes off) keeps its analytics row", () => {
    const dump = {
      ...OLD_DUMP,
      rendition_id: "read:get_brand_analytics",
      title: "Brand analytics",
    };
    const messages = [
      user("t1"),
      toolRow("t1", 1, "get_brand_analytics", {
        range: "30d",
        views: 120,
        orders: 4,
        revenue_cents_by_currency: { NGN: 30000 },
      }),
      ari("t1", dump),
    ];
    expect(cards(messages)).toEqual({ responses: 1, renditions: 1 });
  });

  test("a sales row from an earlier turn stays under a later turn's sales card", () => {
    const messages = [
      user("t1"),
      toolRow("t1", 1, "get_event_order_reconciliation", DETTY),
      ari("t1", null),
      user("t2"),
      toolRow("t2", 1, "get_event_order_reconciliation", RECONCILIATION),
      ari("t2", SALES_CARD),
    ];
    expect(cards(messages)).toEqual({ responses: 1, renditions: 1 });
  });

  test("an older (superseded) sales answer and a newer one each show only their card", () => {
    const messages = [
      user("t1"),
      toolRow("t1", 1, "get_event_order_reconciliation", DETTY),
      ari("t1", { ...SALES_CARD, title: "Detty December Weekend" }),
      user("t2"),
      toolRow("t2", 1, "get_event_order_reconciliation", RECONCILIATION),
      ari("t2", SALES_CARD),
    ];
    expect(cards(messages)).toEqual({ responses: 0, renditions: 2 });
  });

  test("a failed sales read after a good one never hides the good one's row", () => {
    const messages = [
      user("t1"),
      toolRow("t1", 1, "get_event_order_reconciliation", DETTY),
      toolRow("t1", 2, "get_event_order_reconciliation", undefined, "failed"),
      ari("t1", SALES_CARD),
    ];
    expect(cards(messages).responses).toBe(1);
  });

  test("rows without a turn id (old stored rows) are never hidden", () => {
    const messages = [
      { ...user("t1"), client_turn_id: null },
      {
        ...toolRow("t1", 1, "get_event_order_reconciliation", DETTY),
        client_turn_id: null,
      },
      { ...ari("t1", SALES_CARD), client_turn_id: null },
    ] as unknown as AgentMessage[];
    expect(cards(messages)).toEqual({ responses: 1, renditions: 1 });
  });
});
