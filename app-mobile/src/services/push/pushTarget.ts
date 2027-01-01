/**
 * #4931 — where a notification goes. The ONE resolver for push taps and the
 * in-app notification list.
 *
 * Exact items travel as ids in the data (the contract names); `deepLink` is what
 * app versions already on phones use. This version opens the exact item from
 * kind + ids, and falls back to the link, then to the type rule. A missing id
 * never dead-ends: the nearest useful screen opens instead.
 *
 * Import-free at run time (parsers are injected) so it runs under node:test.
 */
import type { Destination } from '../deepLinkService';

export type PushData = Record<string, unknown>;

export interface LinkParsers {
  parseDeepLink: (url: string) => Destination | null;
  typeFallbackDestination: (type: string, data?: PushData) => Destination;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9][a-z0-9-]{0,119}$/i;

export function dataString(data: PushData, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = data[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

/** Message kinds: a tap opens the chat at that message. */
export const MESSAGE_PUSH_TYPES: readonly string[] = [
  'direct_message_received',
  'board_message_received',
  'board_message_mention',
];

/** The path segments of a link, whatever its scheme or host. */
function linkPath(link: string | undefined): string[] {
  if (!link) return [];
  const withoutOrigin = /^https?:\/\//i.test(link)
    ? link.replace(/^https?:\/\/[^/]+/i, '')
    : link.replace(/^[a-z0-9.+-]+:\/\//i, '');
  return withoutOrigin.split(/[?#]/)[0].split('/').filter(Boolean);
}

function linkParam(link: string | undefined, name: string): string | undefined {
  const match = link ? new RegExp(`[?&]${name}=([^&#]+)`).exec(link) : null;
  return match ? match[1] : undefined;
}

function isBareHome(dest: Destination | null): boolean {
  return dest === null || (dest.kind === 'page' && dest.page === 'home'
    && (!dest.params || Object.keys(dest.params).length === 0));
}

const REQUESTS: Destination = { kind: 'page', page: 'connections', params: { tab: 'requests' } };

/**
 * The nearest useful screen from the ids alone, for a push whose link is
 * missing or only says Home.
 */
function fromIds(data: PushData): Destination | null {
  const conversationId = dataString(data, 'conversationId');
  const enquiryId = dataString(data, 'enquiryId');
  if (enquiryId) return { kind: 'enquiry', enquiryId, ...(conversationId ? { conversationId } : {}) };
  if (conversationId) {
    const messageId = dataString(data, 'messageId');
    return { kind: 'conversation', conversationId, ...(messageId ? { messageId } : {}) };
  }
  const bookingId = dataString(data, 'bookingId');
  if (bookingId) return { kind: 'purchase', purchaseKind: 'venue_booking', purchaseId: bookingId, door: false };
  const orderId = dataString(data, 'orderId');
  if (orderId) {
    const ticketId = dataString(data, 'ticketId');
    return { kind: 'purchase', purchaseKind: 'order', purchaseId: orderId, door: false, ...(ticketId ? { ticketId } : {}) };
  }
  const entryId = dataString(data, 'calendarEntryId');
  if (entryId) return { kind: 'calendarEntry', entryId, open: true };
  const eventId = dataString(data, 'eventId');
  if (eventId && UUID.test(eventId)) return { kind: 'route', path: `/event/${eventId.toLowerCase()}` };
  return null;
}

/**
 * Returns null only when the data names nothing at all (no usable link, no type,
 * no id): there is nothing to open, so the app stays where it opened.
 */
export function resolvePushDestination(data: PushData, parsers: LinkParsers): Destination | null {
  const type = dataString(data, 'type') ?? '';
  const link = dataString(data, 'deepLink');
  const parsed = link ? parsers.parseDeepLink(link) : null;
  const path = linkPath(link);
  const conversationId = dataString(data, 'conversationId')
    ?? (parsed?.kind === 'conversation' ? parsed.conversationId : undefined);
  const messageId = dataString(data, 'messageId') ?? linkParam(link, 'messageId');

  // Payout account problems (buyer, Creator, Local, referral) → the payout page.
  if (path[0] === 'payout-account' || path[0] === 'payout'
    || (!type.startsWith('business.') && /payout_(account|failed)|payout\.(account|failed)/.test(type))) {
    return { kind: 'route', path: '/payout' };
  }

  // #5022: a loyalty message → that card, else every card they have.
  if (type.startsWith('loyalty_')) {
    const cardId = dataString(data, 'cardId') ?? linkParam(link, 'loyalty');
    return { kind: 'route', path: cardId && UUID.test(cardId) ? `/loyalty/${cardId.toLowerCase()}` : '/loyalty' };
  }

  // Friend and pair requests → the Requests list.
  if (type === 'friend_request_received' || type === 'pair_request_received') return REQUESTS;

  // Friend accepted, or a paired friend did something → that person.
  if (type === 'friend_request_accepted' || type.startsWith('paired_user_')) {
    const userId = dataString(data, 'userId', 'actorId', 'actor_id') ?? linkParam(link, 'userId');
    if (userId) return { kind: 'profile', userId };
  }

  // Calendar reminder → that entry, open.
  if (type.startsWith('calendar_') || parsed?.kind === 'calendarEntry') {
    const entryId = dataString(data, 'calendarEntryId')
      ?? (parsed?.kind === 'calendarEntry' ? parsed.entryId : undefined);
    if (entryId) return { kind: 'calendarEntry', entryId, open: true };
  }

  // "How was your visit?" → the review box for that visit.
  if (type === 'visit_feedback_prompt' || parsed?.kind === 'review') {
    const calendarEntryId = dataString(data, 'calendarEntryId');
    const experienceId = (parsed?.kind === 'review' ? parsed.experienceId : undefined)
      ?? calendarEntryId ?? dataString(data, 'experienceId');
    if (experienceId) {
      return { kind: 'review', experienceId, ask: true, ...(calendarEntryId ? { calendarEntryId } : {}) };
    }
  }

  // Invited to an event. The slugs open unlisted events too, so they beat a
  // link by id; a web link does the same in-app.
  const brandSlug = dataString(data, 'brand_slug') ?? (path[0] === 'e' ? path[1] : undefined);
  const eventSlug = dataString(data, 'event_slug') ?? (path[0] === 'e' ? path[2] : undefined);
  const byId = parsed?.kind === 'route' && parsed.path.startsWith('/event/');
  if ((parsed === null || byId) && brandSlug && eventSlug && SLUG.test(brandSlug) && SLUG.test(eventSlug)) {
    return { kind: 'route', path: `/e/${brandSlug}/${eventSlug}` };
  }

  // A brand's reply keeps its own thread.
  if (parsed?.kind === 'enquiry') return parsed;

  // Chat message, group message, mention, a card shared in a chat.
  if ((MESSAGE_PUSH_TYPES.includes(type) || parsed?.kind === 'conversation') && conversationId) {
    const cardId = dataString(data, 'cardId');
    const base: Destination = parsed?.kind === 'conversation'
      ? parsed
      : { kind: 'conversation', conversationId, chatType: type.startsWith('direct_') ? 'direct' : 'group' };
    return {
      ...base,
      conversationId,
      ...(messageId ? { messageId } : {}),
      ...(cardId && messageId ? { cardId } : {}),
    } as Destination;
  }

  // Plan with friends → the group chat, with the matched card open.
  const sessionId = dataString(data, 'sessionId') ?? (parsed?.kind === 'session' ? parsed.sessionId : undefined);
  if (sessionId && (parsed === null ? /^(collaboration_|session_|board_)/.test(type) : parsed.kind === 'session')) {
    const card = dataString(data, 'cardId', 'savedCardId') ?? (parsed?.kind === 'session' ? parsed.card : undefined);
    return {
      kind: 'session',
      sessionId,
      ...(card ? { card } : {}),
      ...(messageId ? { messageId } : {}),
    };
  }

  if (!isBareHome(parsed)) return parsed;
  const ids = fromIds(data);
  if (ids) return ids;
  if (parsed) return parsed;
  return type ? parsers.typeFallbackDestination(type, data) : null;
}
