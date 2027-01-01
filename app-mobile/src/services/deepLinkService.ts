/**
 * Deep Link Service — Unified deep link parser and executor.
 *
 * ORCH-1030 [Consumer app notification deep-linking]:
 * ONE canonical pipeline for in-app sheet taps, OneSignal push taps, OS Linking,
 * and the deferred onboarding-gated replay. The server's `data.deepLink`
 * (`mingla://…`) is the single source of truth:
 *
 *   data.deepLink  →  parseDeepLink(url): Destination | null
 *                  →  executeDeepLink(Destination | null, handlers)
 *
 * When `data.deepLink` is absent or `parseDeepLink` returns null, the caller
 * falls back to `typeFallbackDestination(type, data)`, which returns the SAME
 * typed `Destination` shape so it can never disagree with the parser
 * (invariant I-NOTIF-FALLBACK-AGREES).
 */

// ── Typed destination union (ORCH-1030) ───────────────────────────────────────

/**
 * The single typed contract every navigation target speaks. Each screen
 * consumes its own slice; the discriminated union makes "you forgot to carry
 * entryId/experienceId" a compile error rather than a silent drop (kills the
 * F-02/F-11 param-dropped-at-screen class).
 */
// #4490 Explorer W1: purchase kinds a link may open (push, return page, claim).
export const PURCHASE_DEEP_LINK_KINDS = [
  'order',
  'rsvp',
  'reservation',
  'venue_order',
  'venue_booking',
  'venue_membership',
  'venue_waitlist',
  'venue_till_sale',
] as const;
export type PurchaseDeepLinkKind = (typeof PURCHASE_DEEP_LINK_KINDS)[number];

export type Destination =
  // ORCH-1080: a session Destination lands in the session's GROUP CHAT (Messages),
  // not Home. `card` (from `mingla://session/{id}?card={cardId}`) is carried through
  // so it survives into ConnectionsPage's deepLinkParams (board_card_message). The
  // deck stays one tap away via the in-chat CTA (META-ORCH-0929 immutable).
  | { kind: 'session'; sessionId: string; card?: string; messageId?: string }
  | {
      kind: 'conversation';
      conversationId?: string;
      eventId?: string;
      orderId?: string;
      claimToken?: string;
      chatType?: 'direct' | 'group';
      /** #4931 — open the chat at this message, with this card open. */
      messageId?: string;
      cardId?: string;
    }
  // #4111 — a brand enquiry thread (push `explorer.brand_enquiry_reply`). It is
  // its own expo-router file route (`app/enquiry/[enquiryId].tsx`), never the
  // Friends-tab DM pipeline: enquiries are not friend conversations.
  | { kind: 'enquiry'; enquiryId: string; conversationId?: string }
  | { kind: 'profile'; userId: string }
  // #4931 — `open` / `ask` are set by the notification resolver only: open the
  // entry itself, or the review box for that visit.
  | { kind: 'calendarEntry'; entryId: string; open?: boolean }
  | { kind: 'review'; experienceId: string; calendarEntryId?: string; ask?: boolean }
  | {
      kind: 'purchase';
      purchaseKind: PurchaseDeepLinkKind;
      purchaseId: string;
      door: boolean;
      ticketId?: string;
    }
  | { kind: 'claim'; code: string }
  | { kind: 'pairedDeck' } // mingla://discover?paired=true
  | {
      kind: 'page';
      // #2245 — EVERY value here MUST have a `case` in app/index.tsx's
      // `switch (currentPage)`. That switch ends in `default: return null`, so a
      // page with no case navigates to a blank screen under the bottom nav: the
      // app opens and shows nothing. Two values used to be in this union with no
      // case anywhere in any commit — `'board-invite'` (from
      // `mingla://board/{code}`) and `'onboarding'` (from the live
      // `notify-lifecycle` push, `data.deepLink: "mingla://onboarding"`). Both
      // are gone. Enforced by A5 in
      // `scripts/issue-2245/declared-app-links-resolve.deno.test.ts`, which
      // parses this union and that switch and compares them.
      page: 'home' | 'discover' | 'connections' | 'likes' | 'saved' | 'profile';
      params?: Record<string, string>;
    }
  | { kind: 'paywall' }
  // #3872 — Creator / Local / Earnings program screens are expo-router routes.
  | { kind: 'route'; path: string };

export interface NavigationHandlers {
  setCurrentPage: (page: string) => void;
  setShowPreferences?: (show: boolean) => void;
  setShowPaywall?: (show: boolean) => void;
  setViewingFriendProfileId?: (id: string) => void;
  /** Forward deep link params to the target page (tab, conversationId, etc.) */
  setDeepLinkParams?: (params: Record<string, string>) => void;
  openRouterPath?: (path: string) => void;
  handleClaimCode?: (code: string) => void;
  /** #4931 — present the review box for one visit. */
  openVisitReview?: (visit: { experienceId: string; calendarEntryId?: string }) => void;
}

const PROGRAM_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * #3872 — `creator`, `creator/setup[/step]`, `creator/status`, `creator/gig/{id}`,
 * `creator/contract/{id}`, `local`, `earnings` → the expo-router path, or null.
 */
export function programRoutePath(segments: string[]): string | null {
  const [root, second, third] = segments;
  if (root === 'local' || root === 'earnings') return segments.length === 1 ? `/${root}` : null;
  if (root !== 'creator') return null;
  if (!second) return '/creator';
  if (second === 'status' && !third) return '/creator/status';
  if (second === 'setup') {
    if (!third) return '/creator/setup';
    return ['profile', 'rates', 'showcase', 'socials', 'payout', 'agreement'].includes(third) ? `/creator/setup/${third}` : null;
  }
  if ((second === 'gig' || second === 'contract') && third && PROGRAM_UUID.test(third) && segments.length === 3) return `/creator/${second}/${third}`;
  return null;
}

/**
 * #4382 — the in-app route for a support request (`/support/<uuid>`), or
 * Help & Support (`/support`) when the id is missing or malformed. Kept
 * inline (not imported) because this file is loaded import-free by the node
 * and Deno routing suites.
 */
export function supportRoutePath(ticketId: string | null | undefined): string {
  return typeof ticketId === 'string' && PROGRAM_UUID.test(ticketId)
    ? `/support/${ticketId.toLowerCase()}`
    : '/support';
}

/** #4382 — the Explorer support push types (support reply, status, "it's live"). */
export const EXPLORER_SUPPORT_PUSH_TYPES: readonly string[] = [
  'explorer.support_reply',
  'explorer.support_status_changed',
  'explorer.support_product_update',
];

/** #4541 R2.1 — the params the form route accepts, in a fixed order. */
const FORM_ROUTE_PARAMS: readonly string[] = ['event', 'as', 'sid', 'campaign', 'from', 't'];
const FORM_SUBJECT_KINDS: readonly string[] = ['rsvp', 'rsvp_guest', 'order'];
const FORM_FROM: readonly string[] = ['link', 'pass', 'ticket', 'purchase', 'rsvp', 'push', 'blast'];

/**
 * #4541 R2.1 — `/form/<uuid>?…` keeping only valid known params (ids must be
 * uuids, `as` a subject kind, `from` a known opener, `t` a 64-hex token).
 * Kept inline (not imported) because this file loads import-free in the node
 * and Deno routing suites.
 */
export function formRoutePath(formId: string, params: Record<string, string>): string {
  const q = new URLSearchParams();
  for (const key of FORM_ROUTE_PARAMS) {
    const value = params[key];
    if (typeof value !== 'string' || value.length === 0) continue;
    const ok =
      key === 'as' ? FORM_SUBJECT_KINDS.includes(value)
      : key === 'from' ? FORM_FROM.includes(value)
      : key === 't' ? /^[0-9a-f]{64}$/.test(value)
      : PROGRAM_UUID.test(value);
    if (ok) q.set(key, key === 'as' || key === 'from' || key === 't' ? value : value.toLowerCase());
  }
  const query = q.toString();
  return `/form/${formId.toLowerCase()}${query ? `?${query}` : ''}`;
}

// ── Parser ───────────────────────────────────────────────────────────────────

/**
 * Parse a `mingla://…` (or https) deep link into a typed Destination.
 * Returns `null` on unknown/garbled input — the caller then falls back to
 * `typeFallbackDestination`. Never throws.
 */
const LOYALTY_CARD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseDeepLink(url: string): Destination | null {
  try {
    const normalized = (() => {
      if (/^https?:\/\//i.test(url)) {
        const parsed = new URL(url);
        return `${parsed.pathname.replace(/^\/+/, '')}${parsed.search}`;
      }
      if (/^com\.mingla\.app\.v2:\/\//i.test(url)) {
        const parsed = new URL(url);
        return `${parsed.host}${parsed.pathname}${parsed.search}`;
      }
      return url.replace(/^mingla:\/\//, '');
    })();
    const [pathPart, queryPart] = normalized.split('?');
    const pathSegments = pathPart.split('/').filter(Boolean);
    const params: Record<string, string> = {};

    if (queryPart) {
      // URLSearchParams performs component decoding once, preserves encoded
      // separators, and treats malformed percent escapes as data instead of
      // throwing the whole navigation away.
      for (const [key, value] of new URLSearchParams(queryPart)) {
        if (key && value) params[key] = value;
      }
    }

    const path = pathSegments[0];

    switch (path) {
      case 'home':
        return { kind: 'page', page: 'home', params };

      case 'discover':
        // mingla://discover?paired=true → the paired/collab deck container.
        if (params.paired === 'true') {
          return { kind: 'pairedDeck' };
        }
        return { kind: 'page', page: 'discover', params };

      case 'connections':
        return { kind: 'page', page: 'connections', params };

      case 'session': {
        // ORCH-1080: collab/session notifications land in the session's GROUP CHAT
        // (deck is one tap away via the in-chat CTA). META-ORCH-0929: there is no
        // home-mounted session deck anymore. Accept BOTH shapes:
        //   mingla://session/{id}        (collab lifecycle: invite/accept/match/lock/card-msg)
        //   mingla://session?id={id}     (query form)
        const sessionId = pathSegments[1] ?? params.id;
        if (!sessionId) {
          // Malformed link with no id → land Home (never a dead tap), but no
          // session/group-chat routing happens. ConnectionsPage short-circuits.
          return { kind: 'page', page: 'home' };
        }
        // Carry the `card` param (board_card_message) through to the group chat.
        return params.card
          ? { kind: 'session', sessionId, card: params.card }
          : { kind: 'session', sessionId };
      }

      case 'messages':
        return {
          kind: 'conversation',
          conversationId: pathSegments[1],
          ...(params.eventId ? { eventId: params.eventId } : {}),
        };

      case 'chat':
        // #4111 — `mingla://chat/{conversationId}?type=brand_enquiry&enquiryId={id}`
        // (brand_enquiry_reply → explorer.brand_enquiry_reply) opens the
        // enquiry thread, not a DM/group chat.
        if (params.type === 'brand_enquiry' && params.enquiryId) {
          return {
            kind: 'enquiry',
            enquiryId: params.enquiryId,
            ...(pathSegments[1] ? { conversationId: pathSegments[1] } : {}),
          };
        }
        return {
          kind: 'conversation',
          conversationId: pathSegments[1],
          ...(params.eventId ? { eventId: params.eventId } : {}),
          chatType: (params.type as 'direct' | 'group') ?? 'group',
        };

      case 'orders':
        if (pathSegments[1] && pathSegments[2] === 'chat') {
          return {
            kind: 'conversation',
            orderId: pathSegments[1],
            ...(params.token ? { claimToken: params.token } : {}),
          };
        }
        // #2245 — `orders/{id}` with no `/chat`. This shape USED to return null,
        // which made `executeDeepLink` a no-op: the app opened on Home and the
        // order was never mentioned. `/orders/*` is a claimed Universal Link
        // path (live apex AASA + Android autoVerify), so this shape IS claimed
        // and cannot be left landing nowhere.
        //
        // Where it goes: the Calendar tab inside Likes — the ONE surface in this
        // app that holds a bought experience and its ticket QR
        // (`LikesPage` reads `deepLinkParams.tab === 'calendar'`;
        // `onShowQRCode` is wired from there). It is deliberately coarse: no
        // consumer surface addresses a single order by id, and inventing one
        // that pretends to would be the dishonesty #2272's landing copy exists
        // to avoid. This matches what usemingla.com/orders/* now tells someone
        // without the app — "your ticket is in the Mingla app".
        return { kind: 'page', page: 'likes', params: { tab: 'calendar' } };

      case 'purchases': {
        const purchaseKind = pathSegments[1];
        const purchaseId = pathSegments[2];
        if (
          !purchaseId ||
          !(PURCHASE_DEEP_LINK_KINDS as readonly string[]).includes(purchaseKind)
        ) return null;
        // #4541 R2.1 / R3.3 — a form request push names its form and event on
        // the purchase link 1.3.x already opens; this build opens the form
        // for that order or RSVP instead. Without a valid form id, as today.
        if (
          (purchaseKind === 'order' || purchaseKind === 'rsvp') &&
          params.form && PROGRAM_UUID.test(params.form) &&
          PROGRAM_UUID.test(purchaseId)
        ) {
          return {
            kind: 'route',
            path: formRoutePath(params.form, {
              ...(params.event && PROGRAM_UUID.test(params.event) ? { event: params.event } : {}),
              as: purchaseKind,
              sid: purchaseId,
              from: 'push',
            }),
          };
        }
        return {
          kind: 'purchase',
          purchaseKind: purchaseKind as PurchaseDeepLinkKind,
          purchaseId,
          door: params.door === '1',
          ...(params.ticket ? { ticketId: params.ticket } : {}),
        };
      }

      // #3872 — creator notifications deep-link to `mingla://creator/...`
      // (and Local / Earnings). Only known shapes pass; ids must be UUIDs.
      case 'creator':
      case 'local':
      case 'earnings': {
        const route = programRoutePath(pathSegments);
        return route ? { kind: 'route', path: route } : null;
      }

      // #4541 R2.1 — `mingla://form/<formId>?event=&as=&sid=&campaign=&from=`:
      // the form screen. Only the known params pass; anything else is dropped.
      case 'form': {
        const formId = pathSegments[1];
        if (!formId || !PROGRAM_UUID.test(formId) || pathSegments.length !== 2) return null;
        return { kind: 'route', path: formRoutePath(formId, params) };
      }

      // #4382 — `mingla://support/<ticketId>` (the explorer.support_* pushes)
      // opens that request's thread; bare `mingla://support` opens Help &
      // Support. A malformed id still lands on Help & Support, never Home.
      case 'support':
        return { kind: 'route', path: supportRoutePath(pathSegments[1] ?? null) };

      case 'c': {
        // A /c/ code may be a ticket / pass claim or (#4508) an RSVP guest
        // link; the shell's claim handler asks claim-link which one it is.
        const code = pathSegments[1]?.trim().toUpperCase();
        return code && /^[0-9A-Z]{10}$/.test(code)
          ? { kind: 'claim', code }
          : null;
      }

      // #4814 — `https://usemingla.com/s/<code>`: a content share. The /s/
      // route owns it (it reads the share and hands place and curated cards
      // to the deck). As a `route`, an OS link expo-router already opened is
      // skipped by shellSkipsRouterLink, and a saved link replays through
      // openRouterPath.
      case 's': {
        const code = pathSegments[1];
        return code && /^[0-9A-Za-z]{16}$/.test(code)
          ? { kind: 'route', path: `/s/${code}` }
          : null;
      }

      // #4508 — `com.mingla.app.v2://rsvp-guest/<CODE>`: the guest claim screen.
      case 'rsvp-guest': {
        const code = pathSegments[1]?.trim().toUpperCase();
        return code && /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{10}$/.test(code)
          ? { kind: 'route', path: `/rsvp-guest/${code}` }
          : null;
      }

      // #4931 — `mingla://b/<brandSlug>`: a host's public page, the screen an
      // event page's brand chip opens (app/b/[slug].tsx). The screen owns the
      // "not found" state. Longer paths (a venue under a brand) are not this.
      case 'b': {
        const slug = pathSegments[1];
        return slug && pathSegments.length === 2 && /^[a-z0-9][a-z0-9-]{0,119}$/i.test(slug)
          ? { kind: 'route', path: `/b/${slug}` }
          : null;
      }

      // #4508 2.3 — `mingla://event/<eventId>` (the friend-is-going push):
      // open that event's page, where RSVP is one tap away.
      case 'event': {
        const eventId = pathSegments[1];
        return eventId && PROGRAM_UUID.test(eventId)
          ? { kind: 'route', path: `/event/${eventId.toLowerCase()}` }
          : { kind: 'page', page: 'home' };
      }

      case 'calendar': {
        const entryId = pathSegments[1];
        if (!entryId) {
          return { kind: 'page', page: 'likes' };
        }
        return { kind: 'calendarEntry', entryId };
      }

      case 'review': {
        // Executor MUST carry experienceId (no silent drop — F-11).
        const experienceId = pathSegments[1];
        if (!experienceId) {
          return { kind: 'page', page: 'likes' };
        }
        return { kind: 'review', experienceId };
      }

      case 'profile': {
        // mingla://profile/{userId} → open that person's profile (Ruling 1).
        // Bare mingla://profile → the user's own Profile tab.
        const userId = pathSegments[1] ?? params.userId;
        if (userId) {
          return { kind: 'profile', userId };
        }
        // #5022: a loyalty message opens its card. Versions without that screen
        // open Profile, where the cards are.
        if (params.loyalty && LOYALTY_CARD_ID.test(params.loyalty)) {
          return { kind: 'route', path: `/loyalty/${params.loyalty.toLowerCase()}` };
        }
        return { kind: 'page', page: 'profile', params };
      }

      case 'subscription':
        return { kind: 'paywall' };

      case 'onboarding':
        // #2245 — `supabase/functions/notify-lifecycle` sends a LIVE push with
        // `data.deepLink: "mingla://onboarding"` to every profile with
        // `has_completed_onboarding = false`. It used to return
        // `page: 'onboarding'`, which has no `case` in app/index.tsx's switch,
        // so the tap painted a blank screen.
        //
        // Home is the correct destination and needs no new screen: app/index.tsx
        // renders `OnboardingLoader` from `if (showOnboardingFlow ||
        // needsOnboarding)` BEFORE the tab switch is reached, so exactly the
        // population this push targets still lands in onboarding. Anyone else
        // lands Home, which is true rather than blank.
        return { kind: 'page', page: 'home', params };

      case 'board':
        // #2245 — `mingla://board/{code}` (minted by the `auto_generate_invite_info`
        // trigger into `collaboration_sessions.invite_link`, and by
        // `boardInviteService.ts:40`) has NO destination in this app, and the
        // matching `/board/*` Universal Link claim has been WITHDRAWN from the
        // apex AASA and the Android intent filters.
        //
        // Why withdrawn rather than built — measured, not assumed:
        //   • It used to return `page: 'board-invite'`, which has never had a
        //     `case` in app/index.tsx in any commit. The tap painted a blank
        //     screen under the bottom nav.
        //   • The only implementation of "join by code",
        //     `BoardInviteService.joinByInviteCode`, CANNOT work for the people
        //     it exists for. Its first step selects `collaboration_sessions` by
        //     `invite_code`, and the live `cs_select` RLS policy is
        //     `auth.uid() = created_by OR is_session_participant(id, auth.uid())
        //     OR has_session_invite(id, auth.uid())` — verified against
        //     production 2026-08-18. Someone holding only a code is none of the
        //     three, so the select returns nothing and the service reports
        //     "Invalid invite code". Making this resolve needs a SECURITY DEFINER
        //     RPC and therefore a migration.
        //   • Nothing surfaces the link. `useBoardSession.getInviteLink` is
        //     exposed and called by no component.
        //
        // Returning null (not a page) is deliberate: `executeDeepLink(null)` is a
        // documented no-op, so a stale `mingla://board/{code}` in the database
        // leaves the user on Home instead of on a blank screen. Give this a real
        // destination and the claim can be re-added to both declaration files —
        // and `scripts/issue-2245/declared-app-links-resolve.deno.test.ts` will
        // make you prove it lands somewhere before it goes green.
        return null;

      case 'likes':
        return { kind: 'page', page: 'likes', params };

      case 'saved':
        return { kind: 'page', page: 'saved', params };

      default:
        console.warn('[deepLinkService] Unknown deep link path:', path);
        return null;
    }
  } catch (err) {
    console.warn('[deepLinkService] Failed to parse deep link:', url, err);
    return null;
  }
}

// ── Type-based fallback ────────────────────────────────────────────────────────

/**
 * Compute a Destination from a notification `type` + its `data` payload, used
 * ONLY when `data.deepLink` is absent or `parseDeepLink` returned null. This
 * REPLACES the legacy `NAV_TARGETS` string map and the five hand-coded in-app
 * special-cases. It MUST return the SAME `Destination` kinds the parser can
 * produce so it can never disagree (I-NOTIF-FALLBACK-AGREES).
 */
export function typeFallbackDestination(
  type: string,
  data?: Record<string, unknown>
): Destination {
  const str = (key: string): string | undefined => {
    const v = data?.[key];
    return typeof v === 'string' && v ? v : undefined;
  };

  // Collaboration / sessions → Home + the session (collab/board UI mounts from Home).
  if (type.startsWith('collaboration_') || type.startsWith('session_') || type.startsWith('board_card_')) {
    const sessionId = str('sessionId') ?? str('relatedId') ?? str('related_id');
    return sessionId ? { kind: 'session', sessionId } : { kind: 'page', page: 'home' };
  }

  // #4111 — a brand replied to the guest's enquiry → that enquiry thread.
  if (type === 'explorer.brand_enquiry_reply' || type === 'brand_enquiry_reply') {
    const enquiryId = str('enquiry_id') ?? str('enquiryId');
    const conversationId = str('conversation_id') ?? str('conversationId');
    return enquiryId
      ? { kind: 'enquiry', enquiryId, ...(conversationId ? { conversationId } : {}) }
      : { kind: 'page', page: 'connections' };
  }

  // #4541 R2.1 — a host's form request with no usable link opens Purchases,
  // where the questions card is (never Home).
  if (type === 'brand_form_request') {
    return { kind: 'route', path: '/purchases' };
  }

  // #4382 — Mingla Support replied, changed the status, or told you it's
  // live → that request's thread (Help & Support when the id is missing).
  if (EXPLORER_SUPPORT_PUSH_TYPES.includes(type)) {
    return { kind: 'route', path: supportRoutePath(str('ticket_id') ?? str('ticketId') ?? null) };
  }

  // #3682 wave 2 — a brand invite or a campaign push opens that offering's
  // page, else the brand page (public slugs only; Home if neither is usable).
  if (type === 'brand_offering_invite' || type === 'brand_campaign_push') {
    const slug = /^[a-z0-9][a-z0-9-]{0,119}$/i;
    const brandSlug = str('brand_slug');
    const eventSlug = str('event_slug');
    if (brandSlug && slug.test(brandSlug)) {
      return eventSlug && slug.test(eventSlug)
        ? { kind: 'route', path: `/e/${brandSlug}/${eventSlug}` }
        : { kind: 'route', path: `/b/${brandSlug}` };
    }
    return { kind: 'page', page: 'home' };
  }

  // Board / group messages → the conversation thread (Connections opens it).
  if (type.startsWith('board_message_')) {
    const conversationId = str('conversationId') ?? str('relatedId') ?? str('related_id');
    return conversationId
      ? { kind: 'conversation', conversationId, chatType: 'group' }
      : { kind: 'page', page: 'home' };
  }

  // Direct messages → the DM thread (preserve the working no-deepLink DM behavior).
  if (type.startsWith('direct_message_')) {
    const conversationId = str('conversationId') ?? str('relatedId') ?? str('related_id');
    return conversationId
      ? { kind: 'conversation', conversationId, chatType: 'direct' }
      : { kind: 'page', page: 'connections' };
  }

  // Paired-user activity → that friend's profile if we know who, else the paired deck.
  if (type.startsWith('paired_user_')) {
    const userId = str('actor_id') ?? str('actorId');
    return userId ? { kind: 'profile', userId } : { kind: 'pairedDeck' };
  }

  // Birthday / holiday reminders → the person's profile if a Mingla user id is present.
  if (type === 'birthday_reminder' || type === 'holiday_reminder') {
    const userId = str('partnerId') ?? str('actor_id') ?? str('actorId');
    return userId ? { kind: 'profile', userId } : { kind: 'page', page: 'connections' };
  }

  // Friend / pair requests → Connections.
  if (type.startsWith('friend_') || type.startsWith('pair_') || type.startsWith('link_')) {
    return { kind: 'page', page: 'connections' };
  }

  // Calendar / visit feedback → Likes.
  if (type.startsWith('calendar_') || type === 'visit_feedback_prompt') {
    return { kind: 'page', page: 'likes' };
  }

  // Lifecycle / engagement.
  if (type === 'trial_ending') {
    return { kind: 'paywall' };
  }
  if (type.startsWith('re_engagement') || type === 'weekly_digest' || type === 'referral_credited') {
    return { kind: 'page', page: 'home' };
  }

  // Unknown type → Home (never a dead tap — I-NO-SILENT-FAILURE).
  return { kind: 'page', page: 'home' };
}

// ── Executor ─────────────────────────────────────────────────────────────────

/**
 * Apply a typed Destination via the supplied handlers. `null` is a no-op — the
 * caller is responsible for substituting `typeFallbackDestination` before
 * calling, so a null here means "intentionally do nothing".
 */
export function executeDeepLink(
  dest: Destination | null,
  handlers: NavigationHandlers
): void {
  if (!dest) return;

  switch (dest.kind) {
    case 'session': {
      // ORCH-1080: route to the session's GROUP CHAT (Messages tab), NOT Home.
      // ConnectionsPage resolves sessionId → getOrCreateGroupConversationForSession
      // and opens that conversation; the in-chat CTA surfaces the deck
      // (META-ORCH-0929: the deck sheet is reached from inside the group chat).
      const params: Record<string, string> = { tab: 'messages', sessionId: dest.sessionId };
      if (dest.card) params.card = dest.card;
      if (dest.messageId) params.messageId = dest.messageId;
      handlers.setDeepLinkParams?.(params);
      handlers.setCurrentPage('connections');
      break;
    }

    case 'conversation': {
      const params: Record<string, string> = { tab: 'messages' };
      if (dest.conversationId) params.conversationId = dest.conversationId;
      if (dest.eventId) params.eventId = dest.eventId;
      if (dest.orderId) {
        params.orderId = dest.orderId;
        params.claimPendingTripChats = 'true';
      }
      if (dest.claimToken) params.claimToken = dest.claimToken;
      if (dest.chatType) params.chatType = dest.chatType;
      if (dest.messageId) params.messageId = dest.messageId;
      if (dest.cardId) params.card = dest.cardId;
      handlers.setDeepLinkParams?.(params);
      handlers.setCurrentPage('connections');
      break;
    }

    case 'enquiry':
      handlers.openRouterPath?.(`/enquiry/${encodeURIComponent(dest.enquiryId)}`);
      break;

    case 'profile':
      // Overlay mounts over whatever page is current — no page change needed.
      handlers.setViewingFriendProfileId?.(dest.userId);
      break;

    case 'calendarEntry':
      handlers.setDeepLinkParams?.({
        tab: 'calendar',
        entryId: dest.entryId,
        ...(dest.open ? { open: '1' } : {}),
      });
      handlers.setCurrentPage('likes');
      break;

    case 'review':
      // v1 coarse: land Likes → Calendar (the entry the review is for). Opening
      // the review modal by id is a documented v2 follow-up. MUST carry the id
      // forward (no silent drop).
      handlers.setDeepLinkParams?.({ tab: 'calendar', experienceId: dest.experienceId });
      handlers.setCurrentPage('likes');
      if (dest.ask) {
        handlers.openVisitReview?.({
          experienceId: dest.experienceId,
          ...(dest.calendarEntryId ? { calendarEntryId: dest.calendarEntryId } : {}),
        });
      }
      break;

    case 'purchase': {
      // #4490 Explorer W2 (N157 closed): venue bookings, plans and waitlist
      // places open their own detail below. Till receipts open the Purchases
      // list. [TRANSITIONAL] exits when spec 08 adds the Till receipt detail.
      if (dest.purchaseKind === 'venue_till_sale') {
        handlers.openRouterPath?.('/purchases');
        break;
      }
      const suffix = new URLSearchParams();
      if (dest.door) suffix.set('door', '1');
      if (dest.ticketId) suffix.set('ticket', dest.ticketId);
      const query = suffix.toString();
      handlers.openRouterPath?.(
        `/purchases/${dest.purchaseKind}/${encodeURIComponent(dest.purchaseId)}${query ? `?${query}` : ''}`,
      );
      break;
    }

    case 'claim':
      handlers.handleClaimCode?.(dest.code);
      break;

    case 'pairedDeck':
      handlers.setDeepLinkParams?.({ paired: 'true' });
      handlers.setCurrentPage('discover');
      break;

    case 'page':
      if (dest.params && Object.keys(dest.params).length > 0) {
        handlers.setDeepLinkParams?.(dest.params);
      }
      handlers.setCurrentPage(dest.page);
      break;

    case 'paywall':
      handlers.setShowPaywall?.(true);
      break;

    case 'route':
      handlers.openRouterPath?.(dest.path);
      break;

    default: {
      // Exhaustiveness guard — a new Destination kind without a branch is a
      // compile error here.
      const _exhaustive: never = dest;
      void _exhaustive;
      break;
    }
  }
}

// ── In-app open-DM sink (ORCH-1341 P1-2 REWORK, META-ORCH-1337) ──────────────
//
// Deeply-nested components (the guest-list sheet's Message default) must open
// a DM WITHOUT `Linking.openURL`: `mingla://` is NOT a registered URL scheme
// (app.json `scheme` is `com.mingla.app.v2`, so iOS rejects `mingla://…` with
// "Unable to open URL"), and `chat` has no expo-router file route (a raw
// scheme open lands on "Unmatched Route"). The PROVEN in-app idiom for
// "open a DM with user X" is the Discover-map Message rail
// (app/index.tsx handleOpenChatWithUserFromDiscover →
// setPendingOpenDmUserId + setCurrentPage('connections') → ConnectionsPage
// opens MessageInterface on the same frame and resolves the conversation
// with a cold-start DB fallback). NOT the conversation-id deep-link params:
// runtime-proven (this REWORK) that a just-ensured, message-less DM is not
// yet in ConnectionsPage's conversations state, so the ORCH-1080 effect
// falls back to the Messages LIST instead of the thread. The shell
// (app/index.tsx) registers a sink here at mount; callers hand it the peer
// USER id. Mirrors the ORCH-1318 OneLink sink registration pattern
// (appsFlyerService `_oneLinkSink`).
let _openDirectMessageSink: ((userId: string) => void) | null = null;

/**
 * Register the shell's open-DM sink. Called ONCE from app/index.tsx at mount
 * with a handler that pops any pushed expo-router file route and rides the
 * Discover-map Message rail (setPendingOpenDmUserId + page 'connections').
 */
export function registerOpenDirectMessageSink(
  sink: (userId: string) => void,
): void {
  _openDirectMessageSink = sink;
}

/**
 * True once the shell has registered its open-DM sink. Callers with their own
 * error surface (e.g. the guest-list sheet's row hint) check this BEFORE
 * tearing down that surface, so a detached mount never dead-ends silently.
 */
export function hasOpenDirectMessageSink(): boolean {
  return _openDirectMessageSink !== null;
}

/**
 * Open the DM thread with `userId` via the shell's registered rail. Returns
 * false when no sink is registered (Constitution #3 — the caller surfaces the
 * failure on its own error surface).
 */
export function openDirectMessageInApp(userId: string): boolean {
  if (_openDirectMessageSink === null) {
    console.warn(
      '[deepLinkService] openDirectMessageInApp dropped — no open-DM sink registered',
    );
    return false;
  }
  _openDirectMessageSink(userId);
  return true;
}

// ── In-app shell destination sink (#4111 Wave D) ─────────────────────────────
//
// A pushed expo-router file route (a brand page, an event page, the enquiry
// thread) sits ABOVE the tab shell, so it cannot set the shell's page itself.
// The message sheet's "Your tickets are in Likes → Calendar · Open" needs
// exactly that. The shell (app/index.tsx) registers this sink at mount; it pops
// back to the stack root and runs the SAME executor every deep link uses, so a
// destination opened from here can never disagree with a push or link.
let _shellDestinationSink: ((dest: Destination) => void) | null = null;

export function registerShellDestinationSink(
  sink: ((dest: Destination) => void) | null,
): void {
  _shellDestinationSink = sink;
}

/**
 * Open a shell destination from anywhere. Returns false when no shell is
 * mounted (Constitution #3 — the caller shows its own error).
 */
/**
 * #4814 rework (P3-2) — the record saved for a link that arrives while signed
 * out. A content share (`/s/<code>`, from any scheme) is saved as its router
 * path with `resume=1`, so it reopens with the arrival toast after sign-in and
 * onboarding. Every other link keeps the old `{url, ts}` shape.
 */
export function deferredLinkRecord(url: string, ts: number): { url: string; ts: number; router?: true } {
  const dest = parseDeepLink(url);
  if (dest !== null && dest.kind === 'route' && /^\/s\/[0-9A-Za-z]{16}$/.test(dest.path)) {
    return { url: `${dest.path}?resume=1`, ts, router: true };
  }
  return { url, ts };
}

/**
 * issue #4508 — an OS link (Linking) whose path is a served file route is
 * already opened by expo-router itself (app/+native-intent.tsx returns the
 * path). Pushing the same route again from the shell's Linking listener put a
 * second copy of the screen on the stack: on the simulator,
 * `com.mingla.app.v2://event/<id>` mounted /event twice, so closing the event
 * showed the other copy, and on a slow device the first copy's replace() took
 * the second copy's place and left a loading "Event" screen behind the event.
 * `routerOpened` is true only for an OS link that expo-router serves; pushes
 * and other callers (notifications, OneLink) still open the route.
 */
export function shellSkipsRouterLink(dest: Destination | null, routerOpened: boolean): boolean {
  return routerOpened && dest !== null && dest.kind === 'route';
}

export function openShellDestination(dest: Destination): boolean {
  if (_shellDestinationSink === null) return false;
  _shellDestinationSink(dest);
  return true;
}
