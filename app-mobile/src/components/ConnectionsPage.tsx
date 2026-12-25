import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from "react";
import { useCoachMark } from "../hooks/useCoachMark";
import { useCloseThen } from "../hooks/useCloseThen";
import {
  Text,
  View,
  TouchableOpacity,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  Alert,
  FlatList,
  TextInput,
  Keyboard,
  BackHandler,
  Platform,
  RefreshControl,
  InteractionManager,
  AccessibilityInfo,
} from "react-native";
import { BlurView } from "expo-blur";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Icon } from "./ui/Icon";
import { useFriends, Friend as UseFriend } from "../hooks/useFriends";
import { useAppStore } from "../store/appStore";
import { runAfterClosingWindowsGone } from "../store/nativeSurfaceStore";
import { messagingService, DirectMessage, MentionEntry, CardTagEntry, MESSAGE_PAGE_SIZE, type UnsendError } from "../services/messagingService";
import { brandGuestMediaFor } from "../utils/brandGuestMedia";
import { readGifRef, GIF_MESSAGE_CONTENT, type GifRef } from "@mingla/offering-rendering/gif/gifRef";
import { openChatRowTurnedUnread, sendFailureFeedback, toggleReactionRows, unsentStateOf } from "../utils/threadModel";
import {
  mergeMessages,
  isLocalMessage,
  createClientMessageId,
  oldestConfirmedTimestamp,
  LOCAL_MESSAGE_ID_PREFIX,
  type MergeMessagesOptions,
} from "../utils/mergeMessages";
import { applyChatLiveChange, type ChatLiveChange } from "../utils/chatLiveModel";
import { brandGuestRateLimitedUntil } from "./chat/brandGuestRateLimit";
import { onBrandGuestRejoined } from "./chat/brandGuestRejoin";
import { onBrandGuestLeft } from "../utils/brandGuestLeave";
import { openAfterKeyboardHides } from "../utils/openAfterKeyboard";
import {
  conversationChannelKey,
  releaseConversationSubscription,
  switchConversationSubscription,
} from "../utils/conversationSubscription";
import {
  ChatMediaUploadError,
  cancelChatMediaUpload,
  prepareChatMedia,
  uploadChatMedia,
  requestChatFileCheck,
} from "../services/chatMediaUploadService";
import type { PickedChatMedia } from "../utils/chatMedia";
import {
  discardPickerTempFiles,
  holdPickerTempFiles,
  releasePickerTempFiles,
} from "../services/chatPickerTempFiles";
import { invalidateContentShareRecipients } from "../services/contentShareDeliveryService";
import type { CollabDeadEndBannerPayload } from "../services/collabDeadEndBannerService";
import { blockService, BlockReason } from "../services/blockService";
import { muteService } from "../services/muteService";
import { requestChatFocus } from "../services/push/chatAttention";
import { toastManager } from "./ui/Toast";
import i18n from "../i18n";
import { reportService, ReportReason } from "../services/reportService";
import { supabase } from "../services/supabase";
import { mixpanelService } from "../services/mixpanelService";
import { HapticFeedback } from "../utils/hapticFeedback";
// issue #2469 — the ONE owner of the venueName/address split, shared with the
// cold /e/ seed mapper and the buyer-web read path.
import { extractPublicEventLocation } from "@mingla/offering-rendering";
import { Conversation, Message as ConvMessage } from "../hooks/useMessages";
import { Friend, Message } from "../services/connectionsService";
import { useScreenLogger } from "../hooks/useScreenLogger";
import { useKeyboard } from "../hooks/useKeyboard";
import { useAppLayout } from "../hooks/useAppLayout";
import { colors, spacing, typography, fontWeights, glass, ANDROID_GLASS_USES_OPAQUE_FALLBACK } from "../constants/designSystem";
import { useA11yPreferences } from "../hooks/useA11yPreferences";
import { useQueryClient } from "@tanstack/react-query";
import { useNetworkMonitor } from "../services/networkMonitor";
import { withTimeout } from "../utils/withTimeout";
import { chatChannelBus } from "../utils/chatChannelRecovery";
import { useOpenChatRecovery } from "../hooks/useOpenChatRecovery";
import { useToast } from "./ToastManager";
import { showMutationError } from "../utils/showMutationError";
import { getDisplayName } from "../utils/getDisplayName";
import { useTranslation } from 'react-i18next';
import type { BusinessEventCard } from "../types/mergedDiscover";

// META-ORCH-0991 Wave C: the 4-tab friends modal converted from a hand-rolled
// RN <Modal> + useKeyboard sheet-height math to the shared BaseBottomSheet
// (swipe-down, scroll body, stock gorhom motion). gorhom owns keyboard
// coordination once AddFriendView's field is a BottomSheetTextInput, so the
// useKeyboard sheetHeight/marginBottom math is no longer applied to this sheet.
import { BaseBottomSheet } from "./ui/BaseBottomSheet";

// Sub-components
import { ChatListItem, type ChatListItemConversation } from "./connections/ChatListItem";
import { NewMessageSheet } from "./connections/NewMessageSheet";
import { ChatRowActionsSheet, type ChatRowAction } from "./connections/ChatRowActionsSheet";
import { ChatListSkeleton } from "./connections/ChatListSkeleton";
import { ChatAvatar } from "./connections/ChatAvatar";
import {
  CHAT_ARCHIVED_ROW_HEIGHT,
  CHAT_FILTERS,
  CHAT_FILTER_CHIP_HEIGHT,
  CHAT_FILTER_ROW_HEIGHT,
  CHAT_HEADER_BUTTON_SIZE,
  CHAT_ROW_GAP,
  CHAT_ROW_HEIGHT,
  CHAT_ROW_SIDE_PADDING,
  CHAT_SEARCH_HEIGHT,
  CHAT_SEARCH_TOP_GAP,
  CHAT_SECTION_LABEL_HEIGHT,
  MAX_PINNED_CHATS,
  REMOVED_BRAND_GUESTS_ID_PREFIX,
  buildBrowseItems,
  buildSearchItems,
  canPinChat,
  chatActivityTime,
  chatListLayouts,
  explorerConversations,
  explorerUnreadTotal,
  friendUserIdOf,
  isBrandGuestsRow,
  isHostChatForUser,
  isRemovedBrandGuestsRow,
  isUnreadChat,
  sortChatList,
  type ChatFilter,
  type ChatListItemModel,
} from "./connections/chatListModel";
// Issue #4114 Wave 2b: the one Add a friend flow (add = pair) is its own dark
// sheet; its AddFriendView body reads the hoisted phone/country below.
import { AddFriendSheet } from "./connections/AddFriendSheet";
import {
  activePairs,
  buildReceivedRows,
  buildSentRows,
  pairTileState,
  runCombinedAccept,
  type ReceivedRow,
  type SentRow,
} from "./connections/friendsSheetModel";
// #4111 Wave D: brand enquiry threads. Each is its own "enquiry" row in the
// list model (never folded into a brand channel); the row is EnquiryChatListRow.
import { EnquiryChatListRow } from "./brandEnquiry/EnquiryChatListRow";
import { isEnquiryConversation, mergeEnquiryConversations } from "./brandEnquiry/enquiryChatRows";
import { useEnquiryChatRows } from "./brandEnquiry/useEnquiryChatRows";
// ORCH-1371 [add-friend-country-picker-hidden]: the add-friend country picker is
// hoisted here (owner of the transient phone/country/flag state) and rendered as
// a sibling of the friends sheet — iOS presents only one RN <Modal> at a time.
import { CountryPickerModal } from "./onboarding/CountryPickerModal";
import type { CountryData } from "../types/onboarding";
import { getDefaultCountryCode, getCountryByCode } from "../constants/countries";
import { RequestsView } from "./connections/RequestsView";
import { FriendsManagementList } from "./connections/FriendsManagementList";
import { BlockedUsersView } from "./connections/BlockedUsersView";
import {
  CreateGroupChatSheet,
  type CreateGroupChatFriend,
} from "./connections/CreateGroupChatSheet";
import { GroupLiveSheet } from "./chat/GroupLiveSheet";
import {
  PendingSessionInviteRow,
  type PendingSessionInvite,
} from "./connections/PendingSessionInviteRow";
import MessageInterface from "./MessageInterface";
import { startupTeamBrandIds, teamBrandCacheKey } from "./connections/teamBrandCache";
import {
  archivedConversationIds,
  chatListViewState,
  refreshUntilFirstFailure,
  updateChatListConversations,
  type ChatListLoadDeps,
  type ChatListProfile,
  type RawChatConversation,
} from "./connections/chatListLoad";
import {
  classifyPeerAccountRead,
  classifyPeerFriendshipRead,
  isPeerGoneFromDirectChat,
  settleChatPeerRead,
} from "./connections/chatPeerState";
import { useChatList } from "../hooks/useChatList";
import { chatKeys, chatListKeys } from "../hooks/queryKeys";
import { cleanupSharedSessions as cleanupSharedSessionsShared } from "../utils/sharedSessionCleanup";
import { refreshChatListAfterConversationChange } from "../services/chatListRefresh";
import type { PlanQuoteSnapshot } from "../types/chatPlans";
import { CustomPaywallScreen } from "./CustomPaywallScreen";
import { useSessionCreationGate } from "../hooks/useSessionCreationGate";
import type { GatedFeature } from "../hooks/useFeatureGate";
import AddToBoardModal from "./AddToBoardModal";
import FriendActionsSheet from "./friends/FriendActionsSheet";
import ReportUserModal from "./ReportUserModal";
import BlockUserModal from "./BlockUserModal";
import { emitAddToBoardToasts } from "../utils/addToBoardToasts";

// Pairing — ORCH-0435 Phase A
import PairRequestModal from "./PairRequestModal";
import IncomingPairRequestCard from "./IncomingPairRequestCard";
import { usePairingPills, useIncomingPairRequests, useIncomingHiddenPairRequests, useSendPairRequest, useCancelPairRequest, useCancelPairInvite, useAcceptPairRequest, useDeclinePairRequest, useUnpair } from "../hooks/usePairings";
import { usePendingPhoneInvites, phoneInviteKeys } from "../hooks/usePhoneInvite";
import { cancelPendingInvite } from "../services/phoneLookupService";
import { dmCollabNeedsPaywall } from "./chat/dmCollabModel";
import { fetchSessionConversationId } from "../services/dmCollabService";
import { useEffectiveTier } from "../hooks/useSubscription";
import { getTierLimits } from "../constants/tierLimits";
import { logAppsFlyerEvent } from "../services/appsFlyerService";
import type { PairRequest } from "../services/pairingService";
import type { FriendProfileNavOptions, FriendProfileReturnTo } from "../utils/friendProfileReturn";

type PanelId = "add" | "friends" | "blocked" | null; // [TRANSITIONAL] kept for initialPanel prop compat
// Issue #4114 Wave 2b: two segmented tabs. Sent folded into Requests; Blocked is
// a row at the bottom of Friends that opens the blocked view inside the tab.
type FriendsModalTab = "friend-list" | "requests";

const BUSINESS_BUYER_DOMAIN = "https://business.mingla.app";
// Was a flex-end sheet sized at screenHeight*0.88 → fixed ['88%'] snap (playbook §2).
const FRIENDS_MODAL_SNAP = ["88%"] as const;

type GroupEventMeta = {
  id: string;
  title: string | null;
  slug: string | null;
  brandId: string | null;
  brandName: string | null;
  brandSlug: string | null;
  brandAccountId: string | null;
  coverMediaUrl: string | null;
  publicCard: BusinessEventCard | null;
  /** Issue #4114 Wave 6: the brand's logo (brand channel row and header). */
  brandLogoUrl?: string | null;
};

function getThemeObject(value: unknown): Record<string, any> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

function extractCoverHue(theme: unknown): number {
  const raw = getThemeObject(theme).coverHue;
  const hue = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(hue) && hue >= 0 && hue < 360 ? hue : 25;
}

function extractBusinessEventFormat(theme: unknown, isOnline: boolean): BusinessEventCard['format'] {
  const raw = getThemeObject(getThemeObject(theme).business_event).format;
  if (raw === 'online') return 'online';
  if (raw === 'hybrid') return 'hybrid';
  return isOnline ? 'online' : 'in-person';
}

// issue #2469 — `extractVenueName` DELETED. It read only
// `business_event.venueName` and fell back to the COMBINED `location_text`,
// while the caller separately assigned that same combined string to `address` —
// so the explorer printed the venue name twice and sent the doubled string to
// Maps. `extractPublicEventLocation` reads BOTH parsed halves from
// `business_event.location`, the same source the business/web path uses, and
// guarantees the combined string never lands in both slots.

function extractHideAddressUntilTicket(theme: unknown): boolean {
  return getThemeObject(getThemeObject(theme).business_event).hideAddressUntilTicket === true;
}

function parseLocationGeo(value: unknown): { lat: number; lng: number } | null {
  const geo = getThemeObject(value);
  const lat = Number(geo.lat);
  const lng = Number(geo.lng);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

async function fetchGroupEventMetaByIds(eventIds: string[]): Promise<Map<string, GroupEventMeta>> {
  if (eventIds.length === 0) return new Map();

  const { data: events, error: eventsError } = await supabase
    .from('business_public_events_view')
    .select(`
      id, brand_id, brand_slug, brand_name, brand_profile_photo_url,
      title, description, slug, cover_media_url, cover_media_type,
      master_start_at, master_end_at, master_timezone, timezone,
      next_start_at, next_end_at, upcoming_count, schedule_line,
      location_text, is_online, city, location_geo, public_theme, currency,
      party_types, vibe_tags, music_genres
    `)
    .in('id', eventIds);

  if (eventsError) throw eventsError;

  const brandIds = Array.from(new Set((events || []).map((event: any) => event.brand_id).filter(Boolean)));
  const { data: brands, error: brandsError } = brandIds.length > 0
    ? await supabase
        .from('brands')
        .select('id, name, slug, account_id')
        .in('id', brandIds)
    : { data: [] as any[], error: null };

  if (brandsError) throw brandsError;

  const brandsById = new Map((brands || []).map((brand: any) => [brand.id, brand]));
  return new Map(
    (events || []).map((event: any) => {
      const brand = event.brand_id ? brandsById.get(event.brand_id) : null;
      // issue #2469 — resolved ONCE; the two halves must come from the same read.
      const location = extractPublicEventLocation(
        event.public_theme,
        event.location_text ?? null,
      );
      return [
        event.id,
        {
          id: event.id,
          title: event.title ?? null,
          slug: event.slug ?? null,
          brandId: event.brand_id ?? null,
          brandName: brand?.name ?? null,
          brandSlug: brand?.slug ?? null,
          brandAccountId: brand?.account_id ?? null,
          coverMediaUrl: event.cover_media_url ?? null,
          brandLogoUrl: event.brand_profile_photo_url ?? null,
          publicCard: {
            eventId: event.id,
            brandId: event.brand_id ?? '',
            brandSlug: event.brand_slug ?? brand?.slug ?? '',
            brandName: event.brand_name ?? brand?.name ?? 'Mingla',
            brandProfilePhotoUrl: event.brand_profile_photo_url ?? null,
            eventSlug: event.slug ?? '',
            title: event.title ?? 'Event',
            description: event.description ?? null,
            coverMediaUrl: event.cover_media_url ?? null,
            coverMediaType: event.cover_media_type ?? null,
            coverHue: extractCoverHue(event.public_theme),
            // True master pair for detail date-line; next_* drive list tags / NEXT.
            masterDateUtc: event.master_start_at ?? null,
            masterEndAtUtc: event.master_end_at ?? null,
            nextStartAtUtc: event.next_start_at ?? null,
            nextEndAtUtc: event.next_end_at ?? null,
            upcomingCount: event.upcoming_count ?? null,
            scheduleLine: event.schedule_line ?? null,
            doorsOpenLocal: null,
            endsAtLocal: null,
            timezone: event.master_timezone ?? event.timezone ?? 'UTC',
            // issue #2469 — the PARSED halves, never the combined string twice.
            venueName: location.venueName,
            city: event.city ?? null,
            address: location.address,
            hideAddressUntilTicket: extractHideAddressUntilTicket(event.public_theme),
            format: extractBusinessEventFormat(event.public_theme, Boolean(event.is_online)),
            locationGeo: parseLocationGeo(event.location_geo),
            partyTypes: Array.isArray(event.party_types) ? event.party_types : [],
            vibeTags: Array.isArray(event.vibe_tags) ? event.vibe_tags : [],
            musicGenres: Array.isArray(event.music_genres) ? event.music_genres : [],
            priceMin: null,
            priceMax: null,
            currency: event.currency ?? 'USD',
            publicBuyerUrl: buildGroupEventPublicUrl(
              {
                id: event.id,
                title: event.title ?? null,
                slug: event.slug ?? null,
                brandId: event.brand_id ?? null,
                brandName: event.brand_name ?? brand?.name ?? null,
                brandSlug: event.brand_slug ?? brand?.slug ?? null,
                brandAccountId: brand?.account_id ?? null,
                coverMediaUrl: event.cover_media_url ?? null,
                publicCard: null,
              },
              'event',
            ) ?? '',
          },
        },
      ];
    }),
  );
}

function buildGroupEventPublicUrl(
  meta: (Pick<GroupEventMeta, 'brandSlug' | 'slug'> & Partial<GroupEventMeta>) | null | undefined,
  linkedEntityType: 'direct' | 'session' | 'trip' | 'event' | 'brand_guests' | null | undefined,
): string | null {
  if (!meta?.brandSlug || !meta.slug) return null;
  const routePrefix = linkedEntityType === 'trip' ? 't' : 'e';
  return `${BUSINESS_BUYER_DOMAIN}/${routePrefix}/${meta.brandSlug}/${meta.slug}`;
}

// Issue #4265: the Chats list reads, injected into connections/chatListLoad
// (which runs them in parallel waves and builds the rows). The pending-invite
// read no longer fetches inviter profiles itself: the list's one profiles read
// covers them.
const CHAT_PROFILE_COLUMNS = "id, display_name, username, first_name, last_name, avatar_url";

const chatListDeps: ChatListLoadDeps<BusinessEventCard> = {
  getConversations: async (userId) => {
    const result = await messagingService.getConversations(userId, { deferSenderProfiles: true });
    return { conversations: result.conversations as RawChatConversation[], error: result.error };
  },
  fetchPendingInvites: async (userId) => {
    const { data, error } = await supabase
      .from("collaboration_invites")
      .select("id, session_id, inviter_id, created_at")
      .eq("invited_user_id", userId)
      .eq("status", "pending")
      .eq("pending_friendship", false)
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data ?? [];
  },
  // Issue #4114 / #4459: your own active brand team rows (RLS: user_id =
  // auth.uid()): accepted and not removed. Those brands' Guest chats are host
  // chats, run in the Host app and hidden here. A failed read keeps the last
  // known set (or, before any success, hides nothing) and logs.
  fetchTeamBrandIds: async (userId) => {
    const { data, error } = await supabase
      .from("brand_team_members")
      .select("brand_id")
      .eq("user_id", userId)
      .not("accepted_at", "is", null)
      .is("removed_at", null);
    if (error) {
      console.warn("[ConnectionsPage] brand team read failed; keeping the last known teams", error);
      return null;
    }
    return (data ?? []).map((row: { brand_id: string | null }) => row.brand_id).filter((id): id is string => Boolean(id));
  },
  fetchSessions: async (sessionIds) => {
    const { data, error } = await supabase
      .from("collaboration_sessions")
      .select("id, name, created_by, status")
      .in("id", sessionIds);
    if (error) throw error;
    return data ?? [];
  },
  fetchEventMeta: fetchGroupEventMetaByIds,
  // #4459: the brands behind the Guest chat rows, and the ones that removed me.
  fetchBrandMeta: (brandIds) => messagingService.fetchBrandMeta(brandIds),
  fetchRemovedBrandGuestChats: () => messagingService.listRemovedBrandGuestChats(),
  // #4630: my times per brand chat (the brand rows' order). A failed read
  // rejects; the loader logs it and keeps the list.
  fetchBrandChatActivity: async () => {
    const { rows, error } = await messagingService.listMyBrandChatActivity();
    if (error) throw new Error(error);
    return rows;
  },
  fetchProfiles: async (userIds) => {
    const { data, error } = await supabase.from("profiles").select(CHAT_PROFILE_COLUMNS).in("id", userIds);
    if (error) throw error;
    return (data ?? []) as ChatListProfile[];
  },
  displayName: (profile, fallback) => getDisplayName(profile, fallback),
  eventPublicUrl: buildGroupEventPublicUrl,
  rememberSenderProfiles: (profiles) => messagingService.rememberSenderProfiles(profiles),
  warn: (message, error) => console.warn(message, error),
};

const EMPTY_CONVERSATIONS: Conversation[] = [];

function isPendingInviteConversation(
  conversation: Conversation,
): conversation is Conversation & { __pendingInvite: PendingSessionInvite } {
  return Boolean((conversation as any).__pendingInvite);
}

interface ConnectionsPageProps {
  isTabVisible?: boolean;
  onShareSavedCard?: (friend: any, suppressNotification?: boolean) => void;
  onRemoveFriend?: (friend: any, suppressNotification?: boolean) => void;
  onBlockUser?: (friend: any, suppressNotification?: boolean) => void;
  onReportUser?: (friend: any, suppressNotification?: boolean) => void;
  accountPreferences?: any;
  onCardLike?: (card: any) => Promise<boolean>;
  onAddToCalendar?: (experienceData: any) => void;
  onShareCard?: (card: any) => void;
  onPurchaseComplete?: (experienceData: any, purchaseOption: any) => void;
  boardsSessions?: any[];
  /** ORCH-0666: refreshes the home/session list after add-to-session mutation. */
  onRefreshSessions?: (options?: { showLoading?: boolean }) => Promise<void>;
  onCreateGroupChat?: (
    sessionName: string,
    selectedFriends: CreateGroupChatFriend[],
  ) => Promise<{ conversationId: string; sessionId: string }>;
  onAcceptPendingInvite?: (sessionId: string, inviteId: string) => Promise<void>;
  onDeclinePendingInvite?: (sessionId: string, inviteId: string) => Promise<void>;
  availableFriendsForCreate?: CreateGroupChatFriend[];
  isCreatingGroupChat?: boolean;
  userPreferences?: any;
  savedCards?: any[];
  onOpenPreferences?: () => void;
  onOpenCollabPreferences?: (sessionId?: string, sessionName?: string) => void;
  onUnreadCountChange?: (count: number) => void;
  /**
   * Issue #4114: `focus: "paired"` opens the profile at birthday, holidays and saves.
   * Issue #4832: `returnTo` names the open chat, so leaving the profile reopens it.
   */
  onNavigateToFriendProfile?: (userId: string, options?: FriendProfileNavOptions) => void;
  onFriendAccepted?: () => void;
  /** When set (e.g. Discover map "Message"), open DM with this user; clear via onOpenDirectMessageHandled */
  openDirectMessageWithUserId?: string | null;
  onOpenDirectMessageHandled?: () => void;
  /** When set (e.g. Profile "Friends" stat), auto-open this panel on mount; cleared via onInitialPanelHandled */
  initialPanel?: "friends" | "add" | "blocked" | null;
  onInitialPanelHandled?: () => void;
  deepLinkParams?: Record<string, string> | null;
  onDeepLinkHandled?: () => void;
}

const CONNECTIONS_CACHE_VERSION = "v2-orch-0898-group-metadata";

const EMPTY_MESSAGES: Message[] = [];

const getMessagesCacheKey = (conversationId: string) =>
  `mingla:connections:messages:${CONNECTIONS_CACHE_VERSION}:${conversationId}`;

const normalizeSearchText = (value: string | null | undefined): string =>
  (value || "")
    .toLowerCase()
    .replace(/^@/, "")
    .replace(/\s+/g, " ")
    .trim();

// META-ORCH-1002 Sub-1 (S2): shared Android-opaque-fallback gate (was the per-component Android-11 version gate).
const isAndroidPreBlur = ANDROID_GLASS_USES_OPAQUE_FALLBACK;

// Issue #4114 Wave 2a: the paired-pills strip left the Chats screen (D13). The
// pairing data hooks below stay alive for the friends sheet (Wave 2b).
type ChatListRow = ChatListItemModel<Conversation, UseFriend>;
const tokens = glass.discover.chatList;

// Issue #4114: a friend you have not chatted with yet, shown in search results.
const FriendSearchRow = React.memo(function FriendSearchRow({
  friend,
  currentUserId,
  showSeparator,
  onStartChat,
}: {
  friend: UseFriend;
  currentUserId: string;
  showSeparator: boolean;
  onStartChat: (friend: UseFriend) => void;
}): React.ReactElement {
  const { t } = useTranslation(['connections']);
  const name = getDisplayName(friend);
  return (
    <Pressable
      onPress={() => onStartChat(friend)}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${t('connections:start_chat')}`}
      style={({ pressed }) => [styles.friendRow, pressed ? styles.rowPressed : null]}
    >
      {showSeparator ? <View style={styles.rowSeparator} /> : null}
      <ChatAvatar
        people={[{ id: friendUserIdOf(friend, currentUserId), name, avatarUrl: friend.avatar_url }]}
        shape="circle"
        label={name}
      />
      <Text style={styles.friendRowName} numberOfLines={1}>{name}</Text>
      <View style={styles.friendRowAction}>
        <Text style={styles.friendRowActionText}>{t('connections:start_chat')}</Text>
      </View>
    </Pressable>
  );
});

function ConnectionsPageRefactored({
  onShareSavedCard,
  onRemoveFriend,
  onBlockUser,
  onReportUser,
  accountPreferences,
  onCardLike,
  onAddToCalendar,
  onShareCard,
  onPurchaseComplete,
  boardsSessions = [],
  onRefreshSessions,
  onCreateGroupChat,
  onAcceptPendingInvite,
  onDeclinePendingInvite,
  availableFriendsForCreate = [],
  isCreatingGroupChat = false,
  userPreferences,
  savedCards = [],
  onOpenPreferences,
  onOpenCollabPreferences,
  onUnreadCountChange,
  onNavigateToFriendProfile,
  onFriendAccepted,
  openDirectMessageWithUserId,
  onOpenDirectMessageHandled,
  initialPanel,
  onInitialPanelHandled,
  isTabVisible,
  deepLinkParams,
  onDeepLinkHandled,
}: ConnectionsPageProps) {
  // ORCH-0679 Wave 2A: Dev-only render counter (I-TAB-PROPS-STABLE verification).
  const renderCountRef = React.useRef(0);
  if (__DEV__) {
    renderCountRef.current += 1;
    console.log(`[render-count] ConnectionsPage: ${renderCountRef.current}`);
  }

  useScreenLogger('connections');
  const { t } = useTranslation(['connections', 'common', 'social', 'chat']);
  // ORCH-1037 + ORCH-1035: step 6 = the in-page people icon (NOT the bottom-nav tab,
  // NOT the whole header row — operator-LOCKED). Issue #4114: step 7 now points at
  // the ✎ pencil that opens New message (it replaced the + chooser). The ref keeps
  // its `coachPlusButton` name so the ORCH-1037 leaf-target gates still read it.
  // Both are 34pt round glass buttons; radius ~17 hugs them.
  const coachPeopleIcon = useCoachMark(6, 17);
  const coachPlusButton = useCoachMark(7, 17);
  const user = useAppStore((state) => state.user);
  const {
    canCreateSession,
    isUnlimited,
  } = useSessionCreationGate();
  const { bottomNavTotalHeight } = useAppLayout();
  const chatInsets = useSafeAreaInsets();

  // ── Keyboard dismissal ────────────────────────────
  // META-ORCH-0991 Wave C: the friends modal is now a BaseBottomSheet (fixed
  // ['88%'] snap) and gorhom owns keyboard coordination, so the prior
  // useKeyboard sheet-height math (keyboardVisible/keyboardHeight/stableHeightRef
  // → sheetHeight/marginBottom) was removed. Only dismissKeyboard remains, used
  // by the row/close handlers.
  const { dismiss: dismissKeyboard } = useKeyboard({ disableLayoutAnimation: true });

  // ── ORCH-0600: Accessibility state for glass header ──────
  // Issue #1638 — served from the shared app-wide probe, so this 4600-line page no longer
  // pays a native a11y round trip plus an extra post-resolve render on
  // every switch to Friends. See useA11yPreferences.ts.
  const { reduceTransparency } = useA11yPreferences();

  // ── UI state ─────────────────────────────────────────────
  const [activePanel, setActivePanel] = useState<PanelId>(null); // [TRANSITIONAL] legacy — being replaced by showFriendsModal
  const [showFriendsModal, setShowFriendsModal] = useState(false);
  const [badgeDismissed, setBadgeDismissed] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);
  // Issue #4114 Wave 2a: list filter chip, the pencil's New message sheet, the
  // long-press actions target, and the full archived list.
  const [chatFilter, setChatFilter] = useState<ChatFilter>("all");
  const [showNewMessageSheet, setShowNewMessageSheet] = useState(false);
  // #4969: the next window (create group, paywall, add friend) opens only once this sheet's window has really gone.
  const newMessageHandoff = useCloseThen();
  // #4969: report sheet -> result alert, friends sheet -> friend actions sheet.
  const reportHandoff = useCloseThen();
  const friendsHandoff = useCloseThen();
  const [chatActionsTarget, setChatActionsTarget] = useState<ChatListItemConversation | null>(null);
  const [showArchivedList, setShowArchivedList] = useState(false);
  const [friendsModalTab, setFriendsModalTab] = useState<FriendsModalTab>("friend-list");
  // ORCH-1371 [add-friend-country-picker-hidden]: hoisted add-friend country
  // picker state — must survive the friends sheet's RN <Modal> drop (which
  // unmounts AddFriendView). Mirrors AddFriendView's old local defaults.
  const [addFriendCountry, setAddFriendCountry] = useState<CountryData>(
    () =>
      getCountryByCode(getDefaultCountryCode()) ?? {
        code: "US",
        name: "United States",
        dialCode: "+1",
        flag: "\u{1F1FA}\u{1F1F8}",
      }
  );
  const [addFriendPhone, setAddFriendPhone] = useState("");
  const [addFriendPickerOpen, setAddFriendPickerOpen] = useState(false);
  // Issue #4114 Wave 2b: the Add a friend sheet (opened from New message and the
  // friends sheet's Add), and the blocked view inside the Friends tab.
  const [showAddFriendSheet, setShowAddFriendSheet] = useState(false);
  const [showBlockedView, setShowBlockedView] = useState(false);
  const [requestBusyKey, setRequestBusyKey] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  // ── Friends data via useFriends hook ─────────────────────
  const {
    friends: dbFriends,
    fetchFriends,
    friendRequests,
    loadFriendRequests,
    acceptFriendRequest,
    declineFriendRequest,
    removeFriend,
    blockFriend,
    unblockFriend,
    addFriend,
    cancelFriendRequest,
    blockedUsers = [],
    loading: friendsLoading,
    requestsLoading,
    fetchBlockedUsers,
  } = useFriends();

  // #4111 Wave D: the guest's brand enquiries (own query + realtime). They
  // come straight from here, so the Explorer guest-only rule (D19) and the
  // brand-channel fold never touch them.
  const enquiryRows = useEnquiryChatRows(user?.id ?? null);

  // Issue #4114: pull-to-refresh reloads chats AND friends (it used to reload
  // friends only). Declared after fetchConversations below.

  // ── Mute tracking ────────────────────────────────────────
  const [mutedUserIds, setMutedUserIds] = useState<string[]>([]);

  const fetchMutedUsers = useCallback(async () => {
    const { data, error } = await muteService.getMutedUserIds();
    if (!error && data) {
      setMutedUserIds(data);
    }
  }, []);

  useEffect(() => {
    fetchMutedUsers();
  }, [fetchMutedUsers]);

  // ── Conversations data ───────────────────────────────────
  // Issue #4265: ONE owner — the React Query entry chatListKeys.list(userId).
  // Cached and persisted, so a revisit renders the list at once (no skeleton)
  // and refreshes in the background after CHAT_LIST_STALE_TIME_MS. Every local
  // change (archive, delete, mark read, realtime message, optimistic send…)
  // writes into that entry through `setConversations` below.
  const chatListQuery = useChatList(user?.id ?? null, chatListDeps);
  const chatListView = chatListViewState(chatListQuery);
  const conversations = (chatListView.conversations ?? EMPTY_CONVERSATIONS) as Conversation[];
  // Stable like a state setter; always writes the signed-in user's entry.
  const chatListKeyRef = useRef(chatListKeys.list(user?.id ?? 'none'));
  chatListKeyRef.current = chatListKeys.list(user?.id ?? 'none');
  const setConversations = useCallback((updater: (current: Conversation[]) => Conversation[]) => {
    updateChatListConversations<Conversation>(queryClient, chatListKeyRef.current, updater);
  }, [queryClient]);
  // Issue #4435: a removed chat comes back on the server when anyone writes in
  // it. The list never hand-builds a row for it: when a message lands in a
  // chat that is not in the list, the list refetches and the server's row
  // returns at the top.
  const listedConversationIds = useMemo(() => new Set(conversations.map((conversation) => conversation.id)), [conversations]);
  const conversationsRef = useRef<Conversation[]>(conversations);
  conversationsRef.current = conversations;
  const listedConversationIdsRef = useRef<ReadonlySet<string>>(listedConversationIds);
  listedConversationIdsRef.current = listedConversationIds;
  // #4459: true when the conversation is a brand Guest chat (sends go through the RPC).
  const isBrandGuestsConversation = useCallback((conversationId: string): boolean => {
    const row = conversationsRef.current.find((conversation) => conversation.id === conversationId);
    return (row as ChatListItemConversation | undefined)?.linked_entity_type === 'brand_guests'
      || (activeChatRef.current?.brandGuest?.brandId != null && activeChatRef.current?.id === conversationId);
  }, []);
  // #4459: the Guest chat rate limit (the composer shows the amber countdown).
  const [brandGuestRateLimit, setBrandGuestRateLimit] = useState<{ conversationId: string; until: number } | null>(null);
  // #4459: a deep-linked chat waiting for the list to load it (see the resolver).
  const [pendingDeepLinkChat, setPendingDeepLinkChat] = useState<{ id: string; refreshed: boolean; fromPush?: boolean } | null>(null);
  // #4459: the words of a send the rate limit refused, put back in the composer.
  const [restoreDraft, setRestoreDraft] = useState<{ conversationId: string; text: string; nonce: number } | null>(null);
  const refreshListIfMissing = useCallback((conversationId: string) => {
    if (!listedConversationIdsRef.current.has(conversationId)) refreshChatListAfterConversationChange();
  }, []);
  // Issue #4114 / #4459: brands this user is on the team of. Explorer is the
  // guest app: those brands' Guest chats are host chats, run in the Host app,
  // and hidden here everywhere. The loaded list carries the fresh set; before
  // it has one, the last cached set (so the first frame is right on every
  // launch after the first); null only while nothing is known (hides nothing).
  const [cachedTeamBrandIds, setCachedTeamBrandIds] = useState<ReadonlySet<string> | null>(null);
  const loadedTeamBrandIds = chatListQuery.data?.teamBrandIds ?? null;
  const teamBrandIds = useMemo<ReadonlySet<string> | null>(
    () => (loadedTeamBrandIds ? new Set(loadedTeamBrandIds) : cachedTeamBrandIds),
    [cachedTeamBrandIds, loadedTeamBrandIds],
  );
  // Explorer's chats: everything but host chats (list, search, filters, archive, unread).
  const explorerChats = useMemo(
    () => explorerConversations(conversations as ChatListItemConversation[], teamBrandIds) as Conversation[],
    [conversations, teamBrandIds],
  );
  // A cached list never shows the skeleton or, on a timeout, an error row: the
  // timeout is expected recovery after the app was in the background.
  // Issue #4275: with no rows to show, a settled failure (timeouts too) is the error
  // row, also over a cached empty list: that says nothing about the server right now.
  const error = chatListView.failed ? t('connections:failed_load') : null;

  // ── Archive state (ORCH-0435) ───────────────────────────
  // Issue #4265: read from the list (archive / unarchive patch `archived_at`).
  const archivedIds = useMemo(() => archivedConversationIds(conversations as ChatListItemConversation[]), [conversations]);
  const [showArchived, setShowArchived] = useState(false);
  const [lifecycleBusyIds, setLifecycleBusyIds] = useState<Set<string>>(new Set());

  const runLifecycle = useCallback(async (conversationId: string, action: 'archive' | 'unarchive' | 'hide'): Promise<boolean> => {
    setLifecycleBusyIds((current) => new Set(current).add(conversationId));
    const result = await messagingService.setConversationLifecycle(conversationId, action);
    setLifecycleBusyIds((current) => { const next = new Set(current); next.delete(conversationId); return next; });
    if (result.error) {
      const copy = action === 'archive' ? t('connections:archive_failed')
        : action === 'unarchive' ? t('connections:unarchive_failed')
        : t('connections:remove_failed');
      AccessibilityInfo.announceForAccessibility(copy);
      Alert.alert(copy);
      return false;
    }
    invalidateContentShareRecipients();
    return true;
  }, [t]);

  const handleArchiveChat = useCallback(async (conversationId: string) => {
    if (!await runLifecycle(conversationId, 'archive')) return;
    // Issue #4114: an archived chat gives its pin back (the 3-pin limit counts
    // every pinned row, so a hidden pin would block a visible one).
    const archived = conversations.find((conversation) => conversation.id === conversationId) as ChatListItemConversation | undefined;
    const archivedAt = new Date().toISOString();
    setConversations((current) => current.map((conversation) =>
      conversation.id === conversationId
        ? ({ ...conversation, archived_at: archivedAt, ...(archived?.pinned_at ? { pinned_at: null } : {}) } as Conversation)
        : conversation));
    if (archived?.pinned_at) {
      const result = await messagingService.setConversationListState(conversationId, 'unpin');
      if (result.error) console.warn('[ConnectionsPage] unpin after archive failed', result.error);
    }
  }, [conversations, runLifecycle]);

  // #4459: a brand Guest chat is one real conversation, archived like any
  // other. A Removed row has no conversation: archiving it is not offered.
  const handleArchiveRow = useCallback(async (rowId: string) => {
    if (rowId.startsWith(REMOVED_BRAND_GUESTS_ID_PREFIX)) return;
    await handleArchiveChat(rowId);
  }, [handleArchiveChat]);

  const handleUnarchiveChat = useCallback(async (conversationId: string) => {
    if (await runLifecycle(conversationId, 'unarchive')) {
      setConversations((current) => current.map((conversation) =>
        conversation.id === conversationId ? ({ ...conversation, archived_at: null } as Conversation) : conversation));
    }
  }, [runLifecycle, setConversations]);

  // #4459: "Remove from chat list" on a Removed row. The removal stays; only
  // the row goes (it never comes back on its own).
  const dismissRemovedRow = useCallback(async (row: ChatListItemConversation) => {
    const brandId = row.brand_id;
    if (!brandId) return;
    const result = await messagingService.dismissRemovedBrandGuestChat(brandId);
    if (result.error) {
      showToast({ message: t('connections:brand_guests_remove_failed'), type: 'error' });
      return;
    }
    setConversations((current) => current.filter((conversation) => conversation.id !== row.id));
    showToast({ message: t('connections:brand_guests_removed_from_list'), type: 'success' });
  }, [setConversations, showToast, t]);

  // #4459: Leave a brand Guest chat (sticky: new bookings do not add you back;
  // you can rejoin from a booking).
  const confirmLeaveBrandGuests = useCallback((conversationId: string, brandName: string, onLeft?: () => void) => {
    Alert.alert(
      t('connections:brand_chat_leave_title', { brand: brandName }),
      t('connections:brand_guests_leave_body', { brand: brandName }),
      [
        { text: t('common:cancel'), style: 'cancel' },
        { text: t('connections:action_leave'), style: 'destructive', onPress: () => void (async () => {
          setLifecycleBusyIds((current) => new Set(current).add(conversationId));
          const result = await messagingService.leaveBrandGuestChat(conversationId);
          setLifecycleBusyIds((current) => { const next = new Set(current); next.delete(conversationId); return next; });
          if (result.error) {
            const copy = t('connections:leave_failed');
            AccessibilityInfo.announceForAccessibility(copy); Alert.alert(copy); return;
          }
          setConversations((current) => current.filter((conversation) => conversation.id !== conversationId));
          showToast({ message: t('connections:brand_chat_left_toast', { brand: brandName }), type: 'success' });
          onLeft?.();
        })() },
      ],
    );
  }, [setConversations, showToast, t]);

  const handleDeleteChat = useCallback((conversationId: string) => {
    const row = conversations.find((conversation) => conversation.id === conversationId) as ChatListItemConversation | undefined;
    if (row && isRemovedBrandGuestsRow(row)) {
      void dismissRemovedRow(row);
      return;
    }
    if (row?.linked_entity_type === 'brand_guests') {
      confirmLeaveBrandGuests(conversationId, row.eventBrandName || row.name || '');
      return;
    }
    const isGroup = row?.type === 'group';
    if (isGroup) {
      Alert.alert(t('connections:leave_group_title', { defaultValue: 'Leave group?' }), t('connections:leave_group_body'), [
        { text: t('common:cancel'), style: 'cancel' },
        { text: t('connections:action_leave'), style: 'destructive', onPress: () => void (async () => {
          setLifecycleBusyIds((current) => new Set(current).add(conversationId));
          const result = await messagingService.leaveGroupConversation(conversationId, user?.id ?? '');
          setLifecycleBusyIds((current) => { const next = new Set(current); next.delete(conversationId); return next; });
          if (result.error) {
            const copy = t('connections:leave_failed');
            AccessibilityInfo.announceForAccessibility(copy); Alert.alert(copy); return;
          }
          setConversations((current) => current.filter((conversation) => conversation.id !== conversationId));
          invalidateContentShareRecipients();
        })() },
      ]);
      return;
    }
    Alert.alert(t('connections:remove_chat_title', { defaultValue: 'Remove chat?' }), t('connections:remove_chat_body'), [
      { text: t('common:cancel'), style: 'cancel' },
      {
        text: t('connections:action_remove'), style: 'destructive', onPress: () => void (async () => {
          if (!await runLifecycle(conversationId, 'hide')) return;
          setConversations(prev => prev.filter(c => c.id !== conversationId));
          AccessibilityInfo.announceForAccessibility(t('connections:chat_removed', { defaultValue: 'Chat removed.' }));
        })()
      },
    ]);
  }, [confirmLeaveBrandGuests, conversations, dismissRemovedRow, runLifecycle, t, user?.id]);

  // ── Messaging state ──────────────────────────────────────
  const [activeChat, setActiveChat] = useState<Friend | null>(null);
  const activeChatRef = useRef<Friend | null>(null);
  activeChatRef.current = activeChat;
  const [showMessageInterface, setShowMessageInterface] = useState(false);
  const [currentConversationId, setCurrentConversationId] = useState<string | null>(null);
  // Issue #4832: the open chat, so a profile opened from it can come back to it.
  const chatReturnTarget = useCallback((): FriendProfileReturnTo | undefined => {
    const conversationId = currentConversationId ?? undefined;
    const row = conversationId ? conversations.find((conv) => conv.id === conversationId) : undefined;
    const dmUserId = row?.type === "group" ? undefined : activeChat?.id || undefined;
    if (!conversationId && !dmUserId) return undefined;
    return { conversationId, dmUserId };
  }, [activeChat?.id, conversations, currentConversationId]);
  const handleViewProfileFromChat = useCallback((friendUserId: string) => {
    onNavigateToFriendProfile?.(friendUserId, { returnTo: chatReturnTarget() });
  }, [chatReturnTarget, onNavigateToFriendProfile]);
  // Issue #4114: ONE owner for every chat's messages. The open chat's list is
  // derived from the per-conversation store, and every write goes through
  // `writeConversationMessages` → `mergeMessages` (keyed `clientId || id`,
  // sorted by time, pending sends kept through refreshes). There is no second
  // "visible messages" copy to drift from the store.
  const [messagesCache, setMessagesCache] = useState<Record<string, Message[]>>({});
  const messagesCacheRef = useRef<Record<string, Message[]>>({});
  messagesCacheRef.current = messagesCache;
  const messages = useMemo<Message[]>(
    () => (currentConversationId ? messagesCache[currentConversationId] ?? EMPTY_MESSAGES : EMPTY_MESSAGES),
    [currentConversationId, messagesCache],
  );
  /** The key older-history paging is tracked under: the open chat. */
  const threadPagingKey = currentConversationId;
  // Issue #4114: which conversation's live channel is open (released on switch/back).
  const subscribedConversationIdRef = useRef<string | null>(null);
  // Issue #4114 Wave 3: chats whose first server read has finished (either
  // way), so an empty chat shows a loader instead of flashing "Start a
  // conversation" before its messages arrive.
  const [messagesSettledIds, setMessagesSettledIds] = useState<ReadonlySet<string>>(() => new Set());
  const markMessagesSettled = useCallback((conversationId: string) => {
    setMessagesSettledIds((prev) => (prev.has(conversationId) ? prev : new Set(prev).add(conversationId)));
  }, []);
  // Issue #4114: older-history paging for the open chat.
  const [olderPaging, setOlderPaging] = useState<{ conversationId: string | null; hasMore: boolean; loading: boolean }>({
    conversationId: null,
    hasMore: false,
    loading: false,
  });
  const olderLoadInFlightRef = useRef<string | null>(null);
  // Issue #4114: client ids of sends in flight, so a double tap on Retry sends once.
  const sendsInFlightRef = useRef<Set<string>>(new Set());
  // Issue #4114 Wave 4: upload progress (0..1) of media sends, by client id.
  const [mediaUploadProgress, setMediaUploadProgress] = useState<Record<string, number>>({});
  const [activeChatIsBlocked, setActiveChatIsBlocked] = useState(false);
  const [activeChatIsUnfriended, setActiveChatIsUnfriended] = useState(false);
  const [activeChatIsDeletedAccount, setActiveChatIsDeletedAccount] = useState(false);
  const conversationChannelRef = useRef<any>(null);
  const broadcastSeenIds = useRef(new Set<string>());
  // Tracks the most-recently selected chat — used to discard stale background block-check results
  const latestSelectedChatRef = useRef<string | null>(null);
  const conversationsForOpenDmRef = useRef(conversations);
  conversationsForOpenDmRef.current = conversations;
  const dbFriendsForOpenDmRef = useRef(dbFriends);
  dbFriendsForOpenDmRef.current = dbFriends;
  // ── Network state ──────────────────────────────────────
  const { isConnected, isInternetReachable } = useNetworkMonitor();
  const isOffline = !isConnected || !isInternetReachable;

  // Current user's display name — needed for broadcast payload
  const profile = useAppStore((state) => state.profile);
  const currentUserDisplayName = useMemo(() => {
    if (profile?.display_name) return profile.display_name;
    if (profile?.first_name && profile?.last_name)
      return `${profile.first_name} ${profile.last_name}`;
    return "Unknown";
  }, [profile]);

  // ── Modal state (for MessageInterface actions) ───────────
  const [showAddToBoardModal, setShowAddToBoardModal] = useState(false);
  // ORCH-0987 unify: the friend whose shared more-menu (FriendActionsSheet) is open.
  // `actionsFriend` stays set after the sheet hides so the sheet (and its sub-modals —
  // AddToBoardModal/Block/Report) remain mounted long enough to present; only
  // `actionsSheetVisible` toggles the sheet itself (mirrors the profile mount).
  const [actionsFriend, setActionsFriend] = useState<UseFriend | null>(null);
  const [actionsSheetVisible, setActionsSheetVisible] = useState(false);
  const [selectedFriendForBoard, setSelectedFriendForBoard] = useState<Friend | null>(null);
  const [showReportModal, setShowReportModal] = useState(false);
  const [selectedUserToReport, setSelectedUserToReport] = useState<Friend | null>(null);
  const [showBlockModal, setShowBlockModal] = useState(false);
  const [selectedUserToBlock, setSelectedUserToBlock] = useState<Friend | null>(null);
  const [blockLoading, setBlockLoading] = useState(false);
  const [muteLoadingFriendId, setMuteLoadingFriendId] = useState<string | null>(null);

  // ── Pairing data (ORCH-0435 Phase A) ────────────────────
  const { data: pairingPills = [] } = usePairingPills(user?.id);
  const { data: incomingPairRequests = [] } = useIncomingPairRequests(user?.id);
  const sendPairMutation = useSendPairRequest();
  const cancelPairRequestMutation = useCancelPairRequest();
  const cancelPairInviteMutation = useCancelPairInvite();
  const acceptPairRequestMutation = useAcceptPairRequest();
  const declinePairRequestMutation = useDeclinePairRequest();
  const unpairMutation = useUnpair();
  const [showPairRequestModal, setShowPairRequestModal] = useState(false);
  const [showCreateGroupChatSheet, setShowCreateGroupChatSheet] = useState(false);
  // Issue #4435: the "{name} is live" link sheet shown over a new group's chat.
  const [liveGroup, setLiveGroup] = useState<{ conversationId: string; name: string; friendFirstNames: string[] } | null>(null);
  const [showPaywall, setShowPaywall] = useState(false);
  // ORCH-1239: which gated feature opened the paywall (drives header/analytics).
  // Group-chat create path opens it as 'session_creation'; pairing paths as 'pairing'.
  const [paywallFeature, setPaywallFeature] = useState<GatedFeature>('session_creation');
  const [processingInviteIds, setProcessingInviteIds] = useState<Set<string>>(new Set());
  const [showIncomingPairRequest, setShowIncomingPairRequest] = useState<PairRequest | null>(null);

  // META-ORCH-0991 Wave C — §13 one-sheet-at-a-time gate for the friends modal.
  // Every child surface the friends modal can open is itself an RN-Modal-backed
  // surface (wrapInRNModal BaseBottomSheet, center-dialog, or RN <Modal>). Two
  // RN-Modal-backed surfaces cannot co-present on iOS, so while any child is open
  // the friends sheet's window is dropped (visible gated below). handleFriendsModalClose
  // swallows the suppress-for-child close (BaseBottomSheet fires onClose on
  // onChange(-1) when visible flips false) so suppressing for a child does NOT
  // tear down the whole friends flow — only a genuine user dismiss propagates.
  const anyFriendsChildOpen =
    addFriendPickerOpen ||
    showAddFriendSheet ||
    actionsSheetVisible ||
    showPairRequestModal ||
    showNewMessageSheet ||
    !!chatActionsTarget ||
    showCreateGroupChatSheet ||
    showReportModal ||
    showBlockModal ||
    showAddToBoardModal ||
    showPaywall ||
    !!showIncomingPairRequest;
  const handleFriendsModalClose = useCallback(() => {
    if (anyFriendsChildOpen) return;
    dismissKeyboard();
    setShowFriendsModal(false);
  }, [anyFriendsChildOpen, dismissKeyboard]);

  // ORCH-1371: apply a picked country to the hoisted add-friend state
  // (mirrors AddFriendView's deleted handleCountrySelect).
  const handleAddFriendCountrySelect = useCallback((code: string) => {
    const c = getCountryByCode(code);
    if (c) setAddFriendCountry(c);
  }, []);

  // ORCH-1371: preserve pre-1371 reopen semantics. Before the hoist,
  // AddFriendView unmounted on modal close, so reopening showed an empty field +
  // the default country. `showFriendsModal` stays true across a picker
  // round-trip (only `anyFriendsChildOpen` gates the sheet's `visible`), so this
  // effect does NOT fire mid-round-trip → the typed value survives the picker;
  // it fires only on a genuine reopen → matches the old empty-on-reopen behavior.
  // Issue #4114 Wave 2b: the same reset fires on a genuine open of the Add a
  // friend sheet. A picker round-trip changes neither flag (only the picker flag
  // gates the sheet's `visible`), so the typed number survives the picker.
  useEffect(() => {
    if (showFriendsModal || showAddFriendSheet) {
      setAddFriendPhone("");
      setAddFriendCountry(
        getCountryByCode(getDefaultCountryCode()) ?? {
          code: "US",
          name: "United States",
          dialCode: "+1",
          flag: "\u{1F1FA}\u{1F1F8}",
        }
      );
      setAddFriendPickerOpen(false);
    }
  }, [showFriendsModal, showAddFriendSheet]);

  const pairedUserIds = useMemo(() => new Set(
    pairingPills.filter(p => p.pillState === 'active' && p.pairedUserId != null).map(p => p.pairedUserId!)
  ), [pairingPills]);

  const pendingPairUserIds = useMemo(() => new Set(
    pairingPills.filter(p => p.pillState !== 'active' && p.pairedUserId != null).map(p => p.pairedUserId!)
  ), [pairingPills]);


  // ── Derived data ─────────────────────────────────────────
  const incomingRequests = useMemo(() => {
    return friendRequests
      .filter((r) => r.type === "incoming" && r.status === "pending")
      .map((r) => ({ ...r, _source: "legacy" as const }));
  }, [friendRequests]);

  const outgoingRequests = useMemo(() => {
    return friendRequests.filter(
      (r) => r.type === "outgoing" && r.status === "pending"
    );
  }, [friendRequests]);

  // ── Issue #4114 Wave 2b: friends sheet data ──────────────
  const { data: hiddenIncomingPairRequests = [] } = useIncomingHiddenPairRequests(user?.id);
  const { data: legacyPhoneInvites = [] } = usePendingPhoneInvites();
  const { tier: pairingTier } = useEffectiveTier(user?.id);
  const maxPairings = getTierLimits(pairingTier).maxPairings;
  const pairedPills = useMemo(() => activePairs(pairingPills), [pairingPills]);
  const pairTile = useMemo(
    () => pairTileState({ pairedCount: pairedPills.length, isUnlimited: maxPairings < 0, freeLimit: maxPairings }),
    [pairedPills.length, maxPairings],
  );
  const receivedRows = useMemo(
    () =>
      buildReceivedRows({
        incomingFriendRequests: incomingRequests,
        hiddenPairRequests: hiddenIncomingPairRequests,
        visiblePairRequests: incomingPairRequests,
      }),
    [incomingRequests, hiddenIncomingPairRequests, incomingPairRequests],
  );
  const sentRows = useMemo(
    () =>
      buildSentRows({
        outgoingFriendRequests: outgoingRequests,
        pairingPills,
        legacyPhoneInvites,
      }),
    [outgoingRequests, pairingPills, legacyPhoneInvites],
  );

  const openPairingPaywall = useCallback(() => {
    setPaywallFeature('pairing');
    setShowPaywall(true);
  }, []);

  // Issue #4114: the friend_request_accepted analytics moved here from the dead
  // FriendRequestsModal (it was the only place they fired).
  const trackFriendAccepted = useCallback((requestId: string, senderName: string) => {
    mixpanelService.trackFriendRequestAccepted({ requestId, senderName });
    logAppsFlyerEvent('friend_request_accepted', { source: 'friends_sheet' });
  }, []);

  const handleAcceptReceived = useCallback(async (row: ReceivedRow) => {
    if (requestBusyKey) return;
    HapticFeedback.medium();
    setRequestBusyKey(row.key);
    try {
      if (row.kind === "friend_pair") {
        // ONE Accept: the friend accept (its trigger reveals the pair request),
        // then the pair accept. At the limit they are still friends.
        onFriendAccepted?.();
        const result = await runCombinedAccept(row, user?.id ?? "", {
          acceptFriend: acceptFriendRequest,
          acceptPair: (pairRequestId) => acceptPairRequestMutation.mutateAsync(pairRequestId),
        });
        trackFriendAccepted(row.friendRequestId, row.name);
        if (result.paired) {
          showToast({ message: t('connections:fs_now_paired', { name: row.name }), type: 'success' });
        } else if (result.limit === "mine") {
          showToast({ message: t('connections:fs_now_friends', { name: row.name }), type: 'info' });
          openPairingPaywall();
        } else if (result.limit === "theirs") {
          showToast({ message: t('connections:fs_friends_pair_waiting', { name: row.name }), type: 'info' });
        } else {
          showToast({ message: t('connections:fs_now_friends', { name: row.name }), type: 'info' });
        }
      } else if (row.kind === "friend") {
        onFriendAccepted?.();
        await acceptFriendRequest(row.friendRequestId);
        trackFriendAccepted(row.friendRequestId, row.name);
        showToast({ message: t('connections:fs_now_friends', { name: row.name }), type: 'success' });
      } else {
        try {
          await acceptPairRequestMutation.mutateAsync(row.pairRequestId);
          showToast({ message: t('connections:fs_paired_with', { name: row.name }), type: 'success' });
        } catch (err) {
          // ORCH-1239 / #4114: the paywall opens on EVERY pair-limit hit.
          if (err instanceof Error && err.message === 'pairing_limit_reached') openPairingPaywall();
          else throw err;
        }
      }
    } catch (err) {
      showMutationError(err, 'accepting request', showToast);
    } finally {
      setRequestBusyKey(null);
    }
  }, [requestBusyKey, user?.id, acceptFriendRequest, acceptPairRequestMutation, trackFriendAccepted, onFriendAccepted, showToast, t, openPairingPaywall]);

  const handleDeclineReceived = useCallback(async (row: ReceivedRow) => {
    if (requestBusyKey) return;
    HapticFeedback.warning();
    setRequestBusyKey(row.key);
    try {
      if (row.kind === "pair") await declinePairRequestMutation.mutateAsync(row.pairRequestId);
      else await declineFriendRequest(row.friendRequestId);
    } catch (err) {
      showMutationError(err, 'declining request', showToast);
    } finally {
      setRequestBusyKey(null);
    }
  }, [requestBusyKey, declinePairRequestMutation, declineFriendRequest, showToast]);

  // Called only after the person confirmed in RequestsView (every Cancel asks once).
  const handleCancelSent = useCallback(async (row: SentRow) => {
    setRequestBusyKey(row.key);
    try {
      if (row.kind === "friend_request") await cancelFriendRequest(row.friendRequestId);
      else if (row.kind === "phone_invite") {
        if (row.pairInviteId) await cancelPairInviteMutation.mutateAsync(row.pairInviteId);
        if (row.legacyInviteId) {
          await cancelPendingInvite(row.legacyInviteId);
          await queryClient.invalidateQueries({ queryKey: phoneInviteKeys.all });
        }
      } else await cancelPairRequestMutation.mutateAsync(row.pairRequestId);
      if (row.kind === "friend_pair_request") void loadFriendRequests();
    } catch (err) {
      showMutationError(err, 'cancelling request', showToast);
    } finally {
      setRequestBusyKey(null);
    }
  }, [cancelFriendRequest, cancelPairInviteMutation, cancelPairRequestMutation, queryClient, loadFriendRequests, showToast]);

  // Issue #4114: the friends sheet's Add and New message's "Add a friend" open the
  // one Add a friend sheet. The friends sheet stays "open" underneath (the
  // anyFriendsChildOpen gate drops its window) and returns when this closes.
  const openAddFriendSheet = useCallback(() => {
    dismissKeyboard();
    setShowAddFriendSheet(true);
  }, [dismissKeyboard]);
  const closeAddFriendSheet = useCallback(() => {
    setShowAddFriendSheet(false);
  }, []);
  // BaseBottomSheet fires onClose on every hide, including the drop for the
  // country picker; only a genuine swipe-down (picker closed) closes the flow.
  const handleAddFriendSheetClose = useCallback(() => {
    if (addFriendPickerOpen) return;
    setShowAddFriendSheet(false);
  }, [addFriendPickerOpen]);

  // Reset badge when NEW requests arrive after dismissal
  const prevRequestCountRef = useRef(0);
  useEffect(() => {
    const total = incomingRequests.length + incomingPairRequests.length;
    if (total > prevRequestCountRef.current && badgeDismissed) {
      setBadgeDismissed(false);
    }
    prevRequestCountRef.current = total;
  }, [incomingRequests.length, incomingPairRequests.length, badgeDismissed]);

  // Sort conversations by most recent message
  const sortedConversations = useMemo(() => {
    const pending = explorerChats
      .filter(isPendingInviteConversation)
      .sort((a, b) => {
        const aTime = a.__pendingInvite.createdAt || a.created_at;
        const bTime = b.__pendingInvite.createdAt || b.created_at;
        return new Date(bTime).getTime() - new Date(aTime).getTime();
      });
    // Issue #4114: pinned chats first (in pin order), then most recent activity.
    const regular = sortChatList(
      explorerChats.filter((conversation) => !isPendingInviteConversation(conversation)),
    );
    return [...pending, ...regular].filter(c => !archivedIds.has(c.id));
  }, [explorerChats, archivedIds]);

  // #4459: the server holds one Guest chat per brand, so there is nothing to
  // fold; buildBrowseItems sorts (pinned first, then activity).
  const listConversations = sortedConversations;

  // #4630 (F-8): the archived list orders by the same activity time as the list.
  const archivedConversations = useMemo(() => {
    return [...explorerChats]
      .filter(c => archivedIds.has(c.id))
      .sort((a, b) =>
        chatActivityTime(b as ChatListItemConversation) - chatActivityTime(a as ChatListItemConversation));
  }, [explorerChats, archivedIds]);

  // #4630 D11: the Unread chip shows how many chats are unread.
  const unreadChatCount = useMemo(
    () => listConversations.filter((conversation) => isUnreadChat(conversation as ChatListItemConversation)).length,
    [listConversations],
  );

  // Search-filtered conversations
  const filteredConversations = useMemo(() => {
    const q = normalizeSearchText(searchQuery);
    if (!q) return listConversations;

    return listConversations.filter((conv) => {
      // #4459: a brand Guest chat matches its brand name and its last message.
      if (isBrandGuestsRow(conv as ChatListItemConversation)) {
        return normalizeSearchText((conv as ChatListItemConversation).eventBrandName || conv.name || "").includes(q) ||
          normalizeSearchText(conv.last_message?.content || "").includes(q);
      }
      if (isPendingInviteConversation(conv)) {
        return normalizeSearchText(conv.__pendingInvite.inviterDisplayName).includes(q);
      }

      const otherParticipants = conv.participants.filter((p) => p.id !== user?.id);
      const searchableParticipants =
        otherParticipants.length > 0 ? otherParticipants : conv.participants;

      const nameMatch = searchableParticipants.some((p) => {
        const candidateNames = [
          getDisplayName(p, ""),
          p.display_name || "",
          p.username || "",
          p.username ? `@${p.username}` : "",
          [p.first_name, p.last_name].filter(Boolean).join(" "),
        ];

        return candidateNames.some((candidate) =>
          normalizeSearchText(candidate).includes(q)
        );
      });

      const contentCandidates = [
        conv.name || "",
        conv.last_message?.content || "",
        conv.last_message?.message_type === "image" ? "photo image" : "",
        conv.last_message?.message_type === "file" ? "file attachment document" : "",
      ];
      const contentMatch = contentCandidates.some((candidate) =>
        normalizeSearchText(candidate).includes(q)
      );

      return nameMatch || contentMatch;
    });
  }, [listConversations, searchQuery, user?.id]);
  // #4111 Wave D: search also finds enquiries (brand name, topic, last
  // message); they are woven in by recency and never merged into other rows.
  const visibleConversations = useMemo(
    () => mergeEnquiryConversations(filteredConversations, enquiryRows.conversations, searchQuery),
    [enquiryRows.conversations, filteredConversations, searchQuery],
  );
  // Browse mode: every enquiry, after D19 and the brand-channel fold.
  const browseConversations = useMemo(
    () => mergeEnquiryConversations(listConversations, enquiryRows.conversations, ""),
    [enquiryRows.conversations, listConversations],
  );


  // ── Issue #4265: refresh the one chat list query ──────────
  // The list itself is the React Query entry chatListKeys.list(userId)
  // (useChatList above): cached and persisted, so a revisit renders at once and
  // refreshes quietly. Every "reload the chats" call site refetches that entry;
  // the reads and the row transform live in connections/chatListLoad.ts.
  // Issue #4275: settles when the first attempt does. A failing refresh keeps
  // retrying in the background, but pull to refresh and accepting an invite no
  // longer wait out every retry (about 130 s) for it.
  const fetchConversations = useCallback((userId: string): Promise<void> =>
    refreshUntilFirstFailure(userId, () => queryClient.refetchQueries({ queryKey: chatListKeys.list(userId), exact: true })),
  [queryClient]);

  // ── Issue #4114: pull-to-refresh reloads chats and friends ──
  // Pull to refresh: chats start first; friends (awaited, issue-1638 C3.7)
  // and then the #4111 enquiry rows reload while they run.
  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const chats = user?.id ? fetchConversations(user.id) : Promise.resolve();
      await fetchFriends();
      await enquiryRows.refetch();
      await chats;
    } finally {
      setIsRefreshing(false);
    }
  }, [enquiryRows.refetch, fetchConversations, fetchFriends, user?.id]);

  const patchConversation = useCallback((conversationId: string, patch: Partial<ChatListItemConversation>) => {
    setConversations((current) => current.map((conversation) =>
      conversation.id === conversationId ? ({ ...conversation, ...patch } as Conversation) : conversation));
  }, []);

  // ── Issue #4114: pin up to 3 chats (client check + server trigger) ──
  const handleTogglePin = useCallback(async (conversation: ChatListItemConversation) => {
    // #4459: a Removed row has no conversation to pin.
    if (isRemovedBrandGuestsRow(conversation)) return;
    const pinning = !conversation.pinned_at;
    if (pinning && !canPinChat(conversations as ChatListItemConversation[], conversation.id)) {
      HapticFeedback.warning();
      showToast({ message: t('connections:pin_limit', { count: MAX_PINNED_CHATS }), type: 'info' });
      return;
    }
    HapticFeedback.light();
    const previous = conversation.pinned_at ?? null;
    patchConversation(conversation.id, { pinned_at: pinning ? new Date().toISOString() : null });
    const result = await messagingService.setConversationListState(conversation.id, pinning ? 'pin' : 'unpin');
    if (result.error) {
      patchConversation(conversation.id, { pinned_at: previous });
      showToast({
        message: result.pinLimitReached
          ? t('connections:pin_limit', { count: MAX_PINNED_CHATS })
          : t('connections:pin_failed'),
        type: result.pinLimitReached ? 'info' : 'error',
      });
    }
  }, [conversations, patchConversation, showToast, t]);

  // ── Issue #4114: mark unread is a private flag, never a read-receipt change ──
  const handleToggleUnread = useCallback(async (conversation: ChatListItemConversation) => {
    const marking = !conversation.marked_unread_at;
    HapticFeedback.light();
    const previous = conversation.marked_unread_at ?? null;
    patchConversation(conversation.id, { marked_unread_at: marking ? new Date().toISOString() : null });
    const result = await messagingService.setConversationListState(conversation.id, marking ? 'mark_unread' : 'mark_read');
    if (result.error) {
      patchConversation(conversation.id, { marked_unread_at: previous });
      showToast({ message: t('connections:unread_failed'), type: 'error' });
    }
  }, [patchConversation, showToast, t]);

  // ── Issue #4114: mute (direct chats; mute is per person) ──
  // One owner for the list row and the 1:1 chat's menu. Resolves whether the
  // change reached the server; a failure rolls back and toasts.
  const toggleMuteForUser = useCallback(async (otherUserId: string): Promise<boolean> => {
    const wasMuted = mutedUserIds.includes(otherUserId);
    HapticFeedback.light();
    setMutedUserIds((current) => wasMuted ? current.filter((id) => id !== otherUserId) : [...current, otherUserId]);
    const result = wasMuted ? await muteService.unmuteUser(otherUserId) : await muteService.muteUser(otherUserId);
    if (!result.success) {
      setMutedUserIds((current) => wasMuted ? [...current, otherUserId] : current.filter((id) => id !== otherUserId));
      showToast({ message: t('connections:mute_error'), type: 'error' });
      return false;
    }
    return true;
  }, [mutedUserIds, showToast, t]);

  const handleToggleMuteChat = useCallback(async (conversation: ChatListItemConversation) => {
    const other = conversation.participants.find((participant) => participant.id !== user?.id);
    if (!other?.id) return;
    await toggleMuteForUser(other.id);
  }, [toggleMuteForUser, user?.id]);

  const handleOpenChatActions = useCallback((conversation: ChatListItemConversation) => {
    HapticFeedback.medium();
    setChatActionsTarget(conversation);
  }, []);

  // ── Startup reads that never block the list (issue #4265) ─────
  // The list loads through useChatList the moment the page mounts; these two
  // AsyncStorage reads used to run first and hold it back.
  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    // Issue #4114: the last known team set, before the first fresh read, so
    // host chats are hidden (and guests' chats folded) from the first frame.
    AsyncStorage.getItem(teamBrandCacheKey(user.id))
      .then((cachedTeams) => {
        if (!cancelled) setCachedTeamBrandIds((current) => startupTeamBrandIds(current, cachedTeams));
      })
      .catch((cacheError) => console.warn('[ConnectionsPage] team brand cache read failed', cacheError));
    void (async () => {
      const migrationKey = `mingla:archived_chats_server_migrated:${user.id}`;
      const legacyKey = `mingla:archived_chats:${user.id}`;
      try {
        const [migrated, raw] = await Promise.all([
          AsyncStorage.getItem(migrationKey), AsyncStorage.getItem(legacyKey),
        ]);
        if (!migrated && raw) {
          const ids = JSON.parse(raw) as unknown;
          const legacyIds = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
          // One-time move of the old phone-only archive list to the server, all at once.
          const results = await Promise.all(
            legacyIds.map((conversationId) => messagingService.setConversationLifecycle(conversationId, 'archive')),
          );
          const failed = results.find((result) => result.error);
          if (failed?.error) throw new Error(failed.error);
          await AsyncStorage.multiSet([[migrationKey, '1'], [legacyKey, '[]']]);
          // The list may have loaded before the move: read it again so those chats show as archived.
          if (!cancelled && legacyIds.length > 0) await fetchConversations(user.id);
        } else if (!migrated) {
          await AsyncStorage.setItem(migrationKey, '1');
        }
      } catch (migrationError) {
        console.warn('[ConnectionsPage] archive migration deferred', migrationError instanceof Error ? migrationError.name : 'unknown');
      }
    })();
    return () => { cancelled = true; };
  }, [user?.id, fetchConversations]);

  // ── Friends & requests freshness — issue #1638 ───────────
  // There used to be a mount effect here calling `fetchFriends()` + `loadFriendRequests()`.
  // Both are `queryClient.invalidateQueries(...)`, NOT reads (useFriends.ts), so under
  // Wave 2.8 Path B — where this page fully unmounts on every switch away — every single
  // tap on the Friends tab forced two network round trips and defeated both the 30s
  // `useFriendsList` staleTime and the 5-minute global default.
  //
  // The `useFriends()` call above already subscribes to the friends / requests / blocked
  // queries. React Query's `refetchOnMount` (default true, not overridden in
  // config/queryClient.ts) refetches them on mount when they are STALE and serves cache
  // when they are not; `useFriendsQuery.ts` additionally carries a 5-minute
  // `refetchInterval` safety net, and `app/index.tsx` polls friend requests every 60s.
  //
  // Action-driven invalidations are UNCHANGED and still fire: pull-to-refresh
  // (`handleRefresh`), the error-state "Try again" button, `onRequestSent`, and every
  // accept / decline / remove / block / unblock / cancel mutation in useFriends.ts.


  // ── Unread count reporting ───────────────────────────────
  useEffect(() => {
    // Issue #4114: host chats (run in the Host app) never count in Explorer.
    // Issue #4261: the chat on screen is being read; it never adds to the badge.
    const totalUnread = explorerUnreadTotal(
      conversations.filter((conv) => conv.id !== currentConversationId) as ChatListItemConversation[],
      teamBrandIds,
      (conv) => conv.participants?.some((p) => mutedUserIds.includes(p.id)) === true,
    );
    onUnreadCountChange?.(totalUnread);
  }, [conversations, currentConversationId, onUnreadCountChange, mutedUserIds, teamBrandIds]);

  // ORCH-0600: handleInvitePress + link-outline button deleted (dead weight per
  // user directive). Clipboard import removed. mixpanelService.trackReferralLinkShared
  // has no other caller in this file after deletion.

  const openFriendsModal = (tab?: FriendsModalTab) => {
    HapticFeedback.light();
    dismissKeyboard();
    setFriendsModalTab(tab ?? "friend-list");
    setShowBlockedView(false);
    setShowFriendsModal(true);
    setBadgeDismissed(true);
  };

  // ── Auto-open panel from external navigation (e.g. Profile "Friends" stat) ──
  // Guard with isTabVisible: in tab-based layout the component stays mounted while hidden.
  // isTabVisible is undefined in switch-case layout (always visible when rendered).
  useEffect(() => {
    if (initialPanel && isTabVisible !== false) {
      setShowFriendsModal(true);
      setFriendsModalTab("friend-list");
      setShowBlockedView(initialPanel === "blocked");
      // Issue #4114: "add" now opens the one Add a friend sheet over the friends sheet.
      if (initialPanel === "add") setShowAddFriendSheet(true);
      onInitialPanelHandled?.();
    }
  }, [initialPanel, onInitialPanelHandled, isTabVisible]);

  // ── Friend request actions ───────────────────────────────
  const handleAcceptRequest = (requestId: string) => {
    HapticFeedback.medium();
    // Catch up on collaboration invites revealed by the friend acceptance trigger
    onFriendAccepted?.();
    // acceptFriendRequest invalidates friendsKeys.all — no explicit refetch needed
    acceptFriendRequest(requestId).catch((e) => {
      showMutationError(e, 'accepting friend request', showToast);
    });
  };

  const handleDeclineRequest = (requestId: string) => {
    HapticFeedback.warning();
    // declineFriendRequest invalidates friendsKeys.requests — no explicit refetch needed
    declineFriendRequest(requestId).catch((e) => {
      showMutationError(e, 'declining friend request', showToast);
    });
  };

  // ── Unblock handler ──────────────────────────────────────
  const handleUnblock = (blockedUserId: string) => {
    // unblockFriend invalidates friendsKeys.blocked — no explicit refetch needed
    unblockFriend(blockedUserId).catch((e) => {
      showMutationError(e, 'unblocking user', showToast);
    });
  };

  // ORCH-0987 unify: the legacy friends-modal action handlers (mute/remove/block/report
  // FromModal) were removed — the friends-modal ⋮ now routes through the shared
  // FriendActionsSheet (single owner). Block/Report state + modals remain (used by other
  // entry points). Issue #4114: pair / unpair live in that sheet too (the row Pair button left).

  // ── Transform message from DirectMessage to MessageInterface format ──
  const transformMessage = useCallback(
    (msg: DirectMessage, userId: string): Message => ({
      id: msg.id,
      // Issue #4114: the merge key that pairs the optimistic bubble, the insert
      // response, the realtime echo and every refresh.
      clientId: msg.client_id ?? undefined,
      senderId: msg.sender_id ?? '',
      senderName: msg.sender_name || "Unknown",
      content: msg.content,
      timestamp: msg.created_at,
      type: msg.message_type,
      fileUrl: msg.file_url,
      fileName: msg.file_name,
      fileSize: msg.file_size?.toString(),
      // #4969: a GIF's reference (read safely) and a file's server check.
      gif: readGifRef(msg.gif) ?? undefined,
      fileCheckStatus: msg.file_check_status ?? null,
      cardPayload: msg.card_payload,  // ORCH-0667
      mentions: msg.mentions,
      cardTags: msg.card_tags,
      marketingCampaignId: msg.marketing_campaign_id ?? null,
      // #4459: a brand Guest chat post by the brand team shows as the brand.
      senderKind: msg.sender_kind === 'brand' || msg.sender_kind === 'guest' || msg.sender_kind === 'system' ? msg.sender_kind : null,
      isMe: msg.sender_id === userId,
      unread: !msg.is_read && msg.sender_id !== userId,
      isRead: msg.is_read ?? false,
      replyToId: msg.reply_to_id ?? undefined,
      isSystem: msg.isSystem,
      // ORCH-1058B: surface the structured collab dead-end payload so the
      // renderer draws chips + a tappable button FROM DATA. Only a
      // `collab_dead_end` card_payload qualifies; every other system row (e.g.
      // ORCH-0908 card messages) leaves this undefined and renders unchanged.
      systemPayload:
        msg.card_payload && (msg.card_payload as { kind?: string }).kind === 'collab_dead_end'
          ? (msg.card_payload as unknown as CollabDeadEndBannerPayload)
          : undefined,
      // Issue #4114 Wave 3: reactions come with each page read (undefined on a
      // realtime row, so the merge keeps what the store already has).
      // Issue #4456: an unsent message (deleted_at, via the realtime UPDATE or
      // a read) becomes the unsent line when its author or a group admin
      // removed it, and stays hidden otherwise. A tombstone has no reactions.
      reactions: unsentStateOf(msg).tombstone ? [] : msg.reactions,
      ...unsentStateOf(msg),
      // Issue #4114 Wave 4: view once. `mediaViews` is undefined on a realtime
      // row, so the merge keeps what the last page read found.
      viewOnce: msg.view_once === true ? true : undefined,
      viewOncePurged: msg.view_once_purged_at ? true : undefined,
      mediaViews: msg.media_views,
      // Issue #4114 Wave 7: the thumbnail, the card's shape, the album and D18 expiry.
      thumbPath: msg.thumb_path ?? undefined,
      mediaDurationMs: typeof msg.media_duration_ms === "number" ? msg.media_duration_ms : undefined,
      mediaWidth: typeof msg.media_width === "number" ? msg.media_width : undefined,
      mediaHeight: typeof msg.media_height === "number" ? msg.media_height : undefined,
      mediaAlbumId: msg.media_album_id ?? undefined,
      mediaExpired: msg.media_expired_at ? true : undefined,
      // Issue #4261: the plan a message belongs to (its card, or a comment on
      // it) and the sender's picks when the comment was sent.
      planId: msg.plan_id ?? undefined,
      planQuote: msg.plan_quote ?? null,
    }),
    []
  );

  // ── Persist messages to AsyncStorage (fire-and-forget) ──
  const persistMessages = useCallback(
    (conversationId: string, msgs: Message[]) => {
      // Only persist real, successfully-sent messages — exclude optimistic
      // temp messages and failed messages (ghost messages across sessions)
      // Issue #4114: `msgs` is the merged store (deduped, time-sorted).
      const persistable = msgs
        .filter((m) => !isLocalMessage(m) && !m.failed)
        .slice(-100); // Cap to last 100 to avoid unbounded AsyncStorage growth
      if (persistable.length === 0) return;
      AsyncStorage.setItem(
        getMessagesCacheKey(conversationId),
        JSON.stringify(persistable)
      ).catch((e) => console.warn("[ConnectionsPage] Message cache persist failed:", e));
    },
    []
  );

  // ── Hydrate messages from AsyncStorage ──────────────────
  const hydrateMessages = useCallback(
    async (conversationId: string): Promise<Message[]> => {
      try {
        const cached = await AsyncStorage.getItem(getMessagesCacheKey(conversationId));
        if (cached) {
          const parsed = JSON.parse(cached);
          // Issue #4114: older builds could persist duplicate rows; hydrate
          // through the merge so a cached chat shows each message once.
          if (Array.isArray(parsed) && parsed.length > 0) return mergeMessages([], parsed as Message[]);
        }
      } catch (e) {
        console.warn("[ConnectionsPage] Message cache hydration failed:", e);
      }
      return [];
    },
    []
  );

  // ── Issue #4114: the single write path for chat messages ──
  // Every source (send result, retry, realtime echo, broadcast, background
  // refresh, reconnect refresh, AsyncStorage hydrate, older pages) lands here.
  // Writes are keyed by conversation, so a late event for chat A can never
  // land in chat B's list.
  const writeConversationMessages = useCallback(
    (conversationId: string, incoming: Message[], options?: MergeMessagesOptions) => {
      setMessagesCache((prev) => ({
        ...prev,
        [conversationId]: mergeMessages(prev[conversationId] ?? EMPTY_MESSAGES, incoming, options),
      }));
    },
    []
  );

  // Issue #4435: Clear chat for me only. The server hides every message up to
  // now from me; the thread store and its saved copy are emptied so nothing
  // cleared comes back from the cache, then the server's newest page reloads.
  const handleClearChat = useCallback(async (conversationId: string): Promise<boolean> => {
    if (!user?.id) return false;
    const result = await messagingService.clearConversation(conversationId);
    if (result.error) {
      showToast({ message: t('chat:clear_failed'), type: 'error' });
      return false;
    }
    await AsyncStorage.removeItem(getMessagesCacheKey(conversationId))
      .catch((e) => console.warn('[ConnectionsPage] cleared chat cache removal failed:', e));
    // The store restarts from an empty merge (nothing cleared survives).
    setMessagesCache((prev) => ({ ...prev, [conversationId]: mergeMessages(EMPTY_MESSAGES, EMPTY_MESSAGES) }));
    const { messages: fresh, error } = await messagingService.getMessages(conversationId, user.id);
    if (!error && fresh) {
      writeConversationMessages(conversationId, fresh.map((m) => transformMessage(m, user.id)), { snapshot: { complete: true } });
    }
    void queryClient.invalidateQueries({ queryKey: chatListKeys.all });
    return true;
  }, [queryClient, showToast, t, transformMessage, user?.id, writeConversationMessages]);

  // #4459: a booking's Guest chat status changes when you leave the chat or
  // the brand removes you, so that brand's status query is refetched at once
  // (it is otherwise fresh for 30 s and would still offer "Open guest chat").
  useEffect(() => onBrandGuestLeft((conversationId) => {
    const brandId = (conversationsRef.current.find((conv) => conv.id === conversationId) as ChatListItemConversation | undefined)?.brand_id;
    if (brandId) void queryClient.invalidateQueries({ queryKey: chatKeys.brandGuestStatus(brandId) });
  }), [queryClient]);
  const removedStatusSeenRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const conv of conversations as ChatListItemConversation[]) {
      if (!isRemovedBrandGuestsRow(conv) || !conv.brand_id || removedStatusSeenRef.current.has(conv.brand_id)) continue;
      removedStatusSeenRef.current.add(conv.brand_id);
      void queryClient.invalidateQueries({ queryKey: chatKeys.brandGuestStatus(conv.brand_id) });
    }
  }, [conversations, queryClient]);

  // #4459: after a Guest chat rejoin the server shows history only from the
  // rejoin time; drop the in-memory and saved copy and reload from the server
  // (the same reset as Clear chat), so no pre-rejoin message lingers.
  useEffect(() => {
    if (!user?.id) return undefined;
    const userId = user.id;
    return onBrandGuestRejoined((conversationId) => {
      void (async () => {
        await AsyncStorage.removeItem(getMessagesCacheKey(conversationId))
          .catch((e) => console.warn('[ConnectionsPage] rejoined chat cache removal failed:', e));
        setMessagesCache((prev) => ({ ...prev, [conversationId]: mergeMessages(EMPTY_MESSAGES, EMPTY_MESSAGES) }));
        const { messages: fresh, error } = await messagingService.getMessages(conversationId, userId);
        if (!error && fresh) {
          writeConversationMessages(conversationId, fresh.map((m) => transformMessage(m, userId)), { snapshot: { complete: true } });
        }
      })();
    });
  }, [transformMessage, user?.id, writeConversationMessages]);

  // Issue #4114: record whether older history exists after a server read of the newest page.
  const noteNewestPageLoaded = useCallback((conversationId: string, hasMore: boolean) => {
    setOlderPaging((prev) =>
      prev.conversationId === conversationId && prev.loading
        ? prev
        : { conversationId, hasMore, loading: false }
    );
  }, []);

  /** The chat a loaded message belongs to: the open one (#4459: no fold any more). */
  const conversationOfMessage = (messageId: string | null | undefined): string | null =>
    messageId ? currentConversationId : null;

  // ── Select conversation from chat list ───────────────────
  const handleSelectConversation = async (conversation: Conversation) => {
    if (!user?.id) return;

    // Issue #4114: a host chat (your own brand's event or trip chat) is run in
    // the Host app; a push or deep link never opens it in Explorer. A row built
    // from a link may lack the brand, so the loaded list is checked too.
    const known = (conversations.find((candidate) => candidate.id === conversation.id) ?? conversation) as ChatListItemConversation;
    if (isHostChatForUser(known, teamBrandIds) || isHostChatForUser(conversation as ChatListItemConversation, teamBrandIds)) {
      showToast({ message: t('connections:host_chat_in_business_app'), type: 'info' });
      return;
    }

    // #4459: the Guest chat the brand removed you from has no conversation to
    // read; it opens on the removed card (Message the brand, View booking).
    if (isRemovedBrandGuestsRow(known)) {
      releaseConversationSubscription(subscribedConversationIdRef, messagingService);
      setActiveChatIsBlocked(false);
      setActiveChatIsUnfriended(false);
      setActiveChatIsDeletedAccount(false);
      latestSelectedChatRef.current = known.id;
      setActiveChat({
        id: known.id,
        name: known.eventBrandName || known.name || '',
        username: 'group',
        status: 'offline',
        isOnline: false,
        conversationType: 'group',
        linkedEntityType: 'brand_guests',
        brandGuest: {
          brandId: known.brand_id ?? '',
          brandName: known.eventBrandName || known.name || '',
          brandSlug: known.eventBrandSlug ?? null,
          logoUrl: known.eventBrandLogoUrl ?? null,
          brandAccountId: known.eventBrandAccountId ?? null,
          removed: true,
        },
        participantCount: 0,
        participants: [],
      });
      setCurrentConversationId(null);
      setShowMessageInterface(true);
      return;
    }

    const conversationMeta = conversation as Conversation & {
      type?: 'direct' | 'group';
      name?: string | null;
      session_id?: string | null;
      event_id?: string | null;
      linked_entity_type?: 'direct' | 'session' | 'trip' | 'event' | 'brand_guests';
      program_kind?: 'local' | 'creator' | null;
      brand_id?: string | null;
      created_by?: string | null;
      sessionCreatorId?: string | null;
      eventBrandSlug?: string | null;
      eventBrandLogoUrl?: string | null;
      eventBrandName?: string | null;
      eventBrandAccountId?: string | null;
      eventCoverMediaUrl?: string | null;
      eventPublicUrl?: string | null;
      eventPublicCard?: BusinessEventCard | null;
      is_broadcast_only?: boolean;
    };
    const isGroupConversation = conversationMeta.type === 'group';
    const otherParticipant = conversation.participants.find((p) => p.id !== user.id);
    let rawName = isGroupConversation
      ? conversationMeta.name?.trim() || ''
      : getDisplayName(otherParticipant);
    let sessionCreatorId = isGroupConversation ? conversationMeta.sessionCreatorId ?? null : null;
    let eventBrandName = isGroupConversation ? conversationMeta.eventBrandName ?? null : null;
    let eventBrandAccountId = isGroupConversation ? conversationMeta.eventBrandAccountId ?? null : null;
    let eventCoverMediaUrl = isGroupConversation ? conversationMeta.eventCoverMediaUrl ?? null : null;
    let eventPublicUrl = isGroupConversation ? conversationMeta.eventPublicUrl ?? null : null;
    let eventPublicCard = isGroupConversation ? conversationMeta.eventPublicCard ?? null : null;

    if (isGroupConversation && (!rawName || !sessionCreatorId) && conversationMeta.session_id) {
      try {
        const { data: session } = await supabase
          .from('collaboration_sessions')
          .select('name, created_by')
          .eq('id', conversationMeta.session_id)
          .maybeSingle();
        rawName = rawName || session?.name?.trim() || '';
        sessionCreatorId = session?.created_by ?? sessionCreatorId;
      } catch (e) {
        console.warn('[ConnectionsPage] Failed to resolve group chat session name:', e);
      }
    }

    if (
      isGroupConversation &&
      conversationMeta.event_id &&
      (conversationMeta.linked_entity_type === 'trip' || conversationMeta.linked_entity_type === 'event')
    ) {
      try {
        const eventMeta = (await fetchGroupEventMetaByIds([conversationMeta.event_id])).get(conversationMeta.event_id);
        rawName = eventMeta?.title?.trim() || rawName;
        eventBrandName = eventMeta?.brandName ?? eventBrandName;
        eventBrandAccountId = eventMeta?.brandAccountId ?? eventBrandAccountId;
        eventCoverMediaUrl = eventMeta?.coverMediaUrl ?? eventCoverMediaUrl;
        eventPublicUrl = buildGroupEventPublicUrl(eventMeta, conversationMeta.linked_entity_type) ?? eventPublicUrl;
        eventPublicCard = eventMeta?.publicCard
          ? {
              ...eventMeta.publicCard,
              publicBuyerUrl: eventPublicUrl ?? eventMeta.publicCard.publicBuyerUrl,
            }
          : eventPublicCard;
      } catch (e) {
        console.warn('[ConnectionsPage] Failed to resolve group chat event metadata:', e);
      }
    }

    if (isGroupConversation && !rawName) {
      rawName = 'Collaboration chat';
    }

    // Clean email-like names
    const cleanedName = !isGroupConversation && rawName.includes("@")
      ? rawName.substring(0, rawName.indexOf("@")).trim()
      : rawName;

    const friend: Friend = {
      id: isGroupConversation ? conversation.id : otherParticipant?.id || "",
      name: cleanedName,
      username: isGroupConversation ? "group" : otherParticipant?.username || "unknown",
      avatar: isGroupConversation ? undefined : otherParticipant?.avatar_url,
      status: "offline",
      isOnline: isGroupConversation ? false : otherParticipant?.is_online || false,
      conversationType: isGroupConversation ? 'group' : 'direct',
      sessionId: conversationMeta.session_id ?? null,
      eventId: conversationMeta.event_id ?? null,
      linkedEntityType: conversationMeta.linked_entity_type ?? null,
      programKind: conversationMeta.program_kind ?? null,
      sessionCreatorId,
      eventBrandName,
      eventBrandAccountId,
      eventCoverMediaUrl,
      eventPublicUrl,
      eventPublicCard,
      isBroadcastOnly: Boolean(conversationMeta.is_broadcast_only),
      // #4459: the brand's one Guest chat (header, posts as the brand, info sheet).
      brandGuest: conversationMeta.linked_entity_type === 'brand_guests' && conversationMeta.brand_id
        ? {
            brandId: conversationMeta.brand_id,
            brandName: eventBrandName || cleanedName,
            brandSlug: conversationMeta.eventBrandSlug ?? null,
            logoUrl: conversationMeta.eventBrandLogoUrl ?? null,
            brandAccountId: eventBrandAccountId,
            removed: false,
          }
        : null,
      isSessionAdmin: isGroupConversation ? sessionCreatorId === user.id : undefined,
      // Issue #4456: a plain friend group's admin is its creator (chat_group_is_admin).
      isPlainGroupCreator: isGroupConversation
        && (conversationMeta.linked_entity_type ?? 'direct') === 'direct'
        && !conversationMeta.program_kind
        && !conversationMeta.brand_id
        && conversationMeta.created_by === user.id,
      participantCount: isGroupConversation ? conversation.participants.length : undefined,
      participants: isGroupConversation
        ? conversation.participants.map((p) => ({
            id: p.id,
            name: getDisplayName(p, p.username || 'User'),
            username: p.username,
            avatar_url: p.avatar_url,
            is_online: p.is_online,
          }))
        : undefined,
    };

    // Synchronous block check from cached blocked-users list (React Query).
    // No network call — tap opens immediately. Server RLS enforces at send time.
    const isBlockedByMe = isGroupConversation ? false : blockedUsers.some((b) => b.id === friend.id);
    setActiveChatIsBlocked(isBlockedByMe);

    // Start optimistic (assume connected). The background server query below
    // will set true if actually unfriended. This prevents a brief banner flash
    // when the cache is stale but the user IS friends (ORCH-0360 rework).
    setActiveChatIsUnfriended(false);

    // Reset deleted-account state (will be checked in background below)
    setActiveChatIsDeletedAccount(false);

    latestSelectedChatRef.current = friend.id;

    setActiveChat(friend);

    // Background bidirectional check — fire-and-forget, guarded against stale results.
    // If the user switches chats before this resolves, the result is discarded.
    const capturedFriendId = friend.id;
    if (isPeerGoneFromDirectChat({ isGroupConversation, otherParticipantId: otherParticipant?.id })) {
      // Issue #4275: they left no participant row, so there is no id to read.
      setActiveChatIsDeletedAccount(true);
    } else if (!isGroupConversation) {
      blockService.hasBlockBetween(friend.id)
        .then((hasBlock) => {
          if (latestSelectedChatRef.current === capturedFriendId && hasBlock !== isBlockedByMe) {
            setActiveChatIsBlocked(hasBlock);
          }
        })
        .catch(() => {}); // Server enforces at send time via RLS

      // Background check: is the other user's account deleted/inactive? (ORCH-0357)
      // Issue #4275: a failed read answers nothing, so the flag stays as it is
      // and the message box stays.
      void settleChatPeerRead({
        label: 'profile',
        read: () => supabase
          .from('profiles')
          .select('active')
          .eq('id', capturedFriendId)
          .single(),
        classify: classifyPeerAccountRead,
        isCurrent: () => latestSelectedChatRef.current === capturedFriendId,
      }).then((state) => {
        if (state === 'deleted' || state === 'active') {
          setActiveChatIsDeletedAccount(state === 'deleted');
        }
      });

      // Background friendship re-check (ORCH-0360) — handles re-friended users.
      // The synchronous check above uses the cached friends list which may be stale.
      // This server query catches cases where friendship was restored after unfriending.
      void settleChatPeerRead({
        label: 'friendship',
        read: () => supabase
          .from('friends')
          .select('id')
          .or(`and(user_id.eq.${user!.id},friend_user_id.eq.${capturedFriendId}),and(user_id.eq.${capturedFriendId},friend_user_id.eq.${user!.id})`)
          .eq('status', 'accepted')
          .limit(1),
        classify: classifyPeerFriendshipRead,
        isCurrent: () => latestSelectedChatRef.current === capturedFriendId,
      }).then((state) => {
        // Server is the single source of truth for unfriended state (ORCH-0360 rework).
        // Set true only when server confirms NOT friends and NOT blocked (issue #4275:
        // a failed read confirms nothing).
        if (state === 'friends' || state === 'not_friends') {
          setActiveChatIsUnfriended(state === 'not_friends' && !isBlockedByMe);
        }
      });
    }

    setCurrentConversationId(conversation.id);

    // ── Offline-resilient message loading ──────────────────
    // Priority: in-memory store → AsyncStorage cache → network fetch.
    // Always open the chat immediately with whatever we have, then refresh in
    // background. Issue #4114: the refresh MERGES into the store (it no longer
    // replaces it), so a send still in flight survives it.
    const inMemoryCached = messagesCache[conversation.id];
    let initialMessages: Message[] = inMemoryCached ?? EMPTY_MESSAGES;

    if (!inMemoryCached || inMemoryCached.length === 0) {
      // Try AsyncStorage before hitting network
      const storageCached = await hydrateMessages(conversation.id);
      if (storageCached.length > 0) {
        initialMessages = storageCached;
        writeConversationMessages(conversation.id, storageCached);
      }
    }

    setShowMessageInterface(true);
    if (initialMessages.length > 0) {
      markConversationAsRead(conversation.id, user.id, initialMessages);
    }

    const capturedConvId = conversation.id;
    const openedChatId = friend.id;
    withTimeout(
      messagingService.getMessages(conversation.id, user.id),
      8000,
      'getMessages'
    )
      .then(({ messages: freshMsgs, error: msgError, hasMore }) => {
        markMessagesSettled(capturedConvId);
        if (msgError) {
          console.error("Error loading messages:", msgError);
          return;
        }
        const transformed = (freshMsgs || []).map((m) => transformMessage(m, user.id));
        writeConversationMessages(capturedConvId, transformed, { snapshot: { complete: !hasMore } });
        noteNewestPageLoaded(capturedConvId, hasMore);
        // Only mark read while this chat is still the one on screen.
        if (latestSelectedChatRef.current === openedChatId) {
          markConversationAsRead(capturedConvId, user.id, transformed);
        }
      })
      .catch((e) => {
        markMessagesSettled(capturedConvId);
        // Offline / timeout — the chat is already open with whatever was cached.
        console.warn("[ConnectionsPage] Background message refresh failed (offline?):", e);
      });

    // Real-time subscription (gracefully degrades if offline)
    setupRealtimeSubscription(conversation.id, user.id);
  };

  // ── Start new conversation from friend picker ────────────
  const handlePickFriend = async (friend: UseFriend) => {
    if (!user?.id) return;

    const friendUserId = friend.friend_user_id || friend.id;

    const displayName = getDisplayName(friend);

    const chatFriend: Friend = {
      id: friendUserId,
      name: displayName,
      username: friend.username || "unknown",
      avatar: friend.avatar_url,
      status: "offline",
      isOnline: false,
    };

    setActiveChat(chatFriend);

    // Synchronous block check from cached blocked-users list
    const isBlockedByMe = blockedUsers.some((b) => b.id === friendUserId);
    setActiveChatIsBlocked(isBlockedByMe);

    // Start optimistic — friend picker only shows friends, so this should always be false.
    // Background server query will correct if needed (ORCH-0360 rework).
    setActiveChatIsUnfriended(false);
    setActiveChatIsDeletedAccount(false);

    latestSelectedChatRef.current = friendUserId;

    // Background bidirectional check — fire-and-forget
    const capturedId = friendUserId;
    blockService.hasBlockBetween(friendUserId)
      .then((hasBlock) => {
        if (latestSelectedChatRef.current === capturedId && hasBlock !== isBlockedByMe) {
          setActiveChatIsBlocked(hasBlock);
        }
      })
      .catch(() => {});

    // Open chat UI immediately — conversation creation happens in background.
    // Issue #4114: clear the open conversation so no other chat's list shows.
    setCurrentConversationId(null);
    setShowMessageInterface(true);

    const capturedFriendId = friendUserId;
    const currentUserId = user.id;

    // Helper: try to open from cached conversation list (offline fallback)
    const tryOpenFromCache = async (): Promise<boolean> => {
      const cachedConv = conversations.find((c) =>
        c.participants.some((p) => p.id === friendUserId)
      );
      if (!cachedConv) return false;

      if (latestSelectedChatRef.current !== capturedFriendId) return true; // stale — don't update
      setCurrentConversationId(cachedConv.id);
      const storageCached = await hydrateMessages(cachedConv.id);
      if (storageCached.length > 0) {
        writeConversationMessages(cachedConv.id, storageCached);
      }
      if (!isOffline) {
        setupRealtimeSubscription(cachedConv.id, currentUserId);
      }
      return true;
    };

    // Helper: load messages for a conversation in the background
    const loadMessagesInBackground = (conversationId: string) => {
      // The open chat reads the in-memory store directly (Issue #4114).
      const inMemoryCached = messagesCache[conversationId];
      if (inMemoryCached && inMemoryCached.length > 0) {
        if (latestSelectedChatRef.current !== capturedFriendId) return;
        markConversationAsRead(conversationId, currentUserId, inMemoryCached);
      }

      // Try AsyncStorage cache — merged, so it can never wipe a newer write.
      hydrateMessages(conversationId).then((storageCached) => {
        if (latestSelectedChatRef.current !== capturedFriendId) return;
        if (!inMemoryCached?.length && storageCached.length > 0) {
          writeConversationMessages(conversationId, storageCached);
          markConversationAsRead(conversationId, currentUserId, storageCached);
        }
      });

      // Fetch fresh from network in background
      withTimeout(
        messagingService.getMessages(conversationId, currentUserId),
        8000,
        'getMessages'
      )
        .then(({ messages: freshMsgs, error: msgError, hasMore }) => {
          markMessagesSettled(conversationId);
          if (msgError || !freshMsgs) {
            if (msgError) console.warn("[ConnectionsPage] Background message fetch failed:", msgError);
            return;
          }
          const transformed = freshMsgs.map((m) => transformMessage(m, currentUserId));
          writeConversationMessages(conversationId, transformed, { snapshot: { complete: !hasMore } });
          noteNewestPageLoaded(conversationId, hasMore);
          if (latestSelectedChatRef.current !== capturedFriendId) return;
          markConversationAsRead(conversationId, currentUserId, transformed);
        })
        .catch((e) => {
          markMessagesSettled(conversationId);
          console.warn("[ConnectionsPage] Background message fetch failed:", e);
        });
    };

    try {
      // ORCH-0436: Find existing conversation only — do NOT create.
      // Conversation is created on first message send (handleSendMessage).
      const { conversation } = await withTimeout(
        messagingService.findExistingDirectConversation(currentUserId, friendUserId),
        8000,
        'findExistingConversation'
      );

      if (latestSelectedChatRef.current !== capturedFriendId) return;

      if (conversation) {
        // Existing conversation — load normally
        setCurrentConversationId(conversation.id);
        loadMessagesInBackground(conversation.id);
        setupRealtimeSubscription(conversation.id, currentUserId);
      } else {
        // No conversation yet — open empty chat UI, no DB row created
        setCurrentConversationId(null);
      }
    } catch (e) {
      if (latestSelectedChatRef.current !== capturedFriendId) return;

      const found = await tryOpenFromCache();
      if (!found && latestSelectedChatRef.current === capturedFriendId) {
        showMutationError(e, 'starting conversation', showToast);
        setShowMessageInterface(false);
        setActiveChat(null);
      }
    }
  };

  // ── Open DM from external navigation (Discover map "Message") ────────────
  // Show MessageInterface on the same frame as the tab switch — otherwise users briefly
  // see the Chats list before the async open effect runs.
  useLayoutEffect(() => {
    if (!openDirectMessageWithUserId || !user?.id) {
      return;
    }

    const targetId = openDirectMessageWithUserId;

    if (showMessageInterface && activeChat?.id === targetId) {
      return;
    }

    const friend = dbFriendsForOpenDmRef.current.find(
      (f) => (f.friend_user_id || f.id) === targetId
    );
    const displayName = friend ? getDisplayName(friend) : "Chat";

    setShowMessageInterface(true);
    setActiveChat({
      id: targetId,
      name: displayName,
      username: friend?.username || "user",
      avatar: friend?.avatar_url,
      status: "offline",
      isOnline: false,
    });
    latestSelectedChatRef.current = targetId;
    setCurrentConversationId(null);
  }, [openDirectMessageWithUserId, user?.id, showMessageInterface, activeChat?.id]);

  // ── Issue #4114: `mingla://connections?tab=requests` (send-pair-request and
  // send-friend-request-email pushes, and a friend invite link opened by a
  // signed-in user) opens the friends sheet on Requests. ─────────────────────
  useEffect(() => {
    if (!deepLinkParams || deepLinkParams.tab !== 'requests') return;
    setFriendsModalTab("requests");
    setShowBlockedView(false);
    setShowFriendsModal(true);
    setBadgeDismissed(true);
    onDeepLinkHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one handoff per deep link
  }, [deepLinkParams]);

  // ── Open trip/event group chat from deep links ───────────────────────────
  useEffect(() => {
    if (!deepLinkParams || !user?.id) return;
    if (deepLinkParams.tab !== 'messages') return;

    let cancelled = false;
    // #4931 — a notification tap may name a message or a card inside the chat,
    // and says so plainly when the chat is gone.
    const fromPush = deepLinkParams.fromPush === '1';
    const focusInChat = (id: string): void => {
      if (deepLinkParams.messageId || deepLinkParams.card) {
        requestChatFocus({ conversationId: id, messageId: deepLinkParams.messageId, cardId: deepLinkParams.card });
      }
    };
    const sayChatGone = (): void => {
      if (fromPush) toastManager.info(i18n.t('notifications:push.chat_gone'));
    };
    (async () => {
      try {
        let conversationId = deepLinkParams.conversationId ?? null;
        if (!conversationId && deepLinkParams.claimPendingTripChats === 'true') {
          const { conversations: claimed, error } = await messagingService.claimPendingTripChats(
            deepLinkParams.claimToken || undefined,
          );
          if (error) throw new Error(error);
          conversationId = claimed[0]?.conversation_id ?? null;
        }

        let rawConversation = conversationId
          ? conversations.find((conv) => conv.id === conversationId)
          : null;

        if (!rawConversation && deepLinkParams.eventId) {
          const { conversation, error } =
            await messagingService.getOrCreateGroupConversationForEvent(deepLinkParams.eventId);
          if (error) throw new Error(error);
          if (conversation) {
            rawConversation = {
              id: conversation.id,
              created_by: conversation.created_by ?? '',
              created_at: conversation.created_at,
              participants: conversation.participants.map((p) => ({
                id: p.user_id,
                username: 'user',
              })),
              last_message: conversation.last_message as unknown as ConvMessage | undefined,
              unread_count: conversation.unread_count ?? 0,
              messages: [],
              type: conversation.type,
              name: conversation.name ?? 'Guest chat',
              event_id: null,
              brand_id: conversation.brand_id ?? null,
              linked_entity_type: conversation.linked_entity_type,
            } as Conversation;
          }
        }

        // Issue #4114 Wave 5: a collab started from a 1:1 chat talks in that
        // chat, so its invite / match / lock links open the 1:1 chat.
        if (!rawConversation && deepLinkParams.sessionId) {
          const dmConversationId = await fetchSessionConversationId(deepLinkParams.sessionId);
          if (dmConversationId) {
            // A friends' 1:1 chat is in the loaded list; if it is not, the link
            // lands on the list like any other unresolved chat (ORCH-1080 SC-5).
            rawConversation = conversations.find((conv) => conv.id === dmConversationId) ?? null;
          }
        }

        if (!rawConversation && deepLinkParams.sessionId) {
          // ORCH-1080: collab/session notifications resolve sessionId → the
          // session's group chat, mirroring the eventId branch above. The deck is
          // reached via the in-chat CTA (META-ORCH-0929). `session_id` +
          // `linked_entity_type:'session'` MUST be carried so MessageInterface
          // detects isCollabSessionGroupChat and surfaces that CTA.
          const { conversation, error } =
            await messagingService.getOrCreateGroupConversationForSession(
              deepLinkParams.sessionId,
            );
          if (error) throw new Error(error);
          if (conversation) {
            rawConversation = {
              id: conversation.id,
              created_by: conversation.created_by ?? '',
              created_at: conversation.created_at,
              participants: conversation.participants.map((p) => ({
                id: p.user_id,
                username: 'user',
              })),
              last_message: undefined,
              unread_count: 0,
              messages: [],
              type: conversation.type,
              name: conversation.name ?? 'Session chat',
              session_id: conversation.session_id ?? deepLinkParams.sessionId,
              linked_entity_type: conversation.linked_entity_type,
            } as Conversation;
          }
        }

        // #4459: a chat not in the loaded list yet (a Guest chat just rejoined,
        // or one this list has not loaded) stays the target until the list
        // refreshes; the resolver below opens it once, then lets it go.
        if (!rawConversation && conversationId) {
          rawConversation = conversationsRef.current.find((conv) => conv.id === conversationId) ?? null;
        }
        if (!cancelled && !rawConversation && conversationId && !deepLinkParams.eventId && !deepLinkParams.sessionId) {
          const target = conversationId;
          focusInChat(target);
          setPendingDeepLinkChat({ id: target, refreshed: false, fromPush });
          onDeepLinkHandled?.();
          void fetchConversations(user.id).finally(() => {
            setPendingDeepLinkChat((prev) => (prev && prev.id === target ? { ...prev, refreshed: true } : prev));
          });
          return;
        }

        if (!cancelled && rawConversation) {
          focusInChat(rawConversation.id);
          await handleSelectConversation(rawConversation);
          onDeepLinkHandled?.();
        } else if (!cancelled) {
          // ORCH-1080 SC-5/SC-6: no conversation resolved (missing group chat for
          // the session, or a malformed link with no id/eventId). Land on the
          // Messages tab without crashing and clear the pending deep link so it
          // doesn't re-fire — no infinite spinner, no stuck deepLinkParams.
          sayChatGone();
          onDeepLinkHandled?.();
        }
      } catch (err) {
        console.warn('[ConnectionsPage] Failed to open trip/event chat deep link:', err);
        if (!cancelled) {
          sayChatGone();
          onDeepLinkHandled?.();
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- conversations read once per deep-link handoff
  }, [deepLinkParams, user?.id]);

  // #4459: resolves a deep-linked chat that was not in the list. It opens as
  // soon as the refreshed list has it; if the refresh ends without it, the
  // chat is read by id once. Either way the target is cleared first, so this
  // never loops.
  useEffect(() => {
    if (!pendingDeepLinkChat || !user?.id) return;
    const row = conversations.find((conv) => conv.id === pendingDeepLinkChat.id);
    if (row) {
      setPendingDeepLinkChat(null);
      void handleSelectConversation(row);
      return;
    }
    if (!pendingDeepLinkChat.refreshed) return;
    setPendingDeepLinkChat(null);
    const targetId = pendingDeepLinkChat.id;
    const fromPush = pendingDeepLinkChat.fromPush === true;
    const userId = user.id;
    void (async () => {
      const { conversation, error } = await messagingService.getConversation(targetId, userId);
      if (error || !conversation) {
        console.warn('[ConnectionsPage] deep-linked chat could not be read:', error);
        if (fromPush) toastManager.info(i18n.t('notifications:push.chat_gone'));
        return;
      }
      // The by-id read carries participant rows (user_id); the page keys people by id.
      const rows = (conversation as unknown as { participants?: Array<{ user_id?: string; id: string }> }).participants ?? [];
      await handleSelectConversation({
        ...(conversation as unknown as Conversation),
        participants: rows.map((p) => ({ id: p.user_id ?? p.id, username: 'user' })),
        messages: [],
      } as unknown as Conversation);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs on the list and the target only
  }, [conversations, pendingDeepLinkChat, user?.id]);

  // handlePickFriend awaits getOrCreate; we only clear the pending id after that completes.
  // Refs keep latest conversations/dbFriends without re-running this effect when lists update
  // (which would abort in-flight work and skip onOpenDirectMessageHandled).
  useEffect(() => {
    if (!openDirectMessageWithUserId || !user?.id) {
      return;
    }

    const targetId = openDirectMessageWithUserId;
    let active = true;

    void (async () => {
      try {
        const convs = conversationsForOpenDmRef.current;
        const friends = dbFriendsForOpenDmRef.current;
        // 1. Try local cache first (fastest)
        const existing = convs.find((c) =>
          c.participants.some((p) => p.id === targetId)
        );
        if (existing) {
          await handleSelectConversation(existing);
          return;
        }
        // 2. Try friends list (may trigger getOrCreateDirectConversation)
        const friend = friends.find(
          (f) => (f.friend_user_id || f.id) === targetId
        );
        if (friend) {
          await handlePickFriend(friend);
          return;
        }
        // 3. Cold-start fallback: conversations haven't hydrated yet.
        //    Query DB directly for existing conversation (no friendship gate).
        //    Avoids stale ref race: fetchConversations updates state/ref asynchronously,
        //    but the ref won't reflect the new value until the next render.
        const { conversation: directConv } =
          await messagingService.findExistingDirectConversation(user.id, targetId);
        if (!active) return;
        if (directConv) {
          // Adapt to local Conversation shape (handleSelectConversation expects it)
          const adapted = {
            id: directConv.id,
            created_by: directConv.created_by ?? '',
            created_at: directConv.created_at,
            participants: directConv.participants.map((p: any) => ({
              id: p.user_id || p.id,
              username: p.username || 'user',
              display_name: p.display_name,
              first_name: p.first_name,
              last_name: p.last_name,
              avatar_url: p.avatar_url,
              is_online: p.is_online,
            })),
            unread_count: directConv.unread_count ?? 0,
            messages: [] as ConvMessage[],
          } as Conversation;
          await handleSelectConversation(adapted);
          return;
        }
        // 4. ORCH-0436: Open empty chat UI without creating a conversation.
        //    Conversation will be created when user sends their first message.
        setActiveChat({
          id: targetId,
          name: 'Friend',
          username: 'user',
          status: 'offline',
          isOnline: false,
        });
        setShowMessageInterface(true);
        setCurrentConversationId(null);
      } finally {
        if (active) {
          onOpenDirectMessageHandled?.();
        }
      }
    })();

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- open once per pending id; lists read from refs
  }, [openDirectMessageWithUserId, user?.id, onOpenDirectMessageHandled]);

  // ── Mark conversation as read (messages + local state) ──
  // Called after messages are loaded — uses the actual loaded messages,
  // not the stale messagesCache closure. Also zeroes the conversation's
  // unread_count in local state so the tab badge updates immediately.
  const markConversationAsRead = useCallback(
    (conversationId: string, userId: string, loadedMessages: Message[]) => {
      // 1. Collect unread message IDs from the loaded messages
      const unreadIds = loadedMessages
        .filter((msg) => !msg.isMe && msg.unread)
        .map((msg) => msg.id);

      // 2. Mark as read in the database. Issue #4114 QA: the WHOLE chat, not
      //    only the loaded page — unread rows older than the first page kept
      //    the badge alive (it came back after loading older messages).
      const hadUnread = unreadIds.length > 0 ||
        (conversationsForOpenDmRef.current.find((conv) => conv.id === conversationId)?.unread_count ?? 0) > 0;
      if (hadUnread) {
        void messagingService.markConversationRead(conversationId, userId);
      }

      // 3. Zero out unread_count in local conversations state so the badge
      //    updates immediately (don't wait for the next fetchConversations).
      //    Issue #4114: opening a chat also clears a private "marked unread".
      const wasMarkedUnread = Boolean(
        (conversationsForOpenDmRef.current.find((conv) => conv.id === conversationId) as ChatListItemConversation | undefined)
          ?.marked_unread_at,
      );
      setConversations((prev) =>
        prev.map((conv) =>
          conv.id === conversationId
            ? ({ ...conv, unread_count: 0, marked_unread_at: null } as Conversation)
            : conv
        )
      );
      if (wasMarkedUnread) {
        void messagingService.setConversationListState(conversationId, 'mark_read').then((result) => {
          if (result.error) console.warn('[ConnectionsPage] clearing marked-unread failed', result.error);
        });
      }
    },
    []
  );

  // Issue #4261: my action in an open chat posts a system line and refreshes the
  // list at once; that refresh can land before the read receipt saves and count
  // the line against me. No extra list read: only a list answer can trigger this,
  // and it clears the row and saves the read through the one mark-read path.
  const openChatUnread = currentConversationId
    ? conversations.find((conv) => conv.id === currentConversationId)?.unread_count ?? 0
    : 0;
  const openChatRowRef = useRef({ conversationId: currentConversationId, unread: openChatUnread, turnedUnread: false });
  useEffect(() => {
    const previous = openChatRowRef.current;
    const next = { conversationId: currentConversationId, unread: openChatUnread };
    const turnedUnread = openChatRowTurnedUnread(previous, next);
    openChatRowRef.current = {
      ...next,
      turnedUnread: turnedUnread || (previous.turnedUnread && previous.conversationId === next.conversationId),
    };
    if (turnedUnread && currentConversationId && user?.id) {
      markConversationAsRead(currentConversationId, user.id, EMPTY_MESSAGES);
    }
  }, [currentConversationId, openChatUnread, user?.id, markConversationAsRead]);

  // ── Auto-persist messagesCache to AsyncStorage (debounced) ──
  // Catches ALL mutation paths: send, receive, realtime, background refresh.
  // 2-second debounce batches rapid mutations (send + confirm + reply)
  // into a single AsyncStorage write, avoiding excessive serialization.
  useEffect(() => {
    const ids = currentConversationId ? [currentConversationId] : [];
    const pending = ids
      .map((id) => [id, messagesCache[id]] as const)
      .filter((entry): entry is readonly [string, Message[]] => Boolean(entry[1] && entry[1].length > 0));
    if (pending.length === 0) return;

    const timeout = setTimeout(() => {
      for (const [id, msgs] of pending) persistMessages(id, msgs);
    }, 2000);

    return () => clearTimeout(timeout);
  }, [messagesCache, currentConversationId, persistMessages]);

  // Issue #4275: the newest page of an open chat, merged in. Used by the reconnect
  // refresh below and by recovery; merge-only, so a pending send survives it.
  // Rejects on a failed read or a timeout, because recovery retries on that.
  const refreshOpenConversation = useCallback(async (conversationId: string, userId: string): Promise<void> => {
    const { messages: freshMsgs, error: msgError, hasMore, degraded } =
      await withTimeout(messagingService.getMessages(conversationId, userId), 8000, 'getMessages');
    if (msgError) throw new Error(msgError);
    if (freshMsgs) {
      const transformed = freshMsgs.map((m) => transformMessage(m, userId));
      // Issue #4114: merge, never replace — pending sends survive the refresh.
      writeConversationMessages(conversationId, transformed, { snapshot: { complete: !hasMore } });
      noteNewestPageLoaded(conversationId, hasMore);
      if (subscribedConversationIdRef.current === conversationId) {
        markConversationAsRead(conversationId, userId, transformed);
      }
    }
    // Issue #4275: the rows are kept, but a sender name failed: reject so recovery
    // reads the page again on its existing backoff and cap.
    if (degraded) throw new Error('sender names unavailable');
  }, [transformMessage, writeConversationMessages, noteNewestPageLoaded, markConversationAsRead]);

  // ── Auto-refresh messages when network reconnects ───────
  const prevIsOfflineRef = useRef(isOffline);
  useEffect(() => {
    const wasOffline = prevIsOfflineRef.current;
    prevIsOfflineRef.current = isOffline;

    // Just came back online while a chat is open — re-subscribe + refresh
    if (wasOffline && !isOffline && currentConversationId && user?.id) {
      // Re-establish realtime subscription (may have died or never been set up)
      setupRealtimeSubscription(currentConversationId, user.id);

      refreshOpenConversation(currentConversationId, user.id).catch((e) => {
        console.warn("[ConnectionsPage] Reconnection refresh failed:", e);
      });

      // Also refresh the conversations list
      fetchConversations(user.id);
    }
  }, [isOffline, currentConversationId, user?.id, refreshOpenConversation, fetchConversations]);

  /**
   * ORCH-0664 (I-DEDUP-AFTER-DELIVERY): single owner for incoming-message UI
   * state mutation. Both delivery paths funnel here:
   *   1. broadcast (chat:${id}) via useBroadcastReceiver → MessageInterface
   *      → onBroadcastReceive prop → handleBroadcastReceive → THIS HELPER
   *   2. postgres_changes (conversation:${id}) via subscribeToConversation
   *      .onMessage → THIS HELPER
   *
   * The seen-set add is INSIDE this helper, AFTER the store write, to satisfy
   * the invariant. Issue #4114: the write is `writeConversationMessages`, which
   * merges by `clientId || id` — idempotent, so whichever path wins the race
   * (broadcast, postgres_changes echo, or the sender's own insert response)
   * the message shows exactly once. The old sender + text + 5-second guess is
   * gone; the client id pairs the echo with the optimistic bubble.
   *
   * Sender-side L1907-area `broadcastSeenIds.current.add(sentMessage.id)` is
   * the documented exception to I-DEDUP-AFTER-DELIVERY (sender already mutated
   * UI via optimistic-replace). DO NOT touch it.
   */
  const addIncomingMessageToUI = useCallback(
    (newMessage: DirectMessage, conversationId: string, userId: string) => {
      // Store write ALWAYS runs: mergeMessages is idempotent by
      // `clientId || id`, so a second delivery of the same row is a no-op and
      // the sender's own echo replaces its optimistic bubble in place.
      writeConversationMessages(conversationId, [transformMessage(newMessage, userId)]);

      // Couple the seen-set add to the successful store write.
      // I-DEDUP-AFTER-DELIVERY: never populate the seen-set without
      // a corresponding visible-messages write.
      broadcastSeenIds.current.add(newMessage.id);

      // Conversation list update ALWAYS runs.
      // Do NOT increment unread_count — the chat is open, so the message
      // is immediately visible and marked as read below. Incrementing here
      // would inflate the tab badge until the next fetchConversations.
      setConversations((prev) =>
        prev.map((conv): Conversation => {
          if (conv.id === conversationId) {
            return {
              ...conv,
              last_message: newMessage as unknown as ConvMessage,
              // Keep unread_count at 0 — user is actively viewing this chat
            };
          }
          return conv;
        })
      );

      refreshListIfMissing(conversationId);

      // Auto-mark as read ALWAYS runs (chat is open by precondition)
      if (newMessage.sender_id !== userId) {
        messagingService.markAsRead([newMessage.id], userId).catch(console.error);
      }
    },
    [transformMessage, writeConversationMessages, refreshListIfMissing]
  );

  // ORCH-0664: callback passed to MessageInterface as `onBroadcastReceive`.
  // useBroadcastReceiver invokes it when a friend's message arrives via the
  // chat:{conversationId} broadcast channel; we delegate to the single owner.
  const handleBroadcastReceive = useCallback(
    (msg: DirectMessage) => {
      if (!currentConversationId || !user?.id) return;
      // The broadcast channel is the open chat's (in a brand channel, the
      // target event's); the row's own conversation id wins when present.
      addIncomingMessageToUI(msg, msg.conversation_id || currentConversationId, user.id);
    },
    [currentConversationId, user?.id, addIncomingMessageToUI]
  );

  // ── Realtime subscription setup ──────────────────────────
  const setupRealtimeSubscription = (conversationIds: string | readonly string[], userId: string) => {
    // Issue #4114 Wave 6: one chat, or every event chat of a brand channel on
    // ONE channel (filter conversation_id=in.(…)). Each row is written to its
    // own conversation's store.
    const fallbackConversationId = typeof conversationIds === 'string' ? conversationIds : conversationIds[0] ?? '';
    // Issue #4114: release the conversation that is ACTUALLY subscribed (it used
    // to unsubscribe `conversationId`, the one being opened, which left the
    // previous chat's channel running).
    const realtimeKey = conversationChannelKey(conversationIds);
    conversationChannelRef.current = switchConversationSubscription(
      subscribedConversationIdRef,
      realtimeKey,
      messagingService,
      () => messagingService.subscribeToConversation(
      conversationIds,
      userId,
      {
        onMessage: (newMessage: DirectMessage) => {
          // ORCH-0664: delegate to single owner. Both delivery paths
          // (broadcast + postgres_changes) funnel here.
          addIncomingMessageToUI(newMessage, newMessage.conversation_id || fallbackConversationId, userId);
        },

        // Read receipt flow: when the receiver marks a message as read,
        // the sync_message_read_status trigger sets is_read=true on the
        // messages row, which fires a postgres_changes UPDATE event.
        // This callback updates the sender's UI with the read state.
        onMessageUpdated: (updatedMessage: DirectMessage) => {
          const transformed = transformMessage(updatedMessage, userId);
          const conversationId = updatedMessage.conversation_id || fallbackConversationId;
          // Issue #4114: an UPDATE only patches a row the chat already holds
          // (read receipts, edits); it never adds one.
          setMessagesCache((prev) => {
            const existing = prev[conversationId] || EMPTY_MESSAGES;
            const known = existing.some((msg) =>
              msg.id === transformed.id || (!!transformed.clientId && msg.clientId === transformed.clientId)
            );
            // #4969: a file reaches others only once the server marks it ok
            // (I-4969-CHAT-FILE-CHECKED), as this UPDATE: it is added then.
            const fileJustChecked = transformed.type === "file" && transformed.fileCheckStatus === "ok" && !transformed.isMe;
            if (!known && !fileJustChecked) return prev;
            return { ...prev, [conversationId]: mergeMessages(existing, [transformed]) };
          });
        },

        // Issue #4114 QA: reactions and view-once opens arrive live and are
        // merged into the subscribed chat(s) in place — no thread refetch.
        // Rows for messages outside these chats change nothing.
        onLiveChange: (change: ChatLiveChange) => {
          const ids = typeof conversationIds === 'string' ? [conversationIds] : conversationIds;
          setMessagesCache((prev) => {
            let next = prev;
            for (const id of ids) {
              const existing = prev[id];
              if (!existing) continue;
              const patched = applyChatLiveChange(existing, change);
              if (patched === existing) continue;
              // Only the patched rows go through the one merge.
              next = { ...next, [id]: mergeMessages(existing, patched.filter((msg, index) => msg !== existing[index]) as Message[]) };
            }
            return next;
          });
        },

        // Issue #4275: the recovery controller decides what a status means.
        onStatus: (status: string) => {
          chatChannelBus.emit({ kind: 'status', source: 'changes', conversationId: realtimeKey, status });
        },
        onSystemError: () => {
          chatChannelBus.emit({ kind: 'system_error', source: 'changes', conversationId: realtimeKey });
        },
        // #4943 B13: the private conv:<id> side (same callbacks above, deduped by the one merge).
        onPrivateStatus: (status: string) => {
          chatChannelBus.emit({ kind: 'status', source: 'private', conversationId: realtimeKey, status });
        },
        // #4943 B13: a new message that committed out of order (older than the newest held) is
        // inserted in its place by the one merge; no preview move, no read receipt.
        onLateMessage: (lateMessage: DirectMessage) => {
          const conversationId = lateMessage.conversation_id || fallbackConversationId;
          writeConversationMessages(conversationId, [transformMessage(lateMessage, userId)]);
          broadcastSeenIds.current.add(lateMessage.id);
        },
        // #4943 B13: created_at of the newest message held; a "created" older than this is late.
        newestMessageAt: (conversationId: string) => {
          let newest: string | null = null;
          for (const msg of messagesCacheRef.current[conversationId] ?? []) {
            const at = typeof msg.timestamp === 'string' ? msg.timestamp : null;
            if (at !== null && (newest === null || Date.parse(at) > Date.parse(newest))) newest = at;
          }
          return newest;
        },
      }
    ));
  };

  // Issue #4275: an open chat reads what it missed after any realtime gap and
  // rebuilds only the channels the library has given up on. A brand channel is
  // one changes channel on several ids, so it recovers as one; each row goes to
  // its own conversation's store. Rebuild goes through setupRealtimeSubscription,
  // so there is one channel slot and no duplicates.
  useOpenChatRecovery({
    // No user means signed out: the controller disposes, so retries stop.
    channelKey: showMessageInterface && user?.id
      ? currentConversationId
      : null,
    conversationId: currentConversationId,
    isOffline,
    catchUp: async () => {
      if (!user?.id) return;
      if (currentConversationId) {
        await refreshOpenConversation(currentConversationId, user.id);
      }
    },
    rebuildChanges: () => {
      if (!user?.id) return;
      if (currentConversationId) {
        setupRealtimeSubscription(currentConversationId, user.id);
      }
    },
    getChangesChannelState: () => {
      const state: unknown = conversationChannelRef.current?.state;
      return typeof state === 'string' ? state : null;
    },
    getPrivateChannelState: () =>
      currentConversationId ? messagingService.getPrivateChannelState(currentConversationId) : 'off',
  });



  // ── Back from MessageInterface ───────────────────────────
  const handleBackFromMessage = useCallback(() => {
    // Issue #4114: release whichever conversation is actually subscribed.
    releaseConversationSubscription(subscribedConversationIdRef, messagingService);
    conversationChannelRef.current = null;

    setShowMessageInterface(false);
    setActiveChat(null);
    setCurrentConversationId(null);
    setActiveChatIsBlocked(false);
    setActiveChatIsUnfriended(false);
    setActiveChatIsDeletedAccount(false);
    latestSelectedChatRef.current = null;
    broadcastSeenIds.current.clear();

    // Refresh conversations to get updated unread counts
    if (user?.id) {
      const userId = user.id;
      // Issue #4261: leaving while my action's list refresh or read is still
      // running closes the channel that would have read its line. Save the read
      // first, so this refresh (it replaces one in flight) cannot count it.
      const readPending = currentConversationId
        && (openChatRowRef.current.turnedUnread || queryClient.isFetching({ queryKey: chatListKeyRef.current }) > 0);
      if (readPending) {
        void messagingService.markConversationRead(currentConversationId, userId).then(() => fetchConversations(userId));
      } else {
        fetchConversations(userId);
      }
    }
  }, [currentConversationId, user?.id, fetchConversations, queryClient]);

  // #4459: "Remove from chat list" from the removed card's info sheet.
  const handleDismissRemovedFromThread = useCallback(() => {
    const chatId = activeChat?.id;
    const row = chatId ? conversations.find((conversation) => conversation.id === chatId) as ChatListItemConversation | undefined : undefined;
    handleBackFromMessage();
    if (row && isRemovedBrandGuestsRow(row)) void dismissRemovedRow(row);
  }, [activeChat?.id, conversations, dismissRemovedRow, handleBackFromMessage]);

  const handleGroupSessionNameUpdated = useCallback((sessionId: string, newName: string) => {
    setActiveChat((prev) =>
      prev?.sessionId === sessionId ? { ...prev, name: newName } : prev
    );
    setConversations((prev) =>
      prev.map((conv) => {
        const meta = conv as Conversation & { session_id?: string | null; name?: string | null };
        return meta.session_id === sessionId ? { ...conv, name: newName } : conv;
      })
    );
  }, []);

  const handleGroupSessionRemoved = useCallback((_sessionId: string) => {
    handleBackFromMessage();
  }, [handleBackFromMessage]);

  // ── Issue #4114: one delivery path for a fresh send and a retry ──
  // The optimistic bubble is already in the store under its client id. The
  // insert carries the same client id, so the response, the realtime echo
  // (which usually lands first) and any refresh all merge into that one row.
  // A retry reuses the client id; the server's unique index turns a retry of a
  // send that already landed into a read of the original row.
  const deliverMessage = async (conversationId: string, pending: Message): Promise<void> => {
    if (!user?.id) return;
    const clientId = pending.clientId;
    if (!clientId) return;
    if (sendsInFlightRef.current.has(clientId)) return; // double tap on Retry
    sendsInFlightRef.current.add(clientId);

    // The latest local copy: after a media upload it carries the storage path,
    // so a failed send keeps it and Retry does not upload again.
    let current: Message = pending;
    const markFailed = (failedReason?: "daily_limit") => {
      // Ignored by the merge if the server already confirmed this client id.
      writeConversationMessages(conversationId, [{ ...current, failed: true, failedReason }]);
    };

    try {
      if (
        pending.type !== "text" &&
        pending.type !== "image" &&
        pending.type !== "video" &&
        pending.type !== "file" &&
        pending.type !== "gif"
      ) {
        throw new Error(`Unsupported message type for send: ${pending.type}`);
      }

      // Issue #4114 Wave 4: a media send uploads first (private bucket, real
      // MIME type, progress, cancel) through the one upload service.
      if (pending.localMedia && !pending.fileUrl) {
        try {
          const prepared = await prepareChatMedia(pending.localMedia);
          const uploaded = await uploadChatMedia({
            conversationId,
            clientId,
            item: prepared,
            viewOnce: pending.viewOnce === true,
            onProgress: (fraction) => reportUploadProgress(clientId, fraction),
          });
          current = {
            ...pending,
            fileUrl: uploaded.path,
            fileName: prepared.fileName,
            fileSize: uploaded.fileSize !== null ? String(uploaded.fileSize) : undefined,
            thumbPath: uploaded.thumbPath ?? undefined,
            mediaWidth: uploaded.width ?? pending.mediaWidth,
            mediaHeight: uploaded.height ?? pending.mediaHeight,
          };
          writeConversationMessages(conversationId, [current]);
        } catch (uploadError) {
          clearUploadProgress(clientId);
          if (uploadError instanceof ChatMediaUploadError && uploadError.code === "cancelled") {
            // Cancelled by the sender: hide the bubble (it never reached the server).
            writeConversationMessages(conversationId, [{ ...pending, failed: true, unsent: true }]);
            // Issue #4114 QA run 3: the cancelled pick's temp copy goes too.
            releasePickerTempFiles([pending.localMedia.uri]);
            void discardPickerTempFiles([pending.localMedia.uri]);
            return;
          }
          console.error("[ConnectionsPage] Media upload failed:", uploadError);
          const code = uploadError instanceof ChatMediaUploadError ? uploadError.code : "failed";
          // QA run 2: today's limit is not retryable, so its bubble says so
          // instead of "Tap to retry".
          markFailed(code === "daily_limit" ? "daily_limit" : undefined);
          // Issue #4114 QA (P3): a retryable upload failure shows only the
          // bubble's "Tap to retry"; a refusal that a retry cannot fix toasts.
          if (code === "refused_type" || code === "refused_size" || code === "daily_limit") {
            showToast({
              message:
                code === "refused_type"
                  ? t("chat:mediaTypeNotSupported")
                  : code === "refused_size"
                    ? t("chat:mediaTooLarge")
                    : t("chat:mediaDailyLimit"),
              type: "error",
            });
          }
          return;
        }
        clearUploadProgress(clientId);
      }

      const mentionEntries = (current.mentions ?? []).filter(
        (mention): mention is MentionEntry => typeof mention !== "string"
      );
      const parsedFileSize = current.fileSize ? Number(current.fileSize) : undefined;

      // #4459: a brand Guest chat sends through the server RPC (the server
      // stamps guest / brand and decides who is pushed). #4931 D7: photos and
      // videos go too; #4969: files and GIPHY GIFs as well; view once never.
      const guestChat = isBrandGuestsConversation(conversationId);
      const guestMedia = guestChat ? brandGuestMediaFor(current) : null;
      if (guestChat && current.type !== "text" && guestMedia === null) {
        markFailed();
        showToast({ message: t('chat:brandChatTextOnly'), type: "error" });
        return;
      }
      const { message: sentMessage, error: sendError } = guestChat
        ? await messagingService.sendBrandGuestMessage(
            conversationId,
            user.id,
            current.content,
            current.replyToId,
            mentionEntries,
            clientId,
            guestMedia,
          ).then(({ message, error }) => {
            if (error === 'rate_limited') {
              // The notice counts down to when the oldest of my sends in the
              // window leaves it (the server's rolling 20 per 10 minutes).
              const mine = (messagesCacheRef.current[conversationId] ?? [])
                .filter((m) => m.isMe && !m.failed && !isLocalMessage(m))
                .map((m) => m.timestamp);
              setBrandGuestRateLimit({ conversationId, until: brandGuestRateLimitedUntil(mine, Date.now()) });
            }
            if (error === 'announcements_only') {
              showToast({ message: t('chat:brandGuestsAnnouncementsOnly'), type: "error" });
            }
            return { message, error: error === null ? null : `brand_guests_${error}` };
          })
        : await messagingService.sendMessage(
          conversationId,
          user.id,
          current.content,
          current.type as "text" | "image" | "video" | "file" | "gif",
          current.fileUrl,
          current.fileName,
          parsedFileSize !== undefined && Number.isFinite(parsedFileSize) ? parsedFileSize : undefined,
          current.replyToId,
          mentionEntries,
          current.cardTags ?? [],
          clientId,
          {
            viewOnce: current.viewOnce === true,
            thumbPath: current.thumbPath ?? null,
            durationMs: current.mediaDurationMs ?? null,
            width: current.mediaWidth ?? null,
            height: current.mediaHeight ?? null,
            albumId: current.mediaAlbumId ?? null,
            // Issue #4261: a deck-match comment (carried on the bubble so a retry
            // keeps it). A reply to a plan card names no plan: the server derives it.
            planId: current.replyToId ? null : current.planId ?? null,
            // #4969: a GIF's reference.
            gif: current.type === "gif" ? current.gif ?? null : null,
          },
        );

      // #4459: a refused Guest chat send over the rate limit is not "Not sent":
      // the bubble goes and the words go back into the composer, under the
      // amber countdown.
      if (sendError === "brand_guests_rate_limited") {
        writeConversationMessages(conversationId, [{ ...current, failed: true, unsent: true }]);
        setRestoreDraft((prev) => ({ conversationId, text: current.content, nonce: (prev?.nonce ?? 0) + 1 }));
        return;
      }
      if (sendError || !sentMessage) {
        console.error("Error sending message:", sendError);

        // Mark optimistic message as failed (not removed — user sees tap-to-retry)
        markFailed();

        // Issue #4114 QA (P3): the bubble's "Tap to retry" is the only
        // feedback for a retryable failure; a refused send gets a toast.
        if (sendFailureFeedback(sendError) === "toast_not_allowed") {
          showToast({ message: t('connections:message_blocked_alt'), type: "error" });
        }
        return;
      }

      // Confirmation: the server row replaces the optimistic bubble by client id
      // (and shows the server's time). If the echo already did it, this is a no-op.
      writeConversationMessages(conversationId, [transformMessage(sentMessage, user.id)]);
      // Issue #4114 QA run 3: once the server row replaces the bubble, nothing
      // reads the picker's temp copy (a failed send keeps it for its preview).
      if (current.localMedia) {
        releasePickerTempFiles([current.localMedia.uri]);
        void discardPickerTempFiles([current.localMedia.uri]);
      }

      // Update conversation with real message
      setConversations((prev) =>
        prev.map((conv): Conversation => {
          if (conv.id === conversationId) {
            return { ...conv, last_message: sentMessage as unknown as ConvMessage };
          }
          return conv;
        })
      );
      // Issue #4261: a plan comment also changes the plan's thread; refetch the
      // Chats list (factory key) so its preview reads the server row.
      if (current.planId) void queryClient.invalidateQueries({ queryKey: chatListKeys.all });

      // Add real ID to broadcast seen set so postgres_changes backup won't dupe
      broadcastSeenIds.current.add(sentMessage.id);

      // #4969 I-4969-CHAT-FILE-CHECKED / I-4969-CHECKED-FILE-ANNOUNCED: a file
      // goes to others only after the server has read its first bytes, and the
      // server announces it (broadcast and push) when it turns ok, whether
      // this call or its 2-minute retry checked it. Here the sender only sees
      // the verdict on her own bubble.
      if (sentMessage.message_type === "file") {
        if (sentMessage.file_check_status === "pending") {
          const status = await requestChatFileCheck(sentMessage.id);
          if (status === "pending") return;
          writeConversationMessages(conversationId, [transformMessage({ ...sentMessage, file_check_status: status }, user.id)]);
          if (status === "refused") showToast({ message: t("chat:fileRefused"), type: "error" });
        }
        return;
      }

      // Broadcast to other participants (instant delivery <500ms)
      // NOTE: This depends on MessageInterface's useBroadcastReceiver having
      // already subscribed to this channel. supabase.channel() returns the
      // existing subscribed instance, enabling the send.
      try {
        const channelName = `chat:${conversationId}`;
        const broadcastChannel = supabase.channel(channelName);
        broadcastChannel.send({
          type: "broadcast",
          event: "new_message",
          payload: {
            ...sentMessage,
            sender_name: currentUserDisplayName,
          },
        });
      } catch (broadcastErr) {
        // Broadcast failure is non-fatal — postgres_changes will deliver
        console.warn("Broadcast send failed (non-fatal):", broadcastErr);
      }
    } catch (e) {
      console.error("Error sending message:", e);
      // Mark as failed instead of removing — the bubble offers tap-to-retry.
      markFailed();
    } finally {
      sendsInFlightRef.current.delete(clientId);
    }
  };

  // ── Issue #4114: tap a failed bubble to send it again with the same client id ──
  // ── Issue #4114 Wave 3: reactions, unsend and report from inside a thread ──
  // All three write through the one merge (writeConversationMessages).
  const handleToggleReaction = async (messageId: string, emoji: string): Promise<void> => {
    // Issue #4114 Wave 6: the message's own chat (a brand channel holds several).
    const conversationId = conversationOfMessage(messageId);
    if (!user?.id || !conversationId) return;
    const target = (messagesCache[conversationId] ?? EMPTY_MESSAGES).find((msg) => msg.id === messageId);
    if (!target || isLocalMessage(target) || target.isSystem) return;
    const before = target.reactions ?? [];
    writeConversationMessages(conversationId, [{ ...target, reactions: toggleReactionRows(before, user.id, emoji) }]);
    const { error } = await messagingService.toggleDirectMessageReaction(messageId, user.id, emoji);
    if (error) {
      writeConversationMessages(conversationId, [{ ...target, reactions: before }]);
      showToast({ message: t('chat:reactionFailed'), type: 'error' });
    }
  };

  // Issue #4456: Unsend for everyone (your own) or Remove for everyone (a
  // group admin). Not optimistic: the thread changes once the server says yes.
  // The confirm sheet shows the failure; the realtime UPDATE also arrives.
  const handleUnsendMessages = async (messageIds: string[]): Promise<{ ok: boolean; error: UnsendError | null }> => {
    const conversationId = messageIds.length > 0 ? conversationOfMessage(messageIds[0]) : null;
    if (!user?.id || !conversationId) return { ok: false, error: 'failed' };
    const result = await messagingService.unsendMessages(messageIds);
    if (result.error) return { ok: false, error: result.error };
    const unsentIds = new Set(result.unsent);
    const kind = result.kind ?? 'sender';
    const now = new Date().toISOString();
    const targets = (messagesCache[conversationId] ?? EMPTY_MESSAGES).filter((msg) => unsentIds.has(msg.id));
    writeConversationMessages(
      conversationId,
      targets.map((msg) => ({
        ...msg,
        content: '',
        reactions: [],
        tombstone: { kind, byUserId: user.id },
      })),
    );
    // The Chats list preview reads the unsent line straight away.
    setConversations((current) => current.map((conversation) => {
      const last = conversation.last_message as (DirectMessage & { id?: string }) | undefined;
      if (!last?.id || !unsentIds.has(last.id)) return conversation;
      return {
        ...conversation,
        last_message: { ...last, content: '', deleted_at: now, unsent_at: now, unsent_by: user.id, unsent_kind: kind },
      } as Conversation;
    }));
    return { ok: true, error: null };
  };

  // Issue #4456: Delete for me. Optimistic, with Undo; a failure brings the
  // bubble back. A bubble that never reached the server leaves this phone only.
  const handleDeleteForMe = async (
    messageIds: string[],
  ): Promise<{ ok: boolean; undo?: () => Promise<boolean> }> => {
    const conversationId = messageIds.length > 0 ? conversationOfMessage(messageIds[0]) : null;
    if (!user?.id || !conversationId) return { ok: false };
    const ids = new Set(messageIds);
    const targets = (messagesCache[conversationId] ?? EMPTY_MESSAGES).filter((msg) => ids.has(msg.id));
    if (targets.length === 0) return { ok: false };
    const serverIds = targets.filter((msg) => !isLocalMessage(msg)).map((msg) => msg.id);
    const restore = () => writeConversationMessages(conversationId, targets.map((msg) => ({ ...msg, unsent: msg.unsent ?? false })));
    writeConversationMessages(conversationId, targets.map((msg) => ({ ...msg, unsent: true })));
    if (serverIds.length > 0) {
      const { error } = await messagingService.hideMessagesForMe(serverIds);
      if (error) {
        restore();
        return { ok: false };
      }
      void queryClient.invalidateQueries({ queryKey: chatListKeys.all });
    }
    return {
      ok: true,
      undo: async () => {
        restore();
        if (serverIds.length === 0) return true;
        const { error } = await messagingService.unhideMessagesForMe(serverIds);
        if (error) {
          writeConversationMessages(conversationId, targets.map((msg) => ({ ...msg, unsent: true })));
          return false;
        }
        void queryClient.invalidateQueries({ queryKey: chatListKeys.all });
        return true;
      },
    };
  };

  const reportMessageRef = useRef<{ id: string; content: string } | null>(null);
  const handleReportMessage = (
    message: { id: string; senderId: string; senderName: string; content: string },
    onSettled?: (reported: boolean) => void,
  ) => {
    if (!message.senderId) return;
    reportMessageRef.current = { id: message.id, content: message.content };
    const sender: Friend = { id: message.senderId, name: message.senderName, username: "", isOnline: false };
    handleReportUser(sender, (reported) => {
      reportMessageRef.current = null;
      onSettled?.(reported);
    });
  };

  const handleRetryMessage = (messageId: string) => {
    const retryConversationId = conversationOfMessage(messageId);
    if (!retryConversationId || !user?.id) return;
    const failedMessage = (messagesCache[retryConversationId] ?? EMPTY_MESSAGES).find(
      (msg) => msg.id === messageId
    );
    if (!failedMessage || failedMessage.failed !== true || !isLocalMessage(failedMessage)) return;
    if (failedMessage.failedReason === "daily_limit") return; // a retry cannot fix today's limit
    if (activeChatIsBlocked || (activeChat && blockedUsers.some((b) => b.id === activeChat.id))) {
      Alert.alert(
        t('connections:message_not_sent'),
        t('connections:message_blocked')
      );
      return;
    }
    const pending: Message = {
      ...failedMessage,
      clientId: failedMessage.clientId ?? createClientMessageId(),
      failed: false,
    };
    writeConversationMessages(retryConversationId, [pending]);
    void deliverMessage(retryConversationId, pending);
  };

  // ── Issue #4114: load older messages when the user scrolls to the top ──
  // Pages backwards from the oldest confirmed message (50 at a time) and merges
  // the page into the store, so nothing already on screen moves or repeats.
  const handleLoadOlderMessages = async () => {
    const conversationId = threadPagingKey;
    if (!conversationId || !user?.id) return;
    if (olderPaging.conversationId !== conversationId || !olderPaging.hasMore || olderPaging.loading) return;
    if (olderLoadInFlightRef.current === conversationId) return;
    const loaded = messagesCache[conversationId] ?? EMPTY_MESSAGES;
    const before = oldestConfirmedTimestamp(loaded);
    if (!before) return;

    olderLoadInFlightRef.current = conversationId;
    setOlderPaging({ conversationId, hasMore: true, loading: true });
    try {
      const { messages: page, error, hasMore } = await messagingService.getMessages(
        conversationId,
        user.id,
        MESSAGE_PAGE_SIZE,
        before,
      );
      if (error) throw new Error(error);
      const transformed = page.map((m) => transformMessage(m, user.id));
      const loadedIds = new Set(loaded.map((m) => m.id));
      // The cursor is inclusive; a page with nothing new means we reached the start.
      const gotNew = transformed.some((m) => !loadedIds.has(m.id));
      writeConversationMessages(conversationId, transformed);
      // Issue #4114 QA: an older page can hold messages still unread (the chat
      // was opened with more unread than one page); read them now so the badge
      // and the list stay cleared.
      if (transformed.some((m) => !m.isMe && m.unread)) {
        markConversationAsRead(conversationId, user.id, transformed);
      }
      setOlderPaging({ conversationId, hasMore: hasMore && gotNew, loading: false });
    } catch (e) {
      console.warn("[ConnectionsPage] Loading older messages failed:", e);
      setOlderPaging({ conversationId, hasMore: true, loading: false });
      showToast({ message: t('chat:olderMessagesFailed'), type: "error" });
    } finally {
      olderLoadInFlightRef.current = null;
    }
  };

  // ── Issue #4114 Wave 4: upload progress for media sends ──
  const lastProgressRef = useRef<Record<string, number>>({});
  const reportUploadProgress = useCallback((clientId: string, fraction: number) => {
    // Re-render at most every 5%, so a large video does not redraw the thread per chunk.
    const step = Math.floor(fraction * 20) / 20;
    if (lastProgressRef.current[clientId] === step) return;
    lastProgressRef.current[clientId] = step;
    setMediaUploadProgress((prev) => ({ ...prev, [clientId]: step }));
  }, []);
  const clearUploadProgress = useCallback((clientId: string) => {
    delete lastProgressRef.current[clientId];
    setMediaUploadProgress((prev) => {
      if (!(clientId in prev)) return prev;
      const next = { ...prev };
      delete next[clientId];
      return next;
    });
  }, []);

  // ── Send message ─────────────────────────────────────────
  // Issue #4114 Wave 4: the first message of a new chat takes the same path as
  // every other send (optimistic bubble, deliverMessage, the one upload
  // service). It used to upload to a bucket that does not exist.
  const ensureChatConversation = async (): Promise<string | null> => {
    if (!activeChat || !user?.id) return null;
    if (currentConversationId) return currentConversationId;
    // ORCH-0436: first message — create the conversation, then send into it.
    const { conversationId: newConvId, error: convError } =
      await messagingService.ensureConversation(user.id, activeChat.id);
    if (convError || !newConvId) {
      Alert.alert(
        t('connections:message_not_sent'),
        convError || t('connections:message_failed')
      );
      return null;
    }
    setCurrentConversationId(newConvId);
    setupRealtimeSubscription(newConvId, user.id);
    noteNewestPageLoaded(newConvId, false);
    return newConvId;
  };

  const isActiveChatBlocked = (): boolean => {
    // Synchronous block check — uses cached list + background reconciliation state.
    // No network call on the send path. RLS enforces server-side as the real authority.
    if (activeChatIsBlocked || (activeChat && blockedUsers.some((b) => b.id === activeChat.id))) {
      Alert.alert(
        t('connections:message_not_sent'),
        t('connections:message_blocked')
      );
      return true;
    }
    return false;
  };

  /** Puts a not-yet-sent message on screen and in the chat list row. */
  const postOptimisticMessage = (conversationId: string, optimisticMsg: Message) => {
    writeConversationMessages(conversationId, [optimisticMsg]);
    setConversations((prev) =>
      prev.map((conv) => {
        if (conv.id === conversationId) {
          return {
            ...conv,
            last_message: {
              id: optimisticMsg.id,
              conversation_id: conversationId,
              sender_id: optimisticMsg.senderId,
              content: optimisticMsg.content,
              message_type: optimisticMsg.type as "text" | "image" | "video" | "file" | "card",
              file_url: undefined,
              file_name: optimisticMsg.fileName,
              file_size: optimisticMsg.fileSize ? Number(optimisticMsg.fileSize) : undefined,
              mentions: optimisticMsg.mentions,
              card_tags: optimisticMsg.cardTags,
              marketing_campaign_id: null,
              created_at: optimisticMsg.timestamp,
              sender_name: "Me",
              is_read: true,
            },
          };
        }
        return conv;
      })
    );
  };

  const handleSendMessage = async (
    content: string,
    type: "text" | "image" | "video" | "file",
    _file?: unknown,
    replyToId?: string,
    mentions: MentionEntry[] = [],
    cardTags: CardTagEntry[] = [],
    planId?: string,
    planQuote?: PlanQuoteSnapshot,
  ) => {
    if (!activeChat || !user?.id) return;
    // Photos, videos and files go through handleSendMedia (the attach sheet).
    if (type !== "text") return;

    // Issue #4114: minted before anything else and reused on every retry.
    const clientId = createClientMessageId();
    const isNewChat = !currentConversationId;
    const conversationId = await ensureChatConversation();
    if (!conversationId) return;
    if (isActiveChatBlocked()) return;

    const optimisticMsg: Message = {
      id: `${LOCAL_MESSAGE_ID_PREFIX}${clientId}`,
      clientId,
      senderId: user.id,
      senderName: "Me",
      content,
      timestamp: new Date().toISOString(),
      type: "text",
      isMe: true,
      unread: false,
      replyToId,
      mentions,
      cardTags,
      marketingCampaignId: null,
      planId,
      // Issue #4261: shown until the server's own snapshot replaces this bubble.
      planQuote,
    };
    postOptimisticMessage(conversationId, optimisticMsg);
    await deliverMessage(conversationId, optimisticMsg);
    if (isNewChat) fetchConversations(user.id);
    else refreshListIfMissing(conversationId);
  };

  // ── Issue #4114 Wave 4: send photos, videos and files from the attach sheet ──
  // Each item is its own message with its own client id, shown at once with
  // its upload progress, then uploaded and sent in order. A caption rides on
  // the first item; with view once it is sent as its own text message instead,
  // so the words never sit on an item that disappears.
  // #4969: a GIF from the attach sheet's GIF step, sent at once by reference
  // (I-4969-GIF-BY-REFERENCE: nothing uploaded, no daily allowance used).
  const handleSendGif = async (gif: GifRef, replyToId?: string) => {
    if (!activeChat || !user?.id) return;
    const isNewChat = !currentConversationId;
    const conversationId = await ensureChatConversation();
    if (!conversationId || isActiveChatBlocked()) return;
    const clientId = createClientMessageId();
    const message: Message = {
      id: `${LOCAL_MESSAGE_ID_PREFIX}${clientId}`,
      clientId,
      senderId: user.id,
      senderName: "Me",
      content: GIF_MESSAGE_CONTENT,
      timestamp: new Date().toISOString(),
      type: "gif",
      gif,
      isMe: true,
      unread: false,
      replyToId,
      mentions: [],
      cardTags: [],
      marketingCampaignId: null,
    };
    postOptimisticMessage(conversationId, message);
    await deliverMessage(conversationId, message);
    if (isNewChat) fetchConversations(user.id);
    else refreshListIfMissing(conversationId);
  };

  const handleSendMedia = async (
    items: PickedChatMedia[],
    caption: string,
    viewOnce: boolean,
    replyToId?: string,
  ) => {
    // Issue #4114 sim run 4: an in-flight or failed upload holds its picker
    // copy (preview and retry) until the send is confirmed or cancelled. Held
    // before the first await, so the tray's release never leaves a gap.
    const itemUris = items.map((item) => item.uri);
    holdPickerTempFiles(itemUris);
    const dropItems = () => {
      releasePickerTempFiles(itemUris);
      void discardPickerTempFiles(itemUris);
    };
    if (!activeChat || !user?.id || items.length === 0) {
      dropItems();
      return;
    }
    const isNewChat = !currentConversationId;
    const conversationId = await ensureChatConversation();
    if (!conversationId || isActiveChatBlocked()) {
      dropItems();
      return;
    }

    const text = caption.trim();
    const queue: Message[] = [];
    const base = Date.now();
    if (text && viewOnce) {
      const clientId = createClientMessageId();
      queue.push({
        id: `${LOCAL_MESSAGE_ID_PREFIX}${clientId}`,
        clientId,
        senderId: user.id,
        senderName: "Me",
        content: text,
        timestamp: new Date(base).toISOString(),
        type: "text",
        isMe: true,
        unread: false,
        replyToId,
        mentions: [],
        cardTags: [],
        marketingCampaignId: null,
      });
    }
    // Issue #4114 Wave 7: two or more ordinary photos sent together share an
    // album id (one nullable column; each photo stays its own message, so
    // retry, unsend and old apps keep working per photo).
    const albumPhotos = viewOnce ? 0 : items.filter((item) => item.kind === "image").length;
    const albumId = albumPhotos >= 2 ? createClientMessageId() : undefined;
    items.forEach((item, index) => {
      const clientId = createClientMessageId();
      const first = index === 0;
      queue.push({
        id: `${LOCAL_MESSAGE_ID_PREFIX}${clientId}`,
        clientId,
        senderId: user.id,
        senderName: "Me",
        content: first && !viewOnce ? text : "",
        timestamp: new Date(base + queue.length).toISOString(),
        type: item.kind,
        fileName: item.fileName ?? undefined,
        fileSize: typeof item.fileSize === "number" ? String(item.fileSize) : undefined,
        isMe: true,
        unread: false,
        replyToId: first && !(text && viewOnce) ? replyToId : undefined,
        mentions: [],
        cardTags: [],
        marketingCampaignId: null,
        viewOnce: viewOnce && item.kind !== "file" ? true : undefined,
        localMedia: item,
        mediaDurationMs: item.kind === "video" && typeof item.durationMs === "number" ? item.durationMs : undefined,
        mediaWidth: item.width ?? undefined,
        mediaHeight: item.height ?? undefined,
        mediaAlbumId: item.kind === "image" ? albumId : undefined,
      });
    });

    for (const message of queue) postOptimisticMessage(conversationId, message);
    for (const message of queue) {
      await deliverMessage(conversationId, message);
    }
    if (isNewChat) fetchConversations(user.id);
    else refreshListIfMissing(conversationId);
  };

  // ── Issue #4114 Wave 4: cancel a media send while it uploads ──
  const handleCancelMediaUpload = (messageId: string) => {
    const uploadConversationId = conversationOfMessage(messageId);
    if (!uploadConversationId) return;
    const target = (messagesCache[uploadConversationId] ?? EMPTY_MESSAGES).find((msg) => msg.id === messageId);
    if (!target?.clientId || !isLocalMessage(target)) return;
    void cancelChatMediaUpload(target.clientId);
  };

  // ── Collaboration session cleanup ────────────────────────
  // Issue #4435: one owner (utils/sharedSessionCleanup). Removing or blocking
  // a friend ends a shared 1:1 collab only; group chats are never deleted here.
  const cleanupSharedSessions = (otherUserId: string): Promise<void> =>
    user?.id ? cleanupSharedSessionsShared(user.id, otherUserId) : Promise.resolve();

  // ── MessageInterface callback handlers ───────────────────
  // ORCH-0666: handleSendCollabInvite + handleAddToBoardConfirm DELETED.
  // The Friends modal "Add to session" entry and the DM-path "Add to board"
  // entry both route through handleAddToBoard → AddToBoardModal → mutation hook.

  const handleAddToBoard = (friend: Friend) => {
    setSelectedFriendForBoard(friend);
    setShowAddToBoardModal(true);
  };

  const handleShareSavedCard = (friend: Friend) => {
    onShareSavedCard?.(friend);
  };

  // Issue #4114 Wave 3: `onSettled` reports the real outcome (after the confirm
  // and the server call), so a caller's "removed" toast never fires on Cancel.
  const handleRemoveFriend = (friend: Friend, onSettled?: (removed: boolean) => void) => {
    Alert.alert(
      t('connections:remove_friend_title'),
      t(
        pairedUserIds.has(friend.id)
          ? 'connections:remove_friend_body_paired'
          : 'connections:remove_friend_body_alt',
        { name: friend.name },
      ),
      [
        { text: t('common:cancel'), style: "cancel", onPress: () => onSettled?.(false) },
        {
          text: t('common:remove'),
          style: "destructive",
          onPress: () => {
            onRemoveFriend?.(friend);
            mixpanelService.trackFriendRemoved({
              friendName: friend.name,
              friendUsername: friend.username,
            });
            // Sequential: cleanup before remove. removeFriend invalidates friendsKeys.all.
            cleanupSharedSessions(friend.id)
              .then(() => removeFriend(friend.id))
              .then(() => {
                onSettled?.(true);
              })
              .catch((e) => {
                showMutationError(e, 'removing friend', showToast);
                onSettled?.(false);
              });
          },
        },
      ],
      { cancelable: true, onDismiss: () => onSettled?.(false) },
    );
  };

  const handleMuteUser = async (friend: Friend) => {
    if (muteLoadingFriendId) return;
    setMuteLoadingFriendId(friend.id);
    try {
      const { success, isMuted, error: muteError } = await muteService.toggleMuteUser(friend.id);
      if (success) {
        setMutedUserIds((prev) =>
          isMuted ? [...prev, friend.id] : prev.filter((id) => id !== friend.id)
        );
        Alert.alert(
          isMuted ? t('connections:muted_title') : t('connections:unmuted_title'),
          isMuted
            ? t('connections:muted_body', { name: friend.name })
            : t('connections:unmuted_body', { name: friend.name }),
          [{ text: t('common:ok') }]
        );
      } else {
        Alert.alert(t('common:error'), muteError || t('connections:mute_error'));
      }
    } catch (e) {
      console.error("Error toggling mute:", e);
      Alert.alert(t('common:error'), t('connections:mute_error'));
    } finally {
      setMuteLoadingFriendId(null);
    }
  };

  // Issue #4114 Wave 3: settled once the block modal resolves (true only after
  // the block reached the server).
  const blockSettledRef = useRef<((blocked: boolean) => void) | null>(null);
  const settleBlock = (blocked: boolean) => {
    const settle = blockSettledRef.current;
    blockSettledRef.current = null;
    settle?.(blocked);
  };
  const handleBlockUser = (friend: Friend, onSettled?: (blocked: boolean) => void) => {
    blockSettledRef.current = onSettled ?? null;
    setSelectedUserToBlock(friend);
    // Defer modal show until pending animations/interactions complete.
    // ConnectionsPage is ~2100 lines — immediate setState triggers a heavy
    // re-render that makes the modal feel sluggish to appear.
    InteractionManager.runAfterInteractions(() => {
      setShowBlockModal(true);
    });
  };

  const handleBlockConfirm = async (reason?: BlockReason) => {
    if (!selectedUserToBlock) return;
    const userToBlock = selectedUserToBlock;

    // Close modal immediately — user sees instant feedback
    setShowBlockModal(false);
    setSelectedUserToBlock(null);
    onBlockUser?.(userToBlock);
    mixpanelService.trackFriendBlocked({
      blockedUserName: userToBlock.name,
      blockedUserUsername: userToBlock.username,
      reason,
    });

    // Sequential: cleanup before block. blockFriend invalidates friendsKeys.all.
    cleanupSharedSessions(userToBlock.id)
      .then(() => blockFriend(userToBlock.id, reason))
      .then(() => settleBlock(true))
      .catch((e) => {
        showMutationError(e, 'blocking user', showToast);
        settleBlock(false);
      });
  };

  // Issue #4114 Wave 3: a caller that passes `onSettled` shows its own
  // confirmation after a successful report, so the generic alert is skipped.
  const reportSettledRef = useRef<((reported: boolean) => void) | null>(null);
  const settleReport = (reported: boolean) => {
    const settle = reportSettledRef.current;
    reportSettledRef.current = null;
    settle?.(reported);
  };
  const handleReportUser = (friend: Friend, onSettled?: (reported: boolean) => void) => {
    reportSettledRef.current = onSettled ?? null;
    setSelectedUserToReport(friend);
    setShowReportModal(true);
  };

  const handleReportSubmit = async (userId: string, reason: string, details?: string) => {
    try {
      // Issue #4456: a report started from a message names that message by id;
      // the server keeps its own copy (the phone no longer writes the text).
      const reportedMessage = reportMessageRef.current;
      const result = await reportService.submitReport(userId, reason as ReportReason, details, reportedMessage?.id ?? null);
      // #4969: the result alert opens from the report sheet's own dismissal.
      reportHandoff.closeThen(
        () => {
          setShowReportModal(false);
          setSelectedUserToReport(null);
        },
        () => {
          if (result.success) {
            if (!reportSettledRef.current) {
              Alert.alert(
                t('connections:report_submitted_title'),
                t('connections:report_submitted_body'),
                [{ text: t('common:ok') }]
              );
            }
            onReportUser?.(selectedUserToReport, true);
            settleReport(true);
          } else {
            Alert.alert(t('connections:report_failed_title'), result.error || t('connections:report_failed_body'), [{ text: t('common:ok') }]);
            settleReport(false);
          }
        },
      );
    } catch (e) {
      console.error("Error submitting report:", e);
      reportHandoff.closeThen(
        () => {
          setShowReportModal(false);
          setSelectedUserToReport(null);
        },
        () => {
          Alert.alert(t('common:error'), t('connections:unexpected_error'), [{ text: t('common:ok') }]);
          settleReport(false);
        },
      );
    }
  };

  // ── Issue #4114 Wave 2a: the Chats list ──────────────────
  // One render path. The list keeps cached chats visible on error (inline
  // "Couldn't load chats · Try again" row), shows a slim offline bar, and the
  // shared modals below mount ONCE for every view (they used to be duplicated
  // per branch).
  const g = glass.discover;
  const HEADER_ROW_TOP = chatInsets.top + glass.chrome.row.topInset;
  const HEADER_ROW_HEIGHT = 48;
  const HEADER_PANEL_HEIGHT = HEADER_ROW_TOP + HEADER_ROW_HEIGHT + 8; // +8 breathing under the row
  const HEADER_PANEL_RADIUS = 28;
  const useGlass = !reduceTransparency && !isAndroidPreBlur;
  const incomingCount = incomingRequests.length + incomingPairRequests.length;
  const showBadge = !badgeDismissed && incomingCount > 0;
  const currentUserId = user?.id ?? "";
  const searchActive = normalizeSearchText(searchQuery).length > 0;

  const chattedUserIds = useMemo(() => {
    const ids = new Set<string>();
    for (const conversation of conversations) {
      if (conversation.type === "group") continue;
      for (const participant of conversation.participants) {
        if (participant.id !== currentUserId) ids.add(participant.id);
      }
    }
    return ids;
  }, [conversations, currentUserId]);

  const listItems = useMemo<ChatListRow[]>(
    () =>
      searchActive
        ? buildSearchItems<Conversation, UseFriend>({
            matchedChats: visibleConversations,
            friends: dbFriends,
            allConversations: explorerChats,
            currentUserId,
            query: searchQuery,
          })
        : buildBrowseItems<Conversation, UseFriend>({
            active: browseConversations,
            archivedCount: archivedConversations.length,
            filter: chatFilter,
          }),
    [archivedConversations.length, browseConversations, chatFilter, explorerChats, currentUserId, dbFriends, searchActive, searchQuery, visibleConversations],
  );
  const listLayouts = useMemo(() => chatListLayouts(listItems), [listItems]);
  const getItemLayout = useCallback(
    (_data: ArrayLike<ChatListRow> | null | undefined, index: number) => ({
      length: listLayouts[index]?.length ?? CHAT_ROW_HEIGHT,
      offset: listLayouts[index]?.offset ?? CHAT_ROW_HEIGHT * index,
      index,
    }),
    [listLayouts],
  );
  const archivedLayouts = useMemo(
    () => archivedConversations.map((_, index) => ({ length: CHAT_ROW_HEIGHT, offset: CHAT_ROW_HEIGHT * index })),
    [archivedConversations],
  );
  const getArchivedItemLayout = useCallback(
    (_data: ArrayLike<Conversation> | null | undefined, index: number) => ({
      length: CHAT_ROW_HEIGHT,
      offset: archivedLayouts[index]?.offset ?? CHAT_ROW_HEIGHT * index,
      index,
    }),
    [archivedLayouts],
  );

  // Stable row callbacks: the handlers read fresh state through a ref, so
  // React.memo'd rows only re-render when their own conversation changes.
  const rowHandlersRef = useRef({
    select: handleSelectConversation,
    pickFriend: handlePickFriend,
    togglePin: handleTogglePin,
    toggleUnread: handleToggleUnread,
    toggleMute: handleToggleMuteChat,
    archive: handleArchiveRow,
    unarchive: handleUnarchiveChat,
  });
  rowHandlersRef.current = {
    select: handleSelectConversation,
    pickFriend: handlePickFriend,
    togglePin: handleTogglePin,
    toggleUnread: handleToggleUnread,
    toggleMute: handleToggleMuteChat,
    archive: handleArchiveRow,
    unarchive: handleUnarchiveChat,
  };
  const onRowPress = useCallback((conversation: ChatListItemConversation) => {
    void rowHandlersRef.current.select(conversation as Conversation);
  }, []);
  const onRowTogglePin = useCallback((conversation: ChatListItemConversation) => {
    void rowHandlersRef.current.togglePin(conversation);
  }, []);
  const onRowToggleUnread = useCallback((conversation: ChatListItemConversation) => {
    void rowHandlersRef.current.toggleUnread(conversation);
  }, []);
  const onRowToggleMute = useCallback((conversation: ChatListItemConversation) => {
    void rowHandlersRef.current.toggleMute(conversation);
  }, []);
  const onRowArchive = useCallback((conversationId: string) => {
    void rowHandlersRef.current.archive(conversationId);
  }, []);
  const onRowUnarchive = useCallback((conversationId: string) => {
    void rowHandlersRef.current.unarchive(conversationId);
  }, []);

  const handleAcceptInvite = useCallback(async (sessionId: string, inviteId: string) => {
    setProcessingInviteIds((prev) => new Set(prev).add(inviteId));
    try {
      await onAcceptPendingInvite?.(sessionId, inviteId);
      if (user?.id) await fetchConversations(user.id);
    } finally {
      setProcessingInviteIds((prev) => {
        const next = new Set(prev);
        next.delete(inviteId);
        return next;
      });
    }
  }, [fetchConversations, onAcceptPendingInvite, user?.id]);

  const handleDeclineInvite = useCallback(async (sessionId: string, inviteId: string) => {
    setProcessingInviteIds((prev) => new Set(prev).add(inviteId));
    try {
      await onDeclinePendingInvite?.(sessionId, inviteId);
      if (user?.id) await fetchConversations(user.id);
    } finally {
      setProcessingInviteIds((prev) => {
        const next = new Set(prev);
        next.delete(inviteId);
        return next;
      });
    }
  }, [fetchConversations, onDeclinePendingInvite, user?.id]);

  const handleRetryLoad = useCallback(() => {
    if (user?.id) void fetchConversations(user.id);
    fetchFriends();
    loadFriendRequests();
  }, [fetchConversations, fetchFriends, loadFriendRequests, user?.id]);

  const openNewMessage = useCallback(() => {
    HapticFeedback.light();
    Keyboard.dismiss();
    setShowNewMessageSheet(true);
  }, []);

  // Android back closes the archived list before leaving the tab.
  useEffect(() => {
    if (!showArchivedList || showMessageInterface) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      setShowArchivedList(false);
      return true;
    });
    return () => sub.remove();
  }, [showArchivedList, showMessageInterface]);

  const chatActions: ChatRowAction[] = useMemo(() => {
    const target = chatActionsTarget;
    if (!target) return [];
    const close = (run: () => void, delay = 0) => () => {
      setChatActionsTarget(null);
      // Present-after-dismiss: an Alert or another sheet opens only once the
      // actions sheet has left (iOS presents one RN Modal at a time).
      setTimeout(run, delay);
    };
    // #4459: a Removed row (no conversation) offers only Remove from chat list.
    if (isRemovedBrandGuestsRow(target)) {
      return [{
        key: "archive",
        icon: "trash-outline",
        label: t("connections:brand_guests_remove_from_list"),
        onPress: close(() => void dismissRemovedRow(target)),
      }];
    }
    const isGroup = target.type === "group";
    const isArchived = archivedIds.has(target.id);
    const other = target.participants.find((participant) => participant.id !== currentUserId);
    const isMuted = Boolean(other && mutedUserIds.includes(other.id));
    const marked = Boolean(target.marked_unread_at);
    const canToggleUnread = marked || (target.unread_count ?? 0) === 0;
    const actions: ChatRowAction[] = [
      {
        key: "pin",
        icon: target.pinned_at ? "pin-off-outline" : "pin-outline",
        label: target.pinned_at ? t("connections:action_unpin") : t("connections:action_pin"),
        onPress: close(() => void rowHandlersRef.current.togglePin(target)),
      },
    ];
    if (canToggleUnread) {
      actions.push({
        key: "unread",
        icon: marked ? "mail-open-outline" : "mail-outline",
        label: marked ? t("connections:action_mark_read") : t("connections:action_mark_unread"),
        onPress: close(() => void rowHandlersRef.current.toggleUnread(target)),
      });
    }
    if (!isGroup && other) {
      actions.push({
        key: "mute",
        icon: isMuted ? "notifications-outline" : "volume-mute",
        label: isMuted ? t("connections:action_unmute") : t("connections:action_mute"),
        onPress: close(() => void rowHandlersRef.current.toggleMute(target)),
      });
    }
    actions.push({
      key: "archive",
      icon: "archive-outline",
      label: isArchived ? t("connections:action_unarchive") : t("connections:action_archive"),
      onPress: close(() =>
        void (isArchived ? rowHandlersRef.current.unarchive(target.id) : rowHandlersRef.current.archive(target.id))),
    });
    actions.push({
      key: "remove",
      icon: isGroup ? "exit-outline" : "trash-outline",
      label: isGroup ? t("connections:action_leave") : t("connections:action_remove"),
      destructive: true,
      onPress: close(() => handleDeleteChat(target.id), 450),
    });
    return actions;
  }, [archivedIds, chatActionsTarget, currentUserId, handleDeleteChat, mutedUserIds, t]);

  const chatActionsTitle = chatActionsTarget
    ? chatActionsTarget.type === "group"
      ? chatActionsTarget.name?.trim() || t("connections:group_fallback_name")
      : getDisplayName(chatActionsTarget.participants.find((participant) => participant.id !== currentUserId))
    : "";

  const renderListItem = useCallback(
    ({ item, index }: { item: ChatListRow; index: number }) => {
      const previous = index > 0 ? listItems[index - 1] : null;
      const showSeparator = Boolean(previous && previous.kind !== "section");
      switch (item.kind) {
        case "section":
          return (
            <Text style={styles.sectionLabel} accessibilityRole="header" numberOfLines={1}>
              {t(`connections:section_${item.section}`)}
            </Text>
          );
        case "invite": {
          const invite = (item.conversation as Conversation & { __pendingInvite: PendingSessionInvite }).__pendingInvite;
          return (
            <PendingSessionInviteRow
              invite={invite}
              isProcessing={processingInviteIds.has(invite.inviteId)}
              onAccept={handleAcceptInvite}
              onDecline={handleDeclineInvite}
              showSeparator={showSeparator}
            />
          );
        }
        case "enquiry": {
          // #4111: an enquiry is always its own row, opening app/enquiry/[enquiryId].
          if (!isEnquiryConversation(item.conversation)) return null;
          return (
            <EnquiryChatListRow
              conversation={item.conversation}
              onPress={enquiryRows.open}
              showSeparator={showSeparator}
            />
          );
        }
        case "chat": {
          const conversation = item.conversation as ChatListItemConversation;
          const isMuted = conversation.participants?.some((p) => mutedUserIds.includes(p.id)) ?? false;
          return (
            <ChatListItem
              conversation={conversation}
              currentUserId={currentUserId}
              onPress={onRowPress}
              onLongPress={handleOpenChatActions}
              isMuted={isMuted}
              onToggleMute={onRowToggleMute}
              onArchive={onRowArchive}
              onTogglePin={onRowTogglePin}
              onToggleUnread={onRowToggleUnread}
              lifecycleBusy={lifecycleBusyIds.has(conversation.id)}
              showSeparator={showSeparator}
            />
          );
        }
        case "friend":
          return (
            <FriendSearchRow
              friend={item.friend}
              currentUserId={currentUserId}
              showSeparator={showSeparator}
              onStartChat={(friend) => void rowHandlersRef.current.pickFriend(friend)}
            />
          );
        case "archived":
          return (
            <Pressable
              onPress={() => {
                HapticFeedback.light();
                setShowArchivedList(true);
              }}
              accessibilityRole="button"
              accessibilityLabel={t("connections:archived_row_a11y", { count: item.count })}
              style={({ pressed }) => [styles.archivedRow, pressed ? styles.rowPressed : null]}
              testID="chat-list-archived-row"
            >
              <Icon name="archive-outline" size={18} color={tokens.dim} />
              <Text style={styles.archivedRowLabel}>{t("connections:archived_row")}</Text>
              <Text style={styles.archivedRowCount}>{item.count}</Text>
              <Icon name="chevron-forward" size={16} color={tokens.faint} />
            </Pressable>
          );
        default: {
          const exhaustive: never = item;
          return exhaustive;
        }
      }
    },
    [
      currentUserId,
      enquiryRows.open,
      handleAcceptInvite,
      handleDeclineInvite,
      handleOpenChatActions,
      lifecycleBusyIds,
      listItems,
      mutedUserIds,
      onRowArchive,
      onRowPress,
      onRowToggleMute,
      onRowTogglePin,
      onRowToggleUnread,
      processingInviteIds,
      t,
    ],
  );

  const renderArchivedItem = useCallback(
    ({ item, index }: { item: Conversation; index: number }) => {
      const conversation = item as ChatListItemConversation;
      const isMuted = conversation.participants?.some((p) => mutedUserIds.includes(p.id)) ?? false;
      return (
        <ChatListItem
          conversation={conversation}
          currentUserId={currentUserId}
          onPress={onRowPress}
          onLongPress={handleOpenChatActions}
          isMuted={isMuted}
          onToggleMute={onRowToggleMute}
          onArchive={onRowUnarchive}
          onTogglePin={onRowTogglePin}
          onToggleUnread={onRowToggleUnread}
          lifecycleBusy={lifecycleBusyIds.has(conversation.id)}
          isArchived
          showSeparator={index > 0}
        />
      );
    },
    [currentUserId, handleOpenChatActions, lifecycleBusyIds, mutedUserIds, onRowPress, onRowToggleMute, onRowTogglePin, onRowToggleUnread, onRowUnarchive],
  );

  const keyExtractor = useCallback((item: ChatListRow) => item.key, []);
  const archivedKeyExtractor = useCallback((item: Conversation) => item.id, []);

  const glassHeader = (title: string, actions: React.ReactNode, leading?: React.ReactNode) => (
    <View
      pointerEvents="box-none"
      style={[
        styles.headerPanel,
        {
          height: HEADER_PANEL_HEIGHT,
          borderBottomLeftRadius: HEADER_PANEL_RADIUS,
          borderBottomRightRadius: HEADER_PANEL_RADIUS,
        },
      ]}
    >
      {useGlass ? (
        <BlurView
          intensity={g.stickyHeader.blurIntensity}
          tint="dark"
          experimentalBlurMethod={Platform.OS === 'android' ? 'dimezisBlurView' : undefined}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />
      ) : null}
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: useGlass ? g.stickyHeader.tint : g.stickyHeader.fallbackSolid },
        ]}
      />
      <View
        pointerEvents="none"
        style={[
          styles.headerPanelHairline,
          {
            borderBottomLeftRadius: HEADER_PANEL_RADIUS,
            borderBottomRightRadius: HEADER_PANEL_RADIUS,
          },
        ]}
      />
      <View style={[styles.headerRowAbsolute, { top: HEADER_ROW_TOP, height: HEADER_ROW_HEIGHT }]}>
        {leading}
        <Text style={styles.titleText} numberOfLines={1} allowFontScaling accessibilityRole="header">
          {title}
        </Text>
        <View style={styles.headerButtons}>{actions}</View>
      </View>
    </View>
  );

  // ORCH-1037: coach step 6 sits on the people-icon Pressable (leaf target);
  // issue #4114: step 7 sits on the pencil.
  const chatsHeaderActions = (
    <>
      <Pressable
        ref={coachPeopleIcon.targetRef as React.Ref<View>}
        collapsable={false}
        onPress={() => openFriendsModal()}
        hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
        accessibilityRole="button"
        accessibilityLabel={
          showBadge
            ? t('connections:people_button_a11y_badge', { count: incomingCount })
            : t('connections:people_button_a11y')
        }
        style={({ pressed }) => [styles.headerButton, pressed ? styles.headerButtonPressed : null]}
      >
        <Icon name="people-outline" size={17} color={tokens.ink} />
        {showBadge ? (
          <View style={styles.titleIconBadge}>
            <Text style={styles.titleIconBadgeText} allowFontScaling={false}>
              {incomingCount > 9 ? '9+' : String(incomingCount)}
            </Text>
          </View>
        ) : null}
      </Pressable>
      <Pressable
        ref={coachPlusButton.targetRef as React.Ref<View>}
        collapsable={false}
        onPress={openNewMessage}
        hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
        accessibilityRole="button"
        accessibilityLabel={t('connections:new_message_button_a11y')}
        style={({ pressed }) => [styles.headerButton, pressed ? styles.headerButtonPressed : null]}
        testID="chats-new-message-button"
      >
        <Icon name="create-outline" size={17} color={tokens.ink} />
      </Pressable>
    </>
  );

  const offlineBar = isOffline ? (
    <View style={styles.offlineBar} accessibilityLiveRegion="polite">
      <Icon name="cloud-offline-outline" size={14} color={tokens.dim} />
      <Text style={styles.offlineBarText} numberOfLines={1}>{t('connections:offline_bar')}</Text>
    </View>
  ) : null;

  const errorRow = error ? (
    <Pressable
      onPress={handleRetryLoad}
      accessibilityRole="button"
      accessibilityLabel={`${t('connections:error_inline')}, ${t('common:try_again')}`}
      style={styles.errorRow}
      testID="chat-list-error-row"
    >
      <Icon name="alert-circle-outline" size={16} color={tokens.errorLabel} />
      <Text style={styles.errorRowText} numberOfLines={1}>
        {t('connections:error_inline')}
        <Text style={styles.errorRowAction}>{` · ${t('common:try_again')}`}</Text>
      </Text>
    </Pressable>
  ) : null;

  // Issue #4275: "no chats" is a statement about a list the server just confirmed.
  // Until then it is the skeleton (loading, retries waiting, offline) or the error row.
  const showSkeleton = !chatListView.loaded && !error;
  const listEmpty = showSkeleton ? (
    <ChatListSkeleton />
  ) : error && conversations.length === 0 ? null : searchActive ? (
    <View style={styles.emptyContainer}>
      <Text style={styles.emptyTitle}>{t('connections:no_results', { query: searchQuery })}</Text>
    </View>
  ) : chatFilter !== "all" ? (
    <View style={styles.emptyContainer}>
      <Text style={styles.emptySubtitle}>{t(`connections:filter_empty_${chatFilter}`)}</Text>
    </View>
  ) : (
    <View style={styles.emptyContainer}>
      <Icon name="chatbubbles-outline" size={56} color={tokens.faint} />
      <Text style={styles.emptyTitle}>{t('connections:empty_title')}</Text>
      <Text style={styles.emptySubtitle}>{t('connections:empty_subtitle')}</Text>
      <Pressable
        onPress={openNewMessage}
        accessibilityRole="button"
        style={({ pressed }) => [styles.emptyCtaButton, pressed ? styles.headerButtonPressed : null]}
      >
        <Text style={styles.emptyCtaText}>{t('connections:start_chat')}</Text>
      </Pressable>
    </View>
  );

  let screen: React.ReactNode;
  if (showMessageInterface && activeChat) {
    screen = (
      <View style={styles.container}>
        <MessageInterface
          friend={activeChat}
          onBack={handleBackFromMessage}
          onSendMessage={handleSendMessage}
          messages={messages}
          onSendGif={(gif, replyToId) => {
            void handleSendGif(gif, replyToId);
          }}
          onSendMedia={(items, caption, viewOnce, replyToId) => {
            void handleSendMedia(items, caption, viewOnce, replyToId);
          }}
          allowAttachments={!activeChat.brandGuest?.removed}
          allowViewOnce={!activeChat.programKind}
          allowFiles={!activeChat.programKind}
          uploadProgress={mediaUploadProgress}
          onCancelUpload={handleCancelMediaUpload}
          onRetryMessage={handleRetryMessage}
          onLoadOlderMessages={handleLoadOlderMessages}
          hasOlderMessages={olderPaging.conversationId === threadPagingKey && olderPaging.hasMore}
          isLoadingOlderMessages={olderPaging.conversationId === threadPagingKey && olderPaging.loading}
          onOpenAddToBoardModal={(friend: Friend) => handleAddToBoard(friend)}
          onShareSavedCard={handleShareSavedCard}
          onRemoveFriend={handleRemoveFriend}
          onClearChat={handleClearChat}
          onBlockUser={handleBlockUser}
          onReportUser={handleReportUser}
          accountPreferences={accountPreferences}
          onCardLike={onCardLike}
          onAddToCalendar={onAddToCalendar}
          onShareCard={onShareCard}
          onPurchaseComplete={onPurchaseComplete}
          userPreferences={userPreferences}
          savedCards={savedCards}
          onOpenPreferences={onOpenPreferences}
          onOpenCollabPreferences={onOpenCollabPreferences}
          isBlocked={activeChatIsBlocked}
          isUnfriended={activeChatIsUnfriended}
          isDeletedAccount={activeChatIsDeletedAccount}
          conversationId={currentConversationId}
          onDismissRemovedBrandGuests={handleDismissRemovedFromThread}
          rateLimitedUntil={brandGuestRateLimit && brandGuestRateLimit.conversationId === currentConversationId ? brandGuestRateLimit.until : null}
          restoreDraft={restoreDraft && restoreDraft.conversationId === currentConversationId ? restoreDraft : null}
          currentUserId={user?.id || null}
          currentUserName={currentUserDisplayName}
          broadcastSeenIds={broadcastSeenIds}
          onBroadcastReceive={handleBroadcastReceive}
          isOffline={isOffline}
          onViewProfile={onNavigateToFriendProfile ? handleViewProfileFromChat : undefined}
          isPairedFriend={Boolean(activeChat?.id && pairedUserIds.has(activeChat.id))}
          onOpenPairedProfile={(friendUserId) => onNavigateToFriendProfile?.(friendUserId, { focus: "paired", returnTo: chatReturnTarget() })}
          onToggleReaction={handleToggleReaction}
          onUnsendMessages={handleUnsendMessages}
          onDeleteForMe={handleDeleteForMe}
          onReportMessage={handleReportMessage}
          isLoadingMessages={Boolean(
            currentConversationId &&
            messages.length === 0 &&
            !isOffline &&
            !messagesSettledIds.has(currentConversationId)
          )}
          isMuted={Boolean(activeChat?.id && mutedUserIds.includes(activeChat.id))}
          onToggleMute={activeChat?.conversationType === "group" || !activeChat?.id ? undefined : () => toggleMuteForUser(activeChat.id)}
          onGroupConversationLeft={() => {
            handleBackFromMessage();
            if (user?.id) fetchConversations(user.id);
          }}
          onSessionNameUpdated={handleGroupSessionNameUpdated}
          onGroupSessionExited={handleGroupSessionRemoved}
          onGroupSessionDeleted={handleGroupSessionRemoved}
          onGroupParticipantsChange={() => {
            if (user?.id) fetchConversations(user.id);
          }}
          // Issue #4114 Wave 5 (D4): a 1:1 collab uses the same gate and paywall as a new group.
          sessionLimitReached={dmCollabNeedsPaywall({ canCreateSession, isUnlimited })}
          onSessionLimitPaywall={() => {
            setPaywallFeature('session_creation');
            setShowPaywall(true);
          }}
          onDmCollabChanged={() => {
            void queryClient.invalidateQueries({ queryKey: ['session-creation-gate'] });
            if (user?.id) fetchConversations(user.id);
          }}
        />
      </View>
    );
  } else if (showArchivedList) {
    screen = (
      <View style={styles.container}>
        {glassHeader(
          t('connections:archived_title'),
          null,
          <Pressable
            onPress={() => setShowArchivedList(false)}
            accessibilityRole="button"
            accessibilityLabel={t('connections:back_a11y')}
            hitSlop={8}
            style={styles.backButton}
            testID="chat-archived-back"
          >
            <Icon name="chevron-back" size={24} color={tokens.ink} />
          </Pressable>,
        )}
        <View style={[styles.content, { paddingTop: HEADER_PANEL_HEIGHT + CHAT_SEARCH_TOP_GAP }]}>
          {offlineBar}
          <FlatList
            data={archivedConversations}
            keyExtractor={archivedKeyExtractor}
            renderItem={renderArchivedItem}
            getItemLayout={getArchivedItemLayout}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: bottomNavTotalHeight + 24 }}
            ListEmptyComponent={
              <View style={styles.emptyContainer}>
                <Text style={styles.emptySubtitle}>{t('connections:archived_empty')}</Text>
              </View>
            }
          />
        </View>
      </View>
    );
  } else {
    screen = (
      <View style={styles.container}>
        {glassHeader(t('connections:title'), chatsHeaderActions)}
        <View style={[styles.content, { paddingTop: HEADER_PANEL_HEIGHT + CHAT_SEARCH_TOP_GAP }]}>
          {offlineBar}
          <View style={styles.searchContainer}>
            <Icon name="search" size={16} color={tokens.faint} />
            <TextInput
              placeholder={t('connections:search_placeholder')}
              value={searchQuery}
              onChangeText={setSearchQuery}
              style={styles.searchInput}
              placeholderTextColor={tokens.faint}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              autoComplete="off"
              returnKeyType="search"
              clearButtonMode="while-editing"
              accessibilityLabel={t('connections:search_placeholder')}
            />
          </View>
          {searchActive ? null : (
            <View style={styles.filterRow} accessibilityRole="tablist">
              {CHAT_FILTERS.map((filter) => {
                const selected = chatFilter === filter;
                return (
                  <Pressable
                    key={filter}
                    onPress={() => {
                      HapticFeedback.light();
                      setChatFilter(filter);
                    }}
                    accessibilityRole="tab"
                    accessibilityState={{ selected }}
                    style={[styles.filterChip, selected ? styles.filterChipActive : null]}
                    testID={`chat-filter-${filter}`}
                  >
                    <Text style={[styles.filterChipText, selected ? styles.filterChipTextActive : null]}>
                      {t(`connections:filter_${filter}`)}
                      {filter === 'unread' && unreadChatCount > 0 ? (
                        <Text style={styles.filterChipCount}>{` ${unreadChatCount}`}</Text>
                      ) : null}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}
          <FlatList
            data={showSkeleton ? [] : listItems}
            keyExtractor={keyExtractor}
            renderItem={renderListItem}
            getItemLayout={getItemLayout}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            showsVerticalScrollIndicator={false}
            initialNumToRender={12}
            windowSize={9}
            ListHeaderComponent={errorRow}
            ListEmptyComponent={listEmpty}
            contentContainerStyle={[
              styles.chatListContent,
              { paddingBottom: bottomNavTotalHeight + 24 },
            ]}
            refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} tintColor={tokens.faint} />}
          />
        </View>
      </View>
    );
  }

  return (
    <>
      {screen}

      {/* ORCH-0435: Consolidated 4-tab Friends Modal.
          META-ORCH-0991 Wave C: RN <Modal> + hand-rolled useKeyboard sheet-height
          → light BaseBottomSheet, fixed ['88%'] snap, scroll body, wrapInRNModal
          (mounts under the floating GlassBottomNav — Batch-2 z-trap). gorhom owns
          keyboard coordination (AddFriendView field is a BottomSheetTextInput).
          Non-destructive picker → full swipe-down sheet (operator rule §1).
          §13 one-sheet-at-a-time gate: every child surface this page can open
          (action chooser, create-group, pair request, friend actions, friend
          picker) is itself a wrapInRNModal sheet; while one is open the friends
          sheet's RN-Modal window is dropped so two RN-Modal-backed surfaces never
          co-present on iOS. The row handlers already setShowFriendsModal(false)
          before opening a child; the gate makes that invariant structural. */}
      <BaseBottomSheet
        visible={showFriendsModal && !anyFriendsChildOpen}
        onClose={handleFriendsModalClose}
        onNativeDismiss={friendsHandoff.onNativeDismiss}
        snapPoints={FRIENDS_MODAL_SNAP as unknown as string[]}
        wrapInRNModal
        theme="dark"
        backgroundStyle={styles.friendsSheetBackground}
        scrollMode="scroll"
        keyboardBehavior="interactive"
        keyboardBlurBehavior="restore"
        android_keyboardInputMode="adjustResize"
        accessibilityLabel={t('connections:fs_title')}
        header={
          <View style={styles.friendsSheetHeaderBlock}>
            <View style={styles.friendsSheetTitleRow}>
              <Pressable
                onPress={() => { dismissKeyboard(); setShowFriendsModal(false); }}
                accessibilityRole="button"
                accessibilityLabel={t('connections:fs_done')}
                hitSlop={8}
                style={styles.friendsSheetSide}
              >
                <Text style={styles.friendsSheetDone}>{t('connections:fs_done')}</Text>
              </Pressable>
              <Text style={styles.friendsSheetTitle} accessibilityRole="header" numberOfLines={1}>
                {t('connections:fs_title')}
              </Text>
              <Pressable
                onPress={openAddFriendSheet}
                accessibilityRole="button"
                accessibilityLabel={t('connections:af_title')}
                hitSlop={8}
                style={[styles.friendsSheetSide, styles.friendsSheetSideRight]}
              >
                <Text style={styles.friendsSheetAdd}>{t('connections:fs_add')}</Text>
              </Pressable>
            </View>

            {/* Two segmented tabs (design v6, D14). */}
            <View style={styles.friendsSegment} accessibilityRole="tablist">
              {(["friend-list", "requests"] as const).map((tab) => {
                const active = friendsModalTab === tab;
                const count = tab === "friend-list" ? dbFriends.length : receivedRows.length;
                const label = tab === "friend-list" ? t('connections:fs_tab_friends') : t('connections:fs_tab_requests');
                return (
                  <Pressable
                    key={tab}
                    onPress={() => { setFriendsModalTab(tab); setShowBlockedView(false); }}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={count > 0 ? `${label}, ${count}` : label}
                    style={[styles.friendsSegmentItem, active ? styles.friendsSegmentItemActive : null]}
                  >
                    <Text style={[styles.friendsSegmentText, active ? styles.friendsSegmentTextActive : null]}>
                      {tab === "friend-list" && count > 0 ? `${label} ${count}` : label}
                    </Text>
                    {tab === "requests" && count > 0 ? (
                      <View style={styles.friendsSegmentBadge}>
                        <Text style={styles.friendsSegmentBadgeText} allowFontScaling={false}>
                          {count > 9 ? '9+' : String(count)}
                        </Text>
                      </View>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          </View>
        }
        scrollProps={{
          contentContainerStyle: styles.sheetBodyContent,
          keyboardShouldPersistTaps: "handled",
          keyboardDismissMode: "on-drag",
          showsVerticalScrollIndicator: false,
        }}
      >
        <View style={styles.sheetBodyInner}>
          {friendsModalTab === "friend-list" && showBlockedView ? (
            <BlockedUsersView
              blockedUsers={blockedUsers}
              loading={friendsLoading}
              onUnblock={handleUnblock}
              onBack={() => setShowBlockedView(false)}
            />
          ) : null}
          {friendsModalTab === "friend-list" && !showBlockedView ? (
            <FriendsManagementList
              friends={dbFriends}
              loading={friendsLoading}
              mutedUserIds={mutedUserIds}
              currentUserId={user?.id || ""}
              pairedPills={pairedPills}
              pairTile={pairTile}
              onPairTile={() => {
                // The + tile pairs someone; at the free limit it opens Mingla+.
                if (pairTile.atLimit) {
                  openPairingPaywall();
                  return;
                }
                setShowPairRequestModal(true);
              }}
              onOpenPaired={(friendUserId) => {
                setShowFriendsModal(false);
                runAfterClosingWindowsGone(() => onNavigateToFriendProfile?.(friendUserId, { focus: "paired" }));
              }}
              onAvatarPress={(friendUserId) => {
                setShowFriendsModal(false);
                runAfterClosingWindowsGone(() => onNavigateToFriendProfile?.(friendUserId));
              }}
              onMessage={(friend) => {
                setShowFriendsModal(false);
                handlePickFriend(friend);
              }}
              onOpenFriendActions={(friend) => {
                // ORCH-0987 unify: close the friends modal, then present the shared
                // FriendActionsSheet after the dismiss settles. Presenting it in the
                // same tick the friends modal dismisses freezes iOS (present-during-
                // dismiss). The shared sheet owns every friend action (single owner).
                // #4969: opens from the friends sheet's own dismissal (no timer).
                friendsHandoff.closeThen(
                  () => setShowFriendsModal(false),
                  () => { setActionsFriend(friend); setActionsSheetVisible(true); },
                );
              }}
              blockedCount={blockedUsers.length}
              onOpenBlocked={() => setShowBlockedView(true)}
            />
          ) : null}
          {friendsModalTab === "requests" ? (
            <RequestsView
              received={receivedRows}
              sent={sentRows}
              loading={friendsLoading || requestsLoading}
              busyKey={requestBusyKey}
              onAccept={(row) => void handleAcceptReceived(row)}
              onDecline={(row) => void handleDeclineReceived(row)}
              onCancelSent={(row) => void handleCancelSent(row)}
            />
          ) : null}
        </View>
      </BaseBottomSheet>

      {/* ORCH-1371 [add-friend-country-picker-hidden]: the add-friend country
          picker — SIBLING of the friends sheet (not a descendant), so it survives
          the §13 sheet drop and presents into the freed iOS slot. iOS presents
          only one RN <Modal> at a time; mirror of AccountSettings.tsx:638-683. */}
      <CountryPickerModal
        visible={addFriendPickerOpen}
        selectedCode={addFriendCountry.code}
        onSelect={handleAddFriendCountrySelect}
        onClose={() => setAddFriendPickerOpen(false)}
        tone="dark"
      />

      {/* Issue #4114 Wave 2b — the one Add a friend sheet. Same ORCH-1371
          pattern as the friends sheet: it drops while the sibling picker above
          is up (`visible` gated on addFriendPickerOpen) and the number, country
          and picker flag stay here, so they survive the drop. */}
      <AddFriendSheet
        visible={showAddFriendSheet && !addFriendPickerOpen}
        onSheetClose={handleAddFriendSheetClose}
        onDismiss={closeAddFriendSheet}
        currentUserId={user?.id || ""}
        selectedCountry={addFriendCountry}
        phoneNumber={addFriendPhone}
        onPhoneNumberChange={setAddFriendPhone}
        onOpenCountryPicker={() => openAfterKeyboardHides(Keyboard, () => setAddFriendPickerOpen(true))}
        pendingUserIds={pendingPairUserIds}
        pairingAtLimit={pairTile.atLimit}
        onMessageFriend={(friendUserId) => {
          const friend = dbFriends.find((f) => friendUserIdOf(f, user?.id ?? "") === friendUserId);
          setShowAddFriendSheet(false);
          setShowFriendsModal(false);
          if (friend) void handlePickFriend(friend);
        }}
        onSeePlus={() => {
          setShowAddFriendSheet(false);
          requestAnimationFrame(() => openPairingPaywall());
        }}
        onRequestSent={() => loadFriendRequests()}
      />

      <ReportUserModal
        isOpen={showReportModal}
        onNativeDismiss={reportHandoff.onNativeDismiss}
        onClose={() => {
          setShowReportModal(false);
          setSelectedUserToReport(null);
          settleReport(false);
        }}
        user={
          selectedUserToReport
            ? { id: selectedUserToReport.id, name: selectedUserToReport.name, username: selectedUserToReport.username }
            : { id: "", name: "", username: "" }
        }
        onReport={handleReportSubmit}
      />
      <BlockUserModal
        visible={showBlockModal}
        onClose={() => {
          if (!blockLoading) {
            setShowBlockModal(false);
            setSelectedUserToBlock(null);
            settleBlock(false);
          }
        }}
        onConfirm={handleBlockConfirm}
        userName={selectedUserToBlock?.name || selectedUserToBlock?.username || "this user"}
        loading={blockLoading}
      />

      {/* Issue #4114 (D15): the pencil's New message sheet replaces the + chooser. */}
      <NewMessageSheet
        visible={showNewMessageSheet}
        onClose={() => { newMessageHandoff.cancel(); setShowNewMessageSheet(false); }}
        friends={dbFriends}
        loadingFriends={friendsLoading}
        currentUserId={currentUserId}
        chattedUserIds={chattedUserIds}
        onPickFriend={(friend) => {
          setShowNewMessageSheet(false);
          void handlePickFriend(friend);
        }}
        createGroupChatDisabled={!canCreateSession && !isUnlimited}
        onNativeDismiss={newMessageHandoff.onNativeDismiss}
        onNewGroup={() => {
          newMessageHandoff.closeThen(() => setShowNewMessageSheet(false), () => setShowCreateGroupChatSheet(true));
        }}
        onNewGroupPaywall={() => {
          setPaywallFeature('session_creation');
          newMessageHandoff.closeThen(() => setShowNewMessageSheet(false), () => setShowPaywall(true));
        }}
        onAddFriend={() => {
          // Issue #4114 Wave 2b: the one Add a friend flow (add = pair).
          newMessageHandoff.closeThen(() => setShowNewMessageSheet(false), () => openAddFriendSheet());
        }}
      />

      <ChatRowActionsSheet
        visible={Boolean(chatActionsTarget)}
        title={chatActionsTitle}
        actions={chatActions}
        onClose={() => setChatActionsTarget(null)}
      />

      <CreateGroupChatSheet
        visible={showCreateGroupChatSheet}
        onClose={() => setShowCreateGroupChatSheet(false)}
        availableFriends={availableFriendsForCreate}
        loadingFriends={friendsLoading && availableFriendsForCreate.length === 0}
        myFirstName={profile?.first_name || currentUserDisplayName.split(/\s+/)[0] || ""}
        isCreating={isCreatingGroupChat}
        onSubmit={async (sessionName, selectedFriends) => {
          if (!onCreateGroupChat) {
            throw new Error("Group chat creation is unavailable.");
          }
          return onCreateGroupChat(sessionName, selectedFriends);
        }}
        onCreated={(created, groupName, selectedFriends) => {
          // Issue #4435 (R30): the group is live at once. Open its chat, then
          // offer the group link (Share, Copy, QR). No waiting sheet.
          setShowCreateGroupChatSheet(false);
          if (!user?.id) return;
          const me = {
            id: user.id,
            username: profile?.username || "",
            display_name: profile?.display_name || undefined,
            first_name: profile?.first_name || undefined,
            last_name: profile?.last_name || undefined,
            avatar_url: profile?.avatar_url || undefined,
          };
          const createdConversation: Conversation & { sessionCreatorId: string } = {
            id: created.conversationId,
            type: "group",
            name: groupName,
            session_id: created.sessionId,
            linked_entity_type: "session",
            sessionCreatorId: user.id,
            created_by: user.id,
            created_at: new Date().toISOString(),
            participants: [
              me,
              ...selectedFriends.map((friend) => ({
                id: friend.friend_user_id || friend.id,
                username: friend.username || "",
                display_name: friend.display_name || undefined,
                first_name: friend.first_name || undefined,
                last_name: friend.last_name || undefined,
                avatar_url: friend.avatar_url || friend.avatar || undefined,
              })),
            ],
            unread_count: 0,
            messages: [],
          };
          void fetchConversations(user.id);
          void handleSelectConversation(createdConversation);
          setLiveGroup({
            conversationId: created.conversationId,
            name: groupName,
            friendFirstNames: selectedFriends.map((friend) =>
              (friend.first_name || friend.name || getDisplayName(friend as Parameters<typeof getDisplayName>[0])).trim().split(/\s+/)[0] ?? "",
            ),
          });
        }}
      />

      <GroupLiveSheet
        visible={Boolean(liveGroup)}
        conversationId={liveGroup?.conversationId ?? null}
        groupName={liveGroup?.name ?? ""}
        friendFirstNames={liveGroup?.friendFirstNames ?? []}
        onClose={() => setLiveGroup(null)}
      />

      {user?.id ? (
        <CustomPaywallScreen
          isVisible={showPaywall}
          onClose={() => setShowPaywall(false)}
          userId={user.id}
          feature={paywallFeature}
        />
      ) : null}

      {/* The paired section's + tile: pair with a friend you already have.
          Issue #4114: one confirmation (this toast) — the modal no longer also
          alerts — and the paywall on the pairing limit. */}
      <PairRequestModal
        visible={showPairRequestModal}
        onClose={() => setShowPairRequestModal(false)}
        onPairRequestSent={() => {
          setShowPairRequestModal(false);
          showToast({ message: t('connections:pair_request_sent'), type: 'info' });
        }}
        onPairingLimitReached={() => {
          setShowPairRequestModal(false);
          requestAnimationFrame(() => openPairingPaywall());
        }}
      />

      <IncomingPairRequestCard
        visible={!!showIncomingPairRequest}
        request={showIncomingPairRequest}
        onAccept={() => {
          setShowIncomingPairRequest(null);
          showToast({ message: 'Pair request accepted!', type: 'info' });
        }}
        onDecline={() => {
          setShowIncomingPairRequest(null);
        }}
        onClose={() => setShowIncomingPairRequest(null)}
        onPairingLimitReached={() => {
          setShowIncomingPairRequest(null);
          requestAnimationFrame(() => openPairingPaywall());
        }}
      />

      {/* ORCH-0666: AddToBoardModal must be mounted on the default-render branch
          so the Friends modal "Add to session" entry point can open it. */}
      <AddToBoardModal
        isOpen={showAddToBoardModal}
        onClose={() => {
          setShowAddToBoardModal(false);
          setSelectedFriendForBoard(null);
        }}
        friend={selectedFriendForBoard}
        boardsSessions={boardsSessions}
        onMutationSettled={() => {
          void onRefreshSessions?.();
        }}
        onResult={(result) => {
          if (selectedFriendForBoard) {
            emitAddToBoardToasts(
              result,
              { id: selectedFriendForBoard.id, name: selectedFriendForBoard.name || 'Friend' },
              (boardsSessions || []).map((s: any) => ({
                id: s.id || s.session_id,
                name: s.name || 'Session',
              }))
            );
          }
        }}
      />

      {/* ORCH-0987 unify: the friends-modal ⋮ routes here. Single shared menu for the
          friend profile + the Connections list (Constitution #2). */}
      {actionsFriend && (() => {
        const fid = actionsFriend.user_id === (user?.id || '')
          ? actionsFriend.friend_user_id
          : actionsFriend.user_id;
        const activePill = pairingPills.find(p => p.pairedUserId === fid && p.pillState === 'active');
        return (
          <FriendActionsSheet
            visible={actionsSheetVisible}
            onClose={() => {
              // Hide the sheet but KEEP it mounted (actionsFriend stays set) so an action's
              // sub-modal (AddToBoardModal/Block/Report) can present after the sheet hides.
              setActionsSheetVisible(false);
              // Mute lives in ConnectionsPage local state; the shared hook mutates it via
              // its own query, so re-pull on close to keep the list's mute icon in sync.
              fetchMutedUsers();
            }}
            friendUserId={fid}
            friendName={getDisplayName(actionsFriend)}
            friendUsername={actionsFriend.username ?? undefined}
            friendAvatarUrl={actionsFriend.avatar_url}
            pairingId={activePill?.pairingId ?? null}
            isPaired={pairedUserIds.has(fid)}
            isPending={pendingPairUserIds.has(fid)}
            isFriend={true}
            onViewProfile={() => {
              setShowFriendsModal(false);
              runAfterClosingWindowsGone(() => onNavigateToFriendProfile?.(fid));
            }}
            onOpenPairedView={() => {
              setShowFriendsModal(false);
              runAfterClosingWindowsGone(() => onNavigateToFriendProfile?.(fid, { focus: "paired" }));
            }}
          />
        );
      })()}
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: glass.discover.screenBg,
  },
  content: {
    flex: 1,
  },

  // ── ORCH-0600: Glass header panel ────────────────────────
  headerPanel: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 50,
    overflow: 'hidden',
  },
  headerPanelHairline: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: glass.discover.stickyHeader.bottomHairline,
  },
  headerRowAbsolute: {
    position: 'absolute',
    left: 0,
    right: 0,
    paddingHorizontal: glass.discover.title.horizontalPadding,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  titleText: {
    color: glass.discover.title.color,
    fontSize: glass.discover.title.fontSize,
    fontWeight: glass.discover.title.fontWeight,
    lineHeight: 36,
    includeFontPadding: false,
    textAlignVertical: 'center',
  },
  titleIconBadge: {
    position: 'absolute',
    top: -3,
    right: -3,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 4,
    borderRadius: 8,
    backgroundColor: tokens.accent,
    borderWidth: 1.5,
    borderColor: tokens.avatarRing,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleIconBadgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
    lineHeight: 12,
  },
  // ── Issue #4114 Wave 2a: Chats header, search, filters, rows ──
  headerButtons: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerButton: {
    width: CHAT_HEADER_BUTTON_SIZE,
    height: CHAT_HEADER_BUTTON_SIZE,
    borderRadius: CHAT_HEADER_BUTTON_SIZE / 2,
    backgroundColor: tokens.headerButtonBg,
    borderWidth: 1,
    borderColor: tokens.headerButtonBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerButtonPressed: {
    transform: [{ scale: 0.96 }],
  },
  backButton: {
    width: 36,
    height: 44,
    marginLeft: -8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: CHAT_ROW_SIDE_PADDING,
    height: CHAT_SEARCH_HEIGHT,
    borderRadius: 10,
    paddingHorizontal: 12,
    backgroundColor: tokens.searchBg,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    color: tokens.ink,
    paddingVertical: 0,
  },
  filterRow: {
    height: CHAT_FILTER_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: CHAT_ROW_SIDE_PADDING,
    paddingTop: 4,
  },
  filterChip: {
    height: CHAT_FILTER_CHIP_HEIGHT,
    borderRadius: CHAT_FILTER_CHIP_HEIGHT / 2,
    paddingHorizontal: 12,
    justifyContent: 'center',
    backgroundColor: tokens.chipBg,
  },
  filterChipActive: {
    backgroundColor: tokens.chipActiveBg,
  },
  filterChipText: {
    fontSize: 13,
    fontWeight: '600',
    color: tokens.dim,
  },
  filterChipTextActive: {
    color: tokens.chipActiveLabel,
  },
  // #4630 D11: the count on the Unread chip (12/700, accent).
  filterChipCount: {
    fontSize: 12,
    fontWeight: '700',
    color: tokens.accent,
  },
  sectionLabel: {
    height: CHAT_SECTION_LABEL_HEIGHT,
    paddingHorizontal: CHAT_ROW_SIDE_PADDING,
    paddingTop: 12,
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
    color: tokens.sectionLabel,
  },
  rowPressed: {
    backgroundColor: tokens.rowPressed,
  },
  rowSeparator: {
    position: 'absolute',
    top: 0,
    left: CHAT_ROW_SIDE_PADDING + 52 + CHAT_ROW_GAP,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: tokens.separator,
  },
  friendRow: {
    height: CHAT_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: CHAT_ROW_GAP,
    paddingHorizontal: CHAT_ROW_SIDE_PADDING,
  },
  friendRowName: {
    flex: 1,
    minWidth: 0,
    fontSize: 16,
    fontWeight: '600',
    color: tokens.ink,
  },
  friendRowAction: {
    height: 30,
    borderRadius: 15,
    paddingHorizontal: 12,
    justifyContent: 'center',
    backgroundColor: tokens.chipBg,
  },
  friendRowActionText: {
    fontSize: 13,
    fontWeight: '600',
    color: tokens.ink,
  },
  archivedRow: {
    height: CHAT_ARCHIVED_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: CHAT_ROW_SIDE_PADDING + 2,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: tokens.separator,
  },
  archivedRowLabel: {
    fontSize: 15,
    fontWeight: '600',
    color: tokens.dim,
  },
  archivedRowCount: {
    marginLeft: 'auto',
    fontSize: 15,
    color: tokens.faint,
  },
  offlineBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginHorizontal: CHAT_ROW_SIDE_PADDING,
    marginBottom: 8,
    paddingHorizontal: 10,
    height: 28,
    borderRadius: 8,
    backgroundColor: tokens.offlineBarBg,
  },
  offlineBarText: {
    flex: 1,
    fontSize: 12.5,
    color: tokens.dim,
  },
  errorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 44,
    paddingHorizontal: CHAT_ROW_SIDE_PADDING + 2,
  },
  errorRowText: {
    flex: 1,
    fontSize: 14,
    color: tokens.errorLabel,
  },
  errorRowAction: {
    fontWeight: '700',
    color: tokens.ink,
  },
  emptyContainer: {
    alignItems: "center",
    paddingHorizontal: 40,
    paddingTop: 72,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: "600",
    color: tokens.ink,
    marginTop: 14,
    textAlign: "center",
  },
  emptySubtitle: {
    fontSize: 14,
    color: tokens.dim,
    textAlign: "center",
    marginTop: 6,
    lineHeight: 20,
  },
  emptyCtaButton: {
    marginTop: 20,
    backgroundColor: tokens.accent,
    paddingHorizontal: 28,
    paddingVertical: 12,
    borderRadius: 24,
  },
  emptyCtaText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "600",
  },
  // ── Friends sheet (Wave 2b redesigns these) ──────
  // ── Chat list ─────────────────────────────
  chatListContent: {
    paddingBottom: 16,
  },
  // ── Bottom Sheet (Friends modal) ──────────────────────────
  // META-ORCH-0991 Wave C: the scrim/flex-end card/hand-rolled handle styles
  // (sheetOverlay, sheetContainer, sheetHandle) are owned by BaseBottomSheet now.
  // Issue #4114 Wave 2b — the dark friends sheet (design v6: sheet #17191e,
  // 17/700 title, Done / Add, a two-item segmented control).
  friendsSheetBackground: {
    backgroundColor: glass.discover.friendsSheet.sheetBg,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
  },
  friendsSheetHeaderBlock: {
    paddingHorizontal: 14,
    paddingBottom: 6,
  },
  friendsSheetTitleRow: {
    height: 44,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 2,
    marginBottom: 6,
  },
  friendsSheetSide: {
    width: 72,
  },
  friendsSheetSideRight: {
    alignItems: "flex-end",
  },
  friendsSheetDone: {
    fontSize: 15,
    color: tokens.dim,
  },
  friendsSheetAdd: {
    fontSize: 15,
    fontWeight: "600",
    color: tokens.accent,
  },
  friendsSheetTitle: {
    flex: 1,
    textAlign: "center",
    fontSize: 17,
    fontWeight: "700",
    color: tokens.ink,
  },
  friendsSegment: {
    flexDirection: "row",
    padding: 3,
    borderRadius: 11,
    backgroundColor: glass.discover.friendsSheet.segmentBg,
  },
  friendsSegmentItem: {
    flex: 1,
    minHeight: 32,
    borderRadius: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  friendsSegmentItemActive: {
    backgroundColor: glass.discover.friendsSheet.segmentActiveBg,
  },
  friendsSegmentText: {
    fontSize: 13.5,
    fontWeight: "600",
    color: tokens.dim,
  },
  friendsSegmentTextActive: {
    color: tokens.ink,
  },
  friendsSegmentBadge: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 5,
    backgroundColor: tokens.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  friendsSegmentBadgeText: {
    color: "#ffffff",
    fontSize: 11,
    fontWeight: "700",
  },
  sheetBodyInner: {
    flex: 1,
  },
  sheetBodyContent: {
    paddingTop: 4,
    paddingBottom: 24,
  },
});

// ORCH-0679 Wave 2A: I-TAB-SCREENS-MEMOIZED.
export default React.memo(ConnectionsPageRefactored);
