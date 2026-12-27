/**
 * #4931 — what one notification says and where it goes, with no screen in it.
 *
 * The button is named after the place the shared push resolver opens, so a row
 * can't promise one screen and open another, and a new kind can't get a vague
 * "Open". Import-free at run time apart from pure siblings, so it runs under
 * node:test.
 */
import type { ServerNotification } from '../../hooks/useNotifications';
import type { Destination } from '../../services/deepLinkService';
import type { IconName } from '../ui/Icon';
import { PAYMENT_KINDS, needsYou, newestFirst } from '../../utils/notificationInbox.ts';
import { brandReachRowCopy, isBrandReachType } from './brandReachNotification.ts';

type Data = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

// ── Where it goes ────────────────────────────────────────────────────────────

/** Rows saved before the save step name their ids the server's way. */
const ID_NAMES: Record<string, string> = {
  order_id: 'orderId',
  event_id: 'eventId',
  ticket_id: 'ticketId',
  booking_id: 'bookingId',
  venue_group_id: 'bookingId',
  conversation_id: 'conversationId',
  enquiry_id: 'enquiryId',
  message_id: 'messageId',
  session_id: 'sessionId',
  card_id: 'cardId',
  calendar_entry_id: 'calendarEntryId',
};

/** The row as the push resolver reads it. Both the button and the tap use this. */
export function notificationData(row: ServerNotification): Data {
  const data: Data = { ...(row.data ?? {}) };
  for (const [saved, name] of Object.entries(ID_NAMES)) {
    if (data[name] === undefined && text(data[saved])) data[name] = data[saved];
  }
  if (row.related_id && data.relatedId === undefined) data.relatedId = row.related_id;
  if (row.actor_id) data.actor_id = row.actor_id;
  return { ...data, type: row.type, notificationId: row.id };
}

/** What a tap on the row hands to the resolver. A waiting friend or pair request opens the person. */
export function tapData(row: ServerNotification): Data {
  const request = requestOf(row);
  if (request && request.kind !== 'plan' && row.actor_id) {
    return { deepLink: `mingla://profile/${row.actor_id}`, notificationId: row.id };
  }
  return notificationData(row);
}

export type Settled = 'friend' | 'pair' | 'plan';

const SETTLED_KINDS: Record<string, Settled> = {
  friend_request_settled: 'friend',
  pair_request_settled: 'pair',
  plan_invite_settled: 'plan',
};

/** The answer a request got, or null for any other row. */
export function settledAnswer(row: ServerNotification): { kind: Settled; accepted: boolean; name: string } | null {
  const kind = SETTLED_KINDS[row.type];
  if (!kind) return null;
  return { kind, accepted: row.data?.outcome === 'accepted', name: text(row.data?.name) };
}

/** Messages the Mingla team writes in Admin. They carry their own button words. */
const TEAM_WROTE: ReadonlySet<string> = new Set(['mingla_updates', 'custom_alert']);

/** The button words the team typed, or null when they typed none. */
export function savedButton(row: ServerNotification): string | null {
  return TEAM_WROTE.has(row.type) ? text(row.data?.button) || null : null;
}

/** The screen this row opens, or null when it has none of its own. Home counts only when the team named a button for it. */
export function destinationOf(
  row: ServerNotification,
  resolve: (data: Data) => Destination | null,
): Destination | null {
  if (settledAnswer(row)?.accepted === false) return null;
  const dest = resolve(tapData(row));
  return dest && (savedButton(row) || !(dest.kind === 'page' && dest.page === 'home')) ? dest : null;
}

export type ButtonName =
  | 'viewTicket' | 'viewOrder' | 'viewPass' | 'viewBooking' | 'viewSpot' | 'viewMembership'
  | 'viewEvent' | 'viewExperience' | 'viewTrip' | 'viewProfile' | 'seeRequests' | 'openChat'
  | 'openPlan' | 'openCalendar' | 'openGig' | 'viewEarnings' | 'openReply' | 'openDiscover'
  | 'openLikes' | 'viewHost' | 'payoutDetails' | 'openCreators' | 'openLocals' | 'fillForm'
  | 'viewPurchases' | 'getHelp' | 'viewPlace' | 'upgrade' | 'review' | 'seeMore';

const isPayment = (type: string): boolean =>
  (PAYMENT_KINDS as readonly string[]).includes(type) || /refund|payment|balance|installment|contribution/.test(type);

function routeButton(path: string, row: ServerNotification): ButtonName {
  const [root, second, third] = path.split(/[?#]/)[0].split('/').filter(Boolean);
  switch (root) {
    case 'event':
    case 'e': {
      const kind = text(row.data?.eventKind) || text(row.data?.event_kind);
      return kind === 'experience' ? 'viewExperience' : kind === 'trip' ? 'viewTrip' : 'viewEvent';
    }
    case 'experience':
    case 'x': return 'viewExperience';
    case 'trip':
    case 't': return 'viewTrip';
    case 'b': return 'viewHost';
    case 's': return 'viewPlace';
    case 'payout': return 'payoutDetails';
    case 'earnings': return 'viewEarnings';
    case 'local': return 'openLocals';
    case 'creator': return (second === 'gig' || second === 'contract') && third ? 'openGig' : 'openCreators';
    case 'support': return second ? 'openReply' : 'getHelp';
    case 'form': return 'fillForm';
    case 'purchases': return 'viewPurchases';
    case 'rsvp-guest': return 'viewPass';
    default: return 'seeMore';
  }
}

/** The button's name, from where it goes. */
export function buttonName(dest: Destination, row: ServerNotification): ButtonName {
  switch (dest.kind) {
    case 'purchase':
      switch (dest.purchaseKind) {
        case 'order': return isPayment(row.type) ? 'viewOrder' : 'viewTicket';
        case 'rsvp': return 'viewPass';
        case 'venue_order':
        case 'venue_till_sale': return 'viewOrder';
        case 'venue_waitlist': return 'viewSpot';
        case 'venue_membership': return 'viewMembership';
        case 'reservation':
        case 'venue_booking': return 'viewBooking';
        default: return 'viewPurchases';
      }
    case 'claim': return 'viewTicket';
    case 'conversation':
    case 'enquiry': return 'openChat';
    case 'session': return 'openPlan';
    case 'profile': return 'viewProfile';
    case 'calendarEntry': return 'openCalendar';
    case 'review': return 'review';
    case 'paywall': return 'upgrade';
    case 'pairedDeck': return 'openDiscover';
    case 'route': return routeButton(dest.path, row);
    case 'page':
      switch (dest.page) {
        case 'discover': return 'openDiscover';
        case 'connections': return dest.params?.tab === 'requests' ? 'seeRequests' : 'openChat';
        case 'likes': return dest.params?.tab === 'calendar' ? 'openCalendar' : 'openLikes';
        case 'saved': return 'openLikes';
        case 'profile': return 'viewProfile';
        default: return 'seeMore';
      }
    default: return 'seeMore';
  }
}

// ── What it says ─────────────────────────────────────────────────────────────

/** A line this short always fits under the title. */
export const SHORT_TEXT = 32;

export function fullText(row: ServerNotification): { body: string; reason: string | null } {
  const body = text(row.body);
  if (!isBrandReachType(row.type)) return { body, reason: null };
  const copy = brandReachRowCopy(body, row.data ?? {});
  return { body: copy.body, reason: copy.reason };
}

/** The line under the title of a closed row, whole or not at all. */
export function shortLine(row: ServerNotification): string | null {
  const { body } = fullText(row);
  // Counted in characters, not code units, so an emoji is one.
  const line = body && [...body].length <= SHORT_TEXT ? body : text(row.short_line);
  // Some kinds have the same words for both; they are said once.
  return line && line !== text(row.title) ? line : null;
}

const PERSON = /^(friend_|pair_|paired_|direct_|birthday_|collaboration_|session_member_|board_message_mention|mention$|message$|group_join|plan_invite_settled|ticket_from_friend|ticket_claimed_by_friend)/;

/** The picture at the start of the row: round for people, rounded corners for events and brands. */
export function pictureOf(row: ServerNotification): { url: string | null; round: boolean; initials: string | null } {
  const data = row.data ?? {};
  const face = text(data.senderAvatarUrl) || text(data.inviterAvatarUrl) || text(data.avatar_url);
  const round = PERSON.test(row.type);
  const name = text(data.senderName) || text(data.inviterName) || text(data.userName)
    || text(data.fromUserName) || (settledAnswer(row) ? text(data.name) : '');
  const initials = round && name
    ? name.split(/\s+/).map((part) => [...part][0]).slice(0, 2).join('').toUpperCase()
    : null;
  return { url: text(row.picture_url) || (round ? face : '') || null, round, initials };
}

const KIND_ICONS: [RegExp, IconName][] = [
  [/^friend_|^pair_|^friend_going/, 'person-add'],
  [/^paired_user_saved/, 'heart-outline'],
  [/^paired_user_visited|meeting_point/, 'location-outline'],
  [/birthday|holiday|referral|voucher|invitation|brand_offering_invite/, 'gift-outline'],
  [/message|mention|chat|card_message|enquiry|support/, 'chatbubble-outline'],
  [/^collaboration_|^session_|^board_|^plan_|^group_join/, 'people-outline'],
  [/^calendar_|reminder_tomorrow|reminder_today|event_reminder/, 'calendar-outline'],
  [/feedback|rate$|review/, 'star-outline'],
  [/payment|installment|refund|payout|balance|paid|contribution|earning/, 'cash-outline'],
  [/ticket|purchase|order|rsvp|waitlist|attendance|event/, 'ticket-outline'],
  [/venue|stay|reservation|brand_/, 'storefront'],
  [/creator|local|gig/, 'videocam'],
  [/trial|expiring/, 'time-outline'],
];

export function kindIcon(type: string): IconName {
  return KIND_ICONS.find(([pattern]) => pattern.test(type))?.[1] ?? 'notifications-outline';
}

// ── Answering ────────────────────────────────────────────────────────────────

export type RequestKind = 'friend' | 'pair' | 'plan';

/** The request behind a waiting row, or null when there is nothing to answer. */
export function requestOf(row: ServerNotification): { kind: RequestKind; id: string } | null {
  const kind = ({
    friend_request_received: 'friend',
    pair_request_received: 'pair',
    collaboration_invite_received: 'plan',
  } as Record<string, RequestKind>)[row.type];
  if (!kind) return null;
  const id = text(kind === 'plan' ? row.data?.inviteId : row.data?.requestId) || text(row.related_id);
  return id ? { kind, id } : null;
}

// ── The list ─────────────────────────────────────────────────────────────────

/** One line of the list. `news` is set on the single From Mingla row. */
export interface BellItem {
  id: string;
  row: ServerNotification;
  news?: ServerNotification[];
}

export type GroupName = 'needsYou' | 'today' | 'yesterday' | 'thisWeek' | 'earlier';

export interface BellGroup {
  name: GroupName;
  data: BellItem[];
}

export const NEWS_ROW_ID = 'from-mingla';

/**
 * Needs you first, then by day. `pinned` holds the rows that needed the person
 * when the list opened: they stay where they are until it opens again.
 */
export function groupRows(
  rows: ServerNotification[],
  news: ServerNotification[],
  now: Date,
  pinned: ReadonlySet<string>,
): BellGroup[] {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const daysBack = (days: number): number =>
    new Date(day.getFullYear(), day.getMonth(), day.getDate() - days).getTime();
  const groups: Record<GroupName, BellItem[]> = { needsYou: [], today: [], yesterday: [], thisWeek: [], earlier: [] };
  const items: BellItem[] = rows.map((row) => ({ id: row.id, row }));
  if (news.length > 0) {
    const newest = [...news].sort(newestFirst)[0];
    items.push({ id: NEWS_ROW_ID, row: { ...newest, is_read: news.every((n) => n.is_read) }, news });
  }
  items.sort((a, b) => newestFirst(a.row, b.row));
  for (const item of items) {
    const at = Date.parse(item.row.created_at);
    const name: GroupName = !item.news && (needsYou(item.row) || pinned.has(item.id)) ? 'needsYou'
      : at >= day.getTime() ? 'today'
      : at >= daysBack(1) ? 'yesterday'
      : at >= daysBack(7) ? 'thisWeek'
      : 'earlier';
    groups[name].push(item);
  }
  return (Object.keys(groups) as GroupName[])
    .filter((name) => groups[name].length > 0)
    .map((name) => ({ name, data: groups[name] }));
}

/** How long ago, as a word key and a number. */
export function timeAgo(createdAt: string, now: number): { unit: 'justNow' | 'minutes' | 'hours' | 'days' | 'weeks'; count: number } {
  const minutes = Math.floor((now - Date.parse(createdAt)) / 60_000);
  if (minutes < 1) return { unit: 'justNow', count: 0 };
  if (minutes < 60) return { unit: 'minutes', count: minutes };
  if (minutes < 1440) return { unit: 'hours', count: Math.floor(minutes / 60) };
  if (minutes < 10080) return { unit: 'days', count: Math.floor(minutes / 1440) };
  return { unit: 'weeks', count: Math.floor(minutes / 10080) };
}
