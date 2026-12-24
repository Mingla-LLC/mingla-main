// META-ORCH-1161 Sub-A — push adapter.
//
// Thin wrapper over the existing _shared/push-utils.ts sendPush(). The dispatcher
// never touches OneSignal HTTP directly. Resolves consumer-vs-business app via
// resolveOneSignalApp(type) (a category maps to a `type` for routing).

import {
  hasOneSignalCredentials,
  type OfferingPushClaimReceipt,
  resolveOneSignalApp,
  sendPush,
} from "../push-utils.ts";
import { pushRoute } from "../push/ownSender.ts";
import type { AdapterResult } from "./smsAdapter.ts";

export interface PushSendInput {
  userId: string;
  /** The saved notification this push belongs to (push/inboxRow.ts). */
  rowId: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  // Routing key — `business.*`/`stripe.*` → business app, else consumer.
  routingType?: string;
  threadId?: string;
  idempotencyKey?: string;
  /** Arrives without sound. Only our own sender can do this (see push-utils). */
  silent?: boolean;
  /** The team's Sound or Quiet for this alert (see push-utils). */
  loud?: boolean;
  beforeProviderIo?: () => Promise<void>;
}

export interface OfferingPushSendInput
  extends Omit<PushSendInput, "beforeProviderIo"> {
  routingType: "offering_invitation";
  offeringAttemptId: string;
  internalProviderClaimKey: string;
  oneSignalIdempotencyKey: string;
  persistedPushPayload: OfferingPushClaimReceipt["pushPayload"];
  beforeProviderIo: () => Promise<OfferingPushClaimReceipt>;
}
export type PushAdapterResult =
  | {
    outcome: "accepted";
    ok: true;
    status: "sent";
    provider: "onesignal";
    providerAppId: string;
    providerMessageId: string;
    safeCode: null;
    retryable: false;
  }
  | {
    outcome: "definitive_unsent_retryable" | "definitive_unsent_terminal";
    ok: false;
    status: "failed";
    provider: "onesignal";
    providerAppId: null;
    providerMessageId: null;
    safeCode: string;
    retryable: boolean;
    retryAfterSeconds?: number;
  }
  | {
    outcome: "ambiguous";
    ok: false;
    status: "sending";
    provider: "onesignal";
    providerAppId: null;
    providerMessageId: null;
    safeCode: "provider_outcome_unknown";
    retryable: false;
  }
  | {
    outcome: "suppressed";
    ok: false;
    status: "suppressed";
    provider: "onesignal";
    providerAppId: null;
    providerMessageId: null;
    safeCode: string;
    retryable: false;
  };

async function send(input: OfferingPushSendInput): Promise<PushAdapterResult>;
async function send(input: PushSendInput): Promise<AdapterResult>;
async function send(
  input: PushSendInput | OfferingPushSendInput,
): Promise<AdapterResult | PushAdapterResult> {
  if (!input.userId) {
    if ("offeringAttemptId" in input) {
      return {
        outcome: "definitive_unsent_terminal",
        ok: false,
        status: "failed",
        provider: "onesignal",
        providerAppId: null,
        providerMessageId: null,
        safeCode: "local_payload_invalid",
        retryable: false,
      };
    }
    return {
      ok: false,
      status: "skipped",
      providerMessageId: null,
      error: "no_user_id",
    };
  }
  const app = resolveOneSignalApp(input.routingType ?? null);
  // #4931: only someone on the old provider needs its keys.
  if (!hasOneSignalCredentials(app) && await pushRoute(app, input.userId) !== "mingla") {
    if ("offeringAttemptId" in input) {
      return {
        outcome: "definitive_unsent_retryable",
        ok: false,
        status: "failed",
        provider: "onesignal",
        providerAppId: null,
        providerMessageId: null,
        safeCode: "provider_config_missing",
        retryable: true,
      };
    }
    return {
      ok: false,
      status: "failed",
      providerMessageId: null,
      error: "provider_config_missing",
    };
  }
  if ("offeringAttemptId" in input) {
    return await sendPush({
      targetUserId: input.userId,
      rowId: input.rowId,
      title: input.title,
      body: input.body,
      data: input.data ?? {},
      app,
      ...(input.loud === undefined ? {} : { loud: input.loud }),
      threadId: input.threadId,
      iosBadgeType: "Increase",
      iosBadgeCount: 1,
      offeringAttemptId: input.offeringAttemptId,
      internalProviderClaimKey: input.internalProviderClaimKey,
      oneSignalIdempotencyKey: input.oneSignalIdempotencyKey,
      persistedPushPayload: input.persistedPushPayload,
      beforeProviderIo: input.beforeProviderIo,
    });
  }
  let providerMessageId: string | null = null;
  let rejectionCode: string | null = null;
  let sentByMingla = false;
  const ok = await sendPush({
    targetUserId: input.userId,
    rowId: input.rowId,
    title: input.title,
    body: input.body,
    data: input.data ?? {},
    app,
    ...(input.loud === undefined ? {} : { loud: input.loud }),
    threadId: input.threadId,
    iosBadgeType: "Increase",
    iosBadgeCount: 1,
    oneSignalIdempotencyKey: input.idempotencyKey,
    ...(input.silent ? { silent: true } : {}),
    onAccepted: (id, acceptedBy) => {
      providerMessageId = id;
      sentByMingla = acceptedBy === "mingla";
    },
    onRejected: (safeCode) => {
      rejectionCode = safeCode;
    },
    beforeProviderIo: input.beforeProviderIo,
  });
  // sendPush absorbs provider/network failures, but deliberately lets a
  // durable-marker failure escape so the worker can classify it as unsent.
  return {
    ok,
    status: ok
      ? "sent"
      : rejectionCode === "provider_no_valid_subscription"
      ? "skipped"
      : "failed",
    providerMessageId,
    // Only a push our own sender took is labelled; the default stays the old provider.
    ...(sentByMingla ? { provider: "mingla" } : {}),
    error: ok ? undefined : rejectionCode ?? "push_not_delivered",
  };
}

export const pushAdapter = { send };
