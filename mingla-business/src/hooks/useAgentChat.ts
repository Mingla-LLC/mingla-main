/**
 * Issue #3429 — one-owner Ari delivery state.
 * One immutable client_turn_id owns the local row, retry payload, activity,
 * cancellation, and reconciliation. Text is presentation, never identity.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useShareNetworkState } from "../components/ui/useShareNetworkState";
// #3429 REWORK-2 R-4 — the connection sentence has exactly ONE owner (#3184's
// copy module) and exactly one code (TRANSPORT_UNAVAILABLE). This hook used to
// hardcode a second, differently-worded sentence in four places, so one
// transport failure read two ways depending on which path reported it.
// The module is dependency-free by design, so importing it here costs nothing.
import {
  ARI_CHAT_CONNECTION_COPY,
  ariChatErrorCopy,
} from "../screens/ari/ariChatErrorCopy";
import { useAuth } from "../context/AuthContext";
import {
  type AgentChoiceSubmissionV2,
  type AgentChatResponse,
  type AgentMessage,
  type AriBatchPresentation,
  type AriFirstRunHint,
  type AriSiteFocus,
  type AriFlowAnswer,
  type AriFlowState,
  fetchMessages,
  sendAgentMessage,
} from "../services/agentChatService";
import {
  ariNextStreamWord,
  ariStreamFloorAfterActivity,
  type AriStreamEvent,
  sendAriStreamTurn,
} from "../services/ari/ariStreamTransport";
import { currentAriUiCapabilities } from "../services/ariUiCapabilitiesService";
import { ariClientContextFor } from "../config/routes";
import {
  type AriAttachmentDraft,
  type AriSentAttachment,
  discardAriAttachment,
} from "../services/ariAttachmentService";
import {
  type AriActivityEvent,
  type AriAttemptStatus,
  fetchAriTurnStatus,
  resumeAriFlow,
  retryAriTurn,
  stopAriTurn,
  subscribeAriTurnActivity,
} from "../services/ariTurnService";
import {
  captureAriActivityDisplayed,
  captureAriTurnOutcome,
} from "../services/ariPolishAnalytics";
import {
  type AriActivityWatermark,
  ariRowDelivery,
  isAriTurnStoppable,
  activityTurnOf,
  isAriTurnDiscardable,
  isTurnInSelectedConversation,
  labelledActivityEvents,
  shouldFollowTurnConversation,
} from "../services/ariTurnView";
import {
  type AriClientIntentRecord,
  canDispatchAriIntent,
  createAriClientIntent,
  isCurrentAriTurnEpoch,
  reduceAriClientIntent,
} from "../services/agentReliability";
import { isAriFailureMessageForTurn } from "../services/ariFailureParity";
import { agentQueryKeys } from "./agentQueryKeys";
import {
  ariRateLimitCopy,
  ariRetryNeedsFreshTurn,
  ariTurnRetryAllowed,
} from "./ariTurnRetryPolicy";

export { agentQueryKeys };

/**
 * Realtime is the fast path, but it cannot report that an edge worker was
 * killed. Polling the canonical attempt while a turn is unsettled gives the
 * server's orphan sweep a later chance to terminalize that turn instead of
 * leaving the composer blocked until the app is foregrounded again.
 */
export const ARI_ACTIVE_TURN_RECONCILE_MS = 15_000;
export const ARI_CONFIRMATION_DETAIL_WAIT_MS = 1_500;

export interface PendingActionView {
  pending_action_id: string;
  tool_name: string;
  tool_args: Record<string, unknown>;
  batch?: AriBatchPresentation;
}

/**
 * issue #3605 — value equality for the pending-action slot.
 *
 * The id alone is not enough: an edited proposal keeps its id while its args
 * change, and the card must re-render for that. Args are compared by their
 * serialised form because they arrive as a fresh parse of a jsonb column on
 * every fetch and are never reference-equal to the previous copy.
 */
export function samePendingAction(
  a: PendingActionView | null,
  b: PendingActionView | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.pending_action_id === b.pending_action_id &&
    a.tool_name === b.tool_name &&
    JSON.stringify(a.tool_args) === JSON.stringify(b.tool_args) &&
    JSON.stringify(a.batch) === JSON.stringify(b.batch)
  );
}

type AriSurface = "main" | "website";
type AriWorkflowContext = "website_setup" | "website_workspace" | null;

export interface AriEditableTurn {
  text: string;
  attachments: AriAttachmentDraft[];
}

export interface AriActiveTurn {
  clientTurnId: string;
  accepted: boolean;
  delivery: "sending" | "sent" | "failed" | "stopped";
  event: AriActivityEvent | null;
  /** #4637: every real step, so the activity callout can play them in order. */
  events?: readonly AriActivityEvent[];
  errorCode: string | null;
  errorMessage: string | null;
  reconciling: boolean;
  /**
   * #3355 P3: the last status check reached the server and the turn is still
   * running there — the connection is fine, the answer is just slow.
   */
  serverWorking?: boolean;
  startedAt: number;
  /** D-1: false for a completed attempt (e.g. an approved action), so no Stop is offered. */
  stoppable: boolean;
  /** Canonical work ended; keep the callout until its durable queue drains. */
  presentationTerminal?: boolean;
}

export interface UseAgentChatResult {
  messages: AgentMessage[];
  isLoadingMessages: boolean;
  sendMessage: (
    text: string,
    attachments?: AriAttachmentDraft[],
    options?: { firstRun?: AriFirstRunHint | null },
  ) => Promise<AgentChatResponse>;
  sendChoice: (
    submission: AgentChoiceSubmissionV2,
    label: string,
  ) => Promise<AgentChatResponse>;
  /** #3355 P3 — a structured answer bound to the flow's current card. */
  sendFlowAnswer: (
    answer: AriFlowAnswer,
    label: string,
  ) => Promise<AgentChatResponse>;
  /**
   * #2830 P4 — open Website setup with a structured request. The owner's
   * bubble reads only "Set up my Website"; the server builds the instruction
   * and, with the flow engine on, never counts it toward the daily limit.
   */
  startWebsiteSetup: (part: string | null) => Promise<AgentChatResponse>;
  /**
   * #3355 P3 — the server's view of this chat's flow run: which card is the
   * current one (every other flow card is locked), who is working on it.
   * `undefined` until the first resume for this chat has answered.
   */
  flowState: AriFlowState | null | undefined;
  applyFlowState: (state: AriFlowState | null | undefined) => void;
  /** #3355 P3 — mount / reconnect / back from a handoff. Never a turn. */
  resumeFlow: (trigger?: "resume" | "handoff_return") => Promise<void>;
  /** Re-read persisted assistant rows after a confirmation or failed turn. */
  refreshMessages: () => Promise<AgentMessage[]>;
  retryTurn: (clientTurnId: string) => Promise<AgentChatResponse | null>;
  retryTenantRecovery: () => Promise<AgentChatResponse | null>;
  editTurn: (clientTurnId: string) => AriEditableTurn | null;
  discardTurn: (clientTurnId: string) => void;
  stopTurn: (clientTurnId: string) => Promise<void>;
  beginConfirmedActivity: (pendingActionId: string) => void;
  finishConfirmedActivity: () => void;
  finishActivityPlayback: (clientTurnId: string) => void;
  reconcileActiveTurns: () => Promise<void>;
  activeTurn: AriActiveTurn | null;
  isSending: boolean;
  pendingAction: PendingActionView | null;
  clearPendingAction: () => void;
  conversationId: string | null;
  setConversationId: (id: string | null) => void;
  brandId: string | null;
  errorMessage: string | null;
  errorCode: string | null;
  clearErrorMessage: () => void;
  setSurface: (surface: AriSurface) => void;
  setWorkflowContext: (context: AriWorkflowContext) => void;
  /** #4453 — the section Ari was opened from (null: the whole website). */
  setSiteFocus: (focus: AriSiteFocus | null) => void;
}

/** #2830 P4 — the owner's bubble when Website setup opens (server-pinned). */
export const WEBSITE_SETUP_KICKOFF_DISPLAY = "Set up my Website";

type TurnPayload = {
  message?: string;
  choice_response?: AgentChoiceSubmissionV2;
  flow_answer?: AriFlowAnswer;
  attachment_ids?: string[];
  workflow_context?: "website_setup" | "website_workspace";
  /** #4453 — the selected section; travels with a Website workspace turn. */
  site_focus?: AriSiteFocus;
  website_setup_kickoff?: { part?: string };
  /** #4304 — first-run context; travels with the turn so a retry keeps it. */
  first_run?: AriFirstRunHint;
};

interface LocalTurn {
  clientTurnId: string;
  localId: string;
  conversationId: string | null;
  /** The selection the turn was sent from; never changes (D-2 origin guard). */
  originConversationId: string | null;
  displayText: string;
  payload: TurnPayload;
  attachments: AriAttachmentDraft[];
  delivery: "sending" | "sent" | "failed" | "stopped";
  accepted: boolean;
  attemptStatus: AriAttemptStatus | null;
  attemptNumber: number;
  events: AriActivityEvent[];
  presentationPending?: boolean;
  presentationCutoffSequence?: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  /**
   * #3355 P1 — when a RATE_LIMITED refusal may be retried (epoch ms, from the
   * server's database-clock retry_after_seconds). null for other failures.
   */
  retryAt: number | null;
  reconciling: boolean;
  startedAt: number;
  createdAt: string;
  epoch: number;
  /** #4637: presentation-only draft; canonical assistant rows still win. */
  streamText?: string;
  streamHeld?: boolean;
  streamInterrupted?: boolean;
  streamStopped?: boolean;
  streamCorrected?: boolean;
  streamFailureText?: string;
  streamAttemptNumber?: number;
}

/**
 * D-1: an approved-action confirmation owns the activity callout only from
 * `approved_action_started` (or Confirm) until the confirm call resolves.
 * Events at or before the watermark belong to the original answer and never
 * relabel it.
 */
interface ConfirmationActivity {
  clientTurnId: string;
  conversationId: string | null;
  watermark: AriActivityWatermark;
  events: AriActivityEvent[];
  startedAt: number;
  terminal: boolean;
}

function newClientTurnId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function")
    return globalThis.crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const random = Math.floor(Math.random() * 16);
    const value = char === "x" ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

function sentAttachment(
  draft: AriAttachmentDraft,
  index: number,
): AriSentAttachment {
  return {
    id: draft.attachmentId ?? draft.localId,
    original_filename: draft.name,
    verified_mime: draft.mimeType,
    file_type: draft.fileType === "unsupported" ? "text" : draft.fileType,
    verified_size_bytes: draft.sizeBytes,
    display_order: index,
    state: "ready",
  };
}

/**
 * #3355 P1 (D-1): a deterministic refusal shows its own next step, not a
 * Retry that would replay the same refusal.
 */
function retryableFlag(turn: LocalTurn): { local_retryable?: false } {
  return turn.delivery === "failed" &&
    !ariTurnRetryAllowed(turn.errorCode, turn.retryAt)
    ? { local_retryable: false }
    : {};
}

function turnMessage(turn: LocalTurn): AgentMessage {
  const attachmentCount = turn.attachments.length;
  const text =
    turn.displayText ||
    (attachmentCount === 1 ? "1 attachment" : `${attachmentCount} attachments`);
  return {
    id: turn.localId,
    conversation_id: turn.conversationId ?? "new",
    role: "user",
    content: {
      text,
      local_delivery: ariRowDelivery(turn.delivery, turn.accepted),
      ...(turn.errorMessage ? { local_error: turn.errorMessage } : {}),
      ...retryableFlag(turn),
      ...(attachmentCount
        ? { attachments: turn.attachments.map(sentAttachment) }
        : {}),
    },
    client_turn_id: turn.clientTurnId,
    tool_calls: null,
    tool_results: null,
    created_at: turn.createdAt,
  };
}

function streamTurnMessage(turn: LocalTurn): AgentMessage | null {
  if (
    !turn.streamText &&
    turn.streamHeld !== true &&
    turn.streamInterrupted !== true &&
    turn.streamStopped !== true &&
    turn.streamCorrected !== true &&
    !turn.streamFailureText
  )
    return null;
  return {
    id: `local-stream-${turn.clientTurnId}-${turn.streamAttemptNumber ?? 1}`,
    conversation_id: turn.conversationId ?? "new",
    role: "assistant",
    content: {
      text: turn.streamText ?? "",
      local_streaming: turn.delivery === "sending",
      local_stream_hold: turn.streamHeld === true,
      local_stream_interrupted: turn.streamInterrupted === true,
      local_stream_stopped: turn.streamStopped === true,
      local_stream_corrected: turn.streamCorrected === true,
      ...(turn.streamFailureText
        ? { local_stream_failure: turn.streamFailureText }
        : {}),
    },
    client_turn_id: turn.clientTurnId,
    tool_calls: null,
    tool_results: null,
    created_at: turn.createdAt,
  };
}

function canonicalIdentityMatch(
  server: AgentMessage,
  local: AgentMessage,
): boolean {
  if (server.role !== "user" || local.role !== "user") return false;
  if (server.client_turn_id && local.client_turn_id)
    return server.client_turn_id === local.client_turn_id;
  // Compatibility for historical pre-#3429 records only. New turns always
  // have ids and can never reconcile by text equality.
  if (!server.client_turn_id || !local.client_turn_id) {
    return (
      (server.content as { text?: string }).text ===
      (local.content as { text?: string }).text
    );
  }
  return false;
}

export function reconcileAgentDeliveryMessages(
  serverMessages: AgentMessage[],
  optimisticMessages: AgentMessage[],
  failedMessages: AgentMessage[],
  currentScope: boolean,
): AgentMessage[] {
  if (!currentScope) return serverMessages;
  const locals = [...optimisticMessages, ...failedMessages];
  const live = locals.filter(
    (local, index) =>
      locals.findIndex(
        (candidate) => candidate.client_turn_id === local.client_turn_id,
      ) === index &&
      !serverMessages.some((server) => canonicalIdentityMatch(server, local)),
  );
  return [...serverMessages, ...live];
}

function mergeEvents(
  current: AriActivityEvent[],
  incoming: AriActivityEvent[],
): AriActivityEvent[] {
  const key = (event: AriActivityEvent): string =>
    `${event.attempt_number}:${event.sequence}`;
  const byId = new Map(current.map((event) => [key(event), event]));
  for (const event of incoming) byId.set(key(event), event);
  return [...byId.values()].sort(
    (a, b) =>
      a.attempt_number - b.attempt_number ||
      a.sequence - b.sequence ||
      a.id.localeCompare(b.id),
  );
}

function clientContextField(): {
  client_context?: ReturnType<typeof ariClientContextFor>;
} {
  const context = ariClientContextFor();
  return context ? { client_context: context } : {};
}

export function useAgentChat(
  initialConversationId: string | null = null,
  brandId: string | null = null,
  onConversationIdChange?: (conversationId: string | null) => void,
): UseAgentChatResult {
  const qc = useQueryClient();
  const { isAuthReady } = useAuth();
  const online = useShareNetworkState();
  const [conversationId, setConversationId] = useState(initialConversationId);
  const [stateBrandId, setStateBrandId] = useState(brandId);
  const [pendingAction, setPendingAction] = useState<PendingActionView | null>(
    null,
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [flowStates, setFlowStates] = useState<
    Record<string, AriFlowState | null>
  >({});
  const [turns, setTurns] = useState<LocalTurn[]>([]);
  const turnsRef = useRef<LocalTurn[]>([]);
  const conversationIdRef = useRef<string | null>(initialConversationId);
  const [confirmation, setConfirmationState] =
    useState<ConfirmationActivity | null>(null);
  const confirmationRef = useRef<ConfirmationActivity | null>(null);
  const confirmationSubscription = useRef<(() => void) | null>(null);
  const confirmationFallbackTimer = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const completedConfirmationTurns = useRef(new Set<string>());
  const subscriptions = useRef(new Map<string, () => void>());
  const sendIntentRef = useRef<AriClientIntentRecord | null>(null);
  const surfaceRef = useRef<AriSurface>("main");
  const workflowContextRef = useRef<AriWorkflowContext>(null);
  const siteFocusRef = useRef<AriSiteFocus | null>(null);
  const brandEpoch = useRef(0);
  const previousBrandId = useRef(brandId);
  const sameFrameLock = useRef(false);

  const replaceTurns = useCallback(
    (producer: (current: LocalTurn[]) => LocalTurn[]): void => {
      const next = producer(turnsRef.current);
      turnsRef.current = next;
      setTurns(next);
    },
    [],
  );

  const patchTurn = useCallback(
    (clientTurnId: string, patch: Partial<LocalTurn>): void => {
      replaceTurns((current) =>
        current.map((turn) =>
          turn.clientTurnId === clientTurnId ? { ...turn, ...patch } : turn,
        ),
      );
    },
    [replaceTurns],
  );

  const setConfirmation = useCallback(
    (next: ConfirmationActivity | null): void => {
      confirmationRef.current = next;
      setConfirmationState(next);
    },
    [],
  );

  const selectConversation = useCallback(
    (id: string | null): void => {
      conversationIdRef.current = id;
      setConversationId(id);
      onConversationIdChange?.(id);
    },
    [onConversationIdChange],
  );
  const setSurface = useCallback((nextSurface: AriSurface): void => {
    surfaceRef.current = nextSurface;
  }, []);
  const setWorkflowContext = useCallback(
    (nextContext: AriWorkflowContext): void => {
      workflowContextRef.current = nextContext;
    },
    [],
  );
  const setSiteFocus = useCallback((focus: AriSiteFocus | null): void => {
    siteFocusRef.current = focus;
  }, []);

  useEffect(() => {
    if (previousBrandId.current === brandId) return;
    previousBrandId.current = brandId;
    brandEpoch.current += 1;
    subscriptions.current.forEach((unsubscribe) => unsubscribe());
    subscriptions.current.clear();
    confirmationSubscription.current?.();
    confirmationSubscription.current = null;
    if (confirmationFallbackTimer.current) {
      clearTimeout(confirmationFallbackTimer.current);
      confirmationFallbackTimer.current = null;
    }
    completedConfirmationTurns.current.clear();
    setConfirmation(null);
    sendIntentRef.current = null;
    turnsRef.current = [];
    setTurns([]);
    setStateBrandId(brandId);
    conversationIdRef.current = null;
    setConversationId(null);
    setPendingAction(null);
    setErrorMessage(null);
    setErrorCode(null);
  }, [brandId, setConfirmation]);

  useEffect(
    () => () => {
      subscriptions.current.forEach((unsubscribe) => unsubscribe());
      subscriptions.current.clear();
      confirmationSubscription.current?.();
      confirmationSubscription.current = null;
      if (confirmationFallbackTimer.current) {
        clearTimeout(confirmationFallbackTimer.current);
        confirmationFallbackTimer.current = null;
      }
    },
    [],
  );

  const messagesQuery = useQuery({
    queryKey: agentQueryKeys.messages(conversationId),
    queryFn: () =>
      conversationId ? fetchMessages(conversationId) : Promise.resolve([]),
    enabled: isAuthReady && !!conversationId,
    staleTime: 0,
  });

  /** Records a confirmation-phase event, starting confirmation on approved_action_started. */
  const routeConfirmationEvent = useCallback(
    (
      clientTurnId: string,
      event: AriActivityEvent,
      currentAttempt: number | null,
    ): void => {
      const active = confirmationRef.current;
      if (active?.clientTurnId === clientTurnId) {
        const afterWatermark =
          event.attempt_number > active.watermark.attemptNumber ||
          (event.attempt_number === active.watermark.attemptNumber &&
            event.sequence > active.watermark.sequence);
        if (
          afterWatermark &&
          !active.events.some((item) => item.id === event.id)
        ) {
          setConfirmation({
            ...active,
            events: mergeEvents(active.events, [event]),
          });
        }
        return;
      }
      if (
        event.event_type === "approved_action_started" &&
        !completedConfirmationTurns.current.has(clientTurnId) &&
        (currentAttempt === null || event.attempt_number === currentAttempt)
      ) {
        const owner = turnsRef.current.find(
          (turn) => turn.clientTurnId === clientTurnId,
        );
        setConfirmation({
          clientTurnId,
          conversationId: owner?.conversationId ?? conversationIdRef.current,
          watermark: {
            attemptNumber: event.attempt_number,
            sequence: event.sequence - 1,
          },
          events: [event],
          startedAt: Date.now(),
          terminal: false,
        });
      }
    },
    [setConfirmation],
  );

  const installSubscription = useCallback(
    (clientTurnId: string): void => {
      if (subscriptions.current.has(clientTurnId)) return;
      const unsubscribe = subscribeAriTurnActivity(clientTurnId, (event) => {
        replaceTurns((current) =>
          current.map((turn) => {
            if (
              turn.clientTurnId !== clientTurnId ||
              event.attempt_number < turn.attemptNumber
            )
              return turn;
            const events =
              event.attempt_number > turn.attemptNumber
                ? [event]
                : mergeEvents(turn.events, [event]);
            const eventConversationId = (
              event as AriActivityEvent & { conversation_id?: unknown }
            ).conversation_id;
            captureAriActivityDisplayed({
              surface: surfaceRef.current,
              phase: event.event_type,
            });
            return {
              ...turn,
              // D-2: the claim is known once any event exists for the turn.
              conversationId:
                typeof eventConversationId === "string"
                  ? eventConversationId
                  : turn.conversationId,
              attemptNumber: event.attempt_number,
              events,
              accepted: true,
              delivery:
                event.event_type === "stopped" ? "stopped" : turn.delivery,
              attemptStatus:
                event.event_type === "stopped"
                  ? "stopped"
                  : event.event_type === "failed"
                    ? "failed"
                    : event.event_type === "response_ready"
                      ? "completed"
                      : turn.attemptStatus,
              presentationPending:
                event.event_type === "response_ready"
                  ? labelledActivityEvents(events, event.attempt_number).some(
                      (item) => !!item.detail,
                    )
                  : turn.presentationPending,
              presentationCutoffSequence:
                event.event_type === "response_ready"
                  ? event.sequence
                  : turn.presentationCutoffSequence,
            };
          }),
        );
        const owner = turnsRef.current.find(
          (turn) => turn.clientTurnId === clientTurnId,
        );
        // D-2: a claim learned from an event follows the same origin guard as
        // HTTP success, so an in-flight New conversation row never vanishes.
        if (
          owner &&
          owner.conversationId !== null &&
          owner.conversationId !== conversationIdRef.current &&
          shouldFollowTurnConversation(
            conversationIdRef.current,
            owner.originConversationId,
          )
        ) {
          selectConversation(owner.conversationId);
        }
        routeConfirmationEvent(
          clientTurnId,
          event,
          owner ? owner.attemptNumber : null,
        );
      });
      subscriptions.current.set(clientTurnId, unsubscribe);
    },
    [replaceTurns, routeConfirmationEvent, selectConversation],
  );

  const refreshCanonicalMessages = useCallback(
    async (targetConversationId: string): Promise<AgentMessage[]> => {
      const canonical = await fetchMessages(targetConversationId);
      qc.setQueryData(agentQueryKeys.messages(targetConversationId), canonical);
      return canonical;
    },
    [qc],
  );
  const refreshMessages = useCallback(async (): Promise<AgentMessage[]> => {
    const target = conversationIdRef.current;
    return target ? await refreshCanonicalMessages(target) : [];
  }, [refreshCanonicalMessages]);

  // #3355 P3 — the server owns which flow card is current, per chat.
  const applyFlowStateFor = useCallback(
    (
      targetConversationId: string | null,
      state: AriFlowState | null | undefined,
    ): void => {
      if (!targetConversationId || state === undefined) return;
      setFlowStates((current) => ({
        ...current,
        [targetConversationId]: state,
      }));
    },
    [],
  );
  const applyFlowState = useCallback(
    (state: AriFlowState | null | undefined): void =>
      applyFlowStateFor(conversationIdRef.current, state),
    [applyFlowStateFor],
  );

  const resumeFlow = useCallback(
    async (trigger: "resume" | "handoff_return" = "resume"): Promise<void> => {
      const target = conversationIdRef.current;
      if (!target) return;
      try {
        const resumed = await resumeAriFlow(target, trigger);
        applyFlowStateFor(target, resumed.flow_state);
        // A card the server created while this screen was away (or a reload
        // that missed it) arrives as a saved message: re-read history once.
        if (resumed.next || resumed.artefact) {
          await refreshCanonicalMessages(target);
        }
      } catch {
        // Resume is best effort: the history already holds every saved card,
        // and the next turn re-reads the run on the server.
      }
    },
    [applyFlowStateFor, refreshCanonicalMessages],
  );

  useEffect(() => {
    if (!isAuthReady || !conversationId || online === false) return;
    void resumeFlow("resume");
  }, [conversationId, isAuthReady, online, resumeFlow]);

  /**
   * Canonical reconciliation. `announce` shows "Reconnecting to Ari…" (P2-7):
   * only after transport uncertainty, reconnect, foreground, or failed Stop
   * transports — never for a definitive server answer.
   */
  const reconcileOne = useCallback(
    async (clientTurnId: string, announce = true): Promise<void> => {
      const before = turnsRef.current.find(
        (turn) => turn.clientTurnId === clientTurnId,
      );
      if (!before) return;
      const scopeEpoch = brandEpoch.current;
      if (announce) patchTurn(clientTurnId, { reconciling: true });
      try {
        const canonical = await fetchAriTurnStatus(clientTurnId);
        if (
          !isCurrentAriTurnEpoch(before.epoch, scopeEpoch, brandEpoch.current)
        )
          return;
        const status = canonical.attempt.status;
        let durableFailure = false;
        if (status === "completed" || status === "failed") {
          const canonicalMessages = await refreshCanonicalMessages(
            canonical.attempt.conversation_id,
          );
          durableFailure =
            status === "failed" &&
            canonicalMessages.some((message) =>
              isAriFailureMessageForTurn(message, clientTurnId),
            );
          if (
            !isCurrentAriTurnEpoch(before.epoch, scopeEpoch, brandEpoch.current)
          )
            return;
        }
        const delivery =
          status === "stopped"
            ? ("stopped" as const)
            : status === "failed"
              ? ("failed" as const)
              : status === "completed"
                ? ("sent" as const)
                : status === "accepted" || status === "running"
                  ? ("sending" as const)
                  : before.delivery === "failed"
                    ? ("sending" as const)
                    : before.delivery;
        patchTurn(clientTurnId, {
          conversationId: canonical.attempt.conversation_id,
          accepted: true,
          delivery,
          attemptStatus: status,
          attemptNumber: canonical.attempt.attempt_number,
          events: mergeEvents(before.events, canonical.events),
          presentationPending:
            status === "completed" &&
            labelledActivityEvents(
              mergeEvents(before.events, canonical.events),
              canonical.attempt.attempt_number,
            ).some((event) => !!event.detail),
          presentationCutoffSequence:
            status === "completed"
              ? (mergeEvents(before.events, canonical.events).find(
                  (event) =>
                    event.attempt_number === canonical.attempt.attempt_number &&
                    event.event_type === "response_ready",
                )?.sequence ?? null)
              : null,
          reconciling: false,
          ...(status === "failed"
            ? {
                errorCode:
                  canonical.attempt.error_code ?? "ACCEPTED_RESPONSE_FAILED",
                errorMessage: durableFailure
                  ? null
                  : "Ari couldn’t finish this response. Your message is safe.",
              }
            : status === "stopped"
              ? {
                  errorCode: "TURN_STOPPED",
                  errorMessage: "Ari stopped. Your message is still here.",
                }
              : { errorCode: null, errorMessage: null }),
        });
        if (
          canonical.attempt.conversation_id !== conversationIdRef.current &&
          shouldFollowTurnConversation(
            conversationIdRef.current,
            before.originConversationId,
          )
        ) {
          selectConversation(canonical.attempt.conversation_id);
        }
      } catch {
        if (
          !isCurrentAriTurnEpoch(before.epoch, scopeEpoch, brandEpoch.current)
        )
          return;
        patchTurn(clientTurnId, {
          reconciling: announce,
          attemptStatus: "reconciliation_required",
          errorCode: before.errorCode ?? "RECONCILIATION_REQUIRED",
          errorMessage: before.errorMessage,
        });
      }
    },
    [patchTurn, refreshCanonicalMessages, selectConversation],
  );

  const reconcileActiveTurns = useCallback(async (): Promise<void> => {
    const candidates = turnsRef.current.filter(
      (turn) =>
        turn.delivery === "sending" ||
        turn.reconciling ||
        turn.attemptStatus === "reconciliation_required",
    );
    // #3355 P3: a turn whose request is simply still in flight is not a
    // connection problem — poll it quietly. Only real transport uncertainty
    // announces "Reconnecting to Ari…".
    await Promise.all(
      candidates.map((turn) =>
        reconcileOne(
          turn.clientTurnId,
          turn.reconciling ||
            turn.attemptStatus === "reconciliation_required" ||
            turn.delivery !== "sending",
        ),
      ),
    );
  }, [reconcileOne]);

  useEffect(() => {
    if (online === true) void reconcileActiveTurns();
  }, [online, reconcileActiveTurns]);
  const hasUnsettledTurn = turns.some(
    (turn) =>
      turn.delivery === "sending" ||
      turn.reconciling ||
      turn.attemptStatus === "reconciliation_required",
  );
  useEffect(() => {
    if (online !== true || !hasUnsettledTurn) return undefined;
    const timer = setInterval(() => {
      void reconcileActiveTurns();
    }, ARI_ACTIVE_TURN_RECONCILE_MS);
    return () => clearInterval(timer);
  }, [hasUnsettledTurn, online, reconcileActiveTurns]);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void reconcileActiveTurns();
    });
    return () => subscription.remove();
  }, [reconcileActiveTurns]);

  const executeTurn = useCallback(
    async (turn: LocalTurn): Promise<AgentChatResponse> => {
      const { payload, clientTurnId } = turn;
      let streamBuffer = "";
      let streamVisibleText = "";
      let streamAttemptNumber = turn.attemptNumber;
      let streamFloorMs = 0;
      let streamAnswerFloorMs = 0;
      let streamHeld = false;
      let streamReplaced = false;
      let revealTimer: ReturnType<typeof setTimeout> | null = null;
      const drainWaiters = new Set<() => void>();
      let firstProgressMs: number | undefined;
      let firstWordMs: number | undefined;
      let receivedStreamEvent = false;
      const clearRevealTimer = (): void => {
        if (revealTimer) clearTimeout(revealTimer);
        revealTimer = null;
      };
      const settleDrainWaiters = (): void => {
        if (streamVisibleText !== streamBuffer) return;
        for (const resolve of drainWaiters) resolve();
        drainWaiters.clear();
      };
      const cancelDrainWaiters = (): void => {
        for (const resolve of drainWaiters) resolve();
        drainWaiters.clear();
      };
      const patchVisibleStream = (): void => {
        if (!streamVisibleText || turn.epoch !== brandEpoch.current) return;
        if (firstWordMs === undefined) {
          firstWordMs = Date.now() - turn.startedAt;
        }
        patchTurn(clientTurnId, {
          streamText: streamVisibleText,
          streamHeld,
          streamInterrupted: false,
          streamAttemptNumber,
        });
      };
      const releaseNextStreamWord = (): void => {
        clearRevealTimer();
        if (turn.epoch !== brandEpoch.current) {
          cancelDrainWaiters();
          return;
        }
        if (!streamBuffer) {
          settleDrainWaiters();
          return;
        }
        const remainingFloor = turn.startedAt + streamFloorMs - Date.now();
        if (remainingFloor > 0) {
          revealTimer = setTimeout(releaseNextStreamWord, remainingFloor);
          return;
        }
        const step = ariNextStreamWord(streamVisibleText, streamBuffer);
        streamVisibleText = step.text;
        patchVisibleStream();
        if (step.done) settleDrainWaiters();
        else revealTimer = setTimeout(releaseNextStreamWord, step.delayMs);
      };
      const scheduleStreamReveal = (): void => {
        if (
          !streamBuffer ||
          revealTimer ||
          streamVisibleText === streamBuffer
        ) {
          return;
        }
        const remaining = Math.max(
          0,
          turn.startedAt + streamFloorMs - Date.now(),
        );
        revealTimer = setTimeout(releaseNextStreamWord, remaining);
      };
      const flushStreamBuffer = (patch: Partial<LocalTurn> = {}): void => {
        clearRevealTimer();
        streamVisibleText = streamBuffer;
        patchVisibleStream();
        patchTurn(clientTurnId, patch);
        settleDrainWaiters();
      };
      const waitForStreamDrain = (): Promise<void> => {
        if (streamVisibleText === streamBuffer) return Promise.resolve();
        return new Promise((resolve) => drainWaiters.add(resolve));
      };
      const onStreamEvent = (event: AriStreamEvent): void => {
        if (turn.epoch !== brandEpoch.current) return;
        receivedStreamEvent = true;
        if (event.event === "meta") {
          streamAttemptNumber = event.data.attempt_number;
          streamFloorMs = event.data.pace?.short_floor_ms ?? 0;
          streamAnswerFloorMs =
            event.data.pace?.first_word_floor_ms ?? streamFloorMs;
          patchTurn(clientTurnId, {
            conversationId: event.data.conversation_id,
            accepted: true,
            attemptStatus: "running",
            attemptNumber: streamAttemptNumber,
            streamAttemptNumber,
          });
          // The durable claim is already known. Keep a New conversation turn
          // visible immediately, with the same origin guard used by Realtime
          // and final reconciliation if the person navigated elsewhere.
          if (
            event.data.conversation_id !== conversationIdRef.current &&
            shouldFollowTurnConversation(
              conversationIdRef.current,
              turn.originConversationId,
            )
          ) {
            selectConversation(event.data.conversation_id);
          }
          return;
        }
        if (event.event === "activity") {
          if (firstProgressMs === undefined) {
            firstProgressMs = Date.now() - turn.startedAt;
          }
          const detail =
            event.data.detail && typeof event.data.detail === "object"
              ? (event.data.detail as AriActivityEvent["detail"])
              : null;
          // Meta owns the resolved values; a checked-work event selects its
          // full first-word floor instead of the short conversational floor.
          streamFloorMs = ariStreamFloorAfterActivity({
            currentFloorMs: streamFloorMs,
            answerFloorMs: streamAnswerFloorMs,
            eventType: event.data.event_type,
            stepKey: detail?.step_key,
          });
          patchTurn(clientTurnId, {
            accepted: true,
            events: mergeEvents(
              turnsRef.current.find(
                (candidate) => candidate.clientTurnId === clientTurnId,
              )?.events ?? [],
              [
                {
                  id: `sse-${streamAttemptNumber}-${event.data.sequence}`,
                  attempt_number: streamAttemptNumber,
                  sequence: event.data.sequence,
                  event_type: event.data
                    .event_type as AriActivityEvent["event_type"],
                  created_at: new Date().toISOString(),
                  detail,
                },
              ],
            ),
          });
          scheduleStreamReveal();
          return;
        }
        if (event.event === "text_delta") {
          if (event.data.attempt_number !== streamAttemptNumber) return;
          streamBuffer += event.data.text;
          scheduleStreamReveal();
          return;
        }
        if (event.event === "hold") {
          streamHeld = true;
          patchTurn(clientTurnId, { streamHeld: true });
          return;
        }
        if (event.event === "final") {
          streamReplaced = event.data.replaces_streamed;
          return;
        }
        if (event.event === "text_reset") {
          clearRevealTimer();
          streamBuffer = "";
          streamVisibleText = "";
          streamHeld = false;
          streamReplaced = false;
          streamAttemptNumber = event.data.attempt_number;
          patchTurn(clientTurnId, {
            streamText: "",
            streamHeld: false,
            streamStopped: false,
            streamCorrected: false,
            streamFailureText: undefined,
            streamAttemptNumber,
          });
          settleDrainWaiters();
        }
      };
      try {
        const request = {
          conversation_id: turn.conversationId,
          ...payload,
          client_turn_id: clientTurnId,
          client_timezone:
            Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
          locale: Intl.DateTimeFormat().resolvedOptions().locale || "en-US",
          brand_id: brandId,
          ari_ui: currentAriUiCapabilities(),
          // #3355 Wave C (C2): the screen the host asked from.
          ...clientContextField(),
        };
        let sent = await sendAriStreamTurn(request, {
          onEvent: onStreamEvent,
        });
        // A build whose direct edge endpoint is absent keeps the proven SDK
        // request path. Configured endpoints handle old servers and rollout-off
        // responses inside the transport by inspecting Content-Type.
        if (
          sent.response.kind === "error" &&
          !receivedStreamEvent &&
          ["EDGE_UNAVAILABLE", "TRANSPORT_UNAVAILABLE"].includes(
            sent.response.code,
          )
        ) {
          sent = {
            response: await sendAgentMessage(request),
            transport: "json",
          };
        }
        const response = sent.response;
        if (
          sent.transport === "sse" &&
          (response.kind === "text" || response.kind === "pending_action")
        ) {
          const remaining = turn.startedAt + streamFloorMs - Date.now();
          if (remaining > 0) {
            await new Promise((resolve) => setTimeout(resolve, remaining));
          }
          if (response.kind === "text") {
            streamBuffer = response.text;
            streamHeld = false;
            if (streamReplaced) {
              streamVisibleText = streamBuffer;
              flushStreamBuffer({
                streamHeld: false,
                streamCorrected: true,
              });
            } else {
              scheduleStreamReveal();
              await waitForStreamDrain();
            }
          } else {
            clearRevealTimer();
            streamBuffer = "";
            streamVisibleText = "";
            streamHeld = false;
            patchTurn(clientTurnId, {
              streamText: "",
              streamHeld: false,
              streamCorrected: false,
            });
            settleDrainWaiters();
          }
        }
        if (turn.epoch !== brandEpoch.current) return response;
        if (response.kind === "error") {
          const stopped = response.code === "TURN_STOPPED";
          streamHeld = false;
          if (streamBuffer) {
            flushStreamBuffer({
              // A server terminal is definitive. Only a lost transport gets
              // the reconnect treatment in the outer catch.
              streamInterrupted: false,
              streamStopped: stopped,
              ...(stopped
                ? { streamFailureText: undefined }
                : { streamFailureText: response.message }),
            });
          } else {
            clearRevealTimer();
            if (sent.transport === "sse" && receivedStreamEvent) {
              patchTurn(clientTurnId, {
                streamStopped: stopped,
                streamFailureText: stopped ? undefined : response.message,
              });
            }
          }
          // A definitive answer, not transport uncertainty: reconcile quietly.
          await reconcileOne(clientTurnId, false);
          const reconciled = turnsRef.current.find(
            (candidate) => candidate.clientTurnId === clientTurnId,
          );
          if (!reconciled?.accepted) {
            // R-4 (amendment): the server used to answer a stop that beat
            // acceptance with a second, differently-worded connection sentence,
            // and this detector sniffed its prefix. Both sides now use the ONE
            // wording #3184 owns, so the detector compares against that constant
            // instead of a prefix only this file knew. Every other TURN_STOPPED
            // the server sends says "Ari stopped. Your message is still here.",
            // so the two cases stay distinguishable.
            const stoppedBeforeAcceptance =
              response.code === "TURN_STOPPED" &&
              response.message === ARI_CHAT_CONNECTION_COPY;
            patchTurn(clientTurnId, {
              delivery: stoppedBeforeAcceptance
                ? "failed"
                : response.code === "TURN_STOPPED"
                  ? "stopped"
                  : "failed",
              attemptStatus: stoppedBeforeAcceptance
                ? null
                : response.code === "TURN_STOPPED"
                  ? "stopped"
                  : null,
              errorCode: stoppedBeforeAcceptance
                ? "STOP_BEFORE_ACCEPTANCE"
                : response.code,
              // The code registry owns public error copy. Never render an SDK,
              // gateway, provider, or legacy server message directly in chat.
              // #3355 P1 (D-1): the cap names its real reset time.
              errorMessage:
                response.code === "TRANSPORT_UNAVAILABLE"
                  ? ARI_CHAT_CONNECTION_COPY
                  : response.code === "RATE_LIMITED"
                    ? ariRateLimitCopy(response.retry_after_seconds)
                    : ariChatErrorCopy(response.code),
              retryAt:
                response.code === "RATE_LIMITED" &&
                typeof response.retry_after_seconds === "number"
                  ? Date.now() + response.retry_after_seconds * 1000
                  : null,
              reconciling: false,
            });
          }
          const ownsScreenRecovery = [
            "BRAND_CONTEXT_REQUIRED",
            "BRAND_ACCESS_DENIED",
            "CONVERSATION_BRAND_MISMATCH",
            "LEGACY_CONVERSATION_UNSCOPED",
            "TENANT_SCOPE_UNAVAILABLE",
            "UNAUTHORIZED",
          ].includes(response.code);
          setErrorCode(ownsScreenRecovery ? response.code : null);
          setErrorMessage(null);
          captureAriTurnOutcome({
            surface: surfaceRef.current,
            outcome: "failed",
            errorCode: response.code,
            firstProgressMs,
            firstWordMs,
          });
          return response;
        }
        if (response.kind === "question_stale") {
          // #3355 P3: nothing was written; the card that is current now is
          // already in the thread (or arrives with this refresh).
          patchTurn(clientTurnId, {
            delivery: "failed",
            accepted: false,
            errorCode: "QUESTION_STALE",
            errorMessage:
              response.taken_over_text ??
              "That question was replaced by a newer one, so nothing changed.",
            reconciling: false,
          });
          applyFlowStateFor(
            response.conversation_id || turn.conversationId,
            response.flow_state,
          );
          const staleTarget = response.conversation_id || turn.conversationId;
          if (staleTarget) await refreshCanonicalMessages(staleTarget);
          return response;
        }
        const targetConversationId = response.conversation_id;
        if (response.kind === "text") {
          applyFlowStateFor(targetConversationId, response.flow_state);
        }
        const responseTurn = turnsRef.current.find(
          (candidate) => candidate.clientTurnId === clientTurnId,
        );
        patchTurn(clientTurnId, {
          conversationId: targetConversationId,
          accepted: true,
          delivery: "sent",
          attemptStatus: response.attempt_status,
          errorCode: null,
          errorMessage: null,
          reconciling: false,
          streamHeld: false,
          streamInterrupted: false,
          presentationPending:
            responseTurn?.presentationPending ||
            (response.attempt_status === "completed" &&
              !!responseTurn &&
              labelledActivityEvents(
                responseTurn.events,
                responseTurn.attemptNumber,
              ).some((event) => !!event.detail)),
        });
        if (response.conversation_id !== turn.originConversationId) {
          void qc.invalidateQueries({
            queryKey: agentQueryKeys.conversations(brandId),
          });
        }
        if (response.conversation_id !== conversationId) {
          // D-2: never pull the person out of a conversation they navigated to
          // while this turn was in flight; follow only from the turn's origin.
          if (
            shouldFollowTurnConversation(
              conversationIdRef.current,
              turn.originConversationId,
            )
          ) {
            selectConversation(response.conversation_id);
          }
        }
        if (response.kind === "pending_action") {
          setPendingAction({
            pending_action_id: response.pending_action_id,
            tool_name: response.tool_name,
            tool_args: response.tool_args,
            ...(response.batch ? { batch: response.batch } : {}),
          });
        }
        await refreshCanonicalMessages(targetConversationId);
        setErrorCode(null);
        setErrorMessage(null);
        captureAriTurnOutcome({
          surface: surfaceRef.current,
          outcome: "accepted",
          firstProgressMs,
          firstWordMs,
        });
        return response;
      } catch {
        if (turn.epoch !== brandEpoch.current) {
          return {
            kind: "error",
            code: "SCOPE_CHANGED",
            message: "Brand changed.",
          };
        }
        if (streamBuffer) flushStreamBuffer();
        patchTurn(clientTurnId, {
          reconciling: true,
          streamInterrupted: Boolean(streamBuffer),
        });
        await reconcileOne(clientTurnId);
        const canonical = turnsRef.current.find(
          (candidate) => candidate.clientTurnId === clientTurnId,
        );
        if (!canonical?.accepted) {
          patchTurn(clientTurnId, {
            delivery: "failed",
            errorCode: "TRANSPORT_UNAVAILABLE",
            errorMessage: ARI_CHAT_CONNECTION_COPY,
            reconciling: false,
          });
        }
        setErrorCode(null);
        setErrorMessage(null);
        captureAriTurnOutcome({
          surface: surfaceRef.current,
          outcome: "failed",
          errorCode: "TRANSPORT_UNAVAILABLE",
        });
        return {
          kind: "error",
          code: "TRANSPORT_UNAVAILABLE",
          message: ARI_CHAT_CONNECTION_COPY,
        };
      }
    },
    [
      applyFlowStateFor,
      brandId,
      conversationId,
      patchTurn,
      qc,
      reconcileOne,
      refreshCanonicalMessages,
      selectConversation,
    ],
  );

  const sendTurn = useCallback(
    (
      displayText: string,
      payload: TurnPayload,
      attachments: AriAttachmentDraft[] = [],
      clientTurnId = newClientTurnId(),
    ): Promise<AgentChatResponse> => {
      if (sameFrameLock.current)
        return Promise.resolve({
          kind: "error",
          code: "IN_FLIGHT",
          message: "Ari is already sending that message.",
        });
      sameFrameLock.current = true;
      queueMicrotask(() => {
        sameFrameLock.current = false;
      });

      const intent = createAriClientIntent(
        {
          intent: "send",
          conversationId,
          brandId,
          draftText: displayText,
        },
        () => clientTurnId,
      );
      const currentIntent =
        sendIntentRef.current?.stableId === clientTurnId
          ? sendIntentRef.current
          : intent;
      const dispatchGate = canDispatchAriIntent(
        currentIntent,
        online !== false,
      );
      if (!dispatchGate.allowed) {
        return Promise.resolve({
          kind: "error",
          code:
            dispatchGate.reason === "offline"
              ? "OFFLINE"
              : dispatchGate.reason === "server_reconcile"
                ? "RECONCILIATION_REQUIRED"
                : "IN_FLIGHT",
          message:
            dispatchGate.reason === "offline"
              ? "You’re offline. Reconnect to send."
              : dispatchGate.reason === "server_reconcile"
                ? "Ari is verifying the result before showing it as complete."
                : "Ari is already sending that message.",
        });
      }
      sendIntentRef.current = reduceAriClientIntent(currentIntent, {
        type: "dispatch_started",
      });
      const existing = turnsRef.current.find(
        (turn) => turn.clientTurnId === clientTurnId,
      );
      const turn: LocalTurn = existing
        ? {
            ...existing,
            delivery: "sending",
            errorCode: null,
            errorMessage: null,
            retryAt: null,
            reconciling: false,
            presentationPending: false,
            presentationCutoffSequence: null,
            streamText: "",
            streamHeld: false,
            streamInterrupted: false,
            streamStopped: false,
            streamCorrected: false,
            streamFailureText: undefined,
            startedAt: Date.now(),
          }
        : {
            clientTurnId,
            localId: `local-turn-${clientTurnId}`,
            conversationId,
            originConversationId: conversationId,
            displayText,
            payload,
            attachments,
            delivery: "sending",
            accepted: false,
            attemptStatus: null,
            attemptNumber: 1,
            events: [],
            errorCode: null,
            errorMessage: null,
            retryAt: null,
            reconciling: false,
            presentationPending: false,
            presentationCutoffSequence: null,
            startedAt: Date.now(),
            createdAt: new Date().toISOString(),
            epoch: brandEpoch.current,
            streamText: "",
            streamHeld: false,
            streamInterrupted: false,
            streamStopped: false,
            streamCorrected: false,
            streamFailureText: undefined,
            streamAttemptNumber: 1,
          };
      replaceTurns((current) =>
        current.some((candidate) => candidate.clientTurnId === clientTurnId)
          ? current.map((candidate) =>
              candidate.clientTurnId === clientTurnId ? turn : candidate,
            )
          : [...current, turn],
      );
      setErrorMessage(null);
      setErrorCode(null);
      installSubscription(clientTurnId);
      captureAriTurnOutcome({
        surface: surfaceRef.current,
        outcome: existing ? "retried" : "started",
      });
      return executeTurn(turn)
        .then((response) => {
          if (sendIntentRef.current?.stableId === clientTurnId) {
            sendIntentRef.current =
              response.kind === "error"
                ? reduceAriClientIntent(sendIntentRef.current, {
                    type: "transport_uncertain",
                    code: response.code,
                  })
                : {
                    ...sendIntentRef.current,
                    state: "terminal",
                    lastCode: "PROPOSAL_READY",
                    retryAt: null,
                  };
          }
          return response;
        })
        .catch((error: unknown) => {
          if (sendIntentRef.current?.stableId === clientTurnId) {
            sendIntentRef.current = reduceAriClientIntent(
              sendIntentRef.current,
              {
                type: "transport_uncertain",
                code: "TRANSPORT_UNAVAILABLE",
              },
            );
          }
          throw error;
        });
    },
    [
      brandId,
      conversationId,
      executeTurn,
      installSubscription,
      online,
      replaceTurns,
    ],
  );

  const sendMessage = useCallback(
    (
      text: string,
      attachments: AriAttachmentDraft[] = [],
      options?: { firstRun?: AriFirstRunHint | null },
    ) => {
      const attachmentIds = attachments
        .map((attachment) => attachment.attachmentId)
        .filter((id): id is string => !!id);
      return sendTurn(
        text,
        {
          ...(text.trim() ? { message: text.trim() } : {}),
          ...(attachmentIds.length ? { attachment_ids: attachmentIds } : {}),
          ...(workflowContextRef.current
            ? { workflow_context: workflowContextRef.current }
            : {}),
          ...(workflowContextRef.current === "website_workspace" &&
          siteFocusRef.current
            ? { site_focus: siteFocusRef.current }
            : {}),
          ...(options?.firstRun ? { first_run: options.firstRun } : {}),
        },
        attachments,
      );
    },
    [sendTurn],
  );

  const sendChoice = useCallback(
    (submission: AgentChoiceSubmissionV2, label: string) =>
      sendTurn(label, {
        choice_response: submission,
        ...(workflowContextRef.current
          ? { workflow_context: workflowContextRef.current }
          : {}),
      }),
    [sendTurn],
  );

  const sendFlowAnswer = useCallback(
    (answer: AriFlowAnswer, label: string) =>
      sendTurn(label, { message: label, flow_answer: answer }),
    [sendTurn],
  );

  const startWebsiteSetup = useCallback(
    (part: string | null) =>
      sendTurn(WEBSITE_SETUP_KICKOFF_DISPLAY, {
        message: WEBSITE_SETUP_KICKOFF_DISPLAY,
        website_setup_kickoff: part ? { part } : {},
        workflow_context: "website_setup",
      }),
    [sendTurn],
  );

  const retryTurn = useCallback(
    async (clientTurnId: string): Promise<AgentChatResponse | null> => {
      const turn = turnsRef.current.find(
        (candidate) => candidate.clientTurnId === clientTurnId,
      );
      if (!turn || !["failed", "stopped"].includes(turn.delivery)) return null;
      // #3355 P1 (D-1): never replay a deterministic refusal.
      if (
        turn.delivery === "failed" &&
        !ariTurnRetryAllowed(turn.errorCode, turn.retryAt)
      ) {
        return null;
      }
      // #3355 P1 (D-1): a turn the server refused before accepting it is
      // retried as a fresh attempt under a new turn id, so the server judges
      // it now instead of answering with the stored refusal.
      if (turn.delivery === "failed" && ariRetryNeedsFreshTurn(turn)) {
        if (sendIntentRef.current?.stableId === clientTurnId)
          sendIntentRef.current = null;
        replaceTurns((current) =>
          current.filter(
            (candidate) => candidate.clientTurnId !== clientTurnId,
          ),
        );
        return sendTurn(turn.displayText, turn.payload, turn.attachments);
      }
      if (turn.accepted || turn.errorCode === "STOP_BEFORE_ACCEPTANCE") {
        try {
          // The retry RPC creates the next server attempt; clear the old
          // in-flight intent before dispatching that invocation.
          if (sendIntentRef.current?.stableId === clientTurnId)
            sendIntentRef.current = null;
          const retried = await retryAriTurn(clientTurnId);
          patchTurn(clientTurnId, {
            accepted: retried.accepted !== false,
            attemptNumber: Math.max(1, retried.attempt.attempt_number),
            attemptStatus:
              retried.accepted === false ? null : retried.attempt.status,
            events: [],
            presentationPending: false,
            presentationCutoffSequence: null,
            delivery: "sending",
            errorCode: null,
            errorMessage: null,
            streamText: "",
            streamHeld: false,
            streamInterrupted: false,
            streamStopped: false,
            streamCorrected: false,
            streamFailureText: undefined,
            streamAttemptNumber: Math.max(1, retried.attempt.attempt_number),
            startedAt: Date.now(),
          });
        } catch {
          await reconcileOne(clientTurnId);
          const resumed = turnsRef.current.find(
            (candidate) => candidate.clientTurnId === clientTurnId,
          );
          if (
            resumed?.attemptStatus !== "accepted" &&
            resumed?.attemptStatus !== "running"
          ) {
            return null;
          }
          // The retry mutation may have succeeded even when its HTTP response
          // was lost. Canonical status is the authority: resume the accepted
          // higher attempt with the same client_turn_id instead of wedging the
          // old stopped presentation forever.
          patchTurn(clientTurnId, {
            accepted: true,
            delivery: "sending",
            errorCode: null,
            errorMessage: null,
            reconciling: false,
            streamStopped: false,
            streamFailureText: undefined,
            streamAttemptNumber: resumed.attemptNumber,
            startedAt: Date.now(),
          });
        }
      }
      const latest =
        turnsRef.current.find(
          (candidate) => candidate.clientTurnId === clientTurnId,
        ) ?? turn;
      const failed = turnMessage(latest);
      const payload = latest.payload;
      return sendTurn(
        (failed.content as { text?: string }).text ?? latest.displayText,
        payload,
        latest.attachments,
        clientTurnId,
      );
    },
    [patchTurn, reconcileOne, replaceTurns, sendTurn],
  );

  // #3355 P1: when today's cap resets, re-render the failed row so its Retry
  // appears at the server's reset time (never a dead tap before it).
  const nextRetryAt = turns.reduce<number | null>((soonest, turn) => {
    if (turn.delivery !== "failed" || turn.retryAt === null) return soonest;
    if (turn.retryAt <= Date.now()) return soonest;
    return soonest === null || turn.retryAt < soonest ? turn.retryAt : soonest;
  }, null);
  useEffect(() => {
    if (nextRetryAt === null) return undefined;
    const delay = Math.min(nextRetryAt - Date.now() + 250, 2_147_000_000);
    const timer = setTimeout(
      () => {
        replaceTurns((current) => [...current]);
      },
      Math.max(0, delay),
    );
    return () => clearTimeout(timer);
  }, [nextRetryAt, replaceTurns]);

  const retryTenantRecovery =
    useCallback(async (): Promise<AgentChatResponse | null> => {
      const recoverable = [...turnsRef.current]
        .reverse()
        .find(
          (turn) =>
            turn.delivery === "failed" &&
            turn.errorCode === "TENANT_SCOPE_UNAVAILABLE" &&
            isTurnInSelectedConversation(
              turn.conversationId,
              conversationIdRef.current,
            ),
        );
      return recoverable ? retryTurn(recoverable.clientTurnId) : null;
    }, [retryTurn]);

  const editTurn = useCallback(
    (clientTurnId: string): AriEditableTurn | null => {
      const turn = turnsRef.current.find(
        (candidate) => candidate.clientTurnId === clientTurnId,
      );
      if (!turn || turn.accepted || turn.delivery !== "failed") return null;
      replaceTurns((current) =>
        current.filter((candidate) => candidate.clientTurnId !== clientTurnId),
      );
      subscriptions.current.get(clientTurnId)?.();
      subscriptions.current.delete(clientTurnId);
      captureAriTurnOutcome({ surface: surfaceRef.current, outcome: "edited" });
      return { text: turn.displayText, attachments: turn.attachments };
    },
    [replaceTurns],
  );

  const discardTurn = useCallback(
    (clientTurnId: string): void => {
      const turn = turnsRef.current.find(
        (candidate) => candidate.clientTurnId === clientTurnId,
      );
      // #3355 — a failed turn the server accepted (then could not answer)
      // is discardable too; discarding takes its banner with it.
      if (!turn || !isAriTurnDiscardable(turn)) return;
      replaceTurns((current) =>
        current.filter((candidate) => candidate.clientTurnId !== clientTurnId),
      );
      subscriptions.current.get(clientTurnId)?.();
      subscriptions.current.delete(clientTurnId);
      // An accepted turn's attachments belong to the stored message.
      if (turn.accepted) {
        captureAriTurnOutcome({
          surface: surfaceRef.current,
          outcome: "discarded",
        });
        return;
      }
      turn.attachments.forEach((attachment) => {
        if (attachment.attachmentId)
          void discardAriAttachment(attachment.attachmentId).catch(
            () => undefined,
          );
      });
      captureAriTurnOutcome({
        surface: surfaceRef.current,
        outcome: "discarded",
      });
    },
    [replaceTurns],
  );

  const stopTurn = useCallback(
    async (clientTurnId: string): Promise<void> => {
      const turn = turnsRef.current.find(
        (candidate) => candidate.clientTurnId === clientTurnId,
      );
      // D-1 / SC-R1-D1-5: a completed attempt is never cancelled.
      if (!turn || !isAriTurnStoppable(turn)) return;
      // P2-7: while Stop is pending the callout keeps its last truthful label.
      let stopResult: Awaited<ReturnType<typeof stopAriTurn>> | null = null;
      let stopped = false;
      for (let attempt = 0; attempt < 3 && !stopped; attempt += 1) {
        try {
          stopResult = await stopAriTurn(clientTurnId);
          stopped = true;
        } catch {
          if (attempt < 2)
            await new Promise((resolve) => setTimeout(resolve, 120));
        }
      }
      if (!stopped) {
        patchTurn(clientTurnId, {
          reconciling: true,
          errorCode: "STOP_RECONCILING",
          errorMessage: null,
        });
        await reconcileOne(clientTurnId);
        return;
      }
      if (stopResult?.accepted === false) {
        patchTurn(clientTurnId, {
          accepted: false,
          delivery: "failed",
          attemptStatus: null,
          reconciling: false,
          errorCode: "STOP_BEFORE_ACCEPTANCE",
          errorMessage: ARI_CHAT_CONNECTION_COPY,
        });
        captureAriTurnOutcome({
          surface: surfaceRef.current,
          outcome: "cancelled",
        });
        return;
      }
      patchTurn(clientTurnId, {
        accepted: true,
        delivery: "stopped",
        attemptStatus: "stopped",
        reconciling: false,
        errorCode: "TURN_STOPPED",
        errorMessage: "Ari stopped. Your message is still here.",
        presentationPending: false,
        presentationCutoffSequence: null,
      });
      captureAriTurnOutcome({
        surface: surfaceRef.current,
        outcome: "cancelled",
      });
      await reconcileOne(clientTurnId, false);
    },
    [patchTurn, reconcileOne],
  );

  const clearPendingAction = useCallback(() => setPendingAction(null), []);
  /**
   * D-1 / SC-R1-D1-4: Confirm starts watching the proposal's own turn. The
   * callout appears only once `approved_action_started` arrives for it; if the
   * turn is not in this session's registry (for example after a reload), the
   * screen subscribes to that turn now.
   */
  const beginConfirmedActivity = useCallback(
    (pendingActionId: string): void => {
      const proposal = [...(messagesQuery.data ?? [])]
        .reverse()
        .find(
          (message) =>
            message.role === "assistant" &&
            message.tool_calls?.pending_action_id === pendingActionId,
        );
      const clientTurnId = proposal?.client_turn_id ?? null;
      if (!clientTurnId) return;
      completedConfirmationTurns.current.delete(clientTurnId);
      if (confirmationFallbackTimer.current) {
        clearTimeout(confirmationFallbackTimer.current);
        confirmationFallbackTimer.current = null;
      }
      const local = turnsRef.current.find(
        (turn) => turn.clientTurnId === clientTurnId,
      );
      const watermarkSequence = local
        ? local.events.reduce(
            (max, event) =>
              event.attempt_number === local.attemptNumber
                ? Math.max(max, event.sequence)
                : max,
            0,
          )
        : 0;
      setConfirmation({
        clientTurnId,
        conversationId: proposal?.conversation_id ?? conversationIdRef.current,
        watermark: {
          attemptNumber: local?.attemptNumber ?? 1,
          sequence: watermarkSequence,
        },
        events: [],
        startedAt: Date.now(),
        terminal: false,
      });
      if (!local && !subscriptions.current.has(clientTurnId)) {
        confirmationSubscription.current?.();
        confirmationSubscription.current = subscribeAriTurnActivity(
          clientTurnId,
          (event) => {
            routeConfirmationEvent(clientTurnId, event, null);
          },
        );
      }
    },
    [messagesQuery.data, routeConfirmationEvent, setConfirmation],
  );

  const finishConfirmedActivity = useCallback((): void => {
    const active = confirmationRef.current;
    if (!active) return;
    setConfirmation({ ...active, terminal: true });
    if (confirmationFallbackTimer.current) {
      clearTimeout(confirmationFallbackTimer.current);
    }
    confirmationFallbackTimer.current = setTimeout(() => {
      confirmationFallbackTimer.current = null;
      const terminal = confirmationRef.current;
      if (
        !terminal ||
        terminal.clientTurnId !== active.clientTurnId ||
        !terminal.terminal
      ) {
        return;
      }
      const attemptNumber =
        terminal.events[terminal.events.length - 1]?.attempt_number ??
        terminal.watermark.attemptNumber;
      const hasDetailedSteps = labelledActivityEvents(
        terminal.events,
        attemptNumber,
        terminal.watermark,
      ).some((event) => !!event.detail);
      if (hasDetailedSteps) return;
      completedConfirmationTurns.current.add(terminal.clientTurnId);
      confirmationSubscription.current?.();
      confirmationSubscription.current = null;
      setConfirmation(null);
    }, ARI_CONFIRMATION_DETAIL_WAIT_MS);
  }, [setConfirmation]);
  const finishActivityPlayback = useCallback(
    (clientTurnId: string): void => {
      const active = confirmationRef.current;
      if (active?.clientTurnId === clientTurnId && active.terminal) {
        completedConfirmationTurns.current.add(clientTurnId);
        confirmationSubscription.current?.();
        confirmationSubscription.current = null;
        if (confirmationFallbackTimer.current) {
          clearTimeout(confirmationFallbackTimer.current);
          confirmationFallbackTimer.current = null;
        }
        setConfirmation(null);
      }
      patchTurn(clientTurnId, {
        presentationPending: false,
        presentationCutoffSequence: null,
        streamText: "",
        streamHeld: false,
        streamInterrupted: false,
        streamStopped: false,
        streamCorrected: false,
        streamFailureText: undefined,
      });
    },
    [patchTurn, setConfirmation],
  );
  const clearErrorMessage = useCallback(() => {
    setErrorMessage(null);
    setErrorCode(null);
  }, []);
  const currentScope = stateBrandId === brandId;
  const serverMessages = currentScope ? (messagesQuery.data ?? []) : [];

  useEffect(() => {
    if (!currentScope) return;
    const resolved = new Set(
      serverMessages
        .filter((message) => message.role === "tool")
        .map(
          (message) =>
            (message.tool_results as { pending_action_id?: unknown } | null)
              ?.pending_action_id,
        )
        .filter((id): id is string => typeof id === "string"),
    );
    let unresolved: PendingActionView | null = null;
    for (const message of serverMessages) {
      const call = message.role === "assistant" ? message.tool_calls : null;
      if (call && !resolved.has(call.pending_action_id)) {
        unresolved = {
          pending_action_id: call.pending_action_id,
          tool_name: call.tool_name,
          tool_args: call.args,
          ...(call.batch ? { batch: call.batch } : {}),
        };
      }
    }
    // issue #3605 — keep the SAME object when nothing changed.
    //
    // `serverMessages` is `messagesQuery.data ?? []`, so its identity is fresh
    // on any render where the query has no data, and this effect re-runs on
    // identity. A plain `setPendingAction(unresolved)` handed React a brand-new
    // object literal every run, which is a state change every run, which is a
    // render every run — React error #185, "maximum update depth exceeded",
    // with no cycle visible in either file on its own. Equality by VALUE closes
    // the loop: an unchanged pending action is not a state change.
    setPendingAction((current) =>
      samePendingAction(current, unresolved) ? current : unresolved,
    );
  }, [currentScope, serverMessages]);

  // D-2: only the selected conversation's local turns render anywhere.
  const scopedTurns = useMemo(
    () =>
      currentScope
        ? turns.filter((turn) =>
            isTurnInSelectedConversation(turn.conversationId, conversationId),
          )
        : [],
    [conversationId, currentScope, turns],
  );
  const localMessages = scopedTurns.map(turnMessage);
  const liveLocalMessages = localMessages.filter(
    (local) =>
      !serverMessages.some((server) => canonicalIdentityMatch(server, local)),
  );
  const turnById = new Map(turns.map((turn) => [turn.clientTurnId, turn]));
  const visibleServerMessages = serverMessages.filter((message) => {
    if (message.role !== "assistant" || !message.client_turn_id) return true;
    return !turnById.get(message.client_turn_id)?.presentationPending;
  });
  const decoratedServerMessages = visibleServerMessages.map((message) => {
    if (!message.client_turn_id) return message;
    const turn = turnById.get(message.client_turn_id);
    if (!turn) return message;
    if (message.role === "assistant") {
      return {
        ...message,
        content: {
          ...message.content,
          ...(turn.attemptStatus === "completed" ? { local_reveal: true } : {}),
          ...(turn.streamStopped ? { local_stream_stopped: true } : {}),
          ...(turn.streamCorrected ? { local_stream_corrected: true } : {}),
        },
      };
    }
    if (message.role !== "user") return message;
    return {
      ...message,
      content: {
        ...message.content,
        local_delivery:
          turn.delivery === "failed"
            ? "sent"
            : ariRowDelivery(turn.delivery, turn.accepted),
        ...(turn.errorMessage ? { local_error: turn.errorMessage } : {}),
      },
    };
  });
  const liveStreamMessages = scopedTurns.flatMap((turn) => {
    const local = streamTurnMessage(turn);
    if (!local) return [];
    const canonicalVisible = visibleServerMessages.some(
      (message) =>
        message.role === "assistant" &&
        message.client_turn_id === turn.clientTurnId,
    );
    return canonicalVisible ? [] : [local];
  });
  const messages = [...decoratedServerMessages, ...liveLocalMessages];
  messages.push(...liveStreamMessages);

  const activeTurn = useMemo<AriActiveTurn | null>(() => {
    if (!currentScope) return null;
    if (
      confirmation &&
      isTurnInSelectedConversation(confirmation.conversationId, conversationId)
    ) {
      const confirmationEvents = labelledActivityEvents(
        confirmation.events,
        confirmation.events[confirmation.events.length - 1]?.attempt_number ??
          confirmation.watermark.attemptNumber,
        confirmation.watermark,
      );
      const presentationEvents = confirmation.terminal
        ? confirmationEvents.filter((event) => !!event.detail)
        : confirmationEvents;
      const confirmationEvent = presentationEvents.at(-1) ?? null;
      if (confirmationEvent) {
        return {
          clientTurnId: confirmation.clientTurnId,
          accepted: true,
          delivery: "sent",
          event: confirmationEvent,
          events: presentationEvents,
          errorCode: null,
          errorMessage: null,
          reconciling: false,
          startedAt: confirmation.startedAt,
          stoppable: false,
          presentationTerminal: confirmation.terminal,
        };
      }
    }
    const candidate = activityTurnOf(scopedTurns);
    if (!candidate) return null;
    const candidateEvents = labelledActivityEvents(
      candidate.events,
      candidate.attemptNumber,
    ).filter(
      (event) =>
        candidate.presentationCutoffSequence == null ||
        event.sequence < candidate.presentationCutoffSequence,
    );
    return {
      clientTurnId: candidate.clientTurnId,
      accepted: candidate.accepted,
      delivery: candidate.delivery,
      event: candidateEvents.at(-1) ?? null,
      events: candidateEvents,
      errorCode: candidate.errorCode,
      errorMessage: candidate.errorMessage,
      reconciling: candidate.reconciling,
      serverWorking:
        candidate.accepted &&
        (candidate.attemptStatus === "running" ||
          candidate.attemptStatus === "accepted"),
      startedAt: candidate.startedAt,
      stoppable: isAriTurnStoppable(candidate),
      presentationTerminal: candidate.presentationPending === true,
    };
  }, [confirmation, conversationId, currentScope, scopedTurns]);

  return {
    messages,
    isLoadingMessages: messagesQuery.isLoading,
    sendMessage,
    sendChoice,
    sendFlowAnswer,
    startWebsiteSetup,
    flowState:
      currentScope && conversationId ? flowStates[conversationId] : undefined,
    applyFlowState,
    resumeFlow,
    refreshMessages,
    retryTurn,
    retryTenantRecovery,
    editTurn,
    discardTurn,
    stopTurn,
    beginConfirmedActivity,
    finishConfirmedActivity,
    finishActivityPlayback,
    reconcileActiveTurns,
    activeTurn,
    isSending:
      currentScope && turns.some((turn) => turn.delivery === "sending"),
    pendingAction: currentScope ? pendingAction : null,
    clearPendingAction,
    conversationId: currentScope ? conversationId : null,
    setConversationId: selectConversation,
    brandId,
    errorMessage: currentScope ? errorMessage : null,
    errorCode: currentScope ? errorCode : null,
    clearErrorMessage,
    setSurface,
    setWorkflowContext,
    setSiteFocus,
  };
}
