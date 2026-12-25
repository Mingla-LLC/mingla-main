/**
 * Centralized query key factories.
 *
 * Each domain entity should have exactly one key factory.
 * All mutations that change an entity must invalidate via the factory's `all` prefix.
 *
 * Remaining factories in their original files (not yet consolidated):
 * - friendsKeys: useFriendsQuery.ts
 * - pairingKeys: usePairings.ts
 * - notificationKeys: useNotifications.ts
 * - phoneLookupKeys: usePhoneLookup.ts
 * - discoverKeys: discoverQueryKeys.ts (isolated from shared mutation graphs)
 */

export const savedCardKeys = {
  all: ['savedCards'] as const,
  list: (userId: string) => [...savedCardKeys.all, 'list', userId] as const,
  saves: (userId: string) => [...savedCardKeys.all, 'saves', userId] as const,
  paired: (pairedUserId: string, category?: string) =>
    [...savedCardKeys.all, 'paired', pairedUserId, category || 'all'] as const,
  board: (sessionId: string) => [...savedCardKeys.all, 'board', sessionId] as const,
};

// META-ORCH-1161 Sub-A — consumer notification-preferences matrix.
// One factory for the (categories + user channel prefs) read; the toggle
// mutation invalidates via notificationPrefsKeys.matrix(userId).
export const notificationPrefsKeys = {
  all: ['notificationPrefs'] as const,
  matrix: (userId: string) =>
    [...notificationPrefsKeys.all, 'matrix', userId] as const,
};

export const chatKeys = {
  all: ['chat'] as const,
  participants: (conversationId: string | null) =>
    [...chatKeys.all, 'participants', conversationId ?? 'none'] as const,
  /** #4459: a brand Guest chat's privacy-aware member sheet. */
  brandGuestMembers: (conversationId: string | null) =>
    [...chatKeys.all, 'brandGuestMembers', conversationId ?? 'none'] as const,
  /** #4459: my own state in a brand's Guest chat (booking card). */
  brandGuestStatus: (brandId: string | null) =>
    [...chatKeys.all, 'brandGuestStatus', brandId ?? 'none'] as const,
  /** #4630: the brand chat banner (my bookings and the brand's next offerings). */
  brandChatSummary: (conversationId: string | null) =>
    [...chatKeys.all, 'brandChatSummary', conversationId ?? 'none'] as const,
};

// #4265 — the Chats tab conversation list (useChatList), per signed-in user.
// Persisted; the user id in the key means logout / account switch removes it.
// Anything that adds, joins or changes a chat refreshes it via `all`.
export const chatListKeys = {
  all: ['chatList'] as const,
  list: (userId: string) => [...chatListKeys.all, 'list', userId] as const,
};

// Issue #4114 Wave 5: the live collab inside a 1:1 chat (by conversation id).
export const dmCollabKeys = {
  all: ['dmCollab'] as const,
  session: (conversationId: string | null) =>
    [...dmCollabKeys.all, 'session', conversationId ?? 'none'] as const,
};

export const userLevelKeys = {
  all: ['userLevel'] as const,
  level: (userId: string) => [...userLevelKeys.all, userId] as const,
};

// #4063 — Purchases is the consumer's canonical ticket/pass/booking read
// model. Keep every list/detail/identity cache under one prefix so claims,
// checkout completion, and realtime order updates can refresh the whole
// surface without teaching each producer about individual screens.
export type PurchaseKind =
  | "order"
  | "rsvp"
  | "reservation"
  | "venue_order"
  | "stay"
  // #4490 Explorer W2 — venue bookings, plans and waitlist places.
  | "venue_booking"
  | "venue_membership"
  | "venue_waitlist";

export const purchaseKeys = {
  all: ["purchases"] as const,
  list: (userId: string) => [...purchaseKeys.all, "list", userId] as const,
  detail: (userId: string, kind: PurchaseKind, id: string) =>
    [...purchaseKeys.all, "detail", userId, kind, id] as const,
  identifiers: (userId: string) =>
    [...purchaseKeys.all, "identifiers", userId] as const,
  lastClaim: (userId: string) =>
    [...purchaseKeys.all, "lastClaim", userId] as const,
  // #4490 Explorer W2 — the owner's live read of one venue booking or plan
  // (pass QR included); under the purchases prefix so every purchase refresh
  // and logout clears it.
  venueLive: (userId: string, kind: PurchaseKind, id: string) =>
    [...purchaseKeys.all, "venueLive", userId, kind, id] as const,
  // #4548 — the host's Guest pack for an event this account holds. OFFLINE
  // CONTRACT: persisted with the rest of the cache (the user id in the key makes
  // it auth-scoped), so the note and labels show offline; links need a
  // connection. Logout and account change drop it with every purchases key.
  guestPack: (userId: string, eventId: string) =>
    [...purchaseKeys.all, "guestPack", userId, eventId] as const,
  // issue #3281 3e — an experience ticket's booked stops + meeting point
  // (pg_my_experience_stops), and the brand's public contact channels for the
  // "Message {Brand}" fallbacks. Under the purchases prefix: logout drops them.
  experienceStops: (userId: string, orderId: string) =>
    [...purchaseKeys.all, "experienceStops", userId, orderId] as const,
  // Issue #5022 — an order's money lines from the server.
  money: (userId: string, kind: string, id: string, version: string) =>
    [...purchaseKeys.all, "money", userId, kind, id, version] as const,
  brandChannels: (userId: string, brandId: string) =>
    [...purchaseKeys.all, "brandChannels", userId, brandId] as const,
};

// Issue #4522 — one balance key factory. Collection invalidates both this
// detail and purchaseKeys.all so the receipt and schedule cannot diverge.
export const tripBalanceKeys = {
  all: ["tripBalance"] as const,
  detail: (orderId: string) => [...tripBalanceKeys.all, orderId] as const,
};

// #4382 Wave 5 — Help & Support (support tickets, owned by the requester).
export const supportKeys = {
  all: ["support"] as const,
  list: (userId: string) => [...supportKeys.all, "list", userId] as const,
  thread: (userId: string, ticketId: string) =>
    [...supportKeys.all, "thread", userId, ticketId] as const,
};

export const buyerReferralKeys = {
  all: ["buyerReferral"] as const,
  link: (
    userId: string,
    listingKind: "event" | "venue",
    listingId: string,
  ) => [
    ...buyerReferralKeys.all,
    "link",
    userId,
    listingKind,
    listingId,
  ] as const,
};

export const circleKeys = {
  all: ['circle'] as const,
  forUser: (viewerUserId: string) =>
    [...circleKeys.all, 'user', viewerUserId] as const,
  page: (viewerUserId: string, limit: number, offset: number) =>
    [...circleKeys.forUser(viewerUserId), { limit, offset }] as const,
};

// ORCH-1339 — cross-entity social proof (pg_public_social_proof payload).
// One key per event id; the three consumer detail screens read it (staleTime
// refresh only — no client mutation invalidates it in this leg).
export const socialProofKeys = {
  all: ['socialProof'] as const,
  summary: (eventId: string) => [...socialProofKeys.all, eventId] as const,
};

// ORCH-1341 — consumer guest-list sheet (peer_list_event_guests payload).
// One key per event id; useEventGuestList is the sole reader and pins
// staleTime 0 + gcTime 0 (fresh fetch on every sheet open — DESIGN §2.6).
export const guestListKeys = {
  all: ['eventGuestList'] as const,
  list: (eventId: string) => [...guestListKeys.all, eventId, 'infinite'] as const,
};

export const personCardKeys = {
  all: ['personCards'] as const,
  hero: (pairedUserId: string, holidayKey: string) =>
    [...personCardKeys.all, 'hero', pairedUserId, holidayKey] as const,
  // ORCH-0684 D-Q4: `mode` parameter added so individual / bilateral / shuffle
  // cache separately. Default 'default' preserves backwards-compat with old
  // call sites that pass 3 args.
  paired: (pairedUserId: string, holidayKey: string, locationKey: string, mode: string = 'default') =>
    [...personCardKeys.all, 'paired', pairedUserId, holidayKey, locationKey, mode] as const,
  // Issue #1639: PREFIX only. `get-paired-profile-cards` is a BATCHED request whose
  // body carries a `sections` list, so the section list is a request input and must
  // appear in the key (I-PROPOSED-BO clause 2 / Constitution #4) — otherwise custom
  // holidays that resolve AFTER PersonHolidayView mounted grow the request body while
  // the key stays put, React Query never refetches, and `sections['custom_<id>']` is
  // `undefined` for the life of the cache entry. Use `pairedProfileSections` for the
  // real query key; this 4-element prefix stays for cache WRITES/filters that must
  // match every section-variant of one (friend, mode) pair (useShufflePairedCards).
  pairedProfile: (pairedUserId: string, mode: string = 'default') =>
    [...personCardKeys.all, 'pairedProfile', pairedUserId, mode] as const,
  pairedProfileSections: (pairedUserId: string, mode: string = 'default', sectionsKey: string) =>
    [...personCardKeys.pairedProfile(pairedUserId, mode), sectionsKey] as const,
};

// #4111 Wave D — brand enquiries ("Message {Brand}"). One prefix so the claim
// after email sign-in, a send, a reply and realtime can refresh every surface.
export const brandEnquiryKeys = {
  all: ['brandEnquiries'] as const,
  profile: (brandId: string) => [...brandEnquiryKeys.all, 'profile', brandId] as const,
  plans: (userId: string, brandId: string) =>
    [...brandEnquiryKeys.all, 'plans', userId, brandId] as const,
  list: (userId: string) => [...brandEnquiryKeys.all, 'list', userId] as const,
  thread: (userId: string, enquiryId: string) =>
    [...brandEnquiryKeys.all, 'thread', userId, enquiryId] as const,
  brandIdentity: (ref: string) => [...brandEnquiryKeys.all, 'brandIdentity', ref] as const,
};

// #4541 — brand forms a guest answers in the Explorer app. The ONE key factory
// for these reads (Constitution #4); no screen writes a form key inline.
export const brandFormKeys = {
  all: ['brand-forms'] as const,
  /** The questions attached to one RSVP page. */
  rsvpForm: (eventId: string | null) =>
    [...brandFormKeys.all, 'rsvp-form', eventId ?? 'none'] as const,
  /** The signed-in guest's forms still waiting for an answer. */
  myPending: (userId: string | null) =>
    [...brandFormKeys.all, 'my-pending', userId ?? 'none'] as const,
  /**
   * #4541 R2.4 — the form screen's read. `scope` is `"link"` for a personal
   * link (the token itself never appears in a key) or
   * `${eventId|campaignId|"none"}:${as|"user"}:${sid|"self"}`.
   */
  screen: (formId: string, scope: string) =>
    [...brandFormKeys.all, 'screen', formId, scope] as const,
  /** #4541 R2.10 — the checkout block's read for one event. */
  checkout: (eventId: string) =>
    [...brandFormKeys.all, 'checkout', eventId] as const,
};

// Issue #3281 S6 — an RSVP's add-ons: the RSVP page's list (by slug) and the
// add-ons stored with the guest's own RSVP (the pass sheet).
export const rsvpAddOnsKeys = {
  all: ['rsvp-add-ons'] as const,
  forPage: (brandSlug: string | null, eventSlug: string | null) =>
    [...rsvpAddOnsKeys.all, 'page', brandSlug ?? 'none', eventSlug ?? 'none'] as const,
  mine: (rsvpId: string) => [...rsvpAddOnsKeys.all, 'mine', rsvpId] as const,
};

// Issue #4261 — plans in chats (chat plans and deck matches share one entity).
// `conversation` is the one list read per plan chat; realtime and every plan
// mutation invalidate it.
export const planKeys = {
  all: ['chatPlans'] as const,
  conversation: (conversationId: string) =>
    [...planKeys.all, 'conversation', conversationId] as const,
  comments: (planId: string) => [...planKeys.all, 'comments', planId] as const,
  placeSearch: (query: string, lat: number | null | undefined, lng: number | null | undefined) =>
    [...planKeys.all, 'places', query, lat ?? 'none', lng ?? 'none'] as const,
};

// Issue #4261 — a group chat's shareable link and its join requests.
export const groupLinkKeys = {
  all: ['groupLink'] as const,
  link: (conversationId: string) => [...groupLinkKeys.all, 'link', conversationId] as const,
  joinRequests: (conversationId: string) =>
    [...groupLinkKeys.all, 'requests', conversationId] as const,
  preview: (token: string) => [...groupLinkKeys.all, 'preview', token] as const,
};

// Issue #4261 — the viewer's personal reusable invite link.
export const friendShareKeys = {
  all: ['friendShare'] as const,
  link: (userId: string) => [...friendShareKeys.all, 'link', userId] as const,
};

// #4265 — the share sheet's "Send in Mingla" people and chats, per signed-in
// user. Persisted so the sheet reopens with the last list at once; the user id
// in the key means logout / account switch removes it (authCleanup →
// shouldRemoveForAuthChange) and the persister never writes it for anyone else.
export const contentShareRecipientKeys = {
  all: ['contentShareRecipients'] as const,
  list: (userId: string) => [...contentShareRecipientKeys.all, 'list', userId] as const,
};

// #4265 — the signed-in user's `preferences` row. Same key every existing
// reader already uses (['userPreferences', userId]); named here so new readers
// go through the factory.
export const userPreferencesKeys = {
  all: ['userPreferences'] as const,
  detail: (userId: string) => [...userPreferencesKeys.all, userId] as const,
};

// #5022 — loyalty cards. The user id comes first, so sign-out and an account
// switch remove every card (shouldRemoveForAuthChange). `loyaltyOffer` is its
// own root because it is never written to the device (NEVER_PERSIST_ROOT_KEYS).
export const loyaltyKeys = {
  all: ['loyalty'] as const,
  cards: (userId: string) => [...loyaltyKeys.all, userId, 'cards'] as const,
  card: (userId: string, cardId: string) =>
    [...loyaltyKeys.all, userId, 'card', cardId] as const,
};

export const loyaltyOfferKeys = {
  all: ['loyaltyOffer'] as const,
  offer: (userId: string | null, brandId: string, eventId: string | null) =>
    [...loyaltyOfferKeys.all, userId ?? 'signed-out', brandId, eventId ?? 'brand'] as const,
};
