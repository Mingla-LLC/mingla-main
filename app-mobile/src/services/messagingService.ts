import { supabase } from './supabase';
import { BRAND_REACTION_USER_ID, brandGuestMediaRpcArgs, type BrandGuestMediaArgs } from '../utils/brandGuestMedia';
import { RealtimeChannel } from '@supabase/supabase-js';
import { blockService } from './blockService';
import { getDisplayName } from '../utils/getDisplayName';
import type { MediaViewRow } from '../utils/chatMedia';
import type { GifRef } from '../../../packages/offering-rendering/gif/gifRef.ts';
import type { PlanQuoteSnapshot } from '../types/chatPlans';
import { conversationChannelKey, conversationRealtimeFilter } from '../utils/conversationSubscription';
import type { ChatLiveChange } from '../utils/chatLiveModel';
import { CHAT_LIVE_FLAG, chatLiveFor, notePostgresChatMessage, startChatLive, stopChatLive } from '../utils/chatLive';
import {
  openPrivateChatChannel,
  prepareRealtimeAuth,
  readRealtimeFlag,
  setRealtimeAuthToken,
  subscribeRealtimeTokenRefresh,
  userTopicHub,
  watchPrivateRealtimeSignOut,
} from './privateRealtime';
import { idsStillUnread, MARK_READ_CHUNK } from '../utils/threadModel';
import { markConversationLeft, markConversationRejoined } from '../utils/presenceMembership';
import { announceBrandGuestLeft } from '../utils/brandGuestLeave';
import { UNREAD_MESSAGES_SELECT, applyUnreadFilters, countUnreadRows, parseBrandChatActivityRows, type ChatBrandActivity } from '../components/connections/chatListLoad';
import { parseBrandChatSummary, type BrandChatSummary } from '../components/chat/brandChatBannerModel';
import type { NativeContentCardDescriptorV1, PublicShareDetails, ShareDestination, ShareEntityKind, ShareFactsV1, ShareMediaIdentity } from '@mingla/sharing';

/**
 * ORCH-0667 + ORCH-0685: snapshot payload for shared-card chat messages.
 *
 * Carries every ExpandedCardModal-render-relevant field so chat-shared cards
 * render with ~95% parity to deck-tap cards (per ORCH-0685 DEC-1).
 *
 * EXPLICITLY EXCLUDED — do NOT add `travelTime`, `travelTimeMin`, `distance`,
 * `distanceKm`, `distance_km` or any other recipient-relative field. Sender's
 * value would fabricate for the recipient (Constitution #9 violation).
 * Cross-ref: ORCH-0659/0660 distance/travel-time lesson.
 * Enforced by: invariant I-CHAT-CARDPAYLOAD-NO-RECIPIENT-RELATIVE-FIELDS +
 * CI gate in scripts/ci-check-invariants.sh.
 *
 * SIZE BUDGET: 5KB (preserved from ORCH-0667). Drop order under pressure
 * defined in trimCardPayload below: drop optional rich fields first,
 * essentials never dropped.
 */
export interface LegacyCardPayload {
  // ── REQUIRED ESSENTIALS (never dropped under size pressure) ─────────────
  id: string;                    // place_pool.id — analytics dedup; NOT for refetch
  title: string;                 // hero / bubble title
  category: string | null;       // canonical slug (e.g., 'casual_food'); rendered via getReadableCategoryName at consumer site
  image: string | null;          // primary image URL

  contract?: never;

  // ── ORCH-0685 DEC-1 ADDITIONS — modal-render-relevant ──────────────────
  /** lat/lng pair. Required by ExpandedCardModal weather + busyness + booking fetch gates. */
  location?: { lat: number; lng: number };
  /** Google Place ID. Required by ExpandedCardModal booking dedup. */
  placeId?: string;
  /** Optional explicit icon name; falls back to getCategoryIcon(category) at render. */
  categoryIcon?: string;
  /** Render in CardInfoSection tag chips row. */
  tags?: string[];
  /** Forward-positioned per ORCH-0685.D-5 — modal does not render today; persisted for future enablement. */
  matchFactors?: {
    location: number;
    budget: number;
    category: number;
    time: number;
    popularity: number;
  };
  /** Forward-positioned per ORCH-0685.D-5 — modal does not render today. */
  socialStats?: {
    views: number;
    likes: number;
    saves: number;
    shares?: number;
  };
  /** Phone number for booking + PracticalDetailsSection phone row. */
  phone?: string;
  /** Website URL for booking + PracticalDetailsSection website row. */
  website?: string;
  /** Opening-hours data; multiple legacy shapes per ExpandedCardData. */
  openingHours?:
    | string
    | { open_now?: boolean; weekday_text?: string[] }
    | { openNow?: boolean; periods?: unknown[]; nextOpenTime?: string; nextCloseTime?: string; weekdayDescriptions?: string[] }
    | Record<string, string>
    | null;
  /** Date/time for weather + timeline. ISO string only (Date is not JSON-serializable). */
  selectedDateTime?: string;

  // ── ORCH-0667 ORIGINAL OPTIONAL FIELDS (preserved) ──────────────────────
  images?: string[];             // gallery — drop under pressure
  rating?: number;
  reviewCount?: number;
  priceRange?: string;
  address?: string;
  description?: string;          // capped 500 chars at trim
  highlights?: string[];         // cap 5 × 80 chars at trim
  matchScore?: number;

  // ── ORCH-0908: lock-in metadata (present iff card was shared via lock-and-schedule) ──
  /** Discriminator — when set, MessageBubble + ExpandedCardModal render the locked-in banner + Add-to-Calendar CTA. */
  lockInEvent?: 'card_locked_and_scheduled';
  /** ISO timestamp the card was locked-in for. Mirrors selectedDateTime for ExpandedCardModal time-of-day rendering. */
  scheduledAt?: string;
  /** Locked-in duration in minutes (15-1440). */
  durationMinutes?: number;
  /** Profile UUID of the user who locked the card. Resolved to display name at render time. */
  lockerUserId?: string;
  /** board_saved_cards.id — used to look up calendar_entries for per-viewer "Added ✓" state on the Add-to-Calendar CTA. */
  savedCardId?: string;
  /** collaboration_sessions.id — used for "View session" affordance on the locked card. */
  sessionId?: string;

  // ── ORCH-0910: intent (curated) card fields ───────────────────────────
  /** Card shape discriminator. Absent or 'single' = single-place card; 'curated' = multi-stop intent. */
  cardType?: 'curated' | 'single';
  /** Multi-stop itinerary. Only set when cardType === 'curated'. Trimmed per TrimmedCuratedStop shape. */
  stops?: TrimmedCuratedStop[];
  /** Intent tagline (e.g., "A leisurely museum-to-restaurant evening"). */
  tagline?: string;
  /** Intent total price range — min. */
  totalPriceMin?: number;
  /** Intent total price range — max. */
  totalPriceMax?: number;
  /** #4265: the total has no known max ("$100+") — render "from", never a ceiling. */
  totalPriceOpenEnded?: true;
  /** Intent total estimated duration (all stops + travel). */
  estimatedDurationMinutes?: number;
}

/** #1719 immutable eight-kind Mingla-chat share. All fields are server-built. */
export interface ContentShareCardPayloadV1 {
  contract: 'content_share_card_v1';
  id: string;
  title: string;
  category: string;
  image: string | null;
  shareCode: string;
  shareVersion: number;
  kind: ShareEntityKind;
  facts: ShareFactsV1;
  destination: ShareDestination;
  publicDetails?: PublicShareDetails | null;
  media: ShareMediaIdentity | null;
  senderNote?: string;
  nativeCard?: NativeContentCardDescriptorV1;
}

export type CardPayload = LegacyCardPayload | ContentShareCardPayloadV1;

export function isContentShareCardPayload(payload: CardPayload): payload is ContentShareCardPayloadV1 {
  return payload.contract === 'content_share_card_v1';
}

/**
 * ORCH-0910: minimum viable per-stop fields for an intent card in the 5KB chat payload budget.
 * Stricter subset of CuratedStop — drops imageUrls[1..N] and openingHours to fit.
 * Kept fields are the minimum needed by ExpandedCardModal's curated render branch.
 */
export interface TrimmedCuratedStop {
  stopNumber: number;
  placeName: string;
  placeId: string;
  imageUrl: string | null;
  lat: number;
  lng: number;
  priceLevelLabel: string;
  priceTier: string;
  rating: number;
  /**
   * OPTIONAL, and only ever the stop's REAL value — #1605 P2-4.
   *
   * This was `estimatedDurationMinutes: number` and the trimmer wrote
   * `Number(s.estimatedDurationMinutes) || 45`, so every chat-shared curated
   * stop whose real duration was absent or 0 arrived at the recipient carrying
   * an invented 45 — which `stopMetaText` then renders as "45 min here", a
   * fact about how long to spend somewhere that nobody ever estimated
   * (Constitution 9). It was ALSO the reason the expanded card's own guard
   * could not be honest: `minutes > 0` cannot distinguish an invented 45 from a
   * real one, so the guard's comment claimed a protection the data made
   * impossible. Removing the invention is what makes `> 0` sufficient.
   *
   * Absent stays absent: the key is omitted, the row renders no duration, and
   * the 5KB payload gets marginally smaller.
   */
  estimatedDurationMinutes?: number;
  // Soft fields kept if size budget allows; dropped in order per trimCardPayload.
  stopLabel?: 'Start Here' | 'Then' | 'End With' | 'Explore' | 'Optional';
  placeType?: string;
  aiDescription?: string;
  travelModeFromPreviousStop?: string | null;
  address?: string;
  travelTimeFromPreviousStopMin?: number | null;
}

/**
 * Issue #4114 Wave 7: the media columns of a send, each only when it has a
 * value (so text sends never name them). Dimensions and length are rounded to
 * whole numbers and dropped when out of range.
 */

export function mediaFactsForInsert(options: {
  thumbPath?: string | null;
  durationMs?: number | null;
  width?: number | null;
  height?: number | null;
  albumId?: string | null;
}): Record<string, string | number> {
  const facts: Record<string, string | number> = {};
  const whole = (value: number | null | undefined, max: number): number | null =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? Math.round(value) : null;
  if (options.thumbPath) facts.thumb_path = options.thumbPath;
  const duration = whole(options.durationMs, 3_600_000);
  if (duration !== null) facts.media_duration_ms = duration;
  const width = whole(options.width, 20_000);
  const height = whole(options.height, 20_000);
  if (width && height) {
    facts.media_width = width;
    facts.media_height = height;
  }
  if (options.albumId) facts.media_album_id = options.albumId;
  return facts;
}

export interface DirectMessage {
  id: string;
  conversation_id: string;
  sender_id: string | null;
  content: string;
  message_type: 'text' | 'image' | 'video' | 'file' | 'card' | 'system' | 'plan' | 'gif';
  file_url?: string;
  file_name?: string;
  file_size?: number;
  card_payload?: CardPayload;  // ORCH-0667: present iff message_type = 'card'
  mentions?: Array<MentionEntry | string>;
  card_tags?: CardTagEntry[];
  reply_to_id?: string | null;
  marketing_campaign_id?: string | null;
  /**
   * Issue #4261: the plan this message is about (the plan card itself, or a
   * comment on it). Set by the server trigger, never trusted from the phone.
   */
  plan_id?: string | null;
  /** Issue #4261: the sender's picks on that plan when the comment was sent (server snapshot). */
  plan_quote?: PlanQuoteSnapshot | null;
  /**
   * Issue #4114: id minted by the sending phone before the insert and reused on
   * every retry. The app merges the insert response, the realtime echo and every
   * refresh by `client_id || id`, so one send shows once. NULL for legacy rows and
   * server-written rows (system banners, blasts, RPC inserts).
   */
  client_id?: string | null;
  created_at: string;
  updated_at?: string;
  deleted_at?: string | null;
  /**
   * Issue #4456: set when the message was unsent. 'sender' (its author) and
   * 'admin' (a group admin) leave a placeholder line; every other kind
   * ('host', 'server', 'legacy') stays hidden. The server wipes the content.
   */
  unsent_at?: string | null;
  unsent_by?: string | null;
  unsent_kind?: UnsentKind | null;
  sender_name?: string;
  /** #4187 official team label captured when an Admin sends a program message. */
  sender_display_name_snapshot?: string | null;
  sender_role_snapshot?: string | null;
  /** #4459: 'brand' when the brand team posted in a Guest chat ('guest' otherwise there). */
  sender_kind?: 'guest' | 'brand' | 'system' | null;
  is_read?: boolean;
  isSystem?: boolean;
  /**
   * Issue #4114 Wave 3: every reaction on this message, read in ONE batched
   * query per page (never per message). Absent on realtime rows.
   */
  reactions?: MessageReactionRow[];
  /**
   * Issue #4114 Wave 4: a photo or video each recipient may open once (through
   * the open-view-once edge function). `file_url` holds its storage path.
   */
  view_once?: boolean;
  /** Issue #4114 Wave 4: the view-once file was deleted (everyone opened it, or 14 days passed). */
  view_once_purged_at?: string | null;
  /** Issue #4114 Wave 7: the 480px thumbnail's storage path (ordinary photos and videos; #4969: a PDF's first page). */
  thumb_path?: string | null;
  /** #4969: a GIF's GIPHY reference (message_type 'gif'; never a stored file). */
  gif?: GifRef | null;
  /**
   * #4969 I-4969-CHAT-FILE-CHECKED: a file is 'pending' until the server reads
   * its first bytes; others never receive it until 'ok'. NULL on older files.
   */
  file_check_status?: 'pending' | 'ok' | 'refused' | null;
  /** Issue #4114 Wave 7: a video's length, and the media's dimensions for the card shape. */
  media_duration_ms?: number | null;
  media_width?: number | null;
  media_height?: number | null;
  /** Issue #4114 Wave 7: photos sent together share this id (drawn as one album). */
  media_album_id?: string | null;
  /** Issue #4114 Wave 7 (D18): the video's full file was deleted after 90 days; the thumbnail stays. */
  media_expired_at?: string | null;
  /**
   * Issue #4114 Wave 4: who opened this view-once message — your own row as a
   * recipient, every row as its sender (RLS). Absent on realtime rows.
   */
  media_views?: MediaViewRow[];
}

/** Issue #4456: who removed a message (see DirectMessage.unsent_kind). */
export type UnsentKind = 'sender' | 'admin' | 'host' | 'server' | 'legacy';

/** Issue #4456: the unsent kinds the thread shows as a placeholder line (#4459: + 'host', the brand's removal). */
export const TOMBSTONE_KINDS: readonly UnsentKind[] = ['sender', 'admin', 'host'];

/** Issue #4456: reads keep live messages and placeholder tombstones; other removals stay hidden. */
export const LIVE_OR_TOMBSTONE_FILTER = 'deleted_at.is.null,unsent_kind.in.(sender,admin,host)';

/** Issue #4456: why an unsend did not go through. */
export type UnsendError = 'not_allowed' | 'offline' | 'failed';

export function unsendErrorOf(error: { code?: string; message?: string } | null | undefined): UnsendError {
  const code = error?.code ?? '';
  const message = error?.message ?? '';
  if (code === '42501' || /not_allowed/.test(message)) return 'not_allowed';
  if (/network request failed|failed to fetch|network|timeout|offline/i.test(message)) return 'offline';
  return 'failed';
}

/** Issue #4114 Wave 4: one row of `message_media_views`. */
export type { MediaViewRow };

/** Issue #4114 Wave 3: one row of `direct_message_reactions`. */
export interface MessageReactionRow {
  /** Issue #4114 QA: the row id, so a live DELETE (id only) can be matched. */
  id?: string;
  user_id: string;
  emoji: string;
}

/** #4459: why a brand Guest chat send was refused. */
export type BrandGuestSendError = 'rate_limited' | 'announcements_only' | 'not_member' | 'invalid' | 'failed';

export function brandGuestSendError(error: { code?: string | null; message?: string | null }): BrandGuestSendError {
  const message = error.message ?? '';
  if (error.code === 'PT409' || message.includes('rate_limited')) return 'rate_limited';
  if (message.includes('announcements_only')) return 'announcements_only';
  if (error.code === '42501') return 'not_member';
  if (error.code === '22023') return 'invalid';
  return 'failed';
}

export interface BrandGuestStatus {
  status: 'member' | 'left' | 'removed' | 'not_eligible';
  conversationId: string | null;
  canRejoin: boolean;
}

export interface BrandGuestMember {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  isTeam: boolean;
  shownAsGoing: boolean;
}

export interface BrandGuestMembers {
  total: number;
  members: BrandGuestMember[];
}

export interface RemovedBrandGuestChat {
  brandId: string;
  brandName: string;
  brandSlug: string | null;
  brandLogoUrl: string | null;
  brandAccountId: string | null;
  removedAt: string;
}

export interface BrandGuestChatBrand {
  brandId: string;
  name: string;
  slug: string | null;
  logoUrl: string | null;
  accountId: string | null;
}

export interface MentionEntry {
  userId: string;
  displayName: string;
  startOffset: number;
  endOffset: number;
}

export interface CardTagEntry {
  savedCardId: string;
  cardPayload: LegacyCardPayload;
}

// #4943 B13: the chat live manager's side-by-side counts go to PostHog. postHogService is loaded on
// the first report, not at import: it pulls in the persisted app store, whose hydration write would
// otherwise start a storage timer in every place that merely loads this service.
function reportChatLive(event: string, props: Record<string, string | number>): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { postHogService } = require('./postHogService') as typeof import('./postHogService');
  postHogService.capture(event, props);
}

const COLLAB_TOKEN_USER_ID = '[a-zA-Z0-9_-]+';
// ORCH-1058B: system-ness is now PRIMARILY intrinsic — a collab dead-end banner
// is posted by rpc_post_collab_dead_end_banner as a row with sender_id=NULL AND
// message_type='system', and `enrichMessage`/`enrichMessageRealtime` key
// isSystem off THOSE intrinsic fields first (never off changeable prose). This
// allowlist is now the LEGACY / DEGRADE FALLBACK only: it still matches (a) any
// pre-1058B prose-only row already persisted, and (b) the token-stripped degrade
// `content` mirrored alongside the structured card_payload (so a matched build
// renders clean prose). A future copy change can no longer break system-ness
// (INV-1). EVERY string `buildCollabDeadEndBannerContent` can emit still SHOULD
// match exactly one entry below so the legacy path parses cleanly; parity is
// guarded by app-mobile/__tests__/orch-1058b-system-banner.test.mjs. Labels
// (City/ST, "Getting a fix…") are matched permissively with `.+`; the structure
// + token are anchored.
const COLLAB_DEAD_END_BANNER_PATTERNS = [
  // intersection_empty · single outlier (3+ participants, one too far)
  new RegExp(`^.+ is too far from the group\\.[\\s\\S]*\\[\\[open-prefs:travel:${COLLAB_TOKEN_USER_ID}\\]\\]$`),
  // intersection_empty · waiting (someone's GPS fix hasn't landed yet)
  new RegExp(`^Waiting on .+'s location to land — the deck fills in automatically\\. \\[\\[open-prefs:location:${COLLAB_TOKEN_USER_ID}\\]\\]$`),
  // intersection_empty · different_cities (centers span > SAME_CITY_THRESHOLD_M)
  new RegExp(`^You're in different cities — .+\\. Pick one spot you'll all head to\\. \\[\\[open-prefs:location:${COLLAB_TOKEN_USER_ID}\\]\\]$`),
  // intersection_empty · same_city_tight (one metro, travel ranges don't touch)
  new RegExp(`^So close — you're in the same area but your travel ranges don't touch\\. Bump travel time or distance\\? \\[\\[open-prefs:travel:${COLLAB_TOKEN_USER_ID}\\]\\]$`),
  // no_matching_candidates · GPS-gap (still produced — names + per-id location tokens)
  new RegExp(`^Waiting for .+ to share location\\.[\\s\\S]*\\[\\[open-prefs:location:${COLLAB_TOKEN_USER_ID}\\]\\]`),
  // no_matching_candidates · no categories picked
  /^Nobody has picked categories yet\. \[\[open-prefs:self:categories\]\]$/,
  // no_unswiped_candidates · everything seen
  /^You've all seen everything for now\. \[\[open-dismissed\]\]$/,
  // quorum_not_met · waiting on accepts
  new RegExp(`^Waiting for \\d+ more to accept\\. Pending: .+ \\[\\[compose-mention:${COLLAB_TOKEN_USER_ID}:can_you_tap_accept\\]\\]`),
  // all_pools_exhausted · suggest a later date
  /^You've exhausted today's options\. Try next weekend\? \[\[open-prefs:self:dates\]\]$/,
];

export function isCollabDeadEndBannerMessage(content: unknown): boolean {
  return typeof content === 'string' && COLLAB_DEAD_END_BANNER_PATTERNS.some((pattern) => pattern.test(content));
}

/**
 * ORCH-0667 + ORCH-0685: trim a SavedCardModel to a CardPayload, enforcing
 * the <5KB budget.
 *
 * Drop order under pressure (v3 — extended for ORCH-0685 + ORCH-0910):
 *   matchFactors → socialStats → tags → openingHours → highlights →
 *   description → images → address → tagline → stops[].aiDescription →
 *   stops[].placeType → stops[].travelModeFromPreviousStop →
 *   stops[].stopLabel → stops[].address → stops[].travelTimeFromPreviousStopMin →
 *   tail-end stops
 * Required fields {id, title, category, image} are NEVER dropped.
 * NEW fields with hard render dependencies (location, placeId, categoryIcon)
 * are also never dropped — without them, ExpandedCardModal sections silently
 * skip (defeats the entire ORCH-0685 fix).
 * ORCH-0910: curated cards synthesize top-level image from stops[].imageUrl,
 * preserve cardType + minimum stop shape, and still honor the 5KB budget.
 *
 * FORBIDDEN FIELDS — do NOT extract under any circumstance:
 *   - travelTime, travelTimeMin, distance, distanceKm, distance_km
 *   - These are recipient-relative; sender's value fabricates (Constitution #9).
 *   - Cross-ref: ORCH-0659/0660. Enforced by:
 *     I-CHAT-CARDPAYLOAD-NO-RECIPIENT-RELATIVE-FIELDS (CI-gated).
 */
export function trimCardPayload(card: any): LegacyCardPayload {
  // [ORCH-0685 RC-2 FIX] Required essentials — never dropped, never absent.
  const trimmed: LegacyCardPayload = {
    id: card.id,
    title: card.title || 'Saved experience',
    category: card.category ?? null,
    image: card.image ?? null,
  };

  // [ORCH-0685 DEC-1] Hard-render-dependent additions (never dropped under pressure).
  if (card.location && typeof card.location.lat === 'number' && typeof card.location.lng === 'number') {
    trimmed.location = { lat: card.location.lat, lng: card.location.lng };
  }
  if (typeof card.placeId === 'string' && card.placeId.length > 0) {
    trimmed.placeId = card.placeId;
  }
  if (typeof card.categoryIcon === 'string' && card.categoryIcon.length > 0) {
    trimmed.categoryIcon = card.categoryIcon;
  }

  // [ORCH-0910] Curated card detection + intent-specific fields.
  const isCurated = card.cardType === 'curated' || Array.isArray(card.stops);
  if (isCurated) {
    trimmed.cardType = 'curated';
    if (!trimmed.image) {
      const firstStopImage = card.stops?.find?.((s: any) => typeof s?.imageUrl === 'string' && s.imageUrl.length > 0)?.imageUrl;
      if (firstStopImage) trimmed.image = firstStopImage;
    }
    if (typeof card.tagline === 'string' && card.tagline.length > 0) trimmed.tagline = card.tagline;
    if (typeof card.totalPriceMin === 'number') trimmed.totalPriceMin = card.totalPriceMin;
    if (typeof card.totalPriceMax === 'number') trimmed.totalPriceMax = card.totalPriceMax;
    if (card.totalPriceOpenEnded === true) trimmed.totalPriceOpenEnded = true;
    if (typeof card.estimatedDurationMinutes === 'number') trimmed.estimatedDurationMinutes = card.estimatedDurationMinutes;
    if (Array.isArray(card.stops) && card.stops.length > 0) {
      trimmed.stops = card.stops.map((s: any, idx: number): TrimmedCuratedStop => ({
        stopNumber: typeof s.stopNumber === 'number' ? s.stopNumber : idx + 1,
        placeName: String(s.placeName ?? '').slice(0, 100),
        placeId: String(s.placeId ?? ''),
        imageUrl: typeof s.imageUrl === 'string' && s.imageUrl.length > 0 ? s.imageUrl : null,
        lat: Number(s.lat) || 0,
        lng: Number(s.lng) || 0,
        priceLevelLabel: String(s.priceLevelLabel ?? '').slice(0, 32),
        priceTier: String(s.priceTier ?? ''),
        rating: Number(s.rating) || 0,
        // #1605 P2-4 — the REAL value or nothing. Never `|| 45`; see the field's
        // doc comment on TrimmedCuratedStop.
        estimatedDurationMinutes:
          typeof s.estimatedDurationMinutes === 'number' &&
          Number.isFinite(s.estimatedDurationMinutes) &&
          s.estimatedDurationMinutes > 0
            ? s.estimatedDurationMinutes
            : undefined,
        stopLabel: typeof s.stopLabel === 'string' ? s.stopLabel : undefined,
        placeType: typeof s.placeType === 'string' ? s.placeType.slice(0, 80) : undefined,
        aiDescription: typeof s.aiDescription === 'string' ? s.aiDescription.slice(0, 300) : undefined,
        travelModeFromPreviousStop: typeof s.travelModeFromPreviousStop === 'string' ? s.travelModeFromPreviousStop : null,
        address: typeof s.address === 'string' ? s.address.slice(0, 200) : undefined,
        travelTimeFromPreviousStopMin: typeof s.travelTimeFromPreviousStopMin === 'number' ? s.travelTimeFromPreviousStopMin : null,
      }));
    }
  }

  // [ORCH-0685 DEC-1] Soft-render fields (drop in size-guard order if budget exceeded).
  if (Array.isArray(card.tags) && card.tags.length) {
    trimmed.tags = card.tags
      .slice(0, 10)
      .map((t: any) => String(t).slice(0, 32));
  }
  if (card.matchFactors && typeof card.matchFactors === 'object') {
    const mf = card.matchFactors;
    trimmed.matchFactors = {
      location: Number(mf.location) || 0,
      budget: Number(mf.budget) || 0,
      category: Number(mf.category) || 0,
      time: Number(mf.time) || 0,
      popularity: Number(mf.popularity) || 0,
    };
  }
  if (card.socialStats && typeof card.socialStats === 'object') {
    const ss = card.socialStats;
    trimmed.socialStats = {
      views: Number(ss.views) || 0,
      likes: Number(ss.likes) || 0,
      saves: Number(ss.saves) || 0,
      shares: Number(ss.shares) || 0,
    };
  }
  if (typeof card.phone === 'string' && card.phone.length > 0) trimmed.phone = card.phone;
  if (typeof card.website === 'string' && card.website.length > 0) trimmed.website = card.website;
  if (card.openingHours !== undefined && card.openingHours !== null) {
    trimmed.openingHours = card.openingHours;
  }
  if (card.selectedDateTime instanceof Date) {
    trimmed.selectedDateTime = card.selectedDateTime.toISOString();
  } else if (typeof card.selectedDateTime === 'string' && card.selectedDateTime.length > 0) {
    trimmed.selectedDateTime = card.selectedDateTime;
  }

  // [ORCH-0667 v1 fields — preserved]
  if (Array.isArray(card.images) && card.images.length) {
    trimmed.images = card.images.slice(0, 6);
  }
  if (typeof card.rating === 'number') trimmed.rating = card.rating;
  if (typeof card.reviewCount === 'number') trimmed.reviewCount = card.reviewCount;
  if (card.priceRange) trimmed.priceRange = card.priceRange;
  if (card.address) trimmed.address = card.address;
  if (card.description) {
    trimmed.description = String(card.description).slice(0, 500);
  }
  if (Array.isArray(card.highlights) && card.highlights.length) {
    trimmed.highlights = card.highlights
      .slice(0, 5)
      .map((h: any) => String(h).slice(0, 80));
  }
  if (typeof card.matchScore === 'number') trimmed.matchScore = card.matchScore;

  // ORCH-0685 §6.3 + ORCH-0910 — drop optional fields in reverse priority if over budget.
  // 'location', 'placeId', 'categoryIcon', 'image', 'cardType' are NOT in dropOrder.
  // For curated cards: drop stop-soft-fields BEFORE dropping whole stops.
  const dropOrder: (keyof LegacyCardPayload)[] = [
    'matchFactors',
    'socialStats',
    'tags',
    'openingHours',
    'highlights',
    'description',
    'images',
    'address',
    'tagline',
  ];
  let size = JSON.stringify(trimmed).length;
  for (const key of dropOrder) {
    if (size <= 5120) break;
    delete trimmed[key];
    size = JSON.stringify(trimmed).length;
  }

  // ORCH-0910 — curated-specific drop order on stops[] subfields.
  if (Array.isArray(trimmed.stops) && size > 5120) {
    trimmed.stops = trimmed.stops.map(s => ({ ...s, aiDescription: undefined }));
    size = JSON.stringify(trimmed).length;
  }
  if (Array.isArray(trimmed.stops) && size > 5120) {
    trimmed.stops = trimmed.stops.map(s => ({ ...s, placeType: undefined }));
    size = JSON.stringify(trimmed).length;
  }
  if (Array.isArray(trimmed.stops) && size > 5120) {
    trimmed.stops = trimmed.stops.map(s => ({ ...s, travelModeFromPreviousStop: undefined }));
    size = JSON.stringify(trimmed).length;
  }
  if (Array.isArray(trimmed.stops) && size > 5120) {
    trimmed.stops = trimmed.stops.map(s => ({ ...s, stopLabel: undefined }));
    size = JSON.stringify(trimmed).length;
  }
  if (Array.isArray(trimmed.stops) && size > 5120) {
    trimmed.stops = trimmed.stops.map(s => ({ ...s, address: undefined }));
    size = JSON.stringify(trimmed).length;
  }
  if (Array.isArray(trimmed.stops) && size > 5120) {
    trimmed.stops = trimmed.stops.map(s => ({ ...s, travelTimeFromPreviousStopMin: undefined }));
    size = JSON.stringify(trimmed).length;
  }
  while (Array.isArray(trimmed.stops) && trimmed.stops.length > 1 && size > 5120) {
    trimmed.stops = trimmed.stops.slice(0, -1);
    size = JSON.stringify(trimmed).length;
  }

  return trimmed;
}

export interface Conversation {
  id: string;
  type: 'direct' | 'group';
  name?: string | null;
  session_id?: string | null;
  event_id?: string | null;
  /** #4459: 'brand_guests' is the brand's one Guest chat (brand_id set). */
  linked_entity_type?: 'direct' | 'session' | 'trip' | 'event' | 'brand_guests';
  brand_id?: string | null;
  /** #4187 managed Mingla program thread; absent on every ordinary chat. */
  program_kind?: 'local' | 'creator' | null;
  is_broadcast_only?: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  last_message_at?: string;
  participants: {
    id: string;
    user_id: string;
    joined_at: string;
    last_read_at?: string;
  }[];
  last_message?: DirectMessage;
  unread_count?: number;
}

/** Issue #4114: one page of chat history (newest page first, then older pages on scroll up). */
export const MESSAGE_PAGE_SIZE = 50;

/** Issue #4114: the partial unique index on (conversation_id, client_id) WHERE client_id IS NOT NULL. */
export const MESSAGE_CLIENT_ID_UNIQUE_INDEX = 'messages_unique_client_id_per_conversation';

/**
 * ORCH-0908 / #4459: a row with no sender is a system line, except a brand
 * post in a Guest chat (sender_kind 'brand'), which stores no sender on
 * purpose so guests never learn which team member wrote it.
 */
export function isSystemMessageRow(message: { sender_id?: string | null; sender_kind?: string | null; message_type?: string | null; content?: string | null }): boolean {
  if (message.message_type === 'system') return true;
  if (message.sender_id == null) return message.sender_kind !== 'brand';
  return isCollabDeadEndBannerMessage(message.content ?? '');
}

export class MessagingService {
  private channels: Map<string, RealtimeChannel> = new Map();
  /** #4943 B13: the private conv:<id> side of each conversation channel (by channel name). */
  private privateLive: Map<string, () => void> = new Map();
  private senderProfileCache: Map<string, { name: string; cachedAt: number }> = new Map();
  // Issue #4275: a cold page holds up to 50 rows from one sender; they share one read.
  private senderNameLookups: Map<string, Promise<string>> = new Map();
  // Issue #4275: senders whose last name read failed. A page showing one of them is
  // "degraded", so the open chat's recovery reads it again (same cap and backoff).
  private failedSenderLookups: Set<string> = new Set();
  private static PROFILE_CACHE_TTL = 5 * 60 * 1000; // 5 minutes

  /**
   * Find an existing direct conversation between two users (no friendship gate, no creation).
   * Used for notification deep-links where the conversation is known to exist.
   */
  async findExistingDirectConversation(userId1: string, userId2: string): Promise<{ conversation: Conversation | null; error: string | null }> {
    try {
      const { data: user1Convs, error: u1Err } = await supabase
        .from('conversation_participants')
        .select('conversation_id')
        .eq('user_id', userId1);
      if (u1Err) throw u1Err;
      if (!user1Convs || user1Convs.length === 0) {
        return { conversation: null, error: null };
      }

      const { data: user2Convs, error: u2Err } = await supabase
        .from('conversation_participants')
        .select('conversation_id')
        .in('conversation_id', user1Convs.map(c => c.conversation_id))
        .eq('user_id', userId2);
      if (u2Err) throw u2Err;

      if (user2Convs && user2Convs.length > 0) {
        for (const participant of user2Convs) {
          const { data: conv } = await supabase
            .from('conversations')
            .select('id, type')
            .eq('id', participant.conversation_id)
            .eq('type', 'direct')
            .single();
          if (conv) {
            return await this.getConversation(conv.id, userId1);
          }
        }
      }

      return { conversation: null, error: null };
    } catch (error: any) {
      console.error('Error finding existing conversation:', error);
      return { conversation: null, error: error.message };
    }
  }

  /**
   * @deprecated Use ensureConversation() + sendFirstMessage() instead (ORCH-0436).
   * This method creates conversations eagerly (on chat open), causing ghost conversations.
   * Kept for backward compatibility — callers should migrate to the new pattern.
   */
  async getOrCreateDirectConversation(userId1: string, userId2: string): Promise<{ conversation: Conversation | null; error: string | null }> {
    try {
      // Check if there's a block between users before creating/returning conversation
      const hasBlock = await blockService.hasBlockBetween(userId2);
      if (hasBlock) {
        return { conversation: null, error: 'Cannot message this user' };
      }

      // Check friendship or pairing before allowing conversation.
      // DM is gated to friends and paired users only (ORCH-0356).
      const { data: friendship } = await supabase
        .from('friends')
        .select('id')
        .or(`and(user_id.eq.${userId1},friend_user_id.eq.${userId2}),and(user_id.eq.${userId2},friend_user_id.eq.${userId1})`)
        .eq('status', 'accepted')
        .limit(1);

      const sortedIds = [userId1, userId2].sort();
      const { data: pairing } = await supabase
        .from('pairings')
        .select('id')
        .eq('user_a_id', sortedIds[0])
        .eq('user_b_id', sortedIds[1])
        .limit(1);

      const isFriendOrPaired = (friendship && friendship.length > 0) || (pairing && pairing.length > 0);
      if (!isFriendOrPaired) {
        return { conversation: null, error: 'You must be friends to message this person' };
      }

      // Get all conversations where user1 is a participant
      const { data: user1Conversations, error: user1Error } = await supabase
        .from('conversation_participants')
        .select('conversation_id')
        .eq('user_id', userId1);

      if (user1Error) throw user1Error;

      if (!user1Conversations || user1Conversations.length === 0) {
        // No conversations for user1, create new one
        return await this.createNewConversation(userId1, userId2);
      }

      const conversationIds = user1Conversations.map(c => c.conversation_id);

      // Check if any of these conversations also has userId2 and is a direct conversation
      const { data: user2Conversations, error: user2Error } = await supabase
        .from('conversation_participants')
        .select('conversation_id')
        .in('conversation_id', conversationIds)
        .eq('user_id', userId2);

      if (user2Error) throw user2Error;

      // Find conversation that both users participate in and is direct type
      if (user2Conversations && user2Conversations.length > 0) {
        for (const participant of user2Conversations) {
          const { data: conv } = await supabase
            .from('conversations')
            .select('id, type')
            .eq('id', participant.conversation_id)
            .eq('type', 'direct')
            .single();

          if (conv) {
            const conversation = await this.getConversation(conv.id, userId1);
            return conversation;
          }
        }
      }

      // No existing direct conversation found, create new one
      return await this.createNewConversation(userId1, userId2);
    } catch (error: any) {
      console.error('Error getting or creating conversation:', error);
      return { conversation: null, error: error.message };
    }
  }

  /**
   * Create a new conversation between two users
   */
  private async createNewConversation(userId1: string, userId2: string): Promise<{ conversation: Conversation | null; error: string | null }> {
    try {
      const { data: newConversation, error: createError } = await supabase
        .from('conversations')
        .insert({
          type: 'direct',
          created_by: userId1,
        })
        .select()
        .single();

      if (createError) throw createError;

      // Add both participants
      const { error: participantError } = await supabase
        .from('conversation_participants')
        .insert([
          { conversation_id: newConversation.id, user_id: userId1 },
          { conversation_id: newConversation.id, user_id: userId2 },
        ]);

      if (participantError) throw participantError;

      const conversation = await this.getConversation(newConversation.id, userId1);
      return conversation;
    } catch (error: any) {
      console.error('Error creating conversation:', error);
      return { conversation: null, error: error.message };
    }
  }

  /**
   * ORCH-0436: Atomic find-or-create via database RPC.
   * Does NOT create ghost conversations — only called when a message is about to be sent.
   */
  async ensureConversation(userId1: string, userId2: string): Promise<{
    conversationId: string | null;
    error: string | null;
  }> {
    try {
      // Block check first
      const isBlocked = await blockService.hasBlockBetween(userId2);
      if (isBlocked) return { conversationId: null, error: 'Cannot message this user' };

      // Atomic find-or-create via RPC (single transaction, no race condition)
      const { data, error } = await supabase.rpc('get_or_create_direct_conversation', {
        p_user1_id: userId1,
        p_user2_id: userId2,
      });

      if (error) return { conversationId: null, error: error.message };
      return { conversationId: data as string, error: null };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : 'Failed to ensure conversation';
      console.error('[messagingService] ensureConversation failed:', error);
      return { conversationId: null, error: msg };
    }
  }

  /**
   * ORCH-0436: Create conversation AND send first message in one flow.
   * Used when currentConversationId is null (new chat, no prior conversation).
   */
  async sendFirstMessage(
    senderId: string,
    recipientId: string,
    content: string,
    messageType: 'text' | 'image' | 'video' | 'file' = 'text',
    fileUrl?: string,
    fileName?: string,
    fileSize?: number,
    replyToId?: string
  ): Promise<{
    conversationId: string | null;
    message: DirectMessage | null;
    error: string | null;
  }> {
    const { conversationId, error: convError } = await this.ensureConversation(senderId, recipientId);
    if (convError || !conversationId) {
      return { conversationId: null, message: null, error: convError || 'Failed to create conversation' };
    }

    const { message, error: sendError } = await this.sendMessage(
      conversationId, senderId, content, messageType, fileUrl, fileName, fileSize, replyToId
    );

    return { conversationId, message, error: sendError };
  }

  /**
   * Get a conversation by ID
   */
  async getConversation(conversationId: string, userId: string): Promise<{ conversation: Conversation | null; error: string | null }> {
    try {
      const { data, error } = await supabase
        .from('conversations')
        .select(`
          *,
          participants:conversation_participants(*),
          messages:messages(*)
        `)
        .eq('id', conversationId)
        .single();

      if (error) throw error;

      if (!data) {
        return { conversation: null, error: 'Conversation not found' };
      }

      // Get last message
      const { data: lastMessageData } = await supabase
        .from('messages')
        .select('*')
        .eq('conversation_id', conversationId)
        .or(LIVE_OR_TOMBSTONE_FILTER)
        .order('created_at', { ascending: false })
        .limit(1)
        .single();

      // Get unread count - messages not sent by user and not read by user
      const { data: unreadMessages } = await supabase
        .from('messages')
        .select('id')
        .eq('conversation_id', conversationId)
        .neq('sender_id', userId)
        .is('deleted_at', null);

      let unreadCount = 0;
      if (unreadMessages && unreadMessages.length > 0) {
        const messageIds = unreadMessages.map(m => m.id);
        const { data: readMessages } = await supabase
          .from('message_reads')
          .select('message_id')
          .in('message_id', messageIds)
          .eq('user_id', userId);

        const readMessageIds = new Set(readMessages?.map(r => r.message_id) || []);
        unreadCount = messageIds.filter(id => !readMessageIds.has(id)).length;
      }

      const conversation: Conversation = {
        ...data,
        last_message: lastMessageData ? await this.enrichMessage(lastMessageData, userId) : undefined,
        unread_count: unreadCount,
      };

      return { conversation, error: null };
    } catch (error: any) {
      console.error('Error getting conversation:', error);
      return { conversation: null, error: error.message };
    }
  }

  /**
   * Issue #4265: warms the sender-name cache from a profiles read the caller
   * already made (the Chats list's single profiles read).
   */
  rememberSenderProfiles(
    profiles: ReadonlyArray<{ id: string; display_name?: string | null; username?: string | null; first_name?: string | null; last_name?: string | null }>,
  ): void {
    for (const p of profiles) {
      this.rememberSenderName(p.id, getDisplayName(p, 'Unknown'));
    }
  }

  /**
   * Issue #4275: every write of a sender's name goes through here. A stored answer
   * also ends that sender's failure mark, or a fresh cache (no lookup runs) would
   * keep every page with their rows "degraded" and spend recovery's retries for nothing.
   */
  private rememberSenderName(senderId: string, name: string): void {
    this.senderProfileCache.set(senderId, { name, cachedAt: Date.now() });
    this.failedSenderLookups.delete(senderId);
  }

  /**
   * Issue #4435: a name this phone already resolved for someone (a past
   * sender), or null. Used to label a removed member "(left)" on a locked plan
   * without a new read.
   */
  cachedSenderName(senderId: string): string | null {
    const name = this.senderProfileCache.get(senderId)?.name ?? null;
    return name && name !== 'Unknown' ? name : null;
  }

  /** Issue #4275: sign-out. Names, lookups in flight and failure marks belonged to that account. */
  clearSenderNames(): void {
    this.senderProfileCache.clear();
    this.senderNameLookups.clear();
    this.failedSenderLookups.clear();
  }

  /**
   * Get all conversations for a user
   */
  async getConversations(
    userId: string,
    options: { deferSenderProfiles?: boolean } = {},
  ): Promise<{ conversations: Conversation[]; error: string | null }> {
    try {
      // ORCH-0901: Two-level RLS-filtered fetch. Do NOT re-introduce per-conversation
      // loops with await supabase.from(...) here — verified by orch-0901-regression-check.mjs
      // and locked by SPEC_ORCH-0901 §3.1. Re-introducing the legacy 2+5N pattern will
      // fail CI.
      //
      // Level 1 (parallel via Promise.all):
      //   Q1: conversations + participants + last-message (with embedded read_status).
      //   Q2: unread-count helper across all the user's non-self / NULL-sender messages.
      //       Uses .or() to defeat the .neq() nullable-column footgun (see
      //       feedback_supabase_neq_null.md) so post-ORCH-0898 NULL-sender system
      //       messages correctly count as unread.
      // Level 2:
      //   Q3: batch profile fetch for unique last-message senders (warms cache).
      //
      // Total: ≤2 sequential Supabase round-trips on cold-load.

      // #668: support threads live in the shared chat system but belong on the
      // business support inbox only — mirror useNotifications' business.% exclusion.
      const accessPromise = supabase.rpc('list_connection_conversation_access');
      const conversationsPromise = supabase
        .from('conversations')
        .select(`
          *,
          participants:conversation_participants(id, conversation_id, user_id, joined_at, last_read_at),
          last_message:messages(
            id, conversation_id, sender_id, content, message_type,
            file_url, file_name, file_size, card_payload, reply_to_id,
            plan_id, plan_quote,
            marketing_campaign_id, sender_display_name_snapshot, sender_role_snapshot, sender_kind,
            created_at, updated_at, deleted_at, unsent_at, unsent_by, unsent_kind,
            read_status:message_reads(user_id)
          )
        `)
        // #668: support threads belong on the business support inbox only.
        // #4459: the retired per-listing event and trip chats are never listed
        // (the brand Guest chat replaced them; Explorer used to fold them).
        .not('linked_entity_type', 'in', '(support,event,trip)')
        // Issue #4456: an unsent last message shows its unsent line (D5).
        .or(LIVE_OR_TOMBSTONE_FILTER, { referencedTable: 'last_message' })
        .order('last_message_at', { ascending: false, nullsFirst: false })
        .order('created_at', { referencedTable: 'last_message', ascending: false })
        .limit(1, { referencedTable: 'last_message' });

      // Issue #4265: only the messages I have NOT read come back (server-side
      // anti-join, same unread rule — see chatListLoad.applyUnreadFilters);
      // this used to download every message anyone else ever sent me.
      const unreadPromise = applyUnreadFilters(
        supabase.from('messages').select(UNREAD_MESSAGES_SELECT),
        userId,
        {
          or: (query, filters) => query.or(filters),
          isNull: (query, column) => query.is(column, null),
          eq: (query, column, value) => query.eq(column, value),
        },
      );

      const [accessResult, conversationsResult, unreadResult] = await Promise.all([
        accessPromise,
        conversationsPromise,
        unreadPromise,
      ]);

      if (accessResult.error) throw accessResult.error;
      if (conversationsResult.error) throw conversationsResult.error;
      if (unreadResult.error) throw unreadResult.error;

      // Issue #4114: the access RPC also carries this member's private pin and
      // mark-unread state (conversation_participant_lifecycle), so the list gets
      // them with no extra round trip.
      type AccessRow = {
        conversation_id: string;
        archived_at: string | null;
        pinned_at?: string | null;
        marked_unread_at?: string | null;
        live_session_id?: string | null;
        live_session_status?: string | null;
      };
      const accessRows = (accessResult.data ?? []) as AccessRow[];
      const accessByConversation = new Map(
        accessRows.map((row) => [row.conversation_id, row.archived_at]),
      );
      const listStateByConversation = new Map(
        accessRows.map((row) => [
          row.conversation_id,
          {
            pinned_at: row.pinned_at ?? null,
            marked_unread_at: row.marked_unread_at ?? null,
            // Issue #4114 Wave 5: the chat's live collab, from the same RPC
            // (no extra list query).
            live_session_id: row.live_session_id ?? null,
            live_session_status: row.live_session_status ?? null,
          },
        ]),
      );

      const unreadByConv = countUnreadRows(unreadResult.data);

      const senderIds = new Set<string>();
      for (const conv of conversationsResult.data || []) {
        if (!accessByConversation.has(conv.id)) continue;
        const raw = Array.isArray((conv as any).last_message)
          ? (conv as any).last_message[0]
          : (conv as any).last_message;
        if (raw?.sender_id) senderIds.add(raw.sender_id);
      }
      // Issue #4265: the Chats list reads sender profiles in its one profiles
      // read (participants ∪ senders ∪ inviters) and hands them back through
      // rememberSenderProfiles, so it skips this extra round trip.
      if (senderIds.size > 0 && !options.deferSenderProfiles) {
        const { data: profiles } = await supabase
          .from('profiles')
          .select('id, display_name, username, first_name, last_name')
          .in('id', Array.from(senderIds));
        for (const p of profiles || []) {
          const name = getDisplayName(p, 'Unknown');
          this.rememberSenderName(p.id, name);
        }
      }

      const conversations: Conversation[] = [];
      for (const conv of conversationsResult.data || []) {
        if (!accessByConversation.has(conv.id)) continue;
        const lastMessageRaw = Array.isArray((conv as any).last_message)
          ? (conv as any).last_message[0]
          : (conv as any).last_message;
        let lastMessage: DirectMessage | undefined;
        if (lastMessageRaw) {
          const reads = (lastMessageRaw.read_status || []) as Array<{ user_id: string }>;
          const cachedSender = lastMessageRaw.sender_id
            ? this.senderProfileCache.get(lastMessageRaw.sender_id)
            : null;
          const senderName = lastMessageRaw.sender_display_name_snapshot
            ?? cachedSender?.name
            ?? (lastMessageRaw.sender_id ? 'Unknown' : 'Deleted User');
          const { read_status, ...messageFields } = lastMessageRaw as any;
          lastMessage = {
            ...messageFields,
            sender_name: senderName,
            is_read: reads.some((r) => r.user_id === userId),
          };
        }

        conversations.push({
          id: conv.id,
          type: (conv as any).type,
          name: (conv as any).name ?? null,
          session_id: (conv as any).session_id ?? null,
          event_id: (conv as any).event_id ?? null,
          linked_entity_type: (conv as any).linked_entity_type ?? undefined,
          brand_id: (conv as any).brand_id ?? null,
          program_kind: (conv as any).program_kind ?? null,
          is_broadcast_only: Boolean((conv as any).is_broadcast_only),
          created_by: (conv as any).created_by,
          created_at: conv.created_at,
          updated_at: (conv as any).updated_at,
          last_message_at: (conv as any).last_message_at,
          participants: (conv as any).participants || [],
          last_message: lastMessage,
          unread_count: unreadByConv.get(conv.id) || 0,
          archived_at: accessByConversation.get(conv.id) ?? null,
          pinned_at: listStateByConversation.get(conv.id)?.pinned_at ?? null,
          marked_unread_at: listStateByConversation.get(conv.id)?.marked_unread_at ?? null,
          live_session_id: listStateByConversation.get(conv.id)?.live_session_id ?? null,
          live_session_status: listStateByConversation.get(conv.id)?.live_session_status ?? null,
        } as Conversation & {
          archived_at: string | null;
          pinned_at: string | null;
          marked_unread_at: string | null;
          live_session_id: string | null;
          live_session_status: string | null;
        });
      }

      return { conversations, error: null };
    } catch (error: any) {
      console.error('Error getting conversations:', error);
      return { conversations: [], error: error.message };
    }
  }

  /**
   * Get messages for a conversation
   */
  /**
   * Get one page of messages for a conversation, oldest first.
   *
   * Issue #4114: `before` pages backwards from a created_at cursor (the oldest
   * timestamp already on screen). The cursor is INCLUSIVE (`lte`) so messages
   * that share the boundary timestamp are never skipped; the caller's
   * `mergeMessages` drops the repeats by id. `hasMore` is true when the page came
   * back full, i.e. there may be older messages to load.
   *
   * Issue #4114 Wave 6: a brand channel passes all of its event chats' ids and
   * gets ONE page across them (`.in('conversation_id', ids)`, same cursor);
   * each row keeps its own conversation_id.
   */
  async getMessages(
    conversationId: string | readonly string[],
    userId: string,
    limit: number = MESSAGE_PAGE_SIZE,
    before?: string,
  ): Promise<{ messages: DirectMessage[]; error: string | null; hasMore: boolean; degraded?: boolean }> {
    try {
      const ids = typeof conversationId === 'string' ? [conversationId] : Array.from(new Set(conversationId));
      if (ids.length === 0) return { messages: [], error: null, hasMore: false };
      const base = supabase.from('messages').select('*');
      // Issue #4456: unsent messages come back as placeholders (content wiped
      // by the server), so the thread and the merge keep the line.
      let query = (ids.length === 1 ? base.eq('conversation_id', ids[0]) : base.in('conversation_id', ids))
        .or(LIVE_OR_TOMBSTONE_FILTER);
      if (before) query = query.lte('created_at', before);
      const { data, error } = await query
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(limit);

      if (error) throw error;

      // Issue #4275: sender names per row, read status in ONE read for the page.
      // It used to be one `.single()` per message, up to 50 requests a page, each
      // answering 406 when there was no read row. Recovery reads this on every
      // reconnect, so it must be cheap.
      const senderEnriched = await Promise.all(
        (data || []).map(msg => this.enrichMessageRealtime(msg))
      );
      const readIds = await this.getReadMessageIds(senderEnriched.map((msg) => msg.id), userId);
      const enrichedMessages = senderEnriched.map((msg) => ({ ...msg, is_read: readIds.has(msg.id) }));
      // Issue #4114 Wave 3: one reactions read for the whole page.
      const reactionsByMessage = await this.getReactionsForMessages(enrichedMessages.map((msg) => msg.id));
      // Issue #4114 Wave 4: one read of who opened the page's view-once messages.
      const viewsByMessage = await this.getMediaViewsForMessages(
        enrichedMessages.filter((msg) => msg.view_once === true).map((msg) => msg.id),
      );
      const withReactions = enrichedMessages.map((msg) => ({
        ...msg,
        reactions: reactionsByMessage.get(msg.id) ?? [],
        ...(msg.view_once === true ? { media_views: viewsByMessage.get(msg.id) ?? [] } : {}),
      }));

      // Issue #4275: true when a row's sender name could not be read, so it shows a
      // fallback. The rows are still good; the caller decides whether to read again.
      const degraded = (data || []).some((msg: { sender_id?: string | null; sender_display_name_snapshot?: unknown }) =>
        !(typeof msg.sender_display_name_snapshot === 'string' && msg.sender_display_name_snapshot.trim()) &&
        !!msg.sender_id && this.failedSenderLookups.has(msg.sender_id));

      return { messages: withReactions.reverse(), error: null, hasMore: (data?.length ?? 0) >= limit, degraded };
    } catch (error: any) {
      console.error('Error getting messages:', error);
      return { messages: [], error: error.message, hasMore: false };
    }
  }

  /**
   * Issue #4275: which of a page of messages this user has read, in one query.
   * A read failure warns and treats them all as unread, the same outcome each
   * per-message read had on failure.
   */
  private async getReadMessageIds(messageIds: string[], userId: string): Promise<Set<string>> {
    if (messageIds.length === 0) return new Set();
    const { data, error } = await supabase
      .from('message_reads')
      .select('message_id')
      .eq('user_id', userId)
      .in('message_id', messageIds);
    if (error) {
      console.warn('[messagingService] read status read failed; page shows as unread', error);
      return new Set();
    }
    return new Set((data ?? []).map((row: { message_id: string }) => row.message_id));
  }

  /**
   * Issue #4114 Wave 3: every reaction on a page of messages in one query
   * (`.in('message_id', ids)`). A read failure returns an empty map and logs;
   * the messages still render, just without their pills, until the next read.
   */
  async getReactionsForMessages(messageIds: string[]): Promise<Map<string, MessageReactionRow[]>> {
    const byMessage = new Map<string, MessageReactionRow[]>();
    const ids = messageIds.filter((id) => !!id && !id.startsWith('temp-'));
    if (ids.length === 0) return byMessage;
    const { data, error } = await supabase
      .from('direct_message_reactions')
      .select('id, message_id, user_id, emoji, created_at')
      .in('message_id', ids)
      .order('created_at', { ascending: true });
    if (error) {
      console.warn('[messagingService] reactions read failed; pills hidden until the next read', error);
      return byMessage;
    }
    for (const row of (data ?? []) as Array<{ id: string; message_id: string; user_id: string; emoji: string }>) {
      const list = byMessage.get(row.message_id) ?? [];
      list.push({ id: row.id, user_id: row.user_id, emoji: row.emoji });
      byMessage.set(row.message_id, list);
    }
    // #4931 G2: in a brand Guest chat the brand reacts as itself (no person).
    // RLS returns rows only for chats the reader is in; other chats have none.
    const { data: brandRows, error: brandError } = await supabase
      .from('brand_guest_brand_reactions')
      .select('message_id, emoji')
      .in('message_id', ids);
    if (brandError) {
      console.warn('[messagingService] brand reactions read failed; brand pills hidden until the next read', brandError);
      return byMessage;
    }
    for (const row of (brandRows ?? []) as Array<{ message_id: string; emoji: string }>) {
      const list = byMessage.get(row.message_id) ?? [];
      list.push({ id: `brand:${row.message_id}:${row.emoji}`, user_id: BRAND_REACTION_USER_ID, emoji: row.emoji });
      byMessage.set(row.message_id, list);
    }
    return byMessage;
  }

  /**
   * Issue #4114 Wave 4: who opened a page of view-once messages, in one query.
   * RLS returns your own rows and, for messages you sent, everyone's. A read
   * failure logs and returns an empty map (the bubble shows "not opened yet"
   * until the next read; the server still refuses a second open).
   */
  async getMediaViewsForMessages(messageIds: string[]): Promise<Map<string, MediaViewRow[]>> {
    const byMessage = new Map<string, MediaViewRow[]>();
    const ids = messageIds.filter((id) => !!id && !id.startsWith('temp-'));
    if (ids.length === 0) return byMessage;
    const { data, error } = await supabase
      .from('message_media_views')
      .select('message_id, user_id, viewed_at')
      .in('message_id', ids);
    if (error) {
      console.warn('[messagingService] view-once opens read failed', error);
      return byMessage;
    }
    for (const row of (data ?? []) as Array<{ message_id: string; user_id: string; viewed_at: string }>) {
      const list = byMessage.get(row.message_id) ?? [];
      list.push({ user_id: row.user_id, viewed_at: row.viewed_at });
      byMessage.set(row.message_id, list);
    }
    return byMessage;
  }

  /**
   * Issue #4456: unsend your own messages for everyone, or (a friend group's
   * admin) remove someone else's. One to ten ids from one chat: an album is
   * one call. The server wipes each message into a tombstone; the realtime
   * UPDATE turns it into the unsent line on every phone. No time limit.
   */
  async unsendMessages(messageIds: readonly string[]): Promise<{ unsent: string[]; kind: 'sender' | 'admin' | null; error: UnsendError | null }> {
    const ids = [...new Set(messageIds)].filter(Boolean);
    if (ids.length === 0) return { unsent: [], kind: null, error: 'failed' };
    try {
      const { data, error } = await supabase.rpc('unsend_messages', { p_message_ids: ids });
      if (error) {
        console.warn('[messagingService] unsend failed', error.code ?? error.message);
        return { unsent: [], kind: null, error: unsendErrorOf(error) };
      }
      const result = (data ?? {}) as { unsent?: string[]; kind?: 'sender' | 'admin' };
      return { unsent: result.unsent ?? ids, kind: result.kind ?? null, error: null };
    } catch (error: unknown) {
      console.warn('[messagingService] unsend threw', error);
      return { unsent: [], kind: null, error: unsendErrorOf(error as { message?: string }) };
    }
  }

  /**
   * Issue #4456: Delete for me. Hides messages from this person only, on every
   * phone they sign in on (message_hidden_for). Undo calls unhideMessagesForMe.
   */
  async hideMessagesForMe(messageIds: readonly string[]): Promise<{ error: string | null }> {
    const ids = [...new Set(messageIds)].filter(Boolean);
    if (ids.length === 0) return { error: null };
    try {
      const { error } = await supabase.rpc('hide_messages_for_me', { p_message_ids: ids });
      if (error) throw error;
      return { error: null };
    } catch (error: unknown) {
      console.warn('[messagingService] delete for me failed', error);
      return { error: (error as { message?: string })?.message ?? 'hide_failed' };
    }
  }

  async unhideMessagesForMe(messageIds: readonly string[]): Promise<{ error: string | null }> {
    const ids = [...new Set(messageIds)].filter(Boolean);
    if (ids.length === 0) return { error: null };
    try {
      const { error } = await supabase.rpc('unhide_messages_for_me', { p_message_ids: ids });
      if (error) throw error;
      return { error: null };
    } catch (error: unknown) {
      console.warn('[messagingService] undo delete for me failed', error);
      return { error: (error as { message?: string })?.message ?? 'unhide_failed' };
    }
  }

  /**
   * Issue #4114 Wave 3: photos, videos and cards shared in one chat, newest
   * first, for the chat's "Photos, videos and cards" sheet.
   */
  async getConversationMedia(
    conversationId: string,
    limit: number = 60,
  ): Promise<{ items: DirectMessage[]; error: string | null }> {
    try {
      const { data, error } = await supabase
        .from('messages')
        .select('*')
        .eq('conversation_id', conversationId)
        .in('message_type', ['image', 'video', 'card'])
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(limit);
      if (error) throw error;
      // Issue #4114 Wave 4: view-once items never appear in the shared media grid.
      const items = ((data ?? []) as DirectMessage[]).filter((item) => item.view_once !== true);
      return { items, error: null };
    } catch (error: any) {
      console.error('Error loading chat media:', error);
      return { items: [], error: error?.message ?? 'media_failed' };
    }
  }

  /**
   * Issue #4114 Wave 3: mute or unmute one group chat for this member
   * (`conversation_participants.notifications_muted`, which notify-message
   * honours). RLS limits the update to the member's own row.
   */
  async setConversationMuted(conversationId: string, userId: string, muted: boolean): Promise<{ error: string | null }> {
    try {
      const { error } = await supabase
        .from('conversation_participants')
        .update({ notifications_muted: muted })
        .eq('conversation_id', conversationId)
        .eq('user_id', userId);
      if (error) throw error;
      return { error: null };
    } catch (error: any) {
      console.error('Error updating chat mute:', error);
      return { error: error?.message ?? 'mute_failed' };
    }
  }

  /**
   * Fetch a single message by ID (for resolving reply-to references outside the loaded window)
   */
  async getMessageById(messageId: string, userId: string): Promise<{ message: DirectMessage | null; error: string | null }> {
    try {
      const { data, error } = await supabase
        .from('messages')
        .select('*')
        .eq('id', messageId)
        .or(LIVE_OR_TOMBSTONE_FILTER)
        .single();

      if (error) {
        if (error.code === 'PGRST116') {
          // Not found or deleted
          return { message: null, error: null };
        }
        throw error;
      }

      const enriched = await this.enrichMessage(data, userId);
      return { message: enriched, error: null };
    } catch (error: any) {
      console.error('Error getting message by ID:', error);
      return { message: null, error: error.message };
    }
  }

  /**
   * Send a message
   */
  async sendMessage(
    conversationId: string,
    senderId: string,
    content: string,
    messageType: 'text' | 'image' | 'video' | 'file' | 'card' | 'gif' = 'text',
    fileUrl?: string,
    fileName?: string,
    fileSize?: number,
    replyToId?: string,
    mentions: MentionEntry[] = [],
    cardTags: CardTagEntry[] = [],
    clientId?: string,
    options: {
      viewOnce?: boolean;
      /** Issue #4114 Wave 7: thumbnail path, media facts and album id (only sent when present). */
      thumbPath?: string | null;
      durationMs?: number | null;
      width?: number | null;
      height?: number | null;
      albumId?: string | null;
      /**
       * Issue #4261: a comment on a deck match (it has no plan message to
       * reply to). The server keeps it only for a plan in this chat; a reply
       * to a plan card needs nothing here (the trigger derives it).
       */
      planId?: string | null;
      /** #4969: a GIF's GIPHY reference (message_type 'gif'). */
      gif?: GifRef | null;
    } = {},
  ): Promise<{ message: DirectMessage | null; error: string | null }> {
    try {
      const validatedMentions = this.validateMentionEntries(mentions);
      const validatedCardTags = this.validateCardTagEntries(cardTags);

      // Note: Server-side RLS will also enforce block check, but this provides faster feedback
      let { data, error } = await supabase
        .from('messages')
        .insert({
          conversation_id: conversationId,
          sender_id: senderId,
          content,
          message_type: messageType,
          file_url: fileUrl,
          file_name: fileName,
          file_size: fileSize,
          mentions: validatedMentions,
          card_tags: validatedCardTags,
          ...(replyToId ? { reply_to_id: replyToId } : {}),
          ...(clientId ? { client_id: clientId } : {}),
          // Issue #4114 Wave 4: only sent when true, so ordinary sends never name the column.
          ...(options.viewOnce === true ? { view_once: true } : {}),
          ...(options.planId ? { plan_id: options.planId } : {}),
          // #4969 I-4969-GIF-BY-REFERENCE: only the reference is stored.
          ...(messageType === 'gif' && options.gif ? { gif: options.gif } : {}),
          ...mediaFactsForInsert(options),
        })
        .select()
        .single();

      // Issue #4114: idempotent send. A retry reuses the same client_id; if the
      // first attempt already landed (its response was lost), the partial unique
      // index refuses the second insert with 23505 and we return the row that is
      // already there instead of inserting a copy. PostgREST upsert cannot target
      // a partial index, so the conflict is caught and the row selected here.
      if (error && clientId && error.code === '23505') {
        const existing = await supabase
          .from('messages')
          .select('*')
          .eq('conversation_id', conversationId)
          .eq('client_id', clientId)
          .eq('sender_id', senderId)
          .maybeSingle();
        if (existing.error) throw existing.error;
        if (!existing.data) {
          // The index refused the insert but the row is not ours or not readable.
          throw new Error('Message was refused as a duplicate but the original could not be found');
        }
        data = existing.data;
        error = null;
      }

      if (error) {
        // RLS violation (42501): either a block (DM context) OR broadcast-only enforcement
        // (Tr6 trip context — ORCH-0898 messages_broadcast_only_enforcement RESTRICTIVE policy).
        // Disambiguate via a follow-up read of the conversation row to surface the right toast.
        if (error.code === '42501' || error.message?.includes('policy')) {
          const broadcastErrorText = await this.translateInsertRlsError(conversationId);
          return { message: null, error: broadcastErrorText };
        }
        throw error;
      }

      const enrichedMessage = await this.enrichMessage(data, senderId);

      // Send notifications to recipients (non-blocking). Mentioned recipients get the
      // higher-priority mention notification only; everyone else receives the normal
      // message notification. This prevents duplicate push rows for one message.
      // A retry that found its first attempt already stored (23505 above) still
      // notifies: the first attempt may have died before its push went out. Every
      // push carries the message id and notify-message keys DM pushes on it, so
      // a retry never sends a second push for the same message.
      // #4969 I-4969-CHECKED-FILE-ANNOUNCED: a file is hidden from everyone
      // else until the server checks it, so it is announced (push and
      // broadcast) by the server when it turns ok, never here.
      if (messageType !== 'file') {
        this.sendPartitionedMessageNotifications(
          conversationId,
          senderId,
          enrichedMessage,
          validatedMentions,
        ).catch(err => console.error('Error sending notifications:', err));
      }

      return { message: enrichedMessage, error: null };
    } catch (error: any) {
      console.error('Error sending message:', error);
      return { message: null, error: error.message };
    }
  }

  /**
   * ORCH-0898: translates a 42501 RLS violation on messages INSERT into a user-friendly
   * error. Reads the conversation row to determine whether the rejection is due to
   * broadcast-only enforcement (Tr6 trip context) or block-based RLS (DM context).
   *
   * Falls back to the generic DM error if the lookup fails — RLS-correct behavior
   * (read returns 0 rows for a non-participant, so we can't always determine the cause).
   */
  private async translateInsertRlsError(conversationId: string): Promise<string> {
    try {
      const { data: conv } = await supabase
        .from('conversations')
        .select('linked_entity_type, is_broadcast_only')
        .eq('id', conversationId)
        .maybeSingle();

      if (
        (conv?.linked_entity_type === 'trip' || conv?.linked_entity_type === 'event') &&
        conv?.is_broadcast_only === true
      ) {
        return "Only the planner can post in this chat";
      }
    } catch {
      // Fall through to default — RLS may block the read too; either way we surface a sensible toast.
    }
    return 'Cannot send message to this user';
  }

  private validateMentionEntries(mentions: MentionEntry[]): MentionEntry[] {
    if (mentions.length > 10) {
      throw new Error('Messages can include at most 10 mentions');
    }

    return mentions.map((mention) => {
      if (!mention.userId || !mention.displayName) {
        throw new Error('Mention entries require userId and displayName');
      }
      if (
        !Number.isInteger(mention.startOffset) ||
        !Number.isInteger(mention.endOffset) ||
        mention.startOffset < 0 ||
        mention.endOffset <= mention.startOffset
      ) {
        throw new Error('Mention entries require valid non-negative offsets');
      }
      return mention;
    });
  }

  private validateCardTagEntries(cardTags: CardTagEntry[]): CardTagEntry[] {
    if (cardTags.length > 5) {
      throw new Error('Messages can include at most 5 card tags');
    }

    return cardTags.map((cardTag) => {
      if (!cardTag.savedCardId) {
        throw new Error('Card tag entries require savedCardId');
      }
      if (!cardTag.cardPayload?.id || !cardTag.cardPayload?.title) {
        throw new Error('Card tag payloads require id and title');
      }
      return {
        savedCardId: cardTag.savedCardId,
        cardPayload: trimCardPayload(cardTag.cardPayload),
      };
    });
  }

  /**
   * ORCH-0898: returns the group conversation linked to a collaboration session. The conversation
   * is eagerly created by the `ensure_group_conversation_on_session_create` DB trigger at session
   * INSERT time, so this method is typically just a lookup. Returns null + error if the trigger
   * hasn't fired (e.g., pre-migration session without backfilled conversation — should not happen
   * post-ORCH-0898 migration).
   */
  async getOrCreateGroupConversationForSession(
    sessionId: string,
  ): Promise<{ conversation: Conversation | null; error: string | null }> {
    try {
      const { data: conv, error } = await supabase
        .from('conversations')
        .select(`
          id, type, name, session_id, linked_entity_type, created_by, created_at, updated_at, last_message_at,
          participants:conversation_participants(id, conversation_id, user_id, joined_at, last_read_at)
        `)
        .eq('session_id', sessionId)
        .eq('linked_entity_type', 'session')
        .maybeSingle();

      if (error) throw error;
      let resolved = conv;
      if (!resolved) {
        // Issue #4114 Wave 5: a collab started from a 1:1 chat has no group
        // chat; it talks in that 1:1 chat (collaboration_sessions.conversation_id),
        // mirroring the server's resolve_session_conversation.
        const { data: link, error: linkError } = await supabase
          .from('collaboration_sessions')
          .select('conversation_id')
          .eq('id', sessionId)
          .maybeSingle();
        if (linkError) throw linkError;
        const dmConversationId = (link as { conversation_id: string | null } | null)?.conversation_id ?? null;
        if (dmConversationId) {
          const { data: dm, error: dmError } = await supabase
            .from('conversations')
            .select(`
              id, type, name, session_id, linked_entity_type, created_by, created_at, updated_at, last_message_at,
              participants:conversation_participants(id, conversation_id, user_id, joined_at, last_read_at)
            `)
            .eq('id', dmConversationId)
            .maybeSingle();
          if (dmError) throw dmError;
          resolved = dm;
        }
      }
      if (!resolved) {
        return { conversation: null, error: 'Group conversation not found for this session' };
      }
      const conv2 = resolved;

      return {
        conversation: {
          id: conv2.id,
          type: conv2.type as 'direct' | 'group',
          name: conv2.name ?? null,
          session_id: conv2.session_id ?? null,
          linked_entity_type: conv2.linked_entity_type as 'direct' | 'session' | 'trip' | 'event' | undefined,
          created_by: conv2.created_by,
          created_at: conv2.created_at,
          updated_at: conv2.updated_at,
          last_message_at: conv2.last_message_at ?? undefined,
          participants: (conv2.participants as any[]) || [],
        },
        error: null,
      };
    } catch (error: any) {
      console.error('Error getting group conversation for session:', error);
      return { conversation: null, error: error.message };
    }
  }

  /**
   * ORCH-0897: returns the group conversation linked to a trip/event. The
   * database owns creation; this method is lookup-only.
   */
  /**
   * #4459: an event or trip link opens the brand's one Guest chat (the
   * per-listing chats are retired). Null when the person is not a member.
   */
  async getOrCreateGroupConversationForEvent(
    eventId: string,
  ): Promise<{ conversation: Conversation | null; error: string | null }> {
    try {
      const { data: event, error: eventError } = await supabase
        .from('events')
        .select('brand_id')
        .eq('id', eventId)
        .maybeSingle();
      if (eventError) throw eventError;
      const brandId = (event as { brand_id?: string | null } | null)?.brand_id ?? null;
      if (!brandId) return { conversation: null, error: 'Guest chat not found for this event' };

      const { data: conv, error } = await supabase
        .from('conversations')
        .select(`
          id, type, name, brand_id, linked_entity_type, created_by, created_at, updated_at, last_message_at,
          is_broadcast_only,
          participants:conversation_participants(id, conversation_id, user_id, joined_at, last_read_at)
        `)
        .eq('brand_id', brandId)
        .eq('linked_entity_type', 'brand_guests')
        .maybeSingle();

      if (error) throw error;
      if (!conv) {
        return { conversation: null, error: 'Guest chat not found for this event' };
      }

      return {
        conversation: {
          id: conv.id,
          type: conv.type as 'direct' | 'group',
          name: conv.name ?? null,
          event_id: null,
          brand_id: (conv as any).brand_id ?? brandId,
          linked_entity_type: 'brand_guests',
          is_broadcast_only: Boolean((conv as any).is_broadcast_only),
          created_by: conv.created_by,
          created_at: conv.created_at,
          updated_at: conv.updated_at,
          last_message_at: conv.last_message_at ?? undefined,
          participants: (conv.participants as any[]) || [],
        },
        error: null,
      };
    } catch (error: any) {
      console.error('Error getting the Guest chat for event:', error);
      return { conversation: null, error: error.message };
    }
  }

  async fetchPendingChatClaims(): Promise<{
    claims: Array<{ event_id: string; event_name: string; cover_url?: string | null }>;
    error: string | null;
  }> {
    try {
      const { data, error } = await supabase.functions.invoke('claim-pending-trip-chat-participation', {
        body: { preview: true },
      });
      if (error) throw error;
      const claims = Array.isArray((data as any)?.claims) ? (data as any).claims : [];
      return { claims, error: null };
    } catch (error: any) {
      console.error('Error fetching pending trip chat claims:', error);
      return { claims: [], error: error.message ?? 'Failed to load pending chat claims' };
    }
  }

  async claimPendingTripChats(claimToken?: string): Promise<{
    claimed: number;
    conversations: Array<{ conversation_id: string; event_id: string; event_name: string }>;
    error: string | null;
  }> {
    try {
      const { data, error } = await supabase.functions.invoke('claim-pending-trip-chat-participation', {
        body: claimToken ? { claim_token: claimToken } : {},
      });
      if (error) throw error;
      const conversations = Array.isArray((data as any)?.claimed) ? (data as any).claimed : [];
      return {
        claimed: Number((data as any)?.count ?? conversations.length),
        conversations,
        error: null,
      };
    } catch (error: any) {
      console.error('Error claiming pending trip chats:', error);
      return {
        claimed: 0,
        conversations: [],
        error: error.message ?? 'Failed to join trip chats',
      };
    }
  }

  // ── #4459: the brand Guest chat (one per brand, RPC-only writes) ─────────

  /**
   * Sends a text message to a brand Guest chat through the server RPC (direct
   * inserts are refused there). The server decides who is pushed, so the
   * notify call names only the message.
   */
  async sendBrandGuestMessage(
    conversationId: string,
    senderId: string,
    content: string,
    replyToId?: string,
    mentions: MentionEntry[] = [],
    clientId?: string,
    media?: BrandGuestMediaArgs | null,
  ): Promise<{ message: DirectMessage | null; error: BrandGuestSendError | null }> {
    try {
      const validatedMentions = this.validateMentionEntries(mentions);
      const { data, error } = await supabase.rpc('issue_4459_send_brand_guest_message', {
        p_conversation_id: conversationId,
        p_content: content,
        p_reply_to_id: replyToId ?? null,
        p_client_id: clientId ?? null,
        p_mentions: validatedMentions,
        ...brandGuestMediaRpcArgs(media ?? null),
      });
      if (error) return { message: null, error: brandGuestSendError(error) };
      if (!data) return { message: null, error: 'failed' };
      const enriched = await this.enrichMessage(data, senderId);
      // #4969 I-4969-CHECKED-FILE-ANNOUNCED: a file is announced by the
      // server when its check turns ok, never here.
      if (media?.type !== 'file') {
        supabase.functions.invoke('notify-message', {
          body: {
            type: 'message',
            senderId,
            conversationId,
            messageId: enriched.id,
          },
        }).catch((err) => console.warn('[messagingService] brand guest notify failed', err));
      }
      return { message: enriched, error: null };
    } catch (error: any) {
      console.error('Error sending brand guest message:', error);
      return { message: null, error: 'failed' };
    }
  }

  /** The caller's own state in a brand's Guest chat (member, left, removed or not_eligible). */
  async getMyBrandGuestStatus(brandId: string): Promise<{ status: BrandGuestStatus | null; error: string | null }> {
    const { data, error } = await supabase.rpc('issue_4459_my_brand_guest_status', { p_brand_id: brandId });
    if (error) return { status: null, error: error.message };
    const row = (data ?? {}) as { status?: string; conversationId?: string | null; canRejoin?: boolean };
    const value = row.status === 'member' || row.status === 'left' || row.status === 'removed' ? row.status : 'not_eligible';
    return {
      status: { status: value, conversationId: row.conversationId ?? null, canRejoin: row.canRejoin === true },
      error: null,
    };
  }

  /** Leave a brand Guest chat (sticky: new bookings do not add you back). */
  async leaveBrandGuestChat(conversationId: string): Promise<{ error: string | null }> {
    const { error } = await supabase.rpc('issue_4459_leave_brand_guest_chat', { p_conversation_id: conversationId });
    if (error) {
      console.error('Error leaving brand guest chat:', error);
      return { error: error.message };
    }
    // #4459: stop presence writes for the chat just left (they would 42501).
    markConversationLeft(conversationId);
    // #4459: the booking card's status for this brand is stale now.
    announceBrandGuestLeft(conversationId);
    return { error: null };
  }

  /** Rejoin a brand Guest chat from a booking (only after leaving, only while eligible). */
  async rejoinBrandGuestChat(brandId: string): Promise<{ conversationId: string | null; error: string | null }> {
    const { data, error } = await supabase.rpc('issue_4459_rejoin_brand_guest_chat', { p_brand_id: brandId });
    if (error) return { conversationId: null, error: error.message };
    const conversationId = ((data ?? {}) as { conversationId?: string | null }).conversationId ?? null;
    if (conversationId) markConversationRejoined(conversationId);
    return { conversationId, error: null };
  }

  /** The member sheet: the team sees everyone; a guest sees the team, opted-in guests and a count. */
  async listBrandGuestMembers(conversationId: string): Promise<BrandGuestMembers> {
    const { data, error } = await supabase.rpc('issue_4459_list_brand_guest_members', {
      p_conversation_id: conversationId,
    });
    if (error) throw error;
    const row = (data ?? {}) as { total?: number; members?: unknown[] };
    const members = Array.isArray(row.members) ? row.members : [];
    return {
      total: typeof row.total === 'number' ? row.total : members.length,
      members: members.map((member) => {
        const m = member as Record<string, unknown>;
        return {
          userId: String(m.userId ?? ''),
          displayName: typeof m.displayName === 'string' ? m.displayName : '',
          avatarUrl: typeof m.avatarUrl === 'string' ? m.avatarUrl : null,
          isTeam: m.isTeam === true,
          shownAsGoing: m.shownAsGoing === true,
        };
      }),
    };
  }

  /**
   * #4630: per brand chat I am a guest of, my last booking time, the last
   * message I can see and my next booking (issue_4630_my_brand_chat_activity).
   * The Chats list orders brand rows by these times.
   */
  async listMyBrandChatActivity(): Promise<{ rows: ChatBrandActivity[]; error: string | null }> {
    const { data, error } = await supabase.rpc('issue_4630_my_brand_chat_activity');
    if (error) return { rows: [], error: error.message };
    return { rows: parseBrandChatActivityRows(data), error: null };
  }

  /** #4630: the brand chat banner (my upcoming bookings and the brand's next offerings). */
  async getMyBrandChatSummary(conversationId: string): Promise<{ data: BrandChatSummary | null; error: string | null }> {
    const { data, error } = await supabase.rpc('issue_4630_my_brand_chat_summary', {
      p_conversation_id: conversationId,
    });
    if (error) return { data: null, error: error.message };
    return { data: parseBrandChatSummary(data), error: null };
  }

  /** Brand Guest chats the brand removed this person from (the "Removed" rows). */
  async listRemovedBrandGuestChats(): Promise<RemovedBrandGuestChat[]> {
    const { data, error } = await supabase.rpc('issue_4459_my_removed_brand_guest_chats');
    if (error) throw error;
    return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
      brandId: String(row.brand_id),
      brandName: typeof row.brand_name === 'string' ? row.brand_name : '',
      brandSlug: typeof row.brand_slug === 'string' ? row.brand_slug : null,
      brandLogoUrl: typeof row.brand_logo_url === 'string' ? row.brand_logo_url : null,
      brandAccountId: typeof row.brand_account_id === 'string' ? row.brand_account_id : null,
      removedAt: typeof row.removed_at === 'string' ? row.removed_at : new Date(0).toISOString(),
    }));
  }

  /** "Remove from chat list" on a Removed row (the removal itself stays). */
  async dismissRemovedBrandGuestChat(brandId: string): Promise<{ error: string | null }> {
    const { error } = await supabase.rpc('issue_4459_dismiss_removed_brand_guest_chat', { p_brand_id: brandId });
    return { error: error ? error.message : null };
  }

  /** Name, slug, logo and owner of brands (the Guest chat rows). */
  async fetchBrandMeta(brandIds: string[]): Promise<Map<string, BrandGuestChatBrand>> {
    const out = new Map<string, BrandGuestChatBrand>();
    if (brandIds.length === 0) return out;
    const { data, error } = await supabase
      .from('brands')
      .select('id, name, slug, profile_photo_url, account_id')
      .in('id', brandIds);
    if (error) throw error;
    for (const row of (data ?? []) as Array<Record<string, unknown>>) {
      out.set(String(row.id), {
        brandId: String(row.id),
        name: typeof row.name === 'string' ? row.name : '',
        slug: typeof row.slug === 'string' ? row.slug : null,
        logoUrl: typeof row.profile_photo_url === 'string' ? row.profile_photo_url : null,
        accountId: typeof row.account_id === 'string' ? row.account_id : null,
      });
    }
    return out;
  }

  /**
   * ORCH-0898: removes the current user from a group conversation. Used by the Friends-tab
   * group-chat swipe-leave action. RLS-gated to own row only (user_id = auth.uid()).
   */
  async leaveGroupConversation(
    conversationId: string,
    _userId: string,
  ): Promise<{ error: string | null }> {
    try {
      const { error } = await supabase.rpc('leave_group_conversation', {
        p_conversation_id: conversationId,
      });

      if (error) throw error;
      return { error: null };
    } catch (error: any) {
      console.error('Error leaving group conversation:', error);
      return { error: error.message };
    }
  }

  async setConversationLifecycle(
    conversationId: string,
    action: 'archive' | 'unarchive' | 'hide',
  ): Promise<{ error: string | null }> {
    try {
      const { error } = await supabase.rpc('set_conversation_lifecycle', {
        p_conversation_id: conversationId,
        p_action: action,
      });
      if (error) throw error;
      return { error: null };
    } catch (error: any) {
      console.error('Error updating conversation lifecycle:', error);
      return { error: error.message };
    }
  }

  /**
   * Issue #4435: Clear chat for me only. Messages created at or before now
   * are hidden from me (RLS); everyone else keeps them.
   */
  async clearConversation(conversationId: string): Promise<{ error: string | null }> {
    try {
      const { error } = await supabase.rpc('set_conversation_lifecycle', {
        p_conversation_id: conversationId,
        p_action: 'clear',
      });
      if (error) throw error;
      return { error: null };
    } catch (error: any) {
      console.error('Error clearing conversation:', error);
      return { error: error.message };
    }
  }

  /** Issue #4435: when I last cleared this chat (owner-only RLS), or null. */
  async getClearedAt(conversationId: string, userId: string): Promise<string | null> {
    const { data, error } = await supabase
      .from('conversation_participant_lifecycle')
      .select('cleared_at')
      .eq('conversation_id', conversationId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) {
      console.warn('[messagingService] cleared_at read failed:', error.message);
      return null;
    }
    const value = (data as { cleared_at?: unknown } | null)?.cleared_at;
    return typeof value === 'string' ? value : null;
  }

  /**
   * Issue #4114: this member's private list state for one chat — pin, unpin,
   * mark unread, mark read. The server refuses a 4th pin with
   * `pin_limit_reached`; that code is returned as the error so the caller can
   * explain it.
   */
  async setConversationListState(
    conversationId: string,
    action: 'pin' | 'unpin' | 'mark_unread' | 'mark_read',
  ): Promise<{ error: string | null; pinLimitReached: boolean }> {
    try {
      const { error } = await supabase.rpc('set_conversation_list_state', {
        p_conversation_id: conversationId,
        p_action: action,
      });
      if (error) {
        if (error.message?.includes('pin_limit_reached')) {
          return { error: 'pin_limit_reached', pinLimitReached: true };
        }
        throw error;
      }
      return { error: null, pinLimitReached: false };
    } catch (error: any) {
      console.error('Error updating conversation list state:', error);
      return { error: error?.message ?? 'unknown_error', pinLimitReached: false };
    }
  }

  /**
   * ORCH-0667: Send a card-type message containing a snapshot of the saved card.
   * Mirrors sendMessage but with message_type='card' and card_payload populated.
   * The `content` field carries forward-safe text so old-build clients (pre-fix)
   * see "Shared an experience: {title}" instead of a blank bubble.
   */
  async sendCardMessage(
    conversationId: string,
    senderId: string,
    card: any,
  ): Promise<{ message: DirectMessage | null; error: string | null }> {
    try {
      const cardPayload = trimCardPayload(card);
      const content = `Shared an experience: ${cardPayload.title}`;

      const { data, error } = await supabase
        .from('messages')
        .insert({
          conversation_id: conversationId,
          sender_id: senderId,
          content,
          message_type: 'card',
          card_payload: cardPayload,
        })
        .select()
        .single();

      if (error) {
        if (error.code === '42501' || error.message?.includes('policy')) {
          return { message: null, error: 'Cannot send card to this user' };
        }
        throw error;
      }

      const enrichedMessage = await this.enrichMessage(data, senderId);

      // Fan out push + in-app notification (non-blocking)
      this.sendCardMessageNotifications(conversationId, senderId, enrichedMessage, cardPayload).catch((err) =>
        console.error('Error sending card-share notifications:', err),
      );

      return { message: enrichedMessage, error: null };
    } catch (error: any) {
      console.error('Error sending card message:', error);
      return { message: null, error: error.message || 'Failed to send card' };
    }
  }

  /**
   * ORCH-0667: Fan out card-share notifications via the notify-message pipeline.
   * Mirrors sendMessageNotifications but with type='direct_card_message'.
   */
  private async sendCardMessageNotifications(
    conversationId: string,
    senderId: string,
    message: DirectMessage,
    cardPayload: CardPayload,
  ): Promise<void> {
    try {
      const { data: participants, error: participantsError } = await supabase
        .from('conversation_participants')
        .select('user_id')
        .eq('conversation_id', conversationId)
        .neq('user_id', senderId);

      if (participantsError || !participants || participants.length === 0) {
        return;
      }

      for (const participant of participants) {
        supabase.functions
          .invoke('notify-message', {
            body: {
              type: 'direct_card_message',
              senderId,
              conversationId,
              recipientId: participant.user_id,
              messageId: message.id,
              cardTitle: cardPayload.title,
              cardId: cardPayload.id,
              cardImageUrl: cardPayload.image,
            },
          })
          .catch((err) => console.log('Card-share notification error (non-critical):', err));
      }
    } catch (error) {
      console.error('Error sending card-share notifications:', error);
    }
  }

  /**
   * Mark messages as read
   */
  async markAsRead(messageIds: string[], userId: string): Promise<{ error: string | null }> {
    try {
      const reads = messageIds.map(messageId => ({
        message_id: messageId,
        user_id: userId,
      }));

      const { error } = await supabase
        .from('message_reads')
        .upsert(reads, { onConflict: 'message_id,user_id' });

      if (error) throw error;

      // Update last_read_at in conversation_participants
      if (messageIds.length > 0) {
        const { data: messages } = await supabase
          .from('messages')
          .select('conversation_id')
          .in('id', messageIds)
          .limit(1)
          .single();

        if (messages) {
          await supabase
            .from('conversation_participants')
            .update({ last_read_at: new Date().toISOString() })
            .eq('conversation_id', messages.conversation_id)
            .eq('user_id', userId);
        }
      }

      return { error: null };
    } catch (error: any) {
      console.error('Error marking as read:', error);
      return { error: error.message };
    }
  }

  /**
   * Issue #4114 QA: marks every message from others in this chat read (not
   * only the loaded page), so the Chats badge clears for a chat with more
   * unread than one page. Reads the chat's message ids and this person's read
   * rows, then upserts the missing reads in chunks.
   */
  async markConversationRead(conversationId: string, userId: string): Promise<{ error: string | null }> {
    try {
      const { data: rows, error: idsError } = await supabase
        .from('messages')
        .select('id')
        .eq('conversation_id', conversationId)
        // Issue #4261: system lines have no sender and count as unread
        // (applyUnreadFilters); a bare neq drops NULL, so they were never read.
        .or(`sender_id.neq.${userId},sender_id.is.null`)
        .is('deleted_at', null);
      if (idsError) throw idsError;
      const ids = (rows ?? []).map((row: { id: string }) => row.id);
      if (ids.length === 0) return { error: null };
      const readIds: string[] = [];
      for (let index = 0; index < ids.length; index += MARK_READ_CHUNK) {
        const { data: reads, error: readsError } = await supabase
          .from('message_reads')
          .select('message_id')
          .eq('user_id', userId)
          .in('message_id', ids.slice(index, index + MARK_READ_CHUNK));
        if (readsError) throw readsError;
        for (const read of reads ?? []) readIds.push((read as { message_id: string }).message_id);
      }
      const unread = idsStillUnread(ids, readIds);
      for (let index = 0; index < unread.length; index += MARK_READ_CHUNK) {
        const chunk = unread.slice(index, index + MARK_READ_CHUNK);
        const { error } = await supabase
          .from('message_reads')
          .upsert(chunk.map((messageId) => ({ message_id: messageId, user_id: userId })), { onConflict: 'message_id,user_id' });
        if (error) throw error;
      }
      const { error: participantError } = await supabase
        .from('conversation_participants')
        .update({ last_read_at: new Date().toISOString() })
        .eq('conversation_id', conversationId)
        .eq('user_id', userId);
      if (participantError) throw participantError;
      return { error: null };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : (error as { message?: string })?.message ?? 'mark_read_failed';
      console.error('[messagingService] marking the chat read failed:', message);
      return { error: message };
    }
  }

  /**
   * Subscribe to real-time messages for a conversation
   */
  subscribeToConversation(
    conversationId: string | readonly string[],
    userId: string,
    callbacks: {
      onMessage?: (message: DirectMessage) => void;
      onMessageUpdated?: (message: DirectMessage) => void;
      onMessageDeleted?: (messageId: string) => void;
      /**
       * Issue #4114 QA: a reaction added or removed, or a view-once item
       * opened. These tables have no conversation_id, so they are not
       * filtered here: RLS limits inserts to chats you are in (reactions) or
       * items you sent or opened (views); a delete carries only the row id and
       * is matched against the chat's own reaction ids by the caller.
       */
      onLiveChange?: (change: ChatLiveChange) => void;
      /**
       * Issue #4275: every channel status while this channel is the current one.
       * The recovery controller owns what happens next (chatChannelRecovery.ts).
       */
      onStatus?: (status: string) => void;
      /** Issue #4275: a `system` error on postgres_changes. The library reports no status for it. */
      onSystemError?: () => void;
      /**
       * #4943 B13: every status of the private conv:<id> channel(s) (recovery source 'private').
       * A failed by-id read reports SUBSCRIBED again so the recovery runs its page catch-up.
       */
      onPrivateStatus?: (status: string) => void;
      /** #4943 B13: created_at of the newest message this chat holds (out-of-order guard). */
      newestMessageAt?: (conversationId: string) => string | null;
      /** #4943 B13: a new message older than the newest held: insert in place, no side effects. */
      onLateMessage?: (message: DirectMessage) => void;
    }
  ): RealtimeChannel {
    // Issue #4114 Wave 6: one channel for one chat, or for all of a brand
    // channel's event chats (filter `conversation_id=in.(…)`). The channel is
    // released with unsubscribeFromConversation(conversationChannelKey(ids)).
    const channelKey = conversationChannelKey(conversationId);
    const filter = conversationRealtimeFilter(conversationId);
    const channelName = `conversation:${channelKey}`;

    // Unsubscribe if already subscribed
    if (this.channels.has(channelName)) {
      this.unsubscribeFromConversation(channelKey);
    }

    const channel = supabase
      .channel(channelName)
      .on('system', {}, (payload: { extension?: string; status?: string }) => {
        if (
          payload?.extension === 'postgres_changes' &&
          payload?.status === 'error' &&
          this.channels.get(channelName) === channel
        ) {
          callbacks.onSystemError?.();
        }
      })
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
          filter,
        },
        async (payload) => {
          const row = payload.new as { id?: string; conversation_id?: string };
          if (row?.id && row.conversation_id) notePostgresChatMessage(row.conversation_id, row.id);
          const enrichedMessage = await this.enrichMessageRealtime(payload.new as any);
          callbacks.onMessage?.(enrichedMessage);
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'messages',
          filter,
        },
        async (payload) => {
          const enrichedMessage = await this.enrichMessageRealtime(payload.new as any);
          callbacks.onMessageUpdated?.(enrichedMessage);
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'DELETE',
          schema: 'public',
          table: 'messages',
          filter,
        },
        (payload) => {
          callbacks.onMessageDeleted?.(payload.old.id);
        }
      );

    if (callbacks.onLiveChange) {
      const onLiveChange = callbacks.onLiveChange;
      channel
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'direct_message_reactions' },
          (payload) => {
            const row = payload.new as { id?: string; message_id?: string; user_id?: string; emoji?: string };
            if (!row.id || !row.message_id || !row.user_id || !row.emoji) return;
            onLiveChange({
              kind: 'reaction_insert',
              messageId: row.message_id,
              row: { id: row.id, user_id: row.user_id, emoji: row.emoji },
            });
          }
        )
        .on(
          'postgres_changes',
          { event: 'DELETE', schema: 'public', table: 'direct_message_reactions' },
          (payload) => {
            const id = (payload.old as { id?: string } | null)?.id;
            if (id) onLiveChange({ kind: 'reaction_delete', reactionId: id });
          }
        )
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'message_media_views' },
          (payload) => {
            const row = payload.new as { message_id?: string; user_id?: string; viewed_at?: string };
            if (!row.message_id || !row.user_id || !row.viewed_at) return;
            onLiveChange({
              kind: 'media_view',
              messageId: row.message_id,
              row: { user_id: row.user_id, viewed_at: row.viewed_at },
            });
          }
        );
    }

    channel
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          console.log(`Subscribed to conversation: ${channelKey}`);
        }
        if (this.channels.get(channelName) === channel) {
          callbacks.onStatus?.(status);
        }
      });

    this.channels.set(channelName, channel);
    this.startPrivateLive(channelName, channel, conversationId, userId, callbacks);
    return channel;
  }

  /**
   * #4943 B13 group 2: the private conv:<id> broadcast beside postgres_changes, one per chat (a
   * brand channel opens one per event chat). Rows are fetched by id and enriched exactly like the
   * realtime path, then go to the same callbacks, so the chat's one merge dedupes them. Media views
   * of my own messages arrive on my user:<uid> topic. Released with the changes channel.
   */
  private startPrivateLive(
    channelName: string,
    channel: RealtimeChannel,
    conversationId: string | readonly string[],
    userId: string,
    callbacks: {
      onMessage?: (message: DirectMessage) => void;
      onMessageUpdated?: (message: DirectMessage) => void;
      onMessageDeleted?: (messageId: string) => void;
      onLiveChange?: (change: ChatLiveChange) => void;
      onPrivateStatus?: (status: string) => void;
      newestMessageAt?: (conversationId: string) => string | null;
      onLateMessage?: (message: DirectMessage) => void;
    }
  ): void {
    this.stopPrivateLive(channelName);
    const ids = typeof conversationId === 'string' ? [conversationId] : Array.from(new Set(conversationId));
    const current = () => this.channels.get(channelName) === channel;
    const onLiveChange = callbacks.onLiveChange;
    // Only chats this person is a participant of: the team, staff and admins read some chats
    // through other policies and are refused the private topic, so they never try it.
    const participating = Promise.resolve(supabase
      .from('conversation_participants')
      .select('conversation_id')
      .eq('user_id', userId)
      .in('conversation_id', ids)
      .then(({ data, error }: { data: { conversation_id: string }[] | null; error: unknown }) => {
        if (error) throw error;
        return new Set((data ?? []).map((row) => row.conversation_id));
      }));
    participating.catch(() => undefined); // each manager reads it; an error means "do not join"
    // Sign-out stops these managers even before their channels open.
    watchPrivateRealtimeSignOut();
    for (const id of ids) {
      startChatLive<DirectMessage>({
        conversationId: id,
        isParticipant: () => participating.then((set) => set.has(id)),
        newestCachedAt: () => callbacks.newestMessageAt?.(id) ?? null,
        isEnabled: () => readRealtimeFlag(CHAT_LIVE_FLAG),
        prepareAuth: prepareRealtimeAuth,
        subscribeTokenRefresh: subscribeRealtimeTokenRefresh,
        setAuthToken: setRealtimeAuthToken,
        openChannel: openPrivateChatChannel,
        openTypingChannel: openPrivateChatChannel,
        fetchMessagesByIds: async (messageIds) => {
          const { data, error } = await supabase.from('messages').select('*').eq('conversation_id', id).in('id', messageIds);
          if (error) throw error;
          return Promise.all((data ?? []).map((row: any) => this.enrichMessageRealtime(row)));
        },
        fetchReactionsByIds: async (reactionIds) => {
          const { data, error } = await supabase
            .from('direct_message_reactions')
            .select('id, message_id, user_id, emoji')
            .in('id', reactionIds);
          if (error) throw error;
          return (data ?? []) as { id: string; message_id: string; user_id: string; emoji: string }[];
        },
        onMessage: (message) => {
          if (current()) callbacks.onMessage?.(message);
        },
        onMessageUpdated: (message) => {
          if (current()) callbacks.onMessageUpdated?.(message);
        },
        onLateMessage: (message) => {
          if (current()) callbacks.onLateMessage?.(message);
        },
        onMessageDeleted: (messageId) => {
          if (current()) callbacks.onMessageDeleted?.(messageId);
        },
        onReaction: onLiveChange
          ? (change) => {
              if (current()) onLiveChange(change);
            }
          : undefined,
        onStatus: (status) => {
          if (current()) callbacks.onPrivateStatus?.(status);
        },
        resync: () => {
          if (current()) callbacks.onPrivateStatus?.('SUBSCRIBED');
        },
        report: reportChatLive,
      });
    }
    let releaseViews: (() => void) | null = null;
    let stopped = false;
    if (onLiveChange) {
      void readRealtimeFlag(CHAT_LIVE_FLAG).then((on) => {
        if (!on || stopped) return;
        releaseViews = userTopicHub.acquire(
          `user:${userId}`,
          (event, raw) => {
            if (event !== 'media_viewed' || !current()) return;
            const payload = (raw ?? {}) as { message_id?: unknown; conversation_id?: unknown };
            if (typeof payload.message_id !== 'string' || typeof payload.conversation_id !== 'string') return;
            if (!ids.includes(payload.conversation_id)) return;
            const messageId = payload.message_id;
            void Promise.resolve(
              supabase.from('message_media_views').select('user_id, viewed_at').eq('message_id', messageId)
            ).then(({ data }) => {
              if (!current()) return;
              for (const row of (data ?? []) as { user_id: string; viewed_at: string }[]) {
                onLiveChange({ kind: 'media_view', messageId, row: { user_id: row.user_id, viewed_at: row.viewed_at } });
              }
            }, () => undefined);
          },
          () => undefined
        );
      }, () => undefined);
    }
    this.privateLive.set(channelName, () => {
      stopped = true;
      for (const id of ids) stopChatLive(id);
      releaseViews?.();
    });
  }

  private stopPrivateLive(channelName: string): void {
    const stop = this.privateLive.get(channelName);
    if (!stop) return;
    this.privateLive.delete(channelName);
    stop();
  }

  /** #4943 B13: 'off' when no private channel runs for this conversation channel (flag off). */
  getPrivateChannelState(conversationKey: string): string {
    const ids = conversationKey.split(',').filter(Boolean);
    let state = 'off';
    for (const id of ids) {
      const status = chatLiveFor(id)?.state().status ?? null;
      if (status === null) continue;
      if (status === 'CLOSED') return 'closed';
      if (status !== 'off') state = 'joined';
    }
    return state;
  }

  /**
   * Unsubscribe from conversation updates
   */
  unsubscribeFromConversation(conversationId: string): void {
    const channelName = `conversation:${conversationId}`;
    this.stopPrivateLive(channelName);
    const channel = this.channels.get(channelName);
    if (channel) {
      // Issue #4275: forget it BEFORE removing it. removeChannel fires CLOSED
      // synchronously inside the call, and onStatus forwards only for the channel
      // in this map, so the old order reported a deliberate leave as a failure
      // and started a rebuild of the chat being left.
      this.channels.delete(channelName);
      supabase.removeChannel(channel);
    }
  }

  /**
   * Get sender name with caching to avoid N+1 queries
   */
  private async getSenderName(senderId: string | null): Promise<string> {
    if (!senderId) return 'Deleted User';

    const cached = this.senderProfileCache.get(senderId);
    if (cached && Date.now() - cached.cachedAt < MessagingService.PROFILE_CACHE_TTL) {
      return cached.name;
    }

    const inFlight = this.senderNameLookups.get(senderId);
    if (inFlight) return inFlight;

    const lookup = (async () => {
      const { data: profile, error } = await supabase
        .from('profiles')
        .select('display_name, username, first_name, last_name')
        .eq('id', senderId)
        .single();

      // Issue #4275: a failed read says nothing about the person, so it is not
      // remembered: the next page may succeed. No row (PGRST116) is an answer. There
      // is no retry here; the next attempt is the next page read, sharing one lookup.
      if (error && error.code !== 'PGRST116') {
        console.warn('[messagingService] sender name read failed; not caching it', error);
        this.failedSenderLookups.add(senderId);
        return cached?.name ?? 'Unknown';
      }

      const senderName = getDisplayName(profile, 'Unknown');

      this.rememberSenderName(senderId, senderName);
      return senderName;
    })().finally(() => {
      this.senderNameLookups.delete(senderId);
    });
    this.senderNameLookups.set(senderId, lookup);
    return lookup;
  }

  /**
   * Enrich message with sender name and read status.
   * ORCH-0908: sender_id === null marks the row as a system message
   * (generated by rpc_admin_lock_card / rpc_admin_schedule_locked_card and
   * any future ORCH that writes lifecycle announcements into the chat).
   * ORCH-0945 live-fire rework: collab dead-end banners are user-attributed
   * to satisfy live messages RLS, but render through the same system row when
   * their content matches the narrow ORCH-0945 banner contract.
   * MessageBubble.tsx:156 renders isSystem rows centered + muted with no chrome.
   */
  private async enrichMessage(message: any, userId: string): Promise<DirectMessage> {
    const senderName = typeof message.sender_display_name_snapshot === 'string' && message.sender_display_name_snapshot.trim()
      ? message.sender_display_name_snapshot.trim()
      : await this.getSenderName(message.sender_id);

    // Check if message is read by current user
    const { data: readData } = await supabase
      .from('message_reads')
      .select('id')
      .eq('message_id', message.id)
      .eq('user_id', userId)
      .single();

    return {
      ...message,
      sender_name: senderName,
      is_read: !!readData,
      isSystem: isSystemMessageRow(message),
    };
  }

  /**
   * Lightweight enrichment for real-time messages — skips read-status query
   * (a message that just arrived is unread by definition).
   * ORCH-0908: same isSystem rule as enrichMessage.
   */
  private async enrichMessageRealtime(message: any): Promise<DirectMessage> {
    const senderName = typeof message.sender_display_name_snapshot === 'string' && message.sender_display_name_snapshot.trim()
      ? message.sender_display_name_snapshot.trim()
      : await this.getSenderName(message.sender_id);

    return {
      ...message,
      sender_name: senderName,
      is_read: false,
      isSystem: isSystemMessageRow(message),
    };
  }

  /**
   * Send notifications to message recipients via the notify-message → notify-dispatch
   * pipeline. This inserts a row into the `notifications` table (powering the in-app
   * notification center via Realtime) AND sends a push notification via OneSignal.
   *
   * Previously this called `send-message-email` which only sent a push — no DB row,
   * no in-app notification, no preference/quiet-hours checks.
   */
  private async fetchConversationParticipantsExcluding(
    conversationId: string,
    senderId: string,
  ): Promise<string[]> {
    const { data: participants, error } = await supabase
      .from('conversation_participants')
      .select('user_id')
      .eq('conversation_id', conversationId)
      .neq('user_id', senderId);

    if (error || !participants) {
      return [];
    }

    return participants.map((participant: { user_id: string }) => participant.user_id);
  }

  private async sendPartitionedMessageNotifications(
    conversationId: string,
    senderId: string,
    message: DirectMessage,
    mentions: MentionEntry[],
  ): Promise<void> {
    const allRecipients = await this.fetchConversationParticipantsExcluding(conversationId, senderId);
    if (allRecipients.length === 0) return;

    const mentionedSet = new Set(mentions.map((mention) => mention.userId));
    const mentionedRecipients = allRecipients.filter((userId) => mentionedSet.has(userId));
    const regularRecipients = allRecipients.filter((userId) => !mentionedSet.has(userId));

    if (mentionedRecipients.length > 0) {
      supabase.functions.invoke('notify-message', {
        body: {
          type: 'message_mention',
          senderId,
          conversationId,
          messageId: message.id,
          mentionedUserIds: mentionedRecipients,
          messagePreview: message.content.slice(0, 100),
        },
      }).catch((err) =>
        console.warn('[messagingService] message_mention fan-out failed', err)
      );
    }

    if (regularRecipients.length > 0) {
      await this.sendMessageNotifications(conversationId, senderId, message, regularRecipients);
    }
  }

  private async sendMessageNotifications(
    conversationId: string,
    senderId: string,
    message: DirectMessage,
    restrictToUserIds?: string[]
  ): Promise<void> {
    try {
      const recipientIds = restrictToUserIds ?? await this.fetchConversationParticipantsExcluding(conversationId, senderId);
      if (recipientIds.length === 0) {
        return;
      }

      // Prepare message preview
      let messagePreview = message.content;
      if (message.message_type === 'image') {
        messagePreview = '📷 Photo';
      } else if (message.message_type === 'video') {
        messagePreview = '🎥 Video';
      } else if (message.message_type === 'file') {
        messagePreview = `📄 ${message.file_name || 'Document'}`;
      } else if (message.message_type === 'gif') {
        messagePreview = 'GIF';
      } else if (message.message_type === 'card') {
        messagePreview = `🔖 ${message.card_payload?.title || 'Shared experience'}`;
      } else if (messagePreview.length > 50) {
        messagePreview = messagePreview.substring(0, 50) + '...';
      }

      // Send notification to each recipient via the full pipeline.
      // notify-message → notify-dispatch handles:
      //   1. Insert into `notifications` table (in-app notification via Realtime)
      //   2. Push notification via OneSignal (with deepLink for tap-to-navigate)
      //   3. Notification preference checks + quiet hours
      //   4. Idempotency (2-min bucket prevents duplicate notifications)
      for (const recipientId of recipientIds) {
        supabase.functions.invoke('notify-message', {
          body: {
            type: 'direct_message',
            senderId,
            conversationId,
            recipientId,
            messageId: message.id,
            messagePreview,
          },
        }).catch((err) =>
          console.log('DM notification error (non-critical):', err)
        );
      }
    } catch (error) {
      console.error('Error sending message notifications:', error);
    }
  }

  /**
   * Toggle a reaction on a direct message (add if not exists, remove if exists).
   */
  async toggleDirectMessageReaction(
    messageId: string,
    userId: string,
    emoji: string
  ): Promise<{ added: boolean; error: any }> {
    try {
      const { data: existing } = await supabase
        .from('direct_message_reactions')
        .select('id')
        .eq('message_id', messageId)
        .eq('user_id', userId)
        .eq('emoji', emoji)
        .maybeSingle();

      if (existing) {
        const { error } = await supabase
          .from('direct_message_reactions')
          .delete()
          .eq('id', existing.id);
        if (error) throw error;
        return { added: false, error: null };
      } else {
        const { error } = await supabase
          .from('direct_message_reactions')
          .insert({ message_id: messageId, user_id: userId, emoji });
        if (error) throw error;
        return { added: true, error: null };
      }
    } catch (err: any) {
      console.error('Error toggling DM reaction:', err);
      return { added: false, error: err };
    }
  }
}

export const messagingService = new MessagingService();
