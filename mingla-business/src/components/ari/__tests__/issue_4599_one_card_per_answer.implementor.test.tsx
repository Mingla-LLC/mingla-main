// MINGLA-INVARIANT: I-ARI-ONE-CARD-PER-ANSWER-THREAD | issue #4599 | When a turn's reply carries a read card (rendition_id "read:<tool>"), the thread does not also draw the legacy per-tool row for that same read in that same turn.
/**
 * #4599 tester P1-1: a sales answer drew two cards, the new ticket-sales
 * rendition AND the legacy "Orders / Event reconciliation" row MessageList
 * builds for the stored reconciliation tool row. Mounted on the real
 * MessageList with the production row order (user, tool, assistant).
 */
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

function salesTurn(
  turn: string,
  rendition: Record<string, unknown> | null,
): AgentMessage[] {
  return [
    {
      ...base,
      id: `${turn}-user`,
      role: "user",
      content: { text: "How many tickets has Live payment test sold?" },
      client_turn_id: turn,
    },
    {
      ...base,
      id: `${turn}-tool`,
      role: "tool",
      content: {},
      client_turn_id: turn,
      tool_results: {
        tool_name: "get_event_order_reconciliation",
        result: RECONCILIATION,
        outcome: "executed",
      },
    },
    {
      ...base,
      id: `${turn}-ari`,
      role: "assistant",
      content: {
        text: "Live payment test (team only) has sold 4 tickets (₦300 net), from its orders.",
        ...(rendition ? { structured: { rendition } } : {}),
      },
      client_turn_id: turn,
    },
  ] as unknown as AgentMessage[];
}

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

describe("#4599 one card per answer in the real thread", () => {
  test("a sales answer with its read card draws only the ticket-sales card", () => {
    expect(cards(salesTurn("t1", SALES_CARD))).toEqual({
      responses: 0,
      renditions: 1,
    });
  });

  test("a turn with no read card keeps the legacy reconciliation row", () => {
    expect(cards(salesTurn("t1", null))).toEqual({
      responses: 1,
      renditions: 0,
    });
  });

  test("a read card in one turn never hides the same read in another turn", () => {
    const earlier = salesTurn("t1", null);
    const later = salesTurn("t2", SALES_CARD);
    expect(cards([...earlier, ...later])).toEqual({
      responses: 1,
      renditions: 1,
    });
  });

  test("two sales reads in one turn: only the answering (last) read loses its row", () => {
    const turn = salesTurn("t1", SALES_CARD);
    const earlierRead = {
      ...turn[1],
      id: "t1-tool-detty",
      tool_results: {
        tool_name: "get_event_order_reconciliation",
        result: {
          ...RECONCILIATION,
          event_id: "97150470-b078-49b9-b724-6d294b2c7aea",
          event_title: "Detty December Weekend",
        },
        outcome: "executed",
      },
    } as AgentMessage;
    expect(cards([turn[0], earlierRead, turn[1], turn[2]])).toEqual({
      responses: 1,
      renditions: 1,
    });
  });

  test("an older stored sales card (key_value dump, no event-sales tiles) keeps the row", () => {
    // Production shape, 1 Dec 11:08 (Detty turn), before this PR.
    const oldCard = {
      schema_version: 2,
      rendition_id: "read:get_event_order_reconciliation",
      kind: "result",
      eyebrow: "Mingla workspace",
      title: "From your Mingla workspace",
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
          ],
        },
      ],
    };
    expect(cards(salesTurn("t1", oldCard))).toEqual({
      responses: 1,
      renditions: 1,
    });
  });

  test("an analytics read card with shapes off keeps the curated analytics row", () => {
    const turn = "t1";
    const messages = [
      {
        ...base,
        id: "a-user",
        role: "user",
        content: { text: "How is my brand doing?" },
        client_turn_id: turn,
      },
      {
        ...base,
        id: "a-tool",
        role: "tool",
        content: {},
        client_turn_id: turn,
        tool_results: {
          tool_name: "get_brand_analytics",
          result: {
            conversion: {
              customers_driven_30d: 3,
              value_cents_30d: { NGN: 30000 },
            },
            venue: null,
          },
          outcome: "executed",
        },
      },
      {
        ...base,
        id: "a-ari",
        role: "assistant",
        content: {
          text: "Mingla drove 3 customers in the last 30 days.",
          structured: {
            rendition: {
              schema_version: 2,
              rendition_id: "read:get_brand_analytics",
              kind: "result",
              title: "From your Mingla workspace",
              body: "Here are the matching records from your Mingla workspace.",
              state: "ready",
              blocks: [
                {
                  type: "key_value",
                  version: 1,
                  id: "facts",
                  rows: [{ label: "NGN", value: "30000" }],
                },
              ],
            },
          },
        },
        client_turn_id: turn,
      },
    ] as unknown as AgentMessage[];
    expect(cards(messages)).toEqual({ responses: 1, renditions: 1 });
  });
});
