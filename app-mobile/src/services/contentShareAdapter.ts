// SHARE-SEMANTIC-ROLE:content-adapter
import { Platform, Share } from 'react-native';
import { buildSharePortraitUrl, buildShortShareUrl, createContentShareSingleFlight, deriveCanonicalShare, type PublicShareDetails, type ShareDestination, type ShareEntityKind, type ShareFactsV1, type ShareMediaIdentity } from '@mingla/sharing';
import { supabase } from './supabase';
import { openUnifiedContentShare } from './contentShareController';
import { mixpanelService } from './mixpanelService';
import { logAppsFlyerEvent } from './appsFlyerService';
import { fetchBuyerReferralLink } from './referralEarningsService';

export type ContentShareIdentity = {
  placePoolId?: string; googlePlaceId?: string; savedCardId?: string; stopPlaceIds?: string[];
  sourceScope?: 'solo' | 'collaboration'; sourceRecordId?: string;
  eventId?: string; eventSlug?: string; brandSlug?: string; venueSlug?: string;
};
export type { PublicShareDetails } from '@mingla/sharing';
export type PreparedContentShareV1 = {
  contract: 'content_share_v1'; kind: ShareEntityKind; title: string;
  shortCode: string; version: number;
  /** #3187 — the URL this share SENDS: the canonical page with `?ms=` when the kind has a public page, else `shortShareUrl`. */
  url: string;
  /** The `usemingla.com/s/<code>` interstitial link. Named for what it is; it was called `canonicalUrl`, which it never was. */
  shortShareUrl: string;
  /** The canonical page URL with attribution, or null for `place`/`curated` (no public page). */
  canonicalShareUrl: string | null;
  /** The server-authored message, byte-for-byte. Never rewritten — `shareMessage` is derived from it. */
  message: string;
  /** The text this share SENDS: `message` with the short link replaced by `url`. */
  shareMessage: string;
  s4Url: string | null; facts: ShareFactsV1; media: ShareMediaIdentity | null;
  destination: ShareDestination; publicDetails: PublicShareDetails | null;
};
export type PreparedContentShare = PreparedContentShareV1;
type CreatedShare = {
  shortCode: string; version: number; message: string; facts: ShareFactsV1;
  media?: ShareMediaIdentity | null; destination?: ShareDestination;
  publicDetails?: PublicShareDetails | null;
};
const singleFlight=createContentShareSingleFlight();

export type ContentShareTelemetryEvent =
  | 'share_sheet_opened' | 'share_presentation_requested' | 'share_sheet_presented'
  | 'share_link_ready' | 'share_sheet_returned' | 'share_poster_result' | 'share_failure';

export function trackContentShareEvent(
  event: ContentShareTelemetryEvent,
  properties: Record<string, string | number | boolean>,
): void {
  try { mixpanelService.track(event, properties); } catch { /* telemetry never owns sharing */ }
  try { logAppsFlyerEvent(event, properties); } catch { /* telemetry never owns sharing */ }
}

/**
 * #2589 — adopt the version the readiness check reports, keeping the prepared
 * share internally consistent.
 *
 * WHY IT LIVES HERE AND NOT IN THE SHEET. The portrait-card URL is this
 * adapter's to build (it is the only place that calls `buildSharePortraitUrl`
 * for a prepared share), and the share sheet is a presentation surface that
 * previews the COVER — `prepared.media.posterUrl` — never the generated card.
 * Three separate suites pin that boundary by forbidding the portrait URL inside
 * `UnifiedShareProvider.tsx`, alongside `Share.share`, `Linking.openURL` and the
 * per-channel intents: the list is "things the sheet must not do itself". An
 * earlier draft of #2589 recomputed the URL inside the sheet, which is exactly
 * the boundary those suites exist to hold.
 *
 * Returns the SAME object when there is nothing to adopt, so a caller can use
 * the result as a state update without forcing a re-render.
 */
export function adoptContentShareVersion(
  prepared: PreparedContentShare,
  version: number,
): PreparedContentShare {
  if (!Number.isSafeInteger(version) || version <= prepared.version) return prepared;
  return {
    ...prepared,
    version,
    s4Url: prepared.media === null ? null : buildSharePortraitUrl(prepared.shortCode, version),
    // #3187 — the shared URL carries the version (`?ms=<code>.<version>`), so
    // adopting a version must re-derive it or the next share/copy would name
    // a version this object no longer holds.
    ...deriveCanonicalShare({ message: prepared.message, shortShareUrl: prepared.shortShareUrl, destination: prepared.destination, code: prepared.shortCode, version }),
  };
}

export type ShareMessageContext = {
  planningPreference?: string | { dayOfWeek?: string; timeOfDay?: string; planningTimeframe?: string };
  senderNote?: string;
  /** #3872 — explicit public-card opt-in; omitted/false never exposes profile fields. */
  showSharer?: boolean;
};

/**
 * #2589 — WHY a share could not be prepared, not merely THAT it could not.
 *
 * Byte-mirrored from `mingla-business/src/services/contentShareAdapter.ts`: the
 * two sheets are a pair and their failure vocabulary must not diverge. Three
 * unrelated server outcomes used to reach the sheet as one string beside a Retry
 * that could not help two of them — an unpublished offering (404), a signed-out
 * session (401), and a real outage (503). The consumer app's own runtime capture
 * on 2026-08-25 showed the 401 case wearing the 404 case's copy.
 */
export type ContentShareFailureReason =
  | 'invalid' | 'not_public' | 'unauthorized' | 'rate_limited'
  | 'unavailable' | 'timeout' | 'network' | 'unknown';
type ShareFailureReason = ContentShareFailureReason;

// The human-readable half of a preparation failure. The MACHINE-readable half
// is the `reason` property attached beside it — a message is for a log, and a
// sheet that had to parse one to decide what to render would be one string
// edit away from showing the wrong thing.
const SHARE_FAILURE_PREFIX = 'share_create_failed:';

// #4832 — byte-mirrored in `mingla-business/src/services/contentShareAdapter.ts`.
// A 400 is deterministic (the same request fails the same way), so it is final;
// 429 is its own reason; only a dropped connection, a timeout, a 503 or an
// unexplained failure is worth a Retry.
const reasonForStatus = (status: number | null): ShareFailureReason =>
  status === 400 ? 'invalid'
    : status === 401 || status === 403 ? 'unauthorized'
    : status === 404 || status === 410 ? 'not_public'
    : status === 429 ? 'rate_limited'
    : status === 503 ? 'unavailable'
    : 'unknown';

/** #4832 — a request that never got an HTTP answer (offline, DNS, reset). */
const isNetworkFailure = (error: unknown): boolean => {
  const name = (error as { name?: unknown } | null | undefined)?.name;
  return name === 'FunctionsFetchError' || name === 'TypeError' || name === 'AbortError';
};

/**
 * supabase-js wraps a non-2xx edge response in a FunctionsHttpError whose
 * `context` IS the Response. Read defensively: a network failure carries no
 * context, and a thrown plain object is not an Error instance.
 */
const invokeStatus = (error: unknown): number | null => {
  const status = (error as { context?: { status?: unknown } } | null | undefined)?.context?.status;
  return typeof status === 'number' ? status : null;
};

export function applyBuyerReferralLink(
  prepared: PreparedContentShare,
  referralUrl: string,
): PreparedContentShare {
  const shareMessage = prepared.shareMessage.includes(prepared.url)
    ? prepared.shareMessage.split(prepared.url).join(referralUrl)
    : `${prepared.shareMessage.trim()}\n${referralUrl}`;
  return {
    ...prepared,
    url: referralUrl,
    shareMessage,
  };
}

/** #4832 B3 — the sheet never waits on "Preparing share…" for longer than this. */
export const CONTENT_SHARE_PREPARE_TIMEOUT_MS = 8000;
/** #4832 C6 — after the create returns, wait at most this long for the referral link. */
const BUYER_REFERRAL_GRACE_MS = 300;
/** #4832 C1 — prepared shares (and `invalid` refusals) are reused for this long. */
const PREPARED_SHARE_TTL_MS = 10 * 60 * 1000;
const PREPARED_SHARE_MAX_ENTRIES = 20;

type PreparedCacheEntry =
  | { readonly state: 'ready'; readonly value: PreparedContentShare; readonly expiresAt: number }
  | { readonly state: 'invalid'; readonly expiresAt: number };
const preparedCache = new Map<string, PreparedCacheEntry>();
const inFlightKeys = new Set<string>();
const lateBuyerReferrals = new Map<string, Promise<string | null>>();

/** #4832 C1 — the one key for a content share request (the single-flight key). */
export function contentShareRequestKey(kind: ShareEntityKind, identity: ContentShareIdentity, messageContext: ShareMessageContext = {}): string {
  return JSON.stringify([kind, identity, messageContext]);
}

/**
 * #4832 C1 — a deck place shared by pool id resolves to the same server share
 * whatever else the caller's identity carries (the server reads the pool id
 * first), so a prewarm from one surface is found by a tap on another.
 */
function placePoolAliasKey(kind: ShareEntityKind, identity: ContentShareIdentity, messageContext: ShareMessageContext): string | null {
  if (kind !== 'place' || !identity.placePoolId || identity.sourceRecordId || identity.savedCardId || identity.sourceScope) return null;
  return JSON.stringify(['place-pool', identity.placePoolId, messageContext]);
}

function cacheKeysFor(kind: ShareEntityKind, identity: ContentShareIdentity, messageContext: ShareMessageContext): string[] {
  const alias = placePoolAliasKey(kind, identity, messageContext);
  const exact = contentShareRequestKey(kind, identity, messageContext);
  return alias ? [exact, alias] : [exact];
}

function readPreparedCache(keys: string[], now = Date.now()): PreparedCacheEntry | null {
  for (const key of keys) {
    const entry = preparedCache.get(key);
    if (!entry) continue;
    if (entry.expiresAt <= now) { preparedCache.delete(key); continue; }
    // LRU: a read moves the entry to the newest position.
    preparedCache.delete(key); preparedCache.set(key, entry);
    return entry;
  }
  return null;
}

function writePreparedCache(keys: string[], entry: PreparedCacheEntry): void {
  for (const key of keys) {
    preparedCache.delete(key);
    preparedCache.set(key, entry);
  }
  while (preparedCache.size > PREPARED_SHARE_MAX_ENTRIES) {
    const oldest = preparedCache.keys().next().value;
    if (oldest === undefined) break;
    preparedCache.delete(oldest);
  }
}

/** #4832 C4 — a ready share already in memory, read synchronously at sheet open. */
export function peekPreparedContentShare(kind: ShareEntityKind, identity: ContentShareIdentity, messageContext: ShareMessageContext = {}): PreparedContentShare | null {
  // A referral-eligible event share always goes through prepare so its buyer link is applied.
  if (kind === 'event' && identity.eventId) return null;
  const entry = readPreparedCache(cacheKeysFor(kind, identity, messageContext));
  return entry?.state === 'ready' ? entry.value : null;
}

/** #4832 C8 — whether a prepare for this request would hit memory, join a flight, or go to the network. */
export function contentSharePrepareState(kind: ShareEntityKind, identity: ContentShareIdentity, messageContext: ShareMessageContext = {}): 'hit' | 'inflight' | 'miss' {
  const keys = cacheKeysFor(kind, identity, messageContext);
  if (readPreparedCache(keys) !== null) return 'hit';
  return inFlightKeys.has(keys[0]) ? 'inflight' : 'miss';
}

/** #4832 C6 — a buyer referral link that arrived after the prepared share was handed back. */
export function lateBuyerReferralFor(shortCode: string): Promise<string | null> | null {
  return lateBuyerReferrals.get(shortCode) ?? null;
}

/** Test seam: forget every prepared share, flight and late referral. */
export function resetContentSharePrepareCacheForTests(): void {
  preparedCache.clear(); inFlightKeys.clear(); lateBuyerReferrals.clear();
}

const shareFailure = (reason: ShareFailureReason): Error =>
  Object.assign(new Error(`${SHARE_FAILURE_PREFIX}${reason}`), { reason });

function toPreparedShare(kind: ShareEntityKind, data: CreatedShare): PreparedContentShare {
  const shortShareUrl=buildShortShareUrl(data.shortCode);
  const media = data.media ?? null;
  const destination = data.destination ?? { kind };
  return {
    contract: 'content_share_v1',
    kind: data.facts.kind,
    title: data.facts.title,
    shortCode: data.shortCode,
    version: data.version,
    shortShareUrl,
    // The server's text, byte-for-byte. It is authored in Postgres
    // (content_share_message_text) with the /s/ link appended and frozen into
    // an immutable column, so it names the interstitial. Android shares that
    // text and nothing else: the URL must change INSIDE the text too, or
    // Android keeps sharing the interstitial and iOS carries two links.
    // deriveCanonicalShare substitutes the link and composes nothing (#3187 F-2).
    message: data.message,
    ...deriveCanonicalShare({ message: data.message, shortShareUrl, destination, code: data.shortCode, version: data.version }),
    s4Url: media === null ? null : buildSharePortraitUrl(data.shortCode, data.version),
    facts: data.facts,
    media,
    destination,
    publicDetails: data.publicDetails ?? null,
  };
}

export async function prepareContentShare(kind: ShareEntityKind, identity: ContentShareIdentity, channel = 'generic', messageContext: ShareMessageContext = {}): Promise<PreparedContentShare> {
  const key = contentShareRequestKey(kind, identity, messageContext);
  const keys = cacheKeysFor(kind, identity, messageContext);
  const cached = readPreparedCache(keys);
  if (cached?.state === 'invalid') throw shareFailure('invalid');

  // #3872 / #4832 C6 — an authenticated buyer's eligible event share earns
  // through the same sheet. The referral lookup runs BESIDE the create, never
  // after it, and failure or ineligibility never breaks ordinary sharing.
  const referral: Promise<string | null> | null = kind === 'event' && identity.eventId
    ? fetchBuyerReferralLink({ listingKind: 'event', listingId: identity.eventId })
      .then((value) => value?.url ?? null)
      .catch(() => null)
    : null;

  const result = cached?.state === 'ready' ? cached.value : await prepareFromNetwork(kind, identity, channel, messageContext, key, keys);
  if (!referral) return result;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  const grace = new Promise<undefined>((resolve) => { graceTimer = setTimeout(() => resolve(undefined), BUYER_REFERRAL_GRACE_MS); });
  const referralUrl = await Promise.race([referral, grace]);
  if (graceTimer !== null) clearTimeout(graceTimer);
  if (typeof referralUrl === 'string') return applyBuyerReferralLink(result, referralUrl);
  // Not back yet: the sheet may still apply it before anything is shared or copied.
  if (referralUrl === undefined) lateBuyerReferrals.set(result.shortCode, referral);
  return result;
}

async function prepareFromNetwork(
  kind: ShareEntityKind, identity: ContentShareIdentity, channel: string, messageContext: ShareMessageContext,
  key: string, keys: string[],
): Promise<PreparedContentShare> {
  inFlightKeys.add(key);
  const flight = singleFlight(key, async () => {
    let invoked: { data: CreatedShare | null; error: unknown };
    try {
      invoked = await supabase.functions.invoke<CreatedShare>('shared-card', {
        body: { contract:'content_share_v1', kind, identity, attribution:{ channel }, messageContext },
      });
    } catch (thrown: unknown) {
      throw shareFailure(isNetworkFailure(thrown) ? 'network' : 'unknown');
    }
    const { data, error } = invoked;
    if (!error && data?.shortCode && data?.facts) return { contract: 'content_share_v1' as const, data };
    // The reason travels as a PROPERTY as well as in the message: the sheet reads
    // it with a local pure helper and imports nothing to describe a failure.
    const status = error ? invokeStatus(error) : null;
    throw shareFailure(status === null && isNetworkFailure(error) ? 'network' : reasonForStatus(status));
  });
  // The flight settles on its own even when the sheet stops waiting (B3): a late
  // success still fills the cache, so a Retry tap is instant.
  const settled = flight.then((created) => {
    const result = toPreparedShare(kind, created.data);
    writePreparedCache(keys, { state: 'ready', value: result, expiresAt: Date.now() + PREPARED_SHARE_TTL_MS });
    return result;
  }, (error: unknown) => {
    if ((error as { reason?: unknown } | null)?.reason === 'invalid') {
      writePreparedCache(keys, { state: 'invalid', expiresAt: Date.now() + PREPARED_SHARE_TTL_MS });
    }
    throw error;
  }).finally(() => { inFlightKeys.delete(key); });
  void settled.catch(() => undefined);

  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(shareFailure('timeout')), CONTENT_SHARE_PREPARE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([settled, timeout]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * The one native transport for a prepared share. Delegates to
 * `shareCanonicalFallback` so there is exactly one pair of Share calls to keep
 * correct, and sends the URL and text the adapter derived (#3187).
 */
export async function sharePreparedContent(prepared:PreparedContentShare):Promise<void>{
  await shareCanonicalFallback({ title: prepared.title, url: prepared.url, message: prepared.shareMessage });
}

export async function shareCanonicalFallback(input: { title: string; url: string; message: string }): Promise<void> {
  // Both platforms put the link IN the text. A share target that reads only
  // the text item (the reported iOS paste) would otherwise receive no link.
  const body = input.message.split(input.url).join('').trim();
  const message = body.length > 0 ? `${body}\n${input.url}` : input.url;
  // SHARE-CONTENT-CALL:adapter
  if (Platform.OS === 'android') { await Share.share({ title: input.title, message: input.message.includes(input.url) ? input.message : message }); return; }
  // iOS used to strip the URL out of the text and rely on the separate `url`
  // item alone — which is how a paste arrived with no link at all (#3187).
  // SHARE-CONTENT-CALL:adapter
  await Share.share({ title: input.title, message, url: input.url });
}

export async function shareContent(kind: ShareEntityKind, identity: ContentShareIdentity, channel = 'generic'): Promise<void> {
  // The provider opens synchronously; link and recipient preparation begin only
  // after the sheet is visible. Keep Promise<void> for source compatibility.
  openUnifiedContentShare({ kind, identity });
}
