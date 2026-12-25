// supabase/functions/_shared/push-utils.ts
//
// Sends push notifications via OneSignal REST API.
// Targets users by external_id (= Supabase auth.users.id).
// OneSignal manages FCM/APNs tokens internally — no token storage needed.
//
// META-ORCH-1074 Sub-A [dual-app routing]: Mingla runs TWO separate OneSignal
// applications — one for the consumer app, one for the Mingla Host app.
// Each application has its own (app_id, REST API Key) pair; there is NO
// cross-app send — to reach business devices you MUST send with the business
// app's app_id + business key.
//   - https://documentation.onesignal.com/docs/keys-and-ids
//   - https://documentation.onesignal.com/reference/create-message
// A push's target application is a pure function of the notification `type`
// prefix (see resolveOneSignalApp): `business.*`/`stripe.*` → business app;
// everything else → consumer app. Business-credential absence MUST NOT fall
// back to the consumer app (a business push delivered to the consumer app
// reaches nobody — SC-A2).

import { chatSoundedRecently, type PushApp, pushRoute, queueOwnPush } from "./push/ownSender.ts";
import { claimOffering } from "./push/offeringClaim.ts";
import { KINDS_WITH_BUTTONS, pushKind, withPushLink } from "./push/pushKinds.ts";

export type OneSignalAppType = PushApp;

// META-ORCH-1074 Sub-A: credentials are read at CALL time (not module-top) so a
// secret change between invocations is picked up, and so each app's pair is
// resolved independently. Consumer: ONESIGNAL_APP_ID / ONESIGNAL_REST_API_KEY.
// Business: ONESIGNAL_BUSINESS_APP_ID / ONESIGNAL_BUSINESS_REST_API_KEY — the
// business app_id MUST equal the OneSignal application the business client
// registers against via EXPO_PUBLIC_ONESIGNAL_APP_ID.
// — https://documentation.onesignal.com/docs/keys-and-ids
export function resolveAppCredentials(
  appType: OneSignalAppType,
): { appId: string; restKey: string } {
  if (appType === "business") {
    return {
      appId: Deno.env.get("ONESIGNAL_BUSINESS_APP_ID") ?? "",
      restKey: Deno.env.get("ONESIGNAL_BUSINESS_REST_API_KEY") ?? "",
    };
  }
  return {
    appId: Deno.env.get("ONESIGNAL_APP_ID") ?? "",
    restKey: Deno.env.get("ONESIGNAL_REST_API_KEY") ?? "",
  };
}

export function hasOneSignalCredentials(appType: OneSignalAppType): boolean {
  const { appId, restKey } = resolveAppCredentials(appType);
  return appId.length > 0 && restKey.length > 0;
}

/**
 * META-ORCH-1074 Sub-A — routing decision: the OneSignal *application* a push
 * targets is a pure function of the notification `type` prefix. `business.*`
 * and `stripe.*` types are Mingla-Business-only (per I-PROPOSED-W) and MUST be
 * delivered through the business OneSignal application; every other type goes
 * to the consumer application. There is no cross-app send in OneSignal.
 * — https://documentation.onesignal.com/docs/keys-and-ids
 */
export function resolveOneSignalApp(
  type: string | undefined | null,
): OneSignalAppType {
  // #3988 — admin.* alerts go to Mingla teammates, who work Support from the
  // Host app; never the Explorer app.
  if (
    typeof type === "string" &&
    (type.startsWith("business.") || type.startsWith("stripe.") ||
      type.startsWith("admin."))
  ) {
    return "business";
  }
  return "consumer";
}

export interface PushPayload {
  targetUserId: string; // Supabase UUID — maps to OneSignal external_id
  // MINGLA-INVARIANT: I-4931-PUSH-HAS-ITS-ROW | issue #4931 | A push cannot be sent without the id of its saved notification (saveInboxRow in push/inboxRow.ts); a sender without one does not compile, and sendPush refuses it.
  rowId: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  /** Provider launch URL. Kept outside Mingla's durable notification rows. */
  launchUrl?: string;
  // META-ORCH-1074 Sub-A: which OneSignal application to deliver through.
  // Defaults to "consumer" when omitted so every existing consumer call-site
  // is byte-stable. notify-dispatch sets this from resolveOneSignalApp(type).
  app?: OneSignalAppType;
  androidChannelId?: string; // Android notification channel
  buttons?: Array<{ id: string; text: string }>; // Action buttons (max 3)
  collapseId?: string; // Replaces previous notification with same collapse ID
  threadId?: string; // iOS thread grouping / Android group key
  iosBadgeType?: string; // "SetTo" | "Increase"
  iosBadgeCount?: number; // Badge count value
  // Stable caller-owned UUID passed to OneSignal so a retry cannot create a
  // second provider notification after an ambiguous response.
  oneSignalIdempotencyKey?: string;
  // Lets the generic adapter retain OneSignal's accepted notification ID
  // without changing the longstanding boolean return contract.
  onAccepted?: (
    providerMessageId: string,
    provider: "onesignal" | "mingla",
  ) => void;
  // Lets generic callers distinguish an expected missing subscription from a
  // provider/config failure without exposing the provider response.
  onRejected?: (safeCode: string) => void;
  beforeProviderIo?: () => Promise<void>;
  // #4931: arrives without sound (a chat at night). Only our own sender can do this.
  silent?: boolean;
  // #4931: the team chose Sound or Quiet for this alert. Left out, its kind decides.
  loud?: boolean;
  // #4931: our own sender only. A chat that already made a sound in the last 5 minutes updates
  // quietly, unless this message is meant for this person (a tag or a reply to them).
  alwaysSound?: boolean;
  // #4931: our own sender only. Names one push per message when several share one saved row.
  dedupeKey?: string;
}

export interface OfferingPushClaimReceipt {
  attemptId: string;
  recipientUserId: string;
  internalProviderClaimKey: string;
  pushPayload: {
    payloadVersion: 1;
    payloadHash: string;
    title: string;
    body: string;
    eventId: string;
  };
}

export interface OfferingPushPayload extends
  Omit<
    PushPayload,
    "beforeProviderIo" | "oneSignalIdempotencyKey" | "onAccepted" | "onRejected"
  > {
  offeringAttemptId: string;
  internalProviderClaimKey: string;
  oneSignalIdempotencyKey: string;
  persistedPushPayload: OfferingPushClaimReceipt["pushPayload"];
  beforeProviderIo: () => Promise<OfferingPushClaimReceipt>;
}

export type OfferingPushResult =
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
    outcome:
      | "definitive_unsent_retryable"
      | "definitive_unsent_terminal";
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

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function isOfferingPayload(
  value: PushPayload | OfferingPushPayload,
): value is OfferingPushPayload {
  return "offeringAttemptId" in value;
}
function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
function boundedRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) {
    return Math.min(3600, Math.max(1, Math.ceil(seconds)));
  }
  const date = Date.parse(value);
  if (!Number.isFinite(date)) return undefined;
  return Math.min(3600, Math.max(1, Math.ceil((date - Date.now()) / 1000)));
}

interface OneSignalResponse {
  id?: string;
  errors?: string[] | Record<string, string[]>;
  external_id?: string;
}

// The invitation ledger stores a provider app id (a uuid). This one marks our own sender.
export const OWN_SENDER_APP_ID = "4d494e47-4c41-4000-8000-000000004931";

function validOffering(payload: OfferingPushPayload): boolean {
  return UUID.test(payload.offeringAttemptId) &&
    payload.oneSignalIdempotencyKey === payload.offeringAttemptId &&
    payload.internalProviderClaimKey ===
      `offering:${payload.offeringAttemptId}:push:v1` &&
    payload.targetUserId.length > 0 && payload.title.length > 0 &&
    payload.body.length > 0;
}

/** The kind of this push, and the data the phone gets: always its type, its ids and its link. The
 *  caller's own `data` is never changed, because an invitation's claim compares it exactly. */
function linkedData(raw: Record<string, unknown>): { kind: string; data: Record<string, unknown> } {
  const kind = [raw.type, raw.category_key].find((v): v is string =>
    typeof v === "string" && v.length > 0
  );
  return kind ? { kind, data: withPushLink(kind, raw) } : { kind: "unknown", data: raw };
}

/** Buttons are shown only where tapping one does something. */
function buttonsFor(kind: string, payload: PushPayload | OfferingPushPayload) {
  return payload.buttons?.length && KINDS_WITH_BUTTONS.has(kind) ? { buttons: payload.buttons } : {};
}

/** What our own sender stores: the text plus everything its kind's row decides. */
export function ownSenderMessage(
  payload: PushPayload | OfferingPushPayload,
  offering: boolean,
): Record<string, unknown> {
  const raw = payload.data ?? {};
  const linked = linkedData(raw);
  const kind = linked.kind;
  // recipientId lets the app ignore an old notification left on a phone someone else now uses.
  const data = { ...linked.data, notificationId: payload.rowId, recipientId: payload.targetUserId };
  const row = pushKind(kind);
  const loud = payload.loud ?? row.loud === "pop";
  const picture = row.picture?.(data) ?? null;
  const key = (offering ? undefined : (payload as PushPayload).dedupeKey) ??
    payload.oneSignalIdempotencyKey ??
    payload.rowId;
  return {
    title: payload.title,
    body: payload.body,
    data,
    kind,
    purpose: row.purpose,
    urgent: loud,
    channel: row.channel,
    dedupe_key: offering ? `offering:${key}` : key,
    silent: (!offering && (payload as PushPayload).silent === true) || !loud,
    picture,
    wide_picture: picture?.of === "event",
    group: payload.threadId ?? row.group?.(data) ?? null,
    collapse: payload.collapseId ?? row.collapse?.(data) ?? null,
    ...buttonsFor(kind, payload),
    ...(payload.launchUrl ? { url: payload.launchUrl } : {}),
  };
}

/**
 * Sends a push notification to a specific user via OneSignal.
 *
 * The user must have been registered in OneSignal via `OneSignal.login(userId)`
 * on the mobile client. OneSignal resolves the external_id to the correct
 * device(s) and delivers via FCM (Android) or APNs (iOS) automatically.
 *
 * Returns true ONLY if OneSignal returned a valid notification ID with no errors.
 * Returns false for: missing credentials, network errors, HTTP errors,
 * unsubscribed targets, empty notification ID, or unparseable responses.
 *
 * Every call produces exactly one log line with the outcome.
 */
export function sendPush(
  payload: OfferingPushPayload,
): Promise<OfferingPushResult>;
export function sendPush(payload: PushPayload): Promise<boolean>;
export async function sendPush(
  payload: PushPayload | OfferingPushPayload,
): Promise<boolean | OfferingPushResult> {
  // META-ORCH-1074 Sub-A: select the target OneSignal application by
  // payload.app (default "consumer"). Each app has its own (app_id, REST key).
  // — https://documentation.onesignal.com/docs/keys-and-ids
  const appType: OneSignalAppType = payload.app ?? "consumer";
  const { appId, restKey } = resolveAppCredentials(appType);
  const offering = isOfferingPayload(payload);
  const rejectGeneric = (safeCode: string): false => {
    if (!offering) payload.onRejected?.(safeCode);
    return false;
  };
  const failed = (
    safeCode: string,
    retryable: boolean,
    _providerAppId: string | null = null,
    retryAfterSeconds?: number,
  ): OfferingPushResult => ({
    outcome: retryable
      ? "definitive_unsent_retryable"
      : "definitive_unsent_terminal",
    ok: false,
    status: "failed",
    provider: "onesignal",
    providerAppId: null,
    providerMessageId: null,
    safeCode,
    retryable,
    ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
  });
  const ambiguous = (): OfferingPushResult => ({
    outcome: "ambiguous",
    ok: false,
    status: "sending",
    provider: "onesignal",
    providerAppId: null,
    providerMessageId: null,
    safeCode: "provider_outcome_unknown",
    retryable: false,
  });

  // The type asks for the row too, but the deploy does not check types.
  if (typeof payload.rowId !== "string" || payload.rowId.trim() === "") {
    console.error("[push-utils] refused: a push without its saved notification", { app: appType, type: payload.data?.type });
    return offering ? failed("push_row_missing", false) : rejectGeneric("push_row_missing");
  }

  // #4931: one sender per person per app. While our own sender is switched off (or its migration is
  // not applied) the route is always "provider" and everything below runs as it always has.
  const route = await pushRoute(appType, payload.targetUserId);
  // Could not find out. While the old provider is still set up it reaches everyone, so it sends this
  // one; nothing was queued with us, so nobody gets two. Without it, say plainly nothing was sent.
  if (route === "unavailable" && (offering || !appId || !restKey)) {
    return offering
      ? failed("push_route_unavailable", true)
      : rejectGeneric("push_route_unavailable");
  }
  if (route === "mingla") {
    if (offering) {
      if (!validOffering(payload)) return failed("local_payload_invalid", false);
      const claimed = await claimOffering(payload);
      if (!claimed) return failed("claim_tuple_mismatch", false);
    } else if (payload.beforeProviderIo) await payload.beforeProviderIo();
    const message = ownSenderMessage(payload, offering);
    if (
      !offering && !payload.alwaysSound && message.channel === "chats" &&
      message.silent === false && typeof message.collapse === "string"
    ) {
      message.silent = await chatSoundedRecently(appType, payload.targetUserId, message.collapse);
    }
    const queued = await queueOwnPush(appType, payload.targetUserId, message);
    if (!queued.ok) {
      return offering
        ? failed("push_queue_unavailable", true)
        : rejectGeneric("push_queue_unavailable");
    }
    if (queued.phones === 0) {
      return offering
        ? failed("provider_no_valid_subscription", false)
        : rejectGeneric("provider_no_valid_subscription");
    }
    if (!offering) {
      payload.onAccepted?.(queued.messageId, "mingla");
      return true;
    }
    return {
      outcome: "accepted",
      ok: true,
      status: "sent",
      provider: "onesignal",
      providerAppId: OWN_SENDER_APP_ID,
      providerMessageId: queued.messageId,
      safeCode: null,
      retryable: false,
    };
  }

  // SC-A2 (LOCKED): if the SELECTED app's credentials are missing, skip+warn
  // and return false — per-app, never a silent cross-app fallback. A business
  // push delivered to the consumer app reaches nobody.
  if (!appId || !restKey) {
    console.warn("[push-utils] OneSignal credentials unavailable", {
      app: appType,
    });
    return offering
      ? failed("provider_config_missing", true, null)
      : rejectGeneric("provider_config_missing");
  }

  if (offering && (!UUID.test(appId) || !validOffering(payload))) {
    return failed("local_payload_invalid", false);
  }
  if (
    !offering && payload.oneSignalIdempotencyKey &&
    !UUID.test(payload.oneSignalIdempotencyKey)
  ) return rejectGeneric("local_payload_invalid");

  const { kind, data: phoneData } = linkedData(payload.data ?? {});
  const oneSignalPayload = {
    app_id: appId,
    target_channel: "push",
    include_aliases: {
      external_id: [payload.targetUserId],
    },
    headings: { en: payload.title },
    contents: { en: payload.body },
    data: { ...phoneData, notificationId: payload.rowId },
    ...(payload.launchUrl && { url: payload.launchUrl }),
    ...(payload.oneSignalIdempotencyKey && {
      idempotency_key: payload.oneSignalIdempotencyKey,
    }),
    // small_icon: status bar icon (monochrome per Android guidelines)
    small_icon: "ic_stat_onesignal_default",
    // large_icon: Mingla logo from Supabase Storage (OneSignal auto-resizes)
    large_icon:
      "https://gqnoajqerqhnvulmnyvv.supabase.co/storage/v1/object/public/App%20Stuff/Untitled%20design.png",
    ...(payload.androidChannelId && {
      android_channel_id: payload.androidChannelId,
    }),
    ...buttonsFor(kind, payload),
    ...(payload.collapseId && {
      collapse_id: payload.collapseId,
    }),
    ...(payload.threadId && {
      thread_id: payload.threadId, // iOS grouping
      android_group: payload.threadId, // Android grouping
      android_group_message: { en: "$[notif_count] new notifications" },
    }),
    ...(payload.iosBadgeType && {
      ios_badgeType: payload.iosBadgeType,
      ios_badgeCount: payload.iosBadgeCount ?? 0,
    }),
  };

  // The durable caller-owned acceptance marker belongs after all local
  // credential/payload preflight and immediately before external I/O.
  if (offering) {
    let claim: OfferingPushClaimReceipt;
    try {
      claim = await payload.beforeProviderIo();
    } catch (error) {
      // A rejected claim never crossed the point of no return; caller returns
      // a retryable 503 and the database remains queued.
      if (
        error instanceof Error &&
        error.message === "offering_push_claim_ineligible"
      ) throw error;
      throw new Error("offering_push_claim_unavailable");
    }
    if (
      claim.attemptId !== payload.offeringAttemptId ||
      claim.recipientUserId !== payload.targetUserId ||
      claim.internalProviderClaimKey !== payload.internalProviderClaimKey ||
      !sameJson(claim.pushPayload, payload.persistedPushPayload) ||
      claim.pushPayload.title !== payload.title ||
      claim.pushPayload.body !== payload.body ||
      !sameJson(payload.data ?? {}, {
        event_id: payload.persistedPushPayload.eventId,
        category_key: "offering_invitation",
        offering_attempt_id: payload.offeringAttemptId,
      })
    ) return failed("claim_tuple_mismatch", false);
  } else await payload.beforeProviderIo?.();

  let response: Response;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);
  let providerPromise: Promise<Response>;
  try {
    providerPromise = fetch("https://api.onesignal.com/notifications", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // META-ORCH-1074 Sub-A: per-app REST API Key (canonical "Key" scheme).
        // — https://documentation.onesignal.com/docs/rest-api-overview
        Authorization: `Key ${restKey}`,
      },
      body: JSON.stringify(oneSignalPayload),
      signal: controller.signal,
    });
  } catch {
    clearTimeout(timeoutId);
    return offering
      ? failed("local_before_provider_io_failed", true)
      : rejectGeneric("local_before_provider_io_failed");
  }
  try {
    response = await providerPromise;
  } catch {
    console.error("[push-utils] push provider outcome unknown", {
      app: appType,
    });
    return offering ? ambiguous() : rejectGeneric("provider_outcome_unknown");
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    if (!offering) {
      if (response.status === 429) {
        return rejectGeneric("provider_rate_limited");
      }
      if (response.status === 400) {
        return rejectGeneric("provider_request_invalid");
      }
      if (response.status === 401 || response.status === 403) {
        return rejectGeneric("provider_config_rejected");
      }
      if (
        response.status >= 400 && response.status < 500 &&
        response.status !== 408
      ) return rejectGeneric("provider_request_rejected");
      return rejectGeneric("provider_outcome_unknown");
    }
    if (response.status === 429) {
      return failed(
        "provider_rate_limited",
        true,
        appId,
        boundedRetryAfter(response.headers.get("retry-after")),
      );
    }
    if (response.status === 400) {
      return failed("provider_request_invalid", false);
    }
    if (response.status === 401 || response.status === 403) {
      return failed("provider_config_rejected", false);
    }
    if (
      response.status >= 400 && response.status < 500 && response.status !== 408
    ) return failed("provider_request_rejected", false);
    return ambiguous();
  }
  if (offering && response.status !== 200) return ambiguous();

  // Parse OneSignal response — must succeed for us to trust the result
  let body: OneSignalResponse;
  try {
    body = await response.json();
  } catch {
    return offering ? ambiguous() : rejectGeneric("provider_outcome_unknown");
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return offering ? ambiguous() : rejectGeneric("provider_outcome_unknown");
  }

  // A canonical id is authoritative even if OneSignal also supplies a warning.
  if (body.id && (!offering || UUID.test(body.id))) {
    console.log("[push-utils] push accepted", { app: appType });
    if (!offering) payload.onAccepted?.(body.id, "onesignal");
    return offering
      ? {
        outcome: "accepted",
        ok: true,
        status: "sent",
        provider: "onesignal",
        providerAppId: appId,
        providerMessageId: body.id,
        safeCode: null,
        retryable: false,
      }
      : true;
  }

  // OneSignal can return 200 when every target is unsubscribed.
  if (body.errors) {
    return offering
      ? failed("provider_no_valid_subscription", false)
      : rejectGeneric("provider_no_valid_subscription");
  }

  // Empty id means notification was not created (per OneSignal docs)
  if (!body.id) {
    return offering
      ? failed("provider_no_valid_subscription", false)
      : rejectGeneric("provider_no_valid_subscription");
  }

  if (!UUID.test(body.id)) return offering ? ambiguous() : true;

  // Success — OneSignal accepted the notification with a valid ID
  return rejectGeneric("provider_outcome_unknown");
}

/**
 * Sends a push to several people, each with their own saved row. Fires in parallel, never throws.
 * Returns an array of booleans (one per person) indicating success/failure.
 */
export async function sendPushToMany(
  recipients: ReadonlyArray<{ userId: string; rowId: string }>,
  title: string,
  body: string,
  data?: Record<string, unknown>,
  androidChannelId?: string,
  // META-ORCH-1074 Sub-A: optional target app (default "consumer"); passes
  // through to sendPush so a business fan-out reaches the business app.
  app?: OneSignalAppType,
): Promise<boolean[]> {
  return Promise.all(
    recipients.map(({ userId, rowId }) =>
      sendPush({
        targetUserId: userId,
        rowId,
        title,
        body,
        data,
        androidChannelId,
        app,
      }).catch((err) => {
        console.warn(
          "[push-utils] sendPushToMany: push failed for user:",
          userId,
          err,
        );
        return false;
      })
    ),
  );
}
