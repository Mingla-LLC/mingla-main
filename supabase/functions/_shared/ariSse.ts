/** Issue #4637 — request-scoped SSE transport for agent-chat. */
import { AsyncLocalStorage } from "node:async_hooks";
import { corsHeaders } from "./cors.ts";
import {
  type AriSseEventName,
  AriStreamTruthGate,
  encodeAriSseEvent,
} from "./ariStream.ts";
import type { AriKnownSlots } from "./ariAnswerShape.ts";

export interface AriSseMetaIdentity {
  clientTurnId: string;
  attemptNumber: number;
  conversationId: string;
}

export interface AriSseActivity {
  sequence: number;
  event_type: string;
  detail?: unknown;
}

interface AriSseMetaOptions {
  mode: "text" | "buffered";
  pace?: unknown;
  ownerText?: string;
  hasActionEvidence?: boolean;
  knownSlots?: AriKnownSlots;
  writeObjects?: readonly string[];
}

const encoder = new TextEncoder();

export class AriSseSession {
  readonly response: Response;
  readonly decision: Promise<boolean>;
  #controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  #resolveDecision!: (enabled: boolean) => void;
  #decisionMade = false;
  #transportEnabled = false;
  #identity: AriSseMetaIdentity | null = null;
  #metaOptions: AriSseMetaOptions | null = null;
  #metaSent = false;
  #closed = false;
  #writable = true;
  #heartbeat: ReturnType<typeof setInterval> | null = null;
  #activityQueue: AriSseActivity[] = [];
  #truthGate: AriStreamTruthGate | null = null;
  #failureReply: string | null = null;

  constructor() {
    this.decision = new Promise<boolean>((resolve) => {
      this.#resolveDecision = resolve;
    });
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.#controller = controller;
      },
      // Disconnect is a presentation loss, not cooperative Stop. The durable
      // turn keeps running and reconciliation later reads its canonical row.
      cancel: () => {
        this.#writable = false;
      },
    });
    this.response = new Response(stream, {
      status: 200,
      headers: {
        ...corsHeaders,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  }

  get transportEnabled(): boolean {
    return this.#transportEnabled;
  }

  get mode(): "text" | "buffered" | null {
    return this.#metaOptions?.mode ?? null;
  }

  get releasedText(): string {
    return this.#truthGate?.releasedText ?? "";
  }

  /**
   * Predict the detector-gap replacement before the canonical row commits.
   * This is intentionally side-effect free: held checked text is still
   * released only by `complete()` after the durable response exists.
   */
  willReplaceText(canonical: string): boolean {
    return this.#transportEnabled && this.#metaOptions?.mode === "text" &&
      !canonical.startsWith(this.releasedText);
  }

  setIdentity(identity: AriSseMetaIdentity): void {
    this.#identity = identity;
    this.#sendMetaIfReady();
  }

  /** Decide Content-Type after the rollout read, without delaying the turn. */
  enableTransport(enabled: boolean): void {
    if (this.#decisionMade) return;
    this.#decisionMade = true;
    this.#transportEnabled = enabled;
    this.#resolveDecision(enabled);
    if (enabled) this.#sendMetaIfReady();
  }

  begin(options: AriSseMetaOptions): void {
    if (this.#metaOptions) return;
    this.#metaOptions = options;
    if (options.mode === "text") {
      const attemptNumber = this.#identity?.attemptNumber ?? 1;
      this.#truthGate = new AriStreamTruthGate({
        ownerText: options.ownerText,
        hasActionEvidence: options.hasActionEvidence,
        knownSlots: options.knownSlots,
        writeObjects: options.writeObjects,
        onDelta: (index, text) =>
          this.emit("text_delta", {
            attempt_number: attemptNumber,
            index,
            text,
          }),
        onHold: () =>
          this.emit("hold", {
            attempt_number: attemptNumber,
            reason_key: "checking_facts",
          }),
      });
    }
    this.#sendMetaIfReady();
  }

  updateTruthContext(options: Omit<AriSseMetaOptions, "mode" | "pace">): void {
    if (!this.#metaOptions || this.#metaOptions.mode !== "text") return;
    this.#metaOptions = { ...this.#metaOptions, ...options };
    this.#truthGate?.updateContext(options);
  }

  setFailureReply(text: string): void {
    this.#failureReply = text.trim() || null;
  }

  emitActivity(activity: AriSseActivity): void {
    if (!this.#metaSent) {
      this.#activityQueue.push(activity);
      return;
    }
    this.emit("activity", activity);
  }

  pushTextChunk(text: string): void {
    if (!this.#metaSent || this.#metaOptions?.mode !== "text") return;
    this.#truthGate?.push(text);
  }

  reset(reason: "retry" | "tool_call"): void {
    if (!this.#metaSent) return;
    const hadReleasedText = this.releasedText.length > 0;
    const attemptNumber = this.#identity?.attemptNumber ?? 1;
    // A retry always invalidates the provider draft. A tool-only answer has no
    // visible draft to retract, so avoid sending a spurious reset for it.
    if (reason === "retry" || hadReleasedText) {
      this.emit("text_reset", { attempt_number: attemptNumber, reason });
    }
    this.#truthGate = this.#metaOptions?.mode === "text"
      ? new AriStreamTruthGate({
        ownerText: this.#metaOptions.ownerText,
        hasActionEvidence: this.#metaOptions.hasActionEvidence,
        knownSlots: this.#metaOptions.knownSlots,
        writeObjects: this.#metaOptions.writeObjects,
        onDelta: (index, text) =>
          this.emit("text_delta", {
            attempt_number: attemptNumber,
            index,
            text,
          }),
        onHold: () =>
          this.emit("hold", {
            attempt_number: attemptNumber,
            reason_key: "checking_facts",
          }),
      })
      : null;
  }

  async complete(response: Response): Promise<void> {
    if (!this.#decisionMade) this.enableTransport(false);
    if (!this.#transportEnabled || this.#closed) return;
    if (!this.#metaOptions) this.begin({ mode: "buffered" });
    this.#sendMetaIfReady();
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(await response.clone().text()) as Record<
        string,
        unknown
      >;
    } catch {
      this.emit("error", {
        code: "INTERNAL",
        message: "Ari couldn't finish that response. Try again.",
      });
      this.close();
      return;
    }

    if (!response.ok || payload.kind === "error") {
      this.emit("error", {
        code: typeof payload.code === "string" ? payload.code : "INTERNAL",
        message: this.#failureReply ??
          (typeof payload.user_message === "string"
            ? payload.user_message
            : typeof payload.message === "string"
            ? payload.message
            : "Ari couldn't finish that response. Try again."),
      });
      this.close();
      return;
    }

    const nested = payload.data;
    const domain =
      nested && typeof nested === "object" && !Array.isArray(nested)
        ? nested as Record<string, unknown>
        : payload;
    let replacesStreamed = false;
    if (
      this.#metaOptions?.mode === "text" && domain.kind === "text" &&
      typeof domain.text === "string"
    ) {
      const result = this.#truthGate?.finish(domain.text);
      replacesStreamed = result?.replacesStreamed ?? false;
      if (replacesStreamed) {
        console.warn(
          "[agent-chat] stream_correction",
          JSON.stringify({
            fn: "agent-chat",
            reason: "canonical_prefix_changed",
          }),
        );
      }
    } else if (this.releasedText) {
      this.reset("tool_call");
      replacesStreamed = true;
    }
    this.emit("final", {
      response: payload,
      replaces_streamed: replacesStreamed,
    });
    this.close();
  }

  emit(event: AriSseEventName, data: unknown): void {
    if (!this.#transportEnabled || this.#closed || !this.#writable) return;
    try {
      this.#controller?.enqueue(encoder.encode(encodeAriSseEvent(event, data)));
    } catch {
      this.#writable = false;
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    this.#heartbeat = null;
    if (!this.#writable) return;
    try {
      this.#controller?.close();
    } catch {
      this.#writable = false;
    }
  }

  #sendMetaIfReady(): void {
    if (
      !this.#transportEnabled || this.#metaSent || !this.#identity ||
      !this.#metaOptions
    ) return;
    this.#metaSent = true;
    this.emit("meta", {
      v: 1,
      client_turn_id: this.#identity.clientTurnId,
      attempt_number: this.#identity.attemptNumber,
      conversation_id: this.#identity.conversationId,
      mode: this.#metaOptions.mode,
      ...(this.#metaOptions.pace ? { pace: this.#metaOptions.pace } : {}),
    });
    for (const activity of this.#activityQueue) this.emit("activity", activity);
    this.#activityQueue = [];
    this.#heartbeat = setInterval(() => {
      if (!this.#writable || this.#closed) return;
      try {
        this.#controller?.enqueue(encoder.encode(": hb\n\n"));
      } catch {
        this.#writable = false;
      }
    }, 10_000);
  }
}

const sessionStore = new AsyncLocalStorage<AriSseSession>();

export function runWithAriSseSession<T>(
  session: AriSseSession,
  fn: () => T | Promise<T>,
): T | Promise<T> {
  return sessionStore.run(session, fn);
}

export function currentAriSseSession(): AriSseSession | null {
  return sessionStore.getStore() ?? null;
}

/** Strict opt-in check. Reading a cloned request never consumes the handler. */
export async function ariSseRequested(req: Request): Promise<boolean> {
  if (!req.headers.get("accept")?.toLowerCase().includes("text/event-stream")) {
    return false;
  }
  try {
    const body = await req.clone().json() as {
      ari_ui?: { features?: { stream?: unknown } };
    };
    return body?.ari_ui?.features?.stream === 1;
  } catch {
    return false;
  }
}
