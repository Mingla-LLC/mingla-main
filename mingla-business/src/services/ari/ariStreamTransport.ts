/** Issue #4637 — platform-neutral Ari SSE parser and authenticated sender. */
import type { AgentChatResponse, SendMessageArgs } from "../agentChatService";
import { parseAgentChatResponsePayload } from "../agentChatService";

export type AriStreamEvent =
  | {
      event: "meta";
      data: {
        v: 1;
        client_turn_id: string;
        attempt_number: number;
        conversation_id: string;
        mode: "text" | "buffered";
        pace?: {
          v: 1;
          tier: string;
          first_word_floor_ms: number;
          short_floor_ms: number;
        };
      };
    }
  | {
      event: "activity";
      data: { sequence: number; event_type: string; detail?: unknown };
    }
  | {
      event: "text_delta";
      data: { attempt_number: number; index: number; text: string };
    }
  | {
      event: "hold";
      data: { attempt_number: number; reason_key: "checking_facts" };
    }
  | {
      event: "text_reset";
      data: { attempt_number: number; reason: "retry" | "tool_call" };
    }
  | {
      event: "final";
      data: { response: unknown; replaces_streamed: boolean };
    }
  | { event: "error"; data: { code: string; message: string } };

export interface AriStreamCallbacks {
  onEvent?: (event: AriStreamEvent) => void;
}

export interface AriStreamSendResult {
  response: AgentChatResponse;
  transport: "sse" | "json";
}

export type AriStreamFetch = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

export interface AriStreamDependencies {
  fetchImpl: AriStreamFetch;
  functionsUrl: string;
  anonKey: string;
  defaultHeaders?: Record<string, string>;
  accessToken: (refresh: boolean) => Promise<string | null>;
}

/** Select the full floor only after Ari begins checked work. */
export function ariStreamFloorAfterActivity(args: {
  currentFloorMs: number;
  answerFloorMs: number;
  eventType: string;
  stepKey?: string | null;
}): number {
  const checkedWork =
    ["research_started", "planning_started"].includes(args.eventType) ||
    (args.eventType === "workspace_read_started" &&
      ["read", "research", "plan"].includes(args.stepKey ?? ""));
  return checkedWork
    ? Math.max(args.currentFloorMs, args.answerFloorMs)
    : args.currentFloorMs;
}

export interface AriStreamWordStep {
  text: string;
  delayMs: number;
  done: boolean;
}

/** Release exactly one buffered word and preserve the provider's whitespace. */
export function ariNextStreamWord(
  visibleText: string,
  bufferedText: string,
): AriStreamWordStep {
  if (!bufferedText.startsWith(visibleText)) {
    return { text: bufferedText, delayMs: 0, done: true };
  }
  const remainder = bufferedText.slice(visibleText.length);
  if (!remainder) return { text: visibleText, delayMs: 0, done: true };
  const next = /^\s*\S+(?:\s+|$)/.exec(remainder)?.[0] ?? remainder;
  const text = visibleText + next;
  const bufferedWords = remainder.match(/\S+/g)?.length ?? 1;
  const wordsPerSecond = Math.min(60, Math.max(18, 18 + 6 * bufferedWords));
  return {
    text,
    delayMs: Math.round(1_000 / wordsPerSecond),
    done: text === bufferedText,
  };
}

const EVENT_NAMES = new Set([
  "meta",
  "activity",
  "text_delta",
  "hold",
  "text_reset",
  "final",
  "error",
]);

export function parseAriSseFrames(input: string): {
  events: AriStreamEvent[];
  remainder: string;
} {
  const normalized = input.replaceAll("\r\n", "\n");
  const frames = normalized.split("\n\n");
  const remainder = frames.pop() ?? "";
  const events: AriStreamEvent[] = [];
  for (const frame of frames) {
    if (!frame || frame.startsWith(":")) continue;
    const lines = frame.split("\n");
    const eventName = lines
      .find((line) => line.startsWith("event:"))
      ?.slice(6)
      .trim();
    if (!eventName || !EVENT_NAMES.has(eventName)) continue;
    const dataText = lines
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!dataText) continue;
    let data: unknown;
    try {
      data = JSON.parse(dataText);
    } catch {
      throw new Error("ARI_STREAM_INVALID_JSON");
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("ARI_STREAM_INVALID_EVENT");
    }
    events.push({ event: eventName, data } as AriStreamEvent);
  }
  return { events, remainder };
}

function transportError(code: string, message: string): AgentChatResponse {
  return { kind: "error", code, message };
}

async function responseFor(
  args: SendMessageArgs,
  dependencies: AriStreamDependencies,
  refresh: boolean,
): Promise<Response | null> {
  const token = await dependencies.accessToken(refresh);
  if (!token) return null;
  return dependencies.fetchImpl(`${dependencies.functionsUrl}/agent-chat`, {
    method: "POST",
    headers: {
      ...(dependencies.defaultHeaders ?? {}),
      apikey: dependencies.anonKey,
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "text/event-stream, application/json",
    },
    body: JSON.stringify(args),
  });
}

export async function sendAriStreamTurnWithFetch(
  args: SendMessageArgs,
  callbacks: AriStreamCallbacks,
  dependencies: AriStreamDependencies,
): Promise<AriStreamSendResult> {
  let response: Response;
  try {
    const first = await responseFor(args, dependencies, false);
    if (!first) {
      return {
        response: transportError(
          "UNAUTHENTICATED",
          "Sign in again to continue with Ari.",
        ),
        transport: "json",
      };
    }
    response =
      first.status === 401
        ? ((await responseFor(args, dependencies, true)) ?? first)
        : first;
  } catch {
    return {
      response: transportError(
        "TRANSPORT_UNAVAILABLE",
        "Ari could not connect — check your connection and try again.",
      ),
      transport: "json",
    };
  }

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("text/event-stream")) {
    try {
      return {
        response: parseAgentChatResponsePayload(await response.json()),
        transport: "json",
      };
    } catch {
      return {
        response: transportError(
          "ENVELOPE_INVALID",
          "Ari couldn't respond — try again",
        ),
        transport: "json",
      };
    }
  }

  if (!response.body) {
    return {
      response: transportError(
        "TRANSPORT_UNAVAILABLE",
        "Ari couldn't respond — try again",
      ),
      transport: "sse",
    };
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let wire = "";
  let terminal: AgentChatResponse | null = null;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      wire += decoder.decode(next.value, { stream: true });
      const parsed = parseAriSseFrames(wire);
      wire = parsed.remainder;
      for (const event of parsed.events) {
        callbacks.onEvent?.(event);
        if (event.event === "final") {
          terminal = parseAgentChatResponsePayload(event.data.response);
        } else if (event.event === "error") {
          terminal = transportError(event.data.code, event.data.message);
        }
      }
    }
  } catch {
    return {
      response: transportError(
        "TRANSPORT_UNAVAILABLE",
        "Ari could not connect — check your connection and try again.",
      ),
      transport: "sse",
    };
  } finally {
    reader.releaseLock();
  }
  return {
    response:
      terminal ??
      transportError(
        "TRANSPORT_UNAVAILABLE",
        "Ari could not connect — check your connection and try again.",
      ),
    transport: "sse",
  };
}

/** Default/web implementation; Metro selects the native sibling on devices. */
export async function sendAriStreamTurn(
  args: SendMessageArgs,
  callbacks: AriStreamCallbacks = {},
): Promise<AriStreamSendResult> {
  if (typeof parseAgentChatResponsePayload !== "function") {
    return {
      response: transportError(
        "EDGE_UNAVAILABLE",
        "Ari couldn't respond — try again",
      ),
      transport: "json",
    };
  }
  const { laneEdgeEndpoint, supabase } = await import("../supabase");
  if (!laneEdgeEndpoint) {
    return {
      response: transportError(
        "EDGE_UNAVAILABLE",
        "Ari couldn't respond — try again",
      ),
      transport: "json",
    };
  }
  return sendAriStreamTurnWithFetch(args, callbacks, {
    fetchImpl: (input, init) => globalThis.fetch(input, init),
    functionsUrl: laneEdgeEndpoint.functionsUrl,
    anonKey: laneEdgeEndpoint.anonKey,
    defaultHeaders: laneEdgeEndpoint.headers,
    accessToken: async (refresh) => {
      const result = refresh
        ? await supabase.auth.refreshSession()
        : await supabase.auth.getSession();
      return result.data.session?.access_token ?? null;
    },
  });
}

export interface AriStreamDraft {
  key: string;
  clientTurnId: string;
  attemptNumber: number;
  text: string;
  held: boolean;
  interrupted: boolean;
}

export function ariStreamDraftKey(
  clientTurnId: string,
  attemptNumber: number,
): string {
  return `${clientTurnId}:${attemptNumber}`;
}

/** Pure reducer used by the hook and reconnect tests. */
export function reduceAriStreamDrafts(
  drafts: Readonly<Record<string, AriStreamDraft>>,
  event: AriStreamEvent,
): Record<string, AriStreamDraft> {
  if (event.event === "meta") {
    const key = ariStreamDraftKey(
      event.data.client_turn_id,
      event.data.attempt_number,
    );
    return {
      ...drafts,
      [key]: {
        key,
        clientTurnId: event.data.client_turn_id,
        attemptNumber: event.data.attempt_number,
        text: "",
        held: false,
        interrupted: false,
      },
    };
  }
  if (
    event.event !== "text_delta" &&
    event.event !== "hold" &&
    event.event !== "text_reset"
  )
    return { ...drafts };
  const candidate = Object.values(drafts).find(
    (draft) => draft.attemptNumber === event.data.attempt_number,
  );
  if (!candidate) return { ...drafts };
  return {
    ...drafts,
    [candidate.key]:
      event.event === "text_delta"
        ? { ...candidate, text: candidate.text + event.data.text }
        : event.event === "hold"
          ? { ...candidate, held: true }
          : { ...candidate, text: "", held: false },
  };
}
