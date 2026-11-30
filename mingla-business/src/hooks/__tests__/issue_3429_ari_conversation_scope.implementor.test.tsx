/**
 * #3429 REWORK-1 implementor proof — D-2 local turns are scoped to their
 * conversation, and a finishing turn never moves a person who navigated away.
 */

import React from "react";

const { create, act } = require("react-test-renderer") as {
  create: (node: React.ReactElement) => unknown;
  act: (callback: () => void | Promise<void>) => void | Promise<void>;
};

interface MountedRenderer {
  unmount: () => void;
}

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mockSendAgentMessage = jest.fn();
const mockSendAriStreamTurn = jest.fn();
const mockFetchMessages = jest.fn(async () => []);
const mockFetchAriTurnStatus = jest.fn();
const mockRetryAriTurn = jest.fn();
const mountedRenderers: MountedRenderer[] = [];
const mockQueryResult = { data: [] as unknown[], isLoading: false };
const mockQueryClient = {
  invalidateQueries: jest.fn(),
  setQueryData: jest.fn(),
};

jest.mock("@tanstack/react-query", () => ({
  useQuery: () => mockQueryResult,
  useQueryClient: () => mockQueryClient,
}));
jest.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: jest.fn() }) },
}));
jest.mock("../../components/ui/useShareNetworkState", () => ({
  useShareNetworkState: () => true,
}));
jest.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthReady: true }),
}));
jest.mock("../../services/agentChatService", () => ({
  fetchMessages: () => mockFetchMessages(),
  sendAgentMessage: (request: unknown) => mockSendAgentMessage(request),
}));
jest.mock("../../services/ari/ariStreamTransport", () => ({
  ariNextStreamWord: (visibleText: string, bufferedText: string) => {
    const remainder = bufferedText.slice(visibleText.length);
    const next = /^\s*\S+(?:\s+|$)/.exec(remainder)?.[0] ?? remainder;
    const text = visibleText + next;
    return { text, delayMs: 0, done: text === bufferedText };
  },
  sendAriStreamTurn: (request: unknown, callbacks: unknown) =>
    mockSendAriStreamTurn(request, callbacks),
}));
jest.mock("../../services/ariTurnService", () => ({
  fetchAriTurnStatus: (clientTurnId: string) =>
    mockFetchAriTurnStatus(clientTurnId),
  retryAriTurn: (clientTurnId: string) => mockRetryAriTurn(clientTurnId),
  stopAriTurn: jest.fn(),
  subscribeAriTurnActivity: () => jest.fn(),
}));
jest.mock("../../services/ariPolishAnalytics", () => ({
  captureAriActivityDisplayed: jest.fn(),
  captureAriTurnOutcome: jest.fn(),
}));
jest.mock("../../services/ariAttachmentService", () => ({
  discardAriAttachment: jest.fn(),
}));

import { useAgentChat, type UseAgentChatResult } from "../useAgentChat";

let latest: UseAgentChatResult | null = null;

function Probe(): null {
  latest = useAgentChat(null, "brand-a");
  return null;
}

function mountProbe(): void {
  mountedRenderers.push(create(<Probe />) as MountedRenderer);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

function textResponse(clientTurnId: string, conversationId: string) {
  return {
    kind: "text" as const,
    text: "Ari finished",
    conversation_id: conversationId,
    message_id: `assistant-${clientTurnId}`,
    task_state_revision: 2,
    client_turn_id: clientTurnId,
    attempt_status: "completed" as const,
    conversation_title: "Ari conversation",
  };
}

function turnStatus(
  clientTurnId: string,
  conversationId: string,
  status: "accepted" | "running" | "stopped",
  attemptNumber = 1,
) {
  const now = new Date().toISOString();
  return {
    attempt: {
      id: `attempt-${clientTurnId}`,
      conversation_id: conversationId,
      user_message_id: `user-${clientTurnId}`,
      client_turn_id: clientTurnId,
      attempt_number: attemptNumber,
      status,
      error_code: null,
      accepted_at: now,
      started_at: status === "accepted" ? null : now,
      terminal_at: status === "stopped" ? now : null,
      updated_at: now,
    },
    events: [],
  };
}

describe("#3429 D-2 local turns belong to one conversation", () => {
  beforeEach(() => {
    latest = null;
    jest.clearAllMocks();
    mockSendAgentMessage.mockReset();
    mockSendAriStreamTurn.mockReset();
    mockFetchAriTurnStatus.mockReset();
    mockFetchAriTurnStatus.mockRejectedValue(new Error("status unavailable"));
    mockRetryAriTurn.mockReset();
    mockSendAriStreamTurn.mockResolvedValue({
      response: {
        kind: "error",
        code: "EDGE_UNAVAILABLE",
        message: "edge unavailable",
      },
      transport: "json",
    });
  });

  afterEach(async () => {
    await act(async () => {
      for (const renderer of mountedRenderers.splice(0)) renderer.unmount();
    });
  });

  it("hides conversation A's rows and activity in B and restores them exactly once in A", async () => {
    mockSendAgentMessage.mockImplementationOnce(
      async (request: Record<string, unknown>) =>
        textResponse(request.client_turn_id as string, "conversation-a"),
    );
    await act(async () => {
      mountProbe();
    });
    act(() => {
      latest!.setConversationId("conversation-a");
    });
    await act(async () => {
      await latest!.sendMessage("Only for A");
    });
    expect(latest!.conversationId).toBe("conversation-a");
    expect(latest!.messages).toHaveLength(1);

    act(() => {
      latest!.setConversationId("conversation-b");
    });
    expect(latest!.messages).toEqual([]);
    expect(latest!.activeTurn).toBeNull();

    act(() => {
      latest!.setConversationId(null);
    });
    expect(latest!.messages).toEqual([]);

    act(() => {
      latest!.setConversationId("conversation-a");
    });
    expect(latest!.messages).toHaveLength(1);
    expect((latest!.messages[0].content as { text?: string }).text).toBe(
      "Only for A",
    );
  });

  it("keeps the person in B when a New conversation turn finishes in C", async () => {
    const pending = deferred<ReturnType<typeof textResponse>>();
    mockSendAgentMessage.mockImplementationOnce(() => pending.promise);
    await act(async () => {
      mountProbe();
    });
    let original!: Promise<unknown>;
    act(() => {
      original = latest!.sendMessage("Start something new");
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(latest!.messages).toHaveLength(1);
    const clientTurnId = (
      mockSendAgentMessage.mock.calls[0][0] as Record<string, unknown>
    ).client_turn_id as string;

    act(() => {
      latest!.setConversationId("conversation-b");
    });
    expect(latest!.messages).toEqual([]);
    expect(latest!.activeTurn).toBeNull();
    // Single-flight gating stays global.
    expect(latest!.isSending).toBe(true);

    await act(async () => {
      pending.resolve(textResponse(clientTurnId, "conversation-c"));
      await original;
    });
    expect(latest!.conversationId).toBe("conversation-b");
    expect(latest!.messages).toEqual([]);

    act(() => {
      latest!.setConversationId("conversation-c");
    });
    expect(latest!.messages).toHaveLength(1);
  });

  it("follows the canonical conversation when the person stayed on New conversation", async () => {
    mockSendAgentMessage.mockImplementationOnce(
      async (request: Record<string, unknown>) =>
        textResponse(request.client_turn_id as string, "conversation-new"),
    );
    await act(async () => {
      mountProbe();
    });
    await act(async () => {
      await latest!.sendMessage("Hello Ari");
    });
    expect(latest!.conversationId).toBe("conversation-new");
    expect(latest!.messages).toHaveLength(1);
  });

  it("shows the fact-check hold even before a safe text unit exists", async () => {
    const pending = deferred<{
      response: ReturnType<typeof textResponse>;
      transport: "sse";
    }>();
    mockSendAriStreamTurn.mockImplementationOnce(
      async (
        request: Record<string, unknown>,
        callbacks: { onEvent?: (event: unknown) => void },
      ) => {
        callbacks.onEvent?.({
          event: "meta",
          data: {
            v: 1,
            client_turn_id: request.client_turn_id,
            attempt_number: 1,
            conversation_id: "conversation-stream",
            mode: "text",
          },
        });
        callbacks.onEvent?.({
          event: "hold",
          data: { attempt_number: 1, reason_key: "checking_facts" },
        });
        return pending.promise;
      },
    );
    await act(async () => {
      mountProbe();
    });
    let sent!: Promise<unknown>;
    act(() => {
      sent = latest!.sendMessage("Check this");
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(latest!.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          content: expect.objectContaining({
            text: "",
            local_stream_hold: true,
          }),
        }),
      ]),
    );
    const clientTurnId = (
      mockSendAriStreamTurn.mock.calls[0][0] as Record<string, unknown>
    ).client_turn_id as string;
    await act(async () => {
      pending.resolve({
        response: textResponse(clientTurnId, "conversation-stream"),
        transport: "sse",
      });
      await sent;
    });
  });

  it("keeps a stopped safe prefix without a reconnect warning", async () => {
    mockFetchAriTurnStatus.mockImplementation(async (clientTurnId: string) =>
      turnStatus(clientTurnId, "conversation-stopped", "stopped"),
    );
    mockSendAriStreamTurn.mockImplementationOnce(
      async (
        request: Record<string, unknown>,
        callbacks: { onEvent?: (event: unknown) => void },
      ) => {
        callbacks.onEvent?.({
          event: "meta",
          data: {
            v: 1,
            client_turn_id: request.client_turn_id,
            attempt_number: 1,
            conversation_id: "conversation-stopped",
            mode: "text",
          },
        });
        callbacks.onEvent?.({
          event: "text_delta",
          data: { attempt_number: 1, index: 1, text: "Safe prefix." },
        });
        return {
          response: {
            kind: "error" as const,
            code: "TURN_STOPPED",
            message: "Ari stopped. Your message is still here.",
          },
          transport: "sse" as const,
        };
      },
    );
    await act(async () => {
      mountProbe();
    });
    await act(async () => {
      await latest!.sendMessage("Start then stop");
    });
    expect(latest!.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          content: expect.objectContaining({
            text: "Safe prefix.",
            local_stream_interrupted: false,
            local_stream_stopped: true,
          }),
        }),
      ]),
    );
  });

  it("resumes an accepted retry after its control response is lost", async () => {
    let canonicalStatus: "stopped" | "accepted" = "stopped";
    let canonicalAttempt = 1;
    mockFetchAriTurnStatus.mockImplementation(async (clientTurnId: string) =>
      turnStatus(
        clientTurnId,
        "conversation-retry",
        canonicalStatus,
        canonicalAttempt,
      ),
    );
    mockRetryAriTurn.mockRejectedValueOnce(new Error("response lost"));
    mockSendAriStreamTurn
      .mockImplementationOnce(
        async (
          request: Record<string, unknown>,
          callbacks: { onEvent?: (event: unknown) => void },
        ) => {
          callbacks.onEvent?.({
            event: "meta",
            data: {
              v: 1,
              client_turn_id: request.client_turn_id,
              attempt_number: 1,
              conversation_id: "conversation-retry",
              mode: "text",
            },
          });
          callbacks.onEvent?.({
            event: "text_delta",
            data: { attempt_number: 1, index: 1, text: "Safe prefix." },
          });
          return {
            response: {
              kind: "error" as const,
              code: "TURN_STOPPED",
              message: "Ari stopped. Your message is still here.",
            },
            transport: "sse" as const,
          };
        },
      )
      .mockImplementationOnce(async (request: Record<string, unknown>) => ({
        response: textResponse(
          request.client_turn_id as string,
          "conversation-retry",
        ),
        transport: "json" as const,
      }));
    await act(async () => {
      mountProbe();
    });
    await act(async () => {
      await latest!.sendMessage("Start then retry");
    });
    const clientTurnId = (
      mockSendAriStreamTurn.mock.calls[0][0] as Record<string, unknown>
    ).client_turn_id as string;
    canonicalStatus = "accepted";
    canonicalAttempt = 2;
    let retried: Awaited<ReturnType<UseAgentChatResult["retryTurn"]>>;
    await act(async () => {
      retried = await latest!.retryTurn(clientTurnId);
    });
    expect(retried!).toEqual(expect.objectContaining({ kind: "text" }));
    expect(mockSendAriStreamTurn).toHaveBeenCalledTimes(2);
    expect(latest!.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "user",
          client_turn_id: clientTurnId,
        }),
      ]),
    );
  });

  it("replaces a detector-gap draft with the checked answer and marks it corrected", async () => {
    mockSendAriStreamTurn.mockImplementationOnce(
      async (
        request: Record<string, unknown>,
        callbacks: { onEvent?: (event: unknown) => void },
      ) => {
        callbacks.onEvent?.({
          event: "meta",
          data: {
            v: 1,
            client_turn_id: request.client_turn_id,
            attempt_number: 1,
            conversation_id: "conversation-corrected",
            mode: "text",
          },
        });
        callbacks.onEvent?.({
          event: "text_delta",
          data: { attempt_number: 1, index: 1, text: "Draft answer." },
        });
        callbacks.onEvent?.({
          event: "final",
          data: { response: {}, replaces_streamed: true },
        });
        return {
          response: {
            ...textResponse(
              request.client_turn_id as string,
              "conversation-corrected",
            ),
            text: "Checked answer.",
          },
          transport: "sse" as const,
        };
      },
    );
    await act(async () => {
      mountProbe();
    });
    await act(async () => {
      await latest!.sendMessage("Check this answer");
    });
    expect(latest!.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          content: expect.objectContaining({
            text: "Checked answer.",
            local_stream_corrected: true,
          }),
        }),
      ]),
    );
  });

  it("keeps the safe prefix beside the server-owned failure reply", async () => {
    mockSendAriStreamTurn.mockImplementationOnce(
      async (
        request: Record<string, unknown>,
        callbacks: { onEvent?: (event: unknown) => void },
      ) => {
        callbacks.onEvent?.({
          event: "meta",
          data: {
            v: 1,
            client_turn_id: request.client_turn_id,
            attempt_number: 1,
            conversation_id: "conversation-failed",
            mode: "text",
          },
        });
        callbacks.onEvent?.({
          event: "text_delta",
          data: { attempt_number: 1, index: 1, text: "Safe prefix." },
        });
        return {
          response: {
            kind: "error" as const,
            code: "ACCEPTED_RESPONSE_FAILED",
            message: "I couldn't finish that just now. Try again.",
          },
          transport: "sse" as const,
        };
      },
    );
    await act(async () => {
      mountProbe();
    });
    await act(async () => {
      await latest!.sendMessage("Start a long answer");
    });
    expect(latest!.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          content: expect.objectContaining({
            text: "Safe prefix.",
            local_stream_failure: "I couldn't finish that just now. Try again.",
          }),
        }),
      ]),
    );
  });
});
