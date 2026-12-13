/**
 * ORCH-0821 — MessageList
 * Renders Ari messages in a FlatList. Auto-scrolls to bottom on new message.
 * Renders user bubbles, Ari prose bubbles, tool-result success ribbons, and
 * (when a pending action is live) a ToolProposalCard inline.
 *
 * ORCH-1101 — density spine: speaker grouping. Consecutive same-speaker
 * bubbles cluster with a 4pt gap (gapGroup) instead of the 10pt turn gap
 * (gapTurn); the orb renders only on the first Ari bubble of a group; only the
 * last bubble of a group keeps its tail. Ribbon padding adopts ariThread; the
 * success glyph is lucide Check (crisp on web). The §5 response components
 * (chips / clarifying / multiselect / structured) are presentational and
 * wired by the downstream smart-Ari ORCH — they render as Ari-lane items under
 * the same single-live-at-tail rule.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { Check } from "lucide-react-native";

import {
  ariThread,
  color,
  durations,
  radius,
  space,
  type,
} from "../../constants/designSystem";

import { AgentMessage } from "../../services/agentChatService";
import { AriSentAttachments } from "./AriAttachmentCards";
import { ariBatchReceiptCard } from "./ariBatchReceipt";
import { ChatBubble } from "./ChatBubble";
import { parseAriTextLinks } from "./ariTextLinks";
import { ToolProposalCard } from "./ToolProposalCard";
import { ARI_SETUP_COPY } from "./ariSetupCopy";
import { ResponseCard } from "./ResponseCard";
import { buildAnalyticsCardForTool } from "./ariAnalyticsResponseCard";
import { QuickReplyChips } from "./QuickReplyChips";
import { ClarifyingCard } from "./ClarifyingCard";
import { MultiSelectPrompt } from "./MultiSelectPrompt";
import { buildChoiceSubmission, choiceLabel, choicesOf } from "./agentChoices";
import type { AriRenditionInteraction } from "./renditions/AriRenditionPreview";
import {
  ariRenditionSelectedLabels,
  isAnswerableAriRendition,
  isSupersededRenditionTapAllowed,
  newestAnswerableRenditionKey,
  parseAriRendition,
} from "./renditions/ariRenditionProtocol";
import type {
  AgentChoiceSubmissionV2,
  AriFlowAnswer,
  AriFlowPlaceValue,
  AriFlowState,
} from "../../services/agentChatService";
import {
  ARI_FLOW_CONTINUED_COPY,
  ARI_FLOW_LOCKED_COPY,
  ARI_FLOW_OFFLINE_COPY,
  answeredFlowQuestionIds,
  buildFlowFormAnswer,
  buildFlowPlaceAnswer,
  earlierFlowCopyIds,
  flowArtefactOf,
  flowCardStatus,
  flowPlaceMode,
  flowUploadAnswer,
  flowUploadKind,
  flowViewOnlyCopy,
  isFlowPlaceCard,
  newestOpenFlowArtefactId,
  type AriFlowPlaceMode,
  type AriFlowUploadKind,
} from "./ariFlowCards";
import type { AriFeedbackReason } from "../../services/ariFeedbackService";

// #3429 TRIM — this used to be a `React.lazy` "to keep the file-card module off
// the eager path". It never did: AriChatScreen.tsx statically imports
// `AriAttachmentTray` from this very module, so by the time any chat row renders
// the module is already resolved. All the split point bought was a second entry
// edge, which Metro answers by hoisting AriAttachmentCards (and its service and
// analytics deps) out of the lazy `ari` chunk into the EAGER `__common` chunk —
// the exact opposite of the intent. Static import keeps them in `ari`.

/**
 * ORCH-1103 — the result of committing a pending action. `brandId` is set when
 * the executed tool returned a brand (create_brand / update_brand), which the
 * proposal card uses to re-target the cover picker in the create-row-first /
 * attach-second flow (Q7). `ok:false` means the commit errored (toast shown).
 */
import type { ConfirmOutcome } from "./toolProposalTypes";
// #3429 REWORK-2 R-4 — the failed-delivery row renders the ONE connection
// sentence #3184 owns, not a second wording of its own.
import { ARI_CHAT_CONNECTION_COPY } from "../../screens/ari/ariChatErrorCopy";
import { friendlyWebsiteSetupAnswer } from "./websiteSetupProposalCopy";
import type {
  AriActiveTurn,
  PendingActionView,
} from "../../hooks/useAgentChat";
import { AriTurnHeader } from "./AriTurnHeader";
import { AriAnswerActions, AriNextPrompts } from "./AriAnswerActions";
import { AriScopeLine } from "./AriScopeLine";
import { AriCorrectionCrossfade } from "./AriCorrectionCrossfade";
import {
  semanticRevealDuration,
  splitSemanticChunks,
} from "./SemanticRevealText";
import { useAriTheme } from "./ariTheme";
import {
  ARI_TURN_COPY,
  ariMessageScope,
  ariMessageSuggestedPrompts,
  ariOwnerKeyOf,
  ariTurnKeyOf,
  ariUserRowMeta,
  ariWorkTrailElapsedMs,
  isLocalAriMessage,
  parseAriWorkTrail,
} from "./ariTurnModel";

/** #3355 — inverted-list tolerance (px) for "still at newest". */
const NEWEST_PIN_TOLERANCE_PX = 48;
/** #4420: the "new reply" pill is a Paper control with ink text. */
const NEW_REPLY_FILL = color.paper;
const NEW_REPLY_ON_FILL = color.ink;
const STREAM_CONTINUE_HIT_SLOP = {
  top: 16,
  right: 8,
  bottom: 16,
  left: 8,
} as const;
/** #4599 — the 36 px "Send again" pill reaches the 44 px target. */
const SEND_AGAIN_HIT_SLOP = { top: 4, bottom: 4, left: 4, right: 4 } as const;
const SALES_READ = "get_event_order_reconciliation";

type AriRenditionCardComponent =
  typeof import("./renditions/AriRenditionPreview").AriRenditionCard;
let ariRenditionCardComponent: AriRenditionCardComponent | null = null;

/** Keep the animation-heavy rendition surface off ordinary text-only thread
 * evaluation. The static module id remains inside Ari's one route chunk, then
 * resolves once on the first validated structured row. */
const getAriRenditionCard = (): AriRenditionCardComponent => {
  if (!ariRenditionCardComponent) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    ariRenditionCardComponent = require("./renditions/AriRenditionPreview")
      .AriRenditionCard as AriRenditionCardComponent;
  }
  return ariRenditionCardComponent;
};

export type { ConfirmOutcome } from "./toolProposalTypes";

export interface MessageListProps {
  messages: AgentMessage[];
  pendingAction: PendingActionView | null;
  isExecuting: boolean;
  onConfirm: (
    editedArgs?: Record<string, unknown>,
    keepPending?: boolean,
    batchIndexes?: number[],
  ) => Promise<ConfirmOutcome>;
  onCancel: () => void;
  /**
   * ORCH-1103 Q7 — the proposal card calls this after the create-for-cover
   * commit + cover attach finishes, so the host clears the now-resolved pending
   * action (the executed tool_result then renders the brand receipt).
   *
   * ORCH-1103 REWORK 3 — carries the cover attached after the create commit so
   * the host can overlay it onto the receipt (the executed row's cover is null).
   */
  onAttachDone?: (cover?: { url: string | null; type: string | null }) => void;
  /**
   * #4599 — the turn Ari is working on. Its header (orb, live step, trail)
   * renders INSIDE that turn, above the answer, never as a row below it.
   */
  activeTurn?: AriActiveTurn | null;
  /** #4599 — Stop from the long-wait card / the 45 s recovery. */
  onStopTurn?: (clientTurnId: string) => Promise<void> | void;
  /** #4637 pace: the live step queue drained; the answer may reveal. */
  onActivityPlaybackComplete?: (clientTurnId: string) => void;
  /** #4599 — "Try again" on a quiet turn re-checks without cancelling it. */
  onCheckTurnAgain?: () => Promise<void> | void;
  /** #4599 — "Ask something else" after a Stop focuses the composer. */
  onFocusComposer?: () => void;
  /** #4599 — Try again on the latest finished answer (a new turn). */
  onTryAgainAnswer?: (ownerText: string) => void;
  /** #4599 — a server next prompt was tapped (sent as the owner's words). */
  onSendPrompt?: (prompt: string) => void;
  /** #4599 — Copy / Share could not complete. */
  onActionError?: (message: string) => void;
  /** ORCH-1103 — brand name lookup (prompt-known brands) for delete/update display. */
  brandNamesById?: Record<string, string>;
  /** ORCH-1103 — signed-in account id, needed to build the brand CoverTarget. */
  accountId?: string | null;
  /** ORCH-1103 — receipt action pill seeds a composer message (never auto-creates). */
  onSeedMessage?: (text: string) => void;
  /** #4389 A4 — a handoff card opens its app route (secure setup, door sale). */
  onOpenRoute?: (route: string) => void;
  /**
   * ORCH-1103 REWORK 2 — a disambiguation / no-brand-handoff chip was tapped.
   * The chip's label is sent as a normal user turn (Q2 conversational feedback;
   * Gemini re-proposes with the resolved target). The client NEVER pre-fills a
   * tool arg. Defaults to onSeedMessage when omitted.
   */
  onSendChoice?: (submission: AgentChoiceSubmissionV2, label: string) => void;
  onRetryTurn?: (clientTurnId: string) => void;
  /** Continue after a cooperative mid-answer Stop as a fresh owner turn. */
  onContinueTurn?: () => void;
  choicesDisabled?: boolean;
  /**
   * ORCH-1103 REWORK 3 — covers attached AFTER a create-and-attach commit, keyed
   * by the executed pending_action_id. The executed create_brand tool_result row
   * carries a null cover (it was written before the picker persisted the cover),
   * so the receipt overlays the attached cover from this map when present.
   */
  attachedCovers?: Record<string, { url: string | null; type: string | null }>;
  onEditTurn?: (clientTurnId: string) => void;
  onDiscardTurn?: (clientTurnId: string) => void;
  /** #3355 — a validated structured rendition action was tapped. */
  onRenditionAction?: (
    message: AgentMessage,
    interaction: AriRenditionInteraction,
  ) => void;
  /** #3355 — host quality signal for one persisted Ari reply. */
  onFeedback?: (
    messageId: string,
    sentiment: "positive" | "negative",
    reasonCode?: AriFeedbackReason,
  ) => Promise<void>;
  surface?: "main" | "website";
  /**
   * #3355 P3 — the server's flow state for this chat. Only its current card
   * is interactive; `undefined` until the first resume answers.
   */
  flowState?: AriFlowState | null;
  /** #3355 P3 — a structured answer to the current flow card. */
  onFlowAnswer?: (answer: AriFlowAnswer, label: string) => void;
  /**
   * #2830 P4 — a flow card button that opens a Host page. It navigates and
   * posts nothing in the owner's name (the card stays current).
   */
  onFlowRoute?: (route: string) => void;
  /**
   * #3355 — the in-chat upload on a live logo / cover handoff (the Host's
   * own Brand details pickers). `onUploaded` answers the card's "check".
   */
  renderFlowUpload?: (args: {
    kind: AriFlowUploadKind;
    disabled: boolean;
    onUploaded: () => void;
    /** #3355 P7 — the event an event cover goes to. */
    subjectId?: string | null;
  }) => React.ReactNode;
  /**
   * #3355 P7 — the address picker on a live "Where is it?" event card.
   * `onPicked` sends the bound answer.
   */
  renderFlowPlace?: (args: {
    disabled: boolean;
    onPicked: (place: AriFlowPlaceValue) => void;
    /** #3355 P8 — "city" for a trip's departure / destination. */
    mode: AriFlowPlaceMode;
  }) => React.ReactNode;
  /** #3355 P3 — offline disables answers with a plain explanation. */
  online?: boolean;
  /**
   * #3355 — when the host switches conversations, pin/unseen state must reset
   * so a cached history thread does not inherit another chat's scroll mode.
   */
  conversationId?: string | null;
}

/**
 * #2649 — `gapAbove` is the gap that renders ABOVE this row, stamped during the
 * grouping pass. Why a stamped value rather than a flag: this list is
 * `inverted`, so the item FlatList hands the separator is the row rendered
 * BELOW the gap, and a flag whose meaning is relative to data order lands every
 * cluster gap one boundary off. #2649 F-8 measured that happening.
 *
 * It is declared (optional) on the non-bubble variants too, because the
 * separator reads `lead?.gapAbove` off the `ListItem` union and TypeScript will
 * not narrow a property that only one member carries. Nothing stamps it there:
 * `pending`, `thinking` and tool ribbons take the full turn gap via the
 * separator's `?? ariThread.gapTurn` fallback.
 */
type MessageRow = {
  kind: "message";
  message: AgentMessage;
  speaker: "user" | "ari";
  tail: boolean;
  gapAbove: number;
};

/**
 * #4599 — ONE Ari turn: every Ari-side row (streamed draft, committed answer,
 * cards, receipts) for one owner message, plus its live activity and its
 * pending proposal. Keyed by the client turn id so the header and its orb are
 * one mounted element from "Sending…" to the finished answer.
 */
type TurnItem = {
  kind: "turn";
  key: string;
  rows: MessageRow[];
  pending: PendingActionView | null;
  live: AriActiveTurn | null;
  gapAbove: number;
};

type ListItem = MessageRow | TurnItem;

/**
 * #4599 one card (C4) — a `proposal` rendition is drawn only while it is
 * still the open question: NO live confirm card (ToolProposalCard) is shown,
 * AND it is the last row of the conversation. Once a receipt, follow-up
 * text or any later message exists, the proposal is resolved and its
 * Confirm / Cancel buttons must not come back (seen live 12-13: after the
 * action resolved, the old proposal card reappeared with live buttons).
 * Every other rendition kind is never hidden by this rule.
 */
export function isHiddenBehindLiveProposal(
  rendition: { kind: string } | null | undefined,
  liveProposalShown: boolean,
  isLastRow: boolean,
): boolean {
  if (rendition?.kind !== "proposal") return false;
  return liveProposalShown || !isLastRow;
}

/**
 * #4599 — one turn per owner message. Consecutive user rows keep the tight
 * cluster gap and only the last keeps its tail; every Ari-side row joins the
 * turn of its client turn id (or, for history without ids, of the owner row it
 * follows). The pending proposal joins its proposal's turn and the live
 * activity joins its own turn (or opens one at the tail), so the header and
 * its orb are ONE element from "Sending…" to the answer.
 */
function buildAriTurnItems(
  raw: MessageRow[],
  messages: AgentMessage[],
  pendingAction: PendingActionView | null,
  activeTurn: AriActiveTurn | null,
): ListItem[] {
  const items: ListItem[] = [];
  let ownerKey: string | null = null;
  for (const row of raw) {
    if (row.speaker === "user") {
      const previous = items[items.length - 1];
      if (previous?.kind === "message" && previous.speaker === "user") {
        previous.tail = false;
        row.gapAbove = ariThread.gapGroup;
      }
      items.push(row);
      ownerKey = ariOwnerKeyOf(row.message);
      continue;
    }
    const key = ariTurnKeyOf(row.message, ownerKey);
    const previous = items[items.length - 1];
    if (previous?.kind === "turn" && previous.key === key) {
      previous.rows.push(row);
      continue;
    }
    items.push({
      kind: "turn",
      key,
      rows: [row],
      pending: null,
      live: null,
      gapAbove: ariThread.gapTurn,
    });
  }
  const tailTurn = (): TurnItem | null => {
    const last = items[items.length - 1];
    return last?.kind === "turn" ? last : null;
  };
  if (pendingAction) {
    const proposalTurnId =
      messages.find(
        (message) =>
          message.role === "assistant" &&
          (message.tool_calls as { pending_action_id?: unknown } | null)
            ?.pending_action_id === pendingAction.pending_action_id,
      )?.client_turn_id ?? null;
    const tail = tailTurn();
    if (tail && (proposalTurnId === null || tail.key === proposalTurnId)) {
      tail.pending = pendingAction;
    } else {
      items.push({
        kind: "turn",
        key: proposalTurnId ?? `pending:${pendingAction.pending_action_id}`,
        rows: [],
        pending: pendingAction,
        live: null,
        gapAbove: ariThread.gapTurn,
      });
    }
  }
  if (activeTurn) {
    const owner = items.find(
      (item): item is TurnItem =>
        item.kind === "turn" && item.key === activeTurn.clientTurnId,
    );
    if (owner) {
      owner.live = activeTurn;
    } else {
      items.push({
        kind: "turn",
        key: activeTurn.clientTurnId,
        rows: [],
        pending: null,
        live: activeTurn,
        gapAbove: ariThread.gapTurn,
      });
    }
  }
  return items;
}

export const MessageList: React.FC<MessageListProps> = ({
  messages,
  pendingAction,
  isExecuting,
  onConfirm,
  onCancel,
  brandNamesById = {},
  accountId = null,
  onSeedMessage,
  onOpenRoute,
  onSendChoice,
  onRetryTurn,
  onContinueTurn,
  choicesDisabled = false,
  onAttachDone,
  activeTurn = null,
  onStopTurn,
  onActivityPlaybackComplete,
  onCheckTurnAgain,
  onFocusComposer,
  onTryAgainAnswer,
  onSendPrompt,
  onActionError,
  attachedCovers = {},
  onEditTurn,
  onDiscardTurn,
  onRenditionAction,
  onFeedback,
  surface = "main",
  conversationId = null,
  flowState,
  onFlowAnswer,
  onFlowRoute,
  renderFlowUpload,
  renderFlowPlace,
  online = true,
}) => {
  const listRef = useRef<FlatList<ListItem>>(null);

  // ORCH-1103 REWORK 2 — the tapped chip, keyed by message id. Once tapped, the
  // row collapses to the selected pill (siblings unmount, per QuickReplyChips
  // CHOICE "submitted" state) and stays that way — the follow-up user turn has
  // been sent and re-asking with the same chip would be redundant.
  const [resolvedChoice, setResolvedChoice] = useState<{
    messageId: string;
    optionId: string;
  } | null>(null);
  const [clarifyDraft, setClarifyDraft] = useState<Record<string, string>>({});
  const [multiDraft, setMultiDraft] = useState<Record<string, string[]>>({});
  const [revealSkipSignal, setRevealSkipSignal] = useState(0);
  const [dismissedRenditionIds, setDismissedRenditionIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  // #4599 — the amber "Corrected" chip, its explainer and the iOS
  // announcement are retired: a replaced draft crossfades in place
  // (AriCorrectionCrossfade) and the done line counts what was fixed.
  const theme = useAriTheme();

  // #4599 — turns whose answer already has words (a stopped turn with text
  // keeps "Sent"; one stopped before any text says the message is still here).
  const answeredTurnIds = new Set<string>();
  for (const message of messages) {
    if (
      message.role === "assistant" &&
      message.client_turn_id &&
      String((message.content as { text?: unknown }).text ?? "").trim()
    ) {
      answeredTurnIds.add(message.client_turn_id);
    }
  }

  // A failed typed turn remains in the thread as a retryable optimistic row.
  // Re-open the choice when the message set changes so an error never strands
  // a locally-collapsed chip/card. Successful turns are superseded at the tail.
  useEffect(() => setResolvedChoice(null), [messages.length]);

  // #3355 P3 — flow cards: answered question ids and the fallback current card.
  const answeredFlowIds = answeredFlowQuestionIds(messages);
  const fallbackFlowArtefactId = newestOpenFlowArtefactId(messages);
  // #2830 P4 — older copies of a card Ari showed again at the bottom.
  const earlierFlowCopies = earlierFlowCopyIds(messages);

  // Compose the rendered list. Two classes of rows are skipped entirely so
  // they don't leave empty separators in the FlatList:
  //   1. Historical proposal messages — assistant rows whose only content
  //      is a tool_call. The tool_result row tells the story (success
  //      ribbon or Cancelled pill), so rendering "(proposal)" is redundant.
  //   2. Failed tool_result rows — the top toast surfaces the failure copy
  //      and Ari's natural follow-up reply explains the recovery; a red
  //      inline ribbon would be the third indicator for one event.
  //      We keep the row in the DB (Gemini reads it for next-turn context)
  //      but hide it from the visual thread.
  //
  // First pass builds the visible rows; a second pass annotates each bubble
  // with grouping flags (hideOrb / tail) by comparing it to its visible
  // bubble neighbours of the same speaker.
  const receiptPendingActionIds = new Set<string>();
  const renditionsByMessageId = new Map<
    string,
    ReturnType<typeof parseAriRendition>
  >();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const rendition = parseAriRendition(
      (message.content as { structured?: { rendition?: unknown } })?.structured
        ?.rendition,
    );
    if (!rendition) continue;
    renditionsByMessageId.set(message.id, rendition);
    if (
      rendition.schema_version === 2 &&
      rendition.kind === "receipt" &&
      rendition.rendition_id.startsWith("receipt:")
    ) {
      receiptPendingActionIds.add(
        rendition.rendition_id.slice("receipt:".length),
      );
    }
  }

  // #2830 P0 (D-4 interim) — one live answer card per thread. Older cards
  // that could still submit render as answered and ignore taps, so an old
  // question can never overwrite a newer answer.
  const liveRenditionMessageId = newestAnswerableRenditionKey(
    [...renditionsByMessageId].flatMap(([messageId, rendition]) =>
      rendition ? [[messageId, rendition] as const] : [],
    ),
  );

  // #4599 (I-ARI-ONE-CARD-FROM-ANSWERING-READ): a turn whose reply carries
  // the dedicated ticket-sales card (`read:get_event_order_reconciliation`
  // with the `event-sales` tiles) already shows its answering read, which is
  // the turn's LAST reconciliation read. Only that one legacy row is hidden;
  // earlier reads, older stored cards and every other tool keep their rows.
  // One pass, same rule: remember the card's turns and each turn's last
  // reconciliation read (kept compact: this module is in the boot chunk).
  const salesCardTurns = new Set<string>();
  const lastSalesRead = new Map<string, string>();
  for (const message of messages) {
    const turn = message.client_turn_id;
    if (!turn) continue;
    const rendition = renditionsByMessageId.get(message.id);
    const first =
      rendition?.schema_version === 2 ? rendition.blocks[0] : undefined;
    if (
      rendition?.rendition_id === "read:" + SALES_READ &&
      first?.type === "metrics" &&
      first.id === "event-sales"
    ) {
      salesCardTurns.add(turn);
    }
    if (
      message.role === "tool" &&
      (message.tool_results as { tool_name?: unknown } | null)?.tool_name ===
        SALES_READ
    ) {
      lastSalesRead.set(turn, message.id);
    }
  }

  const raw: MessageRow[] = [];
  for (const m of messages) {
    if (m.role === "assistant" && m.tool_calls && !(m.content as any)?.text) {
      const pendingId = (m.tool_calls as any).pending_action_id;
      if (pendingAction && pendingId === pendingAction.pending_action_id) {
        continue; // currently active — will render as live ToolProposalCard at tail
      }
      continue; // historical proposal — silent
    }
    if (
      m.role === "tool" &&
      (m.tool_results as any)?.outcome === "failed" &&
      confirmationFailureSentence(m.tool_results) === null
    ) {
      continue; // hidden — toast + Ari follow-up cover an in-turn tool failure
    }
    if (m.role === "tool" && !toolResultNeedsThreadRow(m.tool_results)) {
      continue; // the reply/rendition is the proof; no generic "Done" row
    }
    const turn = m.client_turn_id;
    if (turn && salesCardTurns.has(turn) && lastSalesRead.get(turn) === m.id) {
      continue; // #4599: the turn's ticket-sales card shows this read
    }
    // ORCH-1103 REWORK 3 — mutual-exclusion between the live proposal card and
    // the executed receipt. During the create-and-attach window the host KEEPS
    // the pending action live (keepPending) so the ToolProposalCard stays
    // mounted to host the cover picker. The executed tool_result for that SAME
    // pending action also lands in the thread — if we rendered it now the card
    // and its receipt would both show (double representation, ORCH-1103 REWORK 3
    // defect #2). The card OWNS the representation until onAttachDone clears the
    // pending action; only THEN does this receipt render (exactly once).
    if (
      m.role === "tool" &&
      pendingAction &&
      (m.tool_results as any)?.pending_action_id ===
        pendingAction.pending_action_id
    ) {
      continue; // suppressed while the live card owns this action
    }
    if (
      m.role === "tool" &&
      receiptPendingActionIds.has(
        String(
          (m.tool_results as { pending_action_id?: unknown } | null)
            ?.pending_action_id ?? "",
        ),
      )
    ) {
      continue; // negotiated premium receipt owns the completed representation
    }
    if (m.role === "tool") {
      // Tool-result ribbon — not a bubble, never grouped.
      raw.push({
        kind: "message",
        message: m,
        speaker: "ari",
        tail: true,
        gapAbove: ariThread.gapTurn,
      });
      continue;
    }
    const text = (m.content as any)?.text ?? "";
    const attachments =
      (m.content as { attachments?: unknown[] })?.attachments ?? [];
    const rendition =
      m.role === "assistant" && !dismissedRenditionIds.has(m.id)
        ? (renditionsByMessageId.get(m.id) ?? null)
        : null;
    if (
      rendition?.schema_version === 2 &&
      rendition.kind === "receipt" &&
      pendingAction?.pending_action_id ===
        rendition.rendition_id.slice("receipt:".length)
    ) {
      continue; // keep create/attach proposal exclusive until its lifecycle clears
    }
    if (!text && attachments.length === 0 && !rendition) continue;
    raw.push({
      kind: "message",
      message: m,
      speaker: m.role === "user" ? "user" : "ari",
      tail: true,
      gapAbove: ariThread.gapTurn,
    });
  }

  // #4599 — one turn per owner message. Consecutive user rows keep the tight
  // cluster gap and only the last keeps its tail; every Ari-side row joins the
  // turn of its client turn id (or, for history without ids, of the owner row
  // it follows).
  const items = buildAriTurnItems(raw, messages, pendingAction, activeTurn);

  // #4599 one card (C4): the conversation's last row. A `proposal` rendition
  // on any earlier row is resolved and never drawn again. It must also be the
  // last message overall: a later message that draws no row (an empty or
  // suppressed one) still means the conversation moved on.
  const lastRawMessageId = raw[raw.length - 1]?.message.id ?? null;
  const lastConversationRowId =
    lastRawMessageId !== null &&
    messages[messages.length - 1]?.id === lastRawMessageId
      ? lastRawMessageId
      : null;

  // #4599 §5.8 — the action row and next prompts belong to the latest
  // finished answer only.
  const lastItem = items[items.length - 1];
  const latestAnswerTurnKey =
    lastItem?.kind === "turn" &&
    !lastItem.live &&
    !lastItem.pending &&
    lastItem.rows.some(
      (row) =>
        row.message.role === "assistant" &&
        !isLocalAriMessage(row.message) &&
        typeof (row.message.content as { text?: unknown }).text === "string" &&
        (row.message.content as { text: string }).text.trim().length > 0,
    )
      ? lastItem.key
      : null;

  // #2649 — the thread is bottom-anchored by construction: an `inverted`
  // FlatList paints data[0] at the BOTTOM of the frame, so the newest message
  // rides up with the composer instead of being squeezed off the bottom when
  // the keyboard opens. `items` stays in visual order (oldest first) for the
  // grouping pass above; the list gets it newest-first.
  //
  // Not memoised on purpose: `raw`/`items` are rebuilt on every render (they
  // always were — `data={items}` was already a fresh array each time), so a
  // useMemo keyed on `items` would never hit. This allocates no more than the
  // code it replaces, and it is a named const rather than an inline
  // `[...items].reverse()` in the JSX so the identity is at least readable.
  const invertedItems: ListItem[] = [...items].reverse();

  // ORCH-1103 REWORK 2 — single-live-at-tail for choices: only the LATEST
  // assistant message carrying a choices payload renders interactive chips. Any
  // earlier disambiguation rows are stale (the user already answered or moved on)
  // and must not keep offering taps. A pending proposal also supersedes choices.
  let lastChoiceMessageId: string | null = null;
  if (!pendingAction) {
    // A choice is live only when its message is the actual visible tail. Merely
    // being the most recent choices-bearing message is not enough: a later user
    // turn, receipt, cancellation or answer has already superseded it.
    const tailRow = raw[raw.length - 1];
    lastChoiceMessageId =
      tailRow && choicesOf(tailRow.message) ? tailRow.message.id : null;
  }

  // #3355 settled thread — pin only while the host is at the newest row (or
  // just sent). Reading history must not be stolen by thinking / reveal / card
  // growth; one viewport-anchored "New reply ↓" scrolls once and restores pin.
  const pinnedRef = useRef(true);
  const [pinnedToNewest, setPinnedToNewest] = useState(true);
  const [hasUnseenTail, setHasUnseenTail] = useState(false);
  const scrollGenerationRef = useRef(0);
  const lastTailKeyRef = useRef<string | null>(null);
  const lastUserMessageIdRef = useRef<string | null>(null);

  const newestMessage =
    messages.length > 0 ? messages[messages.length - 1] : null;
  const newestId = newestMessage?.id ?? null;
  const newestRole = newestMessage?.role ?? null;
  const pendingId = pendingAction?.pending_action_id ?? null;

  const scrollToNewestOnce = useCallback((animated: boolean) => {
    // Coalesce: a single tail update must not enqueue a second animated scroll.
    scrollGenerationRef.current += 1;
    const generation = scrollGenerationRef.current;
    requestAnimationFrame(() => {
      if (generation !== scrollGenerationRef.current) return;
      // #2649 — newest row is offset 0 on an inverted list.
      listRef.current?.scrollToOffset({ offset: 0, animated });
    });
  }, []);

  const jumpToNewest = useCallback(() => {
    pinnedRef.current = true;
    setPinnedToNewest(true);
    setHasUnseenTail(false);
    scrollToNewestOnce(true);
  }, [scrollToNewestOnce]);

  // Conversation switch — open at newest; cancel any queued scroll from the
  // previous thread.
  useEffect(() => {
    pinnedRef.current = true;
    setPinnedToNewest(true);
    setHasUnseenTail(false);
    lastTailKeyRef.current = null;
    lastUserMessageIdRef.current = null;
    setDismissedRenditionIds(new Set());
    scrollGenerationRef.current += 1;
  }, [conversationId]);

  useEffect(() => {
    if (items.length === 0) return;
    // Logical tail: a pending proposal is one card. `useAgentChat` sets
    // pendingAction before the canonical tool-call row lands, so keying on
    // newestId+pendingId would fire two animated scrolls for one proposal.
    const tailKey =
      typeof pendingId === "string" && pendingId.length > 0
        ? `pending:${pendingId}`
        : `msg:${newestId ?? "none"}`;
    const userJustSent =
      newestRole === "user" &&
      typeof newestId === "string" &&
      newestId !== lastUserMessageIdRef.current;
    if (newestRole === "user" && typeof newestId === "string") {
      lastUserMessageIdRef.current = newestId;
    }
    const previousTail = lastTailKeyRef.current;
    const tailChanged = previousTail !== null && previousTail !== tailKey;
    lastTailKeyRef.current = tailKey;

    if (userJustSent) {
      pinnedRef.current = true;
      setPinnedToNewest(true);
      setHasUnseenTail(false);
      scrollToNewestOnce(true);
      return;
    }
    // First paint for this conversation (or first messages after reset).
    // #2649 — still offset 0 with animated:true; never scrollToEnd on an
    // inverted list (that would jump to the oldest row).
    if (previousTail === null) {
      if (pinnedRef.current) scrollToNewestOnce(true);
      return;
    }
    if (!tailChanged) return;
    if (pinnedRef.current) {
      setHasUnseenTail(false);
      scrollToNewestOnce(true);
      return;
    }
    setHasUnseenTail(true);
    // Intentionally omit the live turn: activity / reveal / card growth must
    // not animate to offset 0 while the host is reading history (#3355).
  }, [items.length, newestId, newestRole, pendingId, scrollToNewestOnce]);

  const renderTurn = (turn: TurnItem): React.ReactElement => {
    const assistantRows = turn.rows.filter(
      (row) => row.message.role === "assistant",
    );
    const showHeader =
      !!turn.live || assistantRows.length > 0 || !!turn.pending;
    const hasText =
      assistantRows.some((row) => {
        const content = row.message.content as {
          text?: unknown;
          structured?: { rendition?: unknown };
        };
        return (
          (typeof content.text === "string" &&
            content.text.trim().length > 0) ||
          renditionsByMessageId.get(row.message.id) != null
        );
      }) || !!turn.pending;
    const streaming = assistantRows.some(
      (row) =>
        (row.message.content as { local_streaming?: unknown })
          .local_streaming === true,
    );
    const answer = [...assistantRows]
      .reverse()
      .find((row) => !isLocalAriMessage(row.message));
    const persistedTrail = answer
      ? parseAriWorkTrail(
          (answer.message.content as { structured?: { work_trail?: unknown } })
            .structured?.work_trail,
        )
      : null;
    const owner = messages.find(
      (candidate) =>
        candidate.role === "user" && ariOwnerKeyOf(candidate) === turn.key,
    );
    const persistedElapsedMs = answer
      ? ariWorkTrailElapsedMs({
          ownerCreatedAt: owner?.created_at,
          assistantCreatedAt: answer.message.created_at,
          fallbackMs: persistedTrail?.elapsed_ms ?? Number.NaN,
        })
      : null;
    const isLatestAnswer = latestAnswerTurnKey === turn.key && !!answer;
    const answerText = answer
      ? String((answer.message.content as { text?: unknown }).text ?? "")
      : "";
    const prompts =
      isLatestAnswer && answer
        ? ariMessageSuggestedPrompts(answer.message)
        : [];
    const ownerText = owner
      ? String((owner.content as { text?: unknown }).text ?? "")
      : "";
    // #4599 — the scope line sits between the prose and the action row; the
    // "Check all N" button is offered on the latest answer only.
    const scope = answer ? ariMessageScope(answer.message) : null;
    const scopeRevealing =
      !!answer &&
      (answer.message.content as { local_reveal?: unknown }).local_reveal ===
        true;
    return (
      <View>
        {showHeader ? (
          <AriTurnHeader
            live={turn.live}
            hasText={hasText}
            streaming={streaming}
            persistedTrail={persistedTrail}
            persistedElapsedMs={
              persistedElapsedMs !== null && Number.isFinite(persistedElapsedMs)
                ? persistedElapsedMs
                : null
            }
            surface={surface}
            onStop={onStopTurn}
            onRetry={onRetryTurn}
            onCheckAgain={onCheckTurnAgain}
            onPlaybackComplete={onActivityPlaybackComplete}
            onAskSomethingElse={onFocusComposer}
          />
        ) : null}
        {turn.rows.map((row, index) => (
          <View
            key={row.message.id}
            style={
              index === 0
                ? showHeader
                  ? styles.turnBodyFirst
                  : undefined
                : styles.turnBodyNext
            }
          >
            {renderMessageRow(row, !!turn.pending)}
          </View>
        ))}
        {turn.pending ? (
          <View
            style={
              turn.rows.length > 0 ? styles.turnBodyNext : styles.turnBodyFirst
            }
          >
            <ToolProposalCard
              toolName={turn.pending.tool_name}
              args={turn.pending.tool_args}
              isExecuting={isExecuting}
              onConfirm={onConfirm}
              onCancel={onCancel}
              brandNamesById={brandNamesById}
              accountId={accountId}
              onAttachDone={onAttachDone}
              // #3040 B-C14 — the persisted proposal id keys Ari's ad video.
              proposalId={turn.pending.pending_action_id}
              batch={turn.pending.batch}
            />
          </View>
        ) : null}
        {scope ? (
          <AriScopeLine
            scope={scope}
            showButton={isLatestAnswer}
            disabled={choicesDisabled || !online}
            onSend={onSendPrompt}
            animate={scopeRevealing}
            enterDelayMs={
              scopeRevealing
                ? semanticRevealDuration(
                    splitSemanticChunks(answerText).length,
                  ) + durations.normal
                : 0
            }
          />
        ) : null}
        {isLatestAnswer && answer && answerText.trim() ? (
          <AriAnswerActions
            messageId={answer.message.id}
            text={answerText}
            canTryAgain={
              !!ownerText.trim() &&
              !turn.rows.some((row) => row.message.role === "tool")
            }
            onTryAgain={
              onTryAgainAnswer ? () => onTryAgainAnswer(ownerText) : undefined
            }
            onFeedback={onFeedback}
            onError={onActionError}
          />
        ) : null}
        {prompts.length > 0 ? (
          <AriNextPrompts
            prompts={prompts}
            disabled={choicesDisabled || !online}
            onSend={onSendPrompt}
            onFill={onSeedMessage}
          />
        ) : null}
      </View>
    );
  };

  const renderMessageRow = (
    item: MessageRow,
    /** #4599 one card (C4): the live confirm card is shown for this turn. */
    liveProposalShown = false,
  ): React.ReactElement | null => {
    const m = item.message;
    if (m.role === "tool") {
      return renderToolResult(m, onSeedMessage, attachedCovers, onOpenRoute);
    }
    const text = (m.content as any)?.text ?? "";
    const attachments = ((m.content as { attachments?: unknown }).attachments ??
      []) as import("../../services/ariAttachmentService").AriSentAttachment[];
    const storedRendition =
      m.role === "assistant" &&
      !dismissedRenditionIds.has(m.id) &&
      !earlierFlowCopies.has(m.id)
        ? (renditionsByMessageId.get(m.id) ?? null)
        : null;
    // #4599 one card (C4): one proposal on screen — while the live confirm
    // card (ToolProposalCard) shows for this turn, the same turn's
    // `proposal` rendition is not drawn as well; and once anything follows
    // it, it is resolved and not drawn at all (no stale Confirm buttons).
    const rendition = isHiddenBehindLiveProposal(
      storedRendition,
      liveProposalShown,
      m.id === lastConversationRowId,
    )
      ? null
      : storedRendition;
    const localDelivery = (m.content as { local_delivery?: string })
      .local_delivery;
    const localStreamHold =
      (m.content as { local_stream_hold?: boolean }).local_stream_hold === true;
    const localStreamInterrupted =
      (m.content as { local_stream_interrupted?: boolean })
        .local_stream_interrupted === true;
    const localStreaming =
      (m.content as { local_streaming?: boolean }).local_streaming === true;
    const persistedStream = (
      m.content as {
        structured?: {
          stream?: { state?: unknown; corrected?: unknown };
        };
      }
    ).structured?.stream;
    const localStreamStopped =
      (m.content as { local_stream_stopped?: boolean }).local_stream_stopped ===
        true || persistedStream?.state === "stopped";
    // #4599: a replaced draft crossfades to the checked answer; no chip.
    const localStreamCorrected =
      (m.content as { local_stream_corrected?: boolean })
        .local_stream_corrected === true;
    const localStreamFailure = (m.content as { local_stream_failure?: unknown })
      .local_stream_failure;
    if (
      !text &&
      attachments.length === 0 &&
      !rendition &&
      !localStreamHold &&
      !localStreamInterrupted &&
      !localStreamStopped &&
      typeof localStreamFailure !== "string"
    ) {
      return null;
    }

    // ORCH-1103 REWORK 2 — render disambiguation / no-brand-handoff chips
    // beneath an Ari bubble that carries a choices payload (SPEC §6.ii/§6.v,
    // DESIGN §5/§7). Only the latest such row is interactive; tapping a chip
    // sends its label as a normal user turn (Q2 conversational feedback).
    const choices = choicesOf(m);
    const AriRenditionCard = rendition ? getAriRenditionCard() : null;
    // #2830 P4 — a form-shaped flow card: its rendition IS the answer
    // control, so the server's current card (not the newest rendition)
    // decides whether it can still be answered.
    const earlyFlow = flowArtefactOf(m);
    const formFlow = earlyFlow?.answer_mode === "form" ? earlyFlow : null;
    const formFlowStatus = formFlow
      ? flowCardStatus({
          artefact: formFlow,
          flowState,
          answered: answeredFlowIds,
          fallbackCurrentId: fallbackFlowArtefactId,
        })
      : null;
    // #4599 §1.4 — an answer is never a bare card: when the server sends a
    // card with no prose, the card's own sentence is the prose above it.
    const proseText: string =
      text ||
      (m.role === "assistant" && rendition
        ? rendition.body.trim() || rendition.title.trim()
        : "");
    const renditionSuperseded = rendition
      ? formFlow
        ? formFlowStatus !== "live" || !online
        : isAnswerableAriRendition(rendition) && m.id !== liveRenditionMessageId
      : false;
    const renderBubble = (shownText: string): React.ReactElement => (
      <ChatBubble
        role={m.role === "user" ? "user" : "assistant"}
        text={
          m.role === "user" ? friendlyWebsiteSetupAnswer(shownText) : shownText
        }
        tail={item.tail}
        reveal={
          m.role === "assistant" &&
          (m.content as { local_reveal?: boolean }).local_reveal === true
        }
        revealSkipSignal={revealSkipSignal}
        streaming={localStreaming}
        surface={surface}
        links={
          m.role === "assistant"
            ? parseAriTextLinks(
                (m.content as { structured?: { links?: unknown } }).structured
                  ?.links,
              )
            : undefined
        }
      />
    );
    const bubble = (
      <View>
        {m.role === "user" && attachments.length ? (
          <AriSentAttachments attachments={attachments} surface={surface} />
        ) : null}
        {proseText ? (
          m.role === "assistant" && isLocalAriMessage(m) ? (
            // #4599 — only the local streamed draft can be replaced by the
            // checked answer; it crossfades in place (no chip).
            <AriCorrectionCrossfade
              text={proseText}
              replaced={localStreamCorrected}
              render={renderBubble}
            />
          ) : (
            renderBubble(proseText)
          )
        ) : null}
        {localStreamHold || localStreamInterrupted ? (
          <Text
            style={[styles.streamState, { color: theme.text3 }]}
            accessibilityLiveRegion="polite"
          >
            {localStreamInterrupted
              ? "Reconnecting to Ari…"
              : "Checking the facts…"}
          </Text>
        ) : null}
        {localStreamStopped ? (
          <View style={styles.streamActionRow}>
            <Text style={[styles.streamActionLabel, { color: theme.text3 }]}>
              You stopped this answer
            </Text>
            <Text style={[styles.streamActionLabel, { color: theme.text3 }]}>
              {" · "}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Continue Ari's answer"
              hitSlop={STREAM_CONTINUE_HIT_SLOP}
              onPress={onContinueTurn}
            >
              <Text style={[styles.streamAction, { color: theme.text1 }]}>
                Continue
              </Text>
            </Pressable>
          </View>
        ) : null}
        {typeof localStreamFailure === "string" ? (
          <Text style={styles.streamFailure} accessibilityLiveRegion="polite">
            {localStreamFailure}
          </Text>
        ) : null}
        {rendition && AriRenditionCard ? (
          <View style={proseText ? styles.renditionAfterText : undefined}>
            <AriRenditionCard
              rendition={rendition}
              showOrb={false}
              superseded={renditionSuperseded}
              onAction={(interaction) => {
                if (
                  renditionSuperseded &&
                  !isSupersededRenditionTapAllowed(interaction.action)
                ) {
                  return; // answered/replaced card — never submits
                }
                if (formFlow && interaction.action.behavior.type === "submit") {
                  // #2830 P4 — a bound answer with the control's values,
                  // never a scripted message in the owner's name.
                  const built = buildFlowFormAnswer({
                    artefact: formFlow,
                    choiceLabels: ariRenditionSelectedLabels(
                      interaction.rendition,
                      interaction.selectedOptionIds,
                    ),
                    fieldValue: interaction.fieldValue,
                    fieldCountryIso: interaction.fieldCountryIso,
                  });
                  if (built) onFlowAnswer?.(built.answer, built.label);
                  return;
                }
                if (
                  interaction.action.behavior.type === "local" &&
                  interaction.action.behavior.command === "dismiss"
                ) {
                  setDismissedRenditionIds(
                    (current) => new Set([...current, m.id]),
                  );
                }
                onRenditionAction?.(m, interaction);
              }}
            />
          </View>
        ) : null}
        {m.role === "user"
          ? (() => {
              const meta = ariUserRowMeta(
                localDelivery,
                !!m.client_turn_id && answeredTurnIds.has(m.client_turn_id),
              );
              if (meta === "sending") {
                return (
                  <Text style={[styles.deliveryMeta, { color: theme.text3 }]}>
                    Sending…
                  </Text>
                );
              }
              if (meta === "stopped" && m.client_turn_id) {
                // #4599 — stopped before any answer: the message is kept and
                // can be sent again (the same retry path as Ask again).
                const clientTurnId = m.client_turn_id;
                return (
                  <View style={styles.deliveryStopped}>
                    <Text
                      style={[styles.deliverySentText, { color: theme.text2 }]}
                    >
                      {ARI_TURN_COPY.stillHere}
                    </Text>
                    <Pressable
                      onPress={() => onRetryTurn?.(clientTurnId)}
                      hitSlop={SEND_AGAIN_HIT_SLOP}
                      style={({ pressed }) => [
                        styles.sendAgain,
                        { borderColor: theme.lineStrong },
                        pressed && styles.sendAgainPressed,
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel={`${ARI_TURN_COPY.sendAgain}: ${text}`}
                      testID="ari-send-again"
                    >
                      <Text
                        style={[styles.sendAgainText, { color: theme.text1 }]}
                        numberOfLines={1}
                      >
                        {ARI_TURN_COPY.sendAgain}
                      </Text>
                    </Pressable>
                  </View>
                );
              }
              if (meta === "sent") {
                // P2-1: Sent (with its check) as soon as the turn is accepted.
                return (
                  <View
                    style={styles.deliverySent}
                    accessible
                    accessibilityRole="text"
                    accessibilityLabel="Sent"
                  >
                    <Check size={12} color={theme.text3} strokeWidth={2.25} />
                    <Text
                      style={[styles.deliverySentText, { color: theme.text3 }]}
                    >
                      Sent
                    </Text>
                  </View>
                );
              }
              return null;
            })()
          : null}
        {m.role === "user" && localDelivery === "failed" && m.client_turn_id ? (
          <View style={styles.deliveryFailure} accessibilityRole="alert">
            <Text style={styles.deliveryFailureCopy}>
              {(m.content as { local_error?: string }).local_error ??
                ARI_CHAT_CONNECTION_COPY}
            </Text>
            <View style={styles.deliveryActions}>
              {/* #3355 P1 (D-1): a deterministic refusal (cap before its
                        reset, stale choice, typed refusal) never offers a
                        Retry that would replay the same refusal. */}
              {(m.content as { local_retryable?: boolean }).local_retryable ===
              false ? null : (
                <Pressable
                  onPress={() => onRetryTurn?.(m.client_turn_id as string)}
                  style={styles.retryTurn}
                  accessibilityRole="button"
                  accessibilityLabel={`Retry sending ${text}`}
                >
                  <Text style={styles.retryTurnText}>Retry</Text>
                </Pressable>
              )}
              <Pressable
                onPress={() => onEditTurn?.(m.client_turn_id as string)}
                style={styles.retryTurn}
                accessibilityRole="button"
                accessibilityLabel={`Edit ${text}`}
              >
                <Text style={styles.retryTurnText}>Edit</Text>
              </Pressable>
              <Pressable
                onPress={() => onDiscardTurn?.(m.client_turn_id as string)}
                style={styles.retryTurn}
                accessibilityRole="button"
                accessibilityLabel={`Discard ${text}`}
              >
                <Text style={styles.retryTurnText}>Discard</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </View>
    );
    const flow = flowArtefactOf(m);
    if (flow) {
      const status = flowCardStatus({
        artefact: flow,
        flowState,
        answered: answeredFlowIds,
        fallbackCurrentId: fallbackFlowArtefactId,
      });
      if (status === "info") return bubble;
      if (earlierFlowCopies.has(m.id)) {
        // Shown again below: this copy is words only.
        return (
          <View>
            {bubble}
            <Text
              style={styles.flowLockedLabel}
              accessibilityRole="text"
              accessibilityState={{ disabled: true }}
              accessibilityLabel={`${flow.title}. ${ARI_FLOW_CONTINUED_COPY}.`}
            >
              {ARI_FLOW_CONTINUED_COPY}
            </Text>
          </View>
        );
      }
      if (status === "answered" || status === "replaced") {
        const label = ARI_FLOW_LOCKED_COPY[status];
        return (
          <View>
            {bubble}
            <Text
              style={styles.flowLockedLabel}
              accessibilityRole="text"
              accessibilityState={{ disabled: true }}
              accessibilityLabel={`${flow.title}. ${label}.`}
            >
              {label}
            </Text>
          </View>
        );
      }
      if (status === "view_only") {
        return (
          <View>
            {bubble}
            <Text
              style={styles.flowLockedLabel}
              accessibilityState={{ disabled: true }}
            >
              {flowViewOnlyCopy(flowState)}
            </Text>
          </View>
        );
      }
      const isResolvedFlow = resolvedChoice?.messageId === m.id;
      // #3355 P7 — "Where is it?" is answered with the address search.
      if (isFlowPlaceCard(flow) && renderFlowPlace) {
        return (
          <View>
            {bubble}
            {isResolvedFlow
              ? null
              : renderFlowPlace({
                  mode: flowPlaceMode(flow) ?? "venue",
                  disabled: choicesDisabled || !online,
                  onPicked: (place) => {
                    const bound = buildFlowPlaceAnswer(flow, place);
                    if (!bound) return;
                    setResolvedChoice({
                      messageId: m.id,
                      optionId: "answer",
                    });
                    onFlowAnswer?.(bound.answer, bound.label);
                  },
                })}
            {!online ? (
              <Text
                style={styles.flowLockedLabel}
                accessibilityLiveRegion="polite"
              >
                {ARI_FLOW_OFFLINE_COPY}
              </Text>
            ) : null}
          </View>
        );
      }
      if (flow.options.length === 0) return bubble;
      // #3355 — a logo / cover handoff takes the upload in the chat;
      // the card's own buttons ("Open Brand details", check) stay.
      const uploadKind = flowUploadKind(flow);
      const upload =
        uploadKind && renderFlowUpload && !isResolvedFlow
          ? renderFlowUpload({
              kind: uploadKind,
              subjectId: flow.subject_id ?? null,
              disabled: choicesDisabled || !online,
              onUploaded: () => {
                const bound = flowUploadAnswer(flow, uploadKind);
                if (!bound) return;
                setResolvedChoice({ messageId: m.id, optionId: "check" });
                onFlowAnswer?.(bound.answer, bound.label);
              },
            })
          : null;
      return (
        <View>
          {bubble}
          {upload}
          <View style={styles.choicesRow}>
            <QuickReplyChips
              options={flow.options.map((option) => ({
                id: option.id,
                label: option.label,
              }))}
              selectedId={isResolvedFlow ? resolvedChoice?.optionId : undefined}
              state={isResolvedFlow ? "submitted" : "default"}
              disabled={choicesDisabled || !online}
              onSelectId={(optionId) => {
                const option = flow.options.find(
                  (candidate) => candidate.id === optionId,
                );
                if (!option || !flow.question_id) return;
                // #2830 P4 — a route button opens the page; it is not
                // an answer and never posts an owner message.
                if (option.route && onFlowRoute) {
                  onFlowRoute(option.route);
                  return;
                }
                setResolvedChoice({ messageId: m.id, optionId });
                onFlowAnswer?.(
                  {
                    run_id: flow.run_id,
                    step_key: flow.step_key,
                    question_id: flow.question_id,
                    choice_id: option.id,
                    display_text: option.label,
                  },
                  option.label,
                );
              }}
            />
            {!online ? (
              <Text
                style={styles.flowLockedLabel}
                accessibilityLiveRegion="polite"
              >
                {ARI_FLOW_OFFLINE_COPY}
              </Text>
            ) : null}
          </View>
        </View>
      );
    }
    if (!choices) return bubble;

    const isResolved = resolvedChoice?.messageId === m.id;
    const isLatest = lastChoiceMessageId === m.id;
    // Stale rows (superseded by a newer turn / pending proposal) collapse to
    // nothing extra — just the bubble — so they can't be tapped again.
    if (!isLatest && !isResolved) return bubble;
    if (choices.kind === "clarifying" && choices.options.length === 0) {
      const typed = clarifyDraft[m.id] ?? "";
      const clarifyState = isResolved
        ? "submitted"
        : choicesDisabled
          ? "disabled"
          : typed.trim().length > 0
            ? "typed"
            : "default";
      return (
        <View>
          {bubble}
          <View style={styles.choicesRow}>
            <ClarifyingCard
              question={choices.prompt}
              value={typed}
              state={clarifyState}
              onChange={(next) =>
                setClarifyDraft((prev) => ({ ...prev, [m.id]: next }))
              }
              onSubmit={() => {
                const label = typed.trim();
                if (!label) return;
                const submission = buildChoiceSubmission(choices, [], label);
                if (!submission) return;
                setResolvedChoice({ messageId: m.id, optionId: "typed" });
                onSendChoice?.(submission, label);
              }}
            />
          </View>
        </View>
      );
    }
    if (choices.kind === "multi_select") {
      const selectedIds = multiDraft[m.id] ?? [];
      return (
        <View>
          {bubble}
          <View style={styles.choicesRow}>
            <MultiSelectPrompt
              title={choices.prompt}
              options={choices.options}
              selectedIds={selectedIds}
              state={isResolved ? "submitted" : "default"}
              disabled={choicesDisabled}
              onToggle={(id) => {
                setMultiDraft((prev) => {
                  const cur = prev[m.id] ?? [];
                  const next = cur.includes(id)
                    ? cur.filter((x) => x !== id)
                    : [...cur, id];
                  return { ...prev, [m.id]: next };
                });
              }}
              onConfirm={() => {
                const ids = multiDraft[m.id] ?? [];
                const submission = buildChoiceSubmission(choices, ids);
                if (!submission) return;
                const label = choiceLabel(choices, ids);
                setResolvedChoice({
                  messageId: m.id,
                  optionId: ids.join(","),
                });
                onSendChoice?.(submission, label);
              }}
            />
          </View>
        </View>
      );
    }
    return (
      <View>
        {bubble}
        <View style={styles.choicesRow}>
          <QuickReplyChips
            options={choices.options}
            selectedId={isResolved ? resolvedChoice?.optionId : undefined}
            state={isResolved ? "submitted" : "default"}
            disabled={choicesDisabled}
            onSelectId={(optionId) => {
              const submission = buildChoiceSubmission(choices, [optionId]);
              if (!submission) return;
              const label = choiceLabel(choices, [optionId]);
              setResolvedChoice({ messageId: m.id, optionId });
              onSendChoice?.(submission, label);
            }}
          />
        </View>
      </View>
    );
  };

  // #1841 — residual in-row edit field tracked by #1873.
  return (
    // orch-strict-grep-allow orch-0892 — no keyboard-aware virtualised container exists: chat thread must stay FlatList; composer keyboard lives in AriChatScreen.
    <View style={styles.listShell}>
      <FlatList
        ref={listRef}
        // #2649 — bottom-anchored by construction. `inverted` paints data[0] at
        // the frame's bottom edge, which is the edge the composer is attached to,
        // so the thread rides up with the keyboard instead of being clipped by
        // the viewport shrinking underneath a frozen scroll offset. No keyboard
        // height, no listener and no scroll call is involved in holding it there.
        inverted
        data={invertedItems}
        keyExtractor={(item) =>
          item.kind === "message" ? `m-${item.message.id}` : `turn-${item.key}`
        }
        contentContainerStyle={styles.content}
        ItemSeparatorComponent={({ leadingItem }) => {
          // FlatList supplies only leadingItem — the item BEFORE this separator in
          // DATA order (the SectionList-only trailingItem prop is never read here,
          // and reading it crashed the thread on send in ORCH-1101).
          //
          // #2649 — the list is inverted, so data order runs newest-first and the
          // leading item is the row rendered BELOW this gap. The quantity we want
          // is therefore that row's own `gapAbove`, stamped during the grouping
          // pass. The predicate this replaced derived the gap from a
          // neighbour-relative flag, which under inversion put every 4pt cluster
          // gap one boundary off (measured, #2649 F-8).
          const lead = leadingItem as ListItem | undefined;
          return (
            <View style={{ height: lead?.gapAbove ?? ariThread.gapTurn }} />
          );
        }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        onScrollBeginDrag={() => setRevealSkipSignal((value) => value + 1)}
        scrollEventThrottle={16}
        onScroll={(event) => {
          // Inverted list: offset 0 is the newest row (visual bottom).
          const offset = event.nativeEvent.contentOffset.y;
          const atNewest = offset <= NEWEST_PIN_TOLERANCE_PX;
          if (atNewest !== pinnedRef.current) {
            pinnedRef.current = atNewest;
            setPinnedToNewest(atNewest);
          }
          if (atNewest) setHasUnseenTail(false);
        }}
        renderItem={({ item }) =>
          item.kind === "turn" ? renderTurn(item) : renderMessageRow(item)
        }
      />
      {hasUnseenTail && !pinnedToNewest ? (
        <View style={styles.newReplyOverlay} pointerEvents="box-none">
          <Pressable
            onPress={jumpToNewest}
            accessibilityRole="button"
            accessibilityLabel="New reply"
            hitSlop={8}
            style={styles.newReplyButton}
          >
            <Text style={styles.newReplyLabel}>New reply ↓</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
};

/**
 * #3614 — what a confirmation that did NOT happen leaves behind.
 *
 * A failed tool result stays hidden when it came from Ari's own turn: the model
 * writes a follow-up reply that explains it, so an inline ribbon would be a
 * third, redundant indicator.
 *
 * A CONFIRMATION has no such follow-up. agent-confirm-action writes an
 * assistant message only on the EXECUTED path, so a refused confirm left the
 * proposal card vanishing (its terminal tool row resolves the pending action)
 * and nothing said — the entire visible outcome was a toast that dismisses
 * itself in twelve seconds. On 2026-09-28 an operator confirmed a Website draft
 * edit, the server refused it 403, and the thread kept no trace at all: the
 * report was "no write, no error, no toast; the card simply disappeared."
 *
 * A confirmation must either apply or fail loudly, so the one row that proves
 * it failed is rendered. `pending_action_id` is the discriminator: only
 * agent-confirm-action's terminalization writes it onto a tool result, and an
 * in-turn failure from agent-chat never carries one.
 *
 * The stored reason is `CODE: sentence`. Only the sentence is shown, and only
 * when the reason really has that shape — anything else gets fixed copy, so no
 * internal code, database text or raw throw message can reach the thread.
 */
export function confirmationFailureSentence(
  toolResults: unknown,
): string | null {
  const tr = toolResults as
    | { outcome?: unknown; pending_action_id?: unknown; reason?: unknown }
    | null
    | undefined;
  if (tr?.outcome !== "failed" || typeof tr?.pending_action_id !== "string") {
    return null;
  }
  const reason = typeof tr.reason === "string" ? tr.reason.trim() : "";
  const detail = /^[A-Z][A-Z0-9_]*:\s+(\S.*)$/.exec(reason)?.[1]?.trim();
  return detail && detail.length <= 200
    ? `That didn't go through. ${detail}`
    : "That didn't go through, so nothing changed. Ask Ari to try it again.";
}

const THREAD_RECEIPT_TOOLS = new Set([
  "create_event",
  "update_event",
  "delete_brand",
  "propose_site_content_update",
  "propose_site_settings_update",
  "attach_approved_site_media",
  "create_site_preview",
  "publish_site",
  "rollback_site",
]);

/** #4389 A4 — the handoff card for a setup or door tool result, or null. */
export function ariHandoffCard(
  toolName: unknown,
  result: unknown,
): { title: string; body: string; cta: string; route: string | null } | null {
  const r = (result ?? {}) as {
    route?: unknown;
    ready?: unknown;
    requires_owner?: unknown;
    missing?: unknown;
  };
  const route =
    typeof r.route === "string" && r.route.startsWith("/") ? r.route : null;
  const C = ARI_SETUP_COPY.a4;
  if (toolName === "start_payments_onboarding") {
    if (r.requires_owner === true)
      return { title: C.secureTitle, body: C.owner, cta: C.open, route: null };
    const missing = Array.isArray(r.missing) ? r.missing : [];
    if (missing[0] === "money.market")
      return {
        title: C.countryTitle,
        body: C.countryBody,
        cta: C.countryCta,
        route,
      };
    if (missing.includes("money.terms_member"))
      return { title: C.termsTitle, body: C.termsBody, cta: C.termsCta, route };
    return { title: C.secureTitle, body: C.secureBody, cta: C.open, route };
  }
  if (toolName === "start_door_sale" && route !== null) {
    return { title: C.doorTitle, body: C.doorBody, cta: C.doorCta, route };
  }
  return null;
}

/** Generic successful reads stay in history for Ari, but not as visual rows. */
export function toolResultNeedsThreadRow(toolResults: unknown): boolean {
  const tr = toolResults as any;
  const outcome = tr?.outcome ?? "executed";
  if (outcome === "failed") return confirmationFailureSentence(tr) !== null;
  if (outcome === "cancelled") return true;
  if (ariHandoffCard(tr?.tool_name, tr?.result) !== null) return true;
  if (ariBatchReceiptCard(tr) !== null) return true;
  if (
    (tr?.tool_name === "create_brand" || tr?.tool_name === "update_brand") &&
    tr?.result?.brand?.name
  )
    return true;
  if (
    typeof tr?.tool_name === "string" &&
    buildAnalyticsCardForTool(tr.tool_name, tr?.result)
  )
    return true;
  return THREAD_RECEIPT_TOOLS.has(String(tr?.tool_name ?? ""));
}

function renderToolResult(
  m: AgentMessage,
  onSeedMessage?: (text: string) => void,
  attachedCovers: Record<
    string,
    { url: string | null; type: string | null }
  > = {},
  onOpenRoute?: (route: string) => void,
): React.ReactElement | null {
  const tr = m.tool_results as any;
  const outcome = tr?.outcome ?? "executed";

  // An IN-TURN tool failure is surfaced via the top toast AND Ari's natural
  // follow-up reply that explains the recovery. The inline red ribbon was a
  // third, redundant indicator that leaked raw error codes into the chat
  // thread. Keep the tool_result row in the DB (Gemini reads it on the next
  // turn for context) but don't render it in the UI.
  //
  // A refused CONFIRMATION is the exception — see
  // `confirmationFailureSentence`. It has no follow-up to lean on.
  if (outcome === "failed") {
    const sentence = confirmationFailureSentence(tr);
    if (sentence === null) return null;
    return (
      <View style={styles.failedRibbon} accessibilityRole="alert">
        <Text style={styles.failedText}>{sentence}</Text>
      </View>
    );
  }

  if (outcome === "cancelled") {
    return (
      <View style={styles.cancelledRibbon}>
        <Text style={styles.cancelledText}>Cancelled</Text>
      </View>
    );
  }

  // executed
  const r = tr?.result;

  const batchReceipt = ariBatchReceiptCard(tr);
  if (batchReceipt) {
    return (
      <ResponseCard
        eyebrow="BATCH RESULT"
        title={batchReceipt.title}
        rows={batchReceipt.rows}
        state="default"
      />
    );
  }

  // #4389 A4 — payments and door sale handoffs: a card that opens the screen.
  // Bank and ID details are never taken in chat.
  const handoff = ariHandoffCard(tr?.tool_name, r);
  if (handoff !== null) {
    return (
      <ResponseCard
        eyebrow={handoff.title}
        title={handoff.body}
        rows={[]}
        actions={
          handoff.route !== null && onOpenRoute !== undefined
            ? [{ id: "open", label: handoff.cta, primary: true }]
            : undefined
        }
        state="default"
        onAction={() => {
          if (handoff.route !== null) onOpenRoute?.(handoff.route);
        }}
      />
    );
  }

  // ORCH-1103 — brand create/update render a ResponseCard receipt (real cover
  // thumbnail + rows + next-action) INSTEAD of the thin ribbon. Other tools
  // keep the ribbon.
  if (
    (tr?.tool_name === "create_brand" || tr?.tool_name === "update_brand") &&
    r?.brand?.name
  ) {
    const created = tr.tool_name === "create_brand";
    const rawBrand = r.brand as {
      name: string;
      slug?: string;
      default_currency?: string | null;
      cover_media_url?: string | null;
      cover_media_type?: string | null;
    };
    // ORCH-1103 REWORK 3 — the executed create_brand row was written BEFORE the
    // create-and-attach cover landed, so its cover is null. Overlay the cover the
    // user actually attached (keyed by this row's pending_action_id) so the
    // receipt shows the real cover thumbnail / video badge (defect #3). The
    // tool_result value wins when present (UPDATE path or future-deployed edge
    // fn that echoes the cover); the override is the fallback for create-attach.
    // We merge onto the brand object so the downstream cover logic stays a single
    // read of brand.cover_media_url / brand.cover_media_type.
    const attached = tr?.pending_action_id
      ? attachedCovers[tr.pending_action_id as string]
      : undefined;
    const brand = {
      ...rawBrand,
      cover_media_url: rawBrand.cover_media_url ?? attached?.url ?? null,
      cover_media_type: rawBrand.cover_media_type ?? attached?.type ?? null,
    };
    const rows: { label: string; value: string }[] = [];
    if (brand.default_currency)
      rows.push({ label: "Currency", value: brand.default_currency });
    if (brand.slug) rows.push({ label: "Slug", value: brand.slug });
    const coverType =
      brand.cover_media_type === "video"
        ? "Video"
        : brand.cover_media_type === "gif"
          ? "GIF"
          : brand.cover_media_type === "image"
            ? "Image"
            : null;
    if (coverType) rows.push({ label: "Cover", value: coverType });

    // Anti-slop: REAL cover URI only; video → no thumbnail (no still frame).
    const thumbnail =
      brand.cover_media_url && brand.cover_media_type !== "video"
        ? brand.cover_media_url
        : undefined;

    const actionLabel = created ? "Add your first event?" : "Edit";
    return (
      <ResponseCard
        title={`${created ? "Created" : "Updated"} ${brand.name}`}
        rows={rows}
        thumbnail={thumbnail}
        actions={[{ id: created ? "add_event" : "edit", label: actionLabel }]}
        state="default"
        onAction={() => {
          // Seeds a composer message only — NEVER auto-creates an event
          // (non-goal chaining respected).
          if (created) {
            onSeedMessage?.(`Create an event for ${brand.name}`);
          } else {
            onSeedMessage?.(`Edit ${brand.name}`);
          }
        }}
      />
    );
  }

  // #1984 — analytics reads render as ResponseCard metric rows (not a thin ribbon).
  if (typeof tr?.tool_name === "string") {
    const analyticsCard = buildAnalyticsCardForTool(tr.tool_name, r);
    if (analyticsCard) {
      return (
        <ResponseCard
          eyebrow={analyticsCard.eyebrow}
          title={analyticsCard.title}
          rows={analyticsCard.rows}
          actions={
            analyticsCard.seedAction
              ? [
                  {
                    id: analyticsCard.seedAction.id,
                    label: analyticsCard.seedAction.label,
                  },
                ]
              : undefined
          }
          state={analyticsCard.state}
          onAction={() => {
            if (analyticsCard.seedAction) {
              onSeedMessage?.(analyticsCard.seedAction.message);
            }
          }}
        />
      );
    }
  }

  // executed — derive a short label (ribbon for non-brand tools)
  let label: string | null = null;
  if (tr?.tool_name === "create_event" && r?.event?.title) {
    label = `Created "${r.event.title}"`;
  } else if (tr?.tool_name === "update_event") {
    label = "Updated event";
  } else if (tr?.tool_name === "delete_brand") {
    label = "Deleted brand";
  } else if (
    tr?.tool_name === "propose_site_content_update" ||
    tr?.tool_name === "propose_site_settings_update" ||
    tr?.tool_name === "attach_approved_site_media"
  ) {
    label = "Website draft updated — not published";
  } else if (tr?.tool_name === "create_site_preview") {
    label = "Private Website preview ready";
  } else if (tr?.tool_name === "publish_site") {
    label = "Website publication operation started";
  } else if (tr?.tool_name === "rollback_site") {
    label = "Earlier Website version is publishing as a new version";
  }
  if (!label) return null;
  return (
    <View
      style={styles.successRibbon}
      accessibilityRole="text"
      accessibilityLabel={label}
    >
      <Check size={13} color={color.success} strokeWidth={2.5} />
      <Text style={styles.successText}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  listShell: {
    flex: 1,
    position: "relative",
  },
  // Viewport-anchored (not ListHeader) so history reading still sees it (#3355).
  newReplyOverlay: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: space[2],
    alignItems: "center",
    zIndex: 2,
  },
  newReplyButton: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderRadius: radius.full,
    backgroundColor: NEW_REPLY_FILL,
    alignItems: "center",
    justifyContent: "center",
  },
  newReplyLabel: {
    fontSize: 14,
    lineHeight: 18,
    color: NEW_REPLY_ON_FILL,
    fontWeight: "600",
  },
  content: {
    paddingHorizontal: space[4],
    // ORCH-1101: tighter top; bottom keeps scroll clearance above the composer.
    //
    // #2649 — THESE VALUES ARE PRE-TRANSFORM AND ARE DELIBERATELY SWAPPED. The
    // list is `inverted`, so the content container is flipped: paddingTop here
    // renders at the visual BOTTOM and paddingBottom at the visual TOP. The
    // rendered result is unchanged from ORCH-1101 — 8 at the visual top, 32 of
    // scroll clearance above the composer. Leaving them "the right way round"
    // collapses the visual bottom clearance from 32 to 8 (measured). Do not
    // "fix" this back.
    paddingTop: space[7],
    paddingBottom: space[2],
    width: "100%",
    maxWidth: ariThread.threadMaxWidth,
    alignSelf: "center",
  },
  // #4599 — Ari's rows sit flush with the unboxed answer (the turn header
  // owns the orb), with a small breath above.
  flowLockedLabel: {
    marginTop: space[1],
    color: color.text3,
    fontSize: type.caption.fontSize,
  },
  streamState: {
    marginTop: space[1],
    color: color.text3,
    fontSize: type.caption.fontSize,
  },
  streamActionRow: {
    marginTop: space[1],
    flexDirection: "row",
    alignItems: "center",
  },
  streamAction: {
    color: color.text1,
    fontSize: type.caption.fontSize,
    fontWeight: "600",
  },
  streamActionLabel: {
    color: color.text3,
    fontSize: type.caption.fontSize,
  },
  streamFailure: {
    marginTop: space[1],
    color: color.errorText,
    fontSize: type.caption.fontSize,
    lineHeight: 18,
  },
  choicesRow: {
    marginTop: ariThread.gapGroup,
  },
  // #4599 §2 — header → body 6; between a turn's rows (prose → card) 12.
  turnBodyFirst: {
    marginTop: ariThread.headerToBody,
  },
  turnBodyNext: {
    marginTop: ariThread.proseToCard,
  },
  renditionAfterText: {
    marginTop: ariThread.proseToCard,
  },
  retryTurn: {
    alignSelf: "flex-end",
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: space[2],
  },
  retryTurnText: {
    color: color.text1,
    fontSize: type.small.fontSize,
    fontWeight: "600",
  },
  deliveryMeta: {
    alignSelf: "flex-end",
    color: color.text3,
    fontSize: 12,
    lineHeight: 16,
    marginTop: space[1],
  },
  deliverySent: {
    alignSelf: "flex-end",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: space[1],
  },
  deliverySentText: {
    color: color.text3,
    fontSize: 12,
    lineHeight: 16,
  },
  // #4599 — stopped before any answer: "Your message is still here" + Send
  // again (12/16 text2; button 14/20 600, 36 high, 44 hit), right-aligned.
  deliveryStopped: {
    alignSelf: "flex-end",
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    marginTop: space[1],
  },
  sendAgain: {
    height: ariThread.chipH,
    justifyContent: "center",
    paddingHorizontal: ariThread.chipPadH,
    borderRadius: radius.full,
    borderWidth: 1,
  },
  sendAgainPressed: {
    opacity: 0.7,
  },
  sendAgainText: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
  },
  deliveryFailure: {
    alignSelf: "flex-end",
    width: "84%",
    borderWidth: 1,
    borderColor: color.danger,
    borderRadius: radius.md,
    paddingHorizontal: space[2],
    paddingTop: space[2],
    marginTop: space[1],
  },
  deliveryFailureCopy: {
    color: color.text2,
    fontSize: 14,
    lineHeight: 20,
  },
  deliveryActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
  },
  successRibbon: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: color.successTint,
    borderWidth: 1,
    borderColor: color.success,
    borderRadius: radius.full,
    overflow: "hidden",
    paddingHorizontal: ariThread.ribbonPadH, // 10
    paddingVertical: ariThread.ribbonPadV, // 5
  },
  successText: {
    fontSize: type.small.fontSize,
    fontWeight: "600",
    color: color.success,
  },
  cancelledRibbon: {
    alignSelf: "flex-start",
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radius.full,
    overflow: "hidden",
    paddingHorizontal: ariThread.ribbonPadH,
    paddingVertical: ariThread.ribbonPadV,
  },
  cancelledText: {
    fontSize: type.small.fontSize,
    fontWeight: "500",
    color: color.text2,
  },
  // An in-turn tool failure is still surfaced via the top Toast + Ari's
  // follow-up reply and renders no ribbon. #3614 — a refused CONFIRMATION has
  // no follow-up, so it gets this one durable row instead of vanishing.
  failedRibbon: {
    alignSelf: "flex-start",
    maxWidth: "84%",
    backgroundColor: color.errorTint,
    borderWidth: 1,
    borderColor: color.danger,
    borderRadius: radius.md,
    paddingHorizontal: ariThread.ribbonPadH,
    paddingVertical: ariThread.ribbonPadV,
  },
  failedText: {
    fontSize: type.small.fontSize,
    fontWeight: "500",
    // #3284 — error TEXT on a dark surface needs errorText, not error.
    color: color.errorText,
  },
});

export default MessageList;
