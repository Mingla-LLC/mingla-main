import React from "react";

import type { AgentMessage } from "../../../services/agentChatService";

const TestRenderer = require("react-test-renderer") as {
  act: (callback: () => void) => void;
  create: (node: React.ReactElement) => {
    root: {
      findAllByType: (
        type: string,
      ) => Array<{ props: Record<string, unknown> }>;
    };
    unmount: () => void;
  };
};

jest.mock("react-native", () => {
  const React = require("react");
  return {
    FlatList: ({
      data,
      renderItem,
    }: {
      data: unknown[];
      renderItem: (args: { item: unknown }) => React.ReactNode;
    }) =>
      React.createElement(
        "flat-list",
        null,
        ...data.map((item, index) =>
          React.createElement(
            React.Fragment,
            { key: index },
            renderItem({ item }),
          ),
        ),
      ),
    Pressable: ({ children, ...props }: { children?: React.ReactNode }) =>
      React.createElement("pressable", props, children),
    StyleSheet: { create: (styles: unknown) => styles },
    Text: ({ children, ...props }: { children?: React.ReactNode }) =>
      React.createElement("text", props, children),
    View: ({ children, ...props }: { children?: React.ReactNode }) =>
      React.createElement("view", props, children),
  };
});
jest.mock("lucide-react-native", () => ({ Check: () => null }));
// [TEST-MOD-APPROVED #4420] the Graphite token names (color/space/type/…) join
// the partial mock: the screens now read them instead of the retired names.
jest.mock("../../../constants/designSystem", () => {
  const token: object = new Proxy({}, { get: (_t, key) => (key === Symbol.toPrimitive ? () => 0 : token) });
  return {
    color: token, space: token, type: token, edge: token, materials: token, scrim: token, shadow: token, size: token, ariPalette: token,
  ariThread: {
    gapGroup: 4,
    gapTurn: 10,
    orbGap: 8,
    ribbonPadH: 10,
    ribbonPadV: 5,
  },
  glass: { tint: { profileBase: "x" }, border: { profileBase: "x" } },
  radius: { full: 999 },
  semantic: { error: "red", success: "green", successTint: "green" },
  spacing: { sm: 8, md: 16, xl: 32 },
  typography: { bodySm: { fontSize: 13 }, caption: { fontSize: 12 } },
  };
});
// #4599 — the Ari turn header (orb, live step, trail) and the answer action
// row are boundaries for this suite; each has its own render suite.
jest.mock("../AriTurnHeader", () => ({ AriTurnHeader: () => null }));
jest.mock("../AriAnswerActions", () => ({
  AriAnswerActions: () => null,
  AriNextPrompts: () => null,
}));
jest.mock("../ChatBubble", () => ({
  ChatBubble: () => React.createElement("chat-bubble"),
}));
jest.mock("../ToolProposalCard", () => ({
  ToolProposalCard: () => React.createElement("proposal-card"),
}));
jest.mock("../ResponseCard", () => ({
  ResponseCard: () => React.createElement("response-card"),
}));
// [TEST-MOD-APPROVED #3429] MessageList now imports AriAttachmentCards
// statically (the old React.lazy deferred nothing — AriChatScreen already
// imported the same module eagerly — and only forced Metro to hoist it and its
// service deps into the EAGER __common chunk). This suite mocks every other
// heavy sibling the same way; the file-card module joins that list. No
// assertion changes.
jest.mock("../AriAttachmentCards", () => ({
  AriSentAttachments: () => null,
  AriAttachmentTray: () => null,
}));
jest.mock("../QuickReplyChips", () => ({
  QuickReplyChips: (props: Record<string, unknown>) =>
    React.createElement("quick-reply-chips", props),
}));
jest.mock("../ClarifyingCard", () => ({
  ClarifyingCard: (props: Record<string, unknown>) =>
    React.createElement("clarifying-card", props),
}));
jest.mock("../MultiSelectPrompt", () => ({
  MultiSelectPrompt: (props: Record<string, unknown>) =>
    React.createElement("multi-select-prompt", props),
}));

const { MessageList } =
  require("../MessageList") as typeof import("../MessageList");

beforeAll(() => {
  (
    globalThis as typeof globalThis & {
      requestAnimationFrame: (callback: () => void) => number;
    }
  ).requestAnimationFrame = () => 1;
});

test("#1985 T-9 renders server-provided date values as semantic chips, not a free-text-only card", () => {
  const message: AgentMessage = {
    id: "assistant-date-question",
    conversation_id: "conversation-1",
    role: "assistant",
    content: {
      text: "Which date and time should I use?",
      structured: {
        choices: {
          schema_version: 2,
          question_id: "question-date",
          kind: "clarifying",
          prompt: "Which date and time should I use?",
          required_slot_keys: ["start_at", "timezone"],
          options: [
            {
              id: "date-one",
              label: "Fri, Aug 28 at 7:00 PM",
              payload: {
                type: "slot_patch",
                slot_updates: {
                  start_at: {
                    original_text: "end of this month",
                    precision: "instant",
                    local_date: "2026-08-28",
                    local_time: "19:00",
                    timezone: "Africa/Lagos",
                    resolved_iso: "2026-08-28T18:00:00.000Z",
                    source: "choice",
                  },
                  timezone: "Africa/Lagos",
                },
              },
            },
          ],
        },
      },
    },
    client_turn_id: null,
    tool_calls: null,
    tool_results: null,
    created_at: "2026-08-13T16:00:00.000Z",
  };

  let tree!: ReturnType<typeof TestRenderer.create>;
  TestRenderer.act(() => {
    tree = TestRenderer.create(
      <MessageList
        messages={[message]}
        pendingAction={null}
        isExecuting={false}
        onConfirm={async () => ({ ok: true })}
        onCancel={() => undefined}
        onSendChoice={() => undefined}
      />,
    );
  });

  expect(tree.root.findAllByType("quick-reply-chips")).toHaveLength(1);
  expect(tree.root.findAllByType("clarifying-card")).toHaveLength(0);
  tree.unmount();
});

test("#3355 a later turn removes stale historical choices", () => {
  const choiceMessage: AgentMessage = {
    id: "assistant-old-question",
    conversation_id: "conversation-1",
    role: "assistant",
    content: {
      text: "Which date should I use?",
      structured: {
        choices: {
          schema_version: 2,
          question_id: "question-old",
          kind: "clarifying",
          prompt: "Which date should I use?",
          required_slot_keys: ["start_at"],
          options: [
            {
              id: "date-old",
              label: "Friday at 7 PM",
              payload: {
                type: "slot_patch",
                slot_updates: { start_at: "2026-12-04T19:00:00.000Z" },
              },
            },
          ],
        },
      },
    },
    client_turn_id: null,
    tool_calls: null,
    tool_results: null,
    created_at: "2026-10-29T16:00:00.000Z",
  };
  const laterUserMessage: AgentMessage = {
    id: "user-later-answer",
    conversation_id: "conversation-1",
    role: "user",
    content: { text: "Use December 12 at 7 PM." },
    client_turn_id: "turn-later",
    tool_calls: null,
    tool_results: null,
    created_at: "2026-10-29T16:01:00.000Z",
  };

  let tree!: ReturnType<typeof TestRenderer.create>;
  TestRenderer.act(() => {
    tree = TestRenderer.create(
      <MessageList
        messages={[choiceMessage, laterUserMessage]}
        pendingAction={null}
        isExecuting={false}
        onConfirm={async () => ({ ok: true })}
        onCancel={() => undefined}
        onSendChoice={() => undefined}
      />,
    );
  });

  expect(tree.root.findAllByType("quick-reply-chips")).toHaveLength(0);
  tree.unmount();
});
