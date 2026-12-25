// #4931 — every "App update" tap opens the exact item, with full and missing ids.
import test from 'node:test';
import assert from 'node:assert/strict';

import { resolvePushDestination } from '../pushTarget.ts';
import { executeDeepLink, parseDeepLink, typeFallbackDestination } from '../../deepLinkService.ts';

const parsers = { parseDeepLink, typeFallbackDestination };
const go = (data) => resolvePushDestination(data, parsers);
const C = 'c1111111-1111-4111-8111-111111111111';
const M = 'm2222222-2222-4222-8222-222222222222';
const E = 'e3333333-3333-4333-8333-333333333333';

test('chat message, group message and mention open the chat at that message', () => {
  for (const type of ['direct_message_received', 'board_message_received', 'board_message_mention']) {
    const dest = go({ type, deepLink: `mingla://chat/${C}?type=group&messageId=${M}` });
    assert.equal(dest.kind, 'conversation');
    assert.equal(dest.conversationId, C);
    assert.equal(dest.messageId, M);
  }
  assert.deepEqual(go({ type: 'direct_message_received', conversationId: C }), {
    kind: 'conversation', conversationId: C, chatType: 'direct',
  });
  // Nothing to name the chat: the Messages list, never a dead tap.
  assert.equal(go({ type: 'direct_message_received' }).page, 'connections');
});

test('a card shared in a chat opens that message with the card open', () => {
  const dest = go({ type: 'direct_message_received', deepLink: `mingla://chat/${C}?type=direct`, messageId: M, cardId: 'card-1' });
  assert.equal(dest.messageId, M);
  assert.equal(dest.cardId, 'card-1');
});

test('plan invite, join, match and locked-in open the group chat with the card open', () => {
  assert.deepEqual(go({ type: 'board_card_matched', deepLink: 'mingla://session/s1', sessionId: 's1', savedCardId: 'sc1' }),
    { kind: 'session', sessionId: 's1', card: 'sc1' });
  assert.deepEqual(go({ type: 'board_card_message', deepLink: 'mingla://session/s1?card=sc2' }),
    { kind: 'session', sessionId: 's1', card: 'sc2' });
  assert.deepEqual(go({ type: 'collaboration_invite_accepted', sessionId: 's1' }), { kind: 'session', sessionId: 's1' });
});

test('friend request opens the Requests list; accepted opens the person', () => {
  const requests = { kind: 'page', page: 'connections', params: { tab: 'requests' } };
  assert.deepEqual(go({ type: 'friend_request_received' }), requests);
  assert.deepEqual(go({ type: 'pair_request_received', requestId: 'r1' }), requests);
  assert.deepEqual(go({ type: 'friend_request_accepted', actor_id: 'u9' }), { kind: 'profile', userId: 'u9' });
  assert.equal(go({ type: 'friend_request_accepted' }).page, 'connections');
});

test('calendar reminder opens that entry', () => {
  const open = { kind: 'calendarEntry', entryId: 'ce1', open: true };
  assert.deepEqual(go({ type: 'calendar_reminder_today', deepLink: 'mingla://calendar/ce1' }), open);
  assert.deepEqual(go({ type: 'calendar_reminder_tomorrow', calendarEntryId: 'ce1' }), open);
  assert.equal(go({ type: 'calendar_reminder_today' }).page, 'likes');
});

test('"How was your visit?" asks for that visit', () => {
  assert.deepEqual(go({ type: 'visit_feedback_prompt', deepLink: 'mingla://review/card9', calendarEntryId: 'ce1' }),
    { kind: 'review', experienceId: 'card9', ask: true, calendarEntryId: 'ce1' });
  assert.deepEqual(go({ type: 'visit_feedback_prompt', deepLink: 'mingla://review/card9' }),
    { kind: 'review', experienceId: 'card9', ask: true });
  assert.equal(go({ type: 'visit_feedback_prompt' }).page, 'likes');
});

test('payout account problems open the payout page; business ones are left alone', () => {
  const payout = { kind: 'route', path: '/payout' };
  assert.deepEqual(go({ type: 'payee.payout_account_needed', deepLink: 'mingla://payout-account' }), payout);
  assert.deepEqual(go({ type: 'payee.payout_account_needs_attention' }), payout);
  assert.notDeepEqual(go({ type: 'business.payout_failed' }), payout);
});

test('an event invite opens unlisted events by their slugs, else by id', () => {
  assert.deepEqual(go({ type: 'brand_offering_invite', brand_slug: 'acme', event_slug: 'night', eventId: E }),
    { kind: 'route', path: '/e/acme/night' });
  assert.deepEqual(go({ type: 'brand_offering_invite', deepLink: 'https://usemingla.com/e/acme/night' }),
    { kind: 'route', path: '/e/acme/night' });
  assert.deepEqual(go({ type: 'offering_invitation', deepLink: `mingla://event/${E}`, eventId: E, brand_slug: 'acme', event_slug: 'night' }),
    { kind: 'route', path: '/e/acme/night' });
  assert.deepEqual(go({ type: 'offering_invitation', deepLink: `mingla://event/${E}`, eventId: E }), { kind: 'route', path: `/event/${E}` });
  assert.deepEqual(go({ type: 'event_invite', eventId: E }), { kind: 'route', path: `/event/${E}` });
});

test('a push with no type but a usable link still opens it', () => {
  assert.deepEqual(go({ deepLink: 'mingla://calendar/ce1' }), { kind: 'calendarEntry', entryId: 'ce1', open: true });
  assert.equal(go({ deepLink: `mingla://chat/${C}` }).conversationId, C);
  assert.equal(go({ deepLink: 'mingla://nowhere', orderId: 'o1' }).purchaseId, 'o1');
  assert.equal(go({}), null);
  assert.equal(go({ deepLink: 'mingla://nowhere' }), null);
});

test('missing ids never crash for any known type', () => {
  for (const type of ['board_card_matched', 'enquiry_reply', 'visit_feedback_prompt', 'brand_offering_invite',
    'paired_user_saved_card', 'collaboration_invite_received', 'weekly_digest', 'something_new']) {
    assert.ok(go({ type }), type);
  }
});

test('the executor carries the message, card, open and review intent', () => {
  const seen = [];
  const handlers = {
    setCurrentPage: (page) => seen.push(['page', page]),
    setDeepLinkParams: (params) => seen.push(['params', params]),
    openVisitReview: (visit) => seen.push(['review', visit]),
  };
  executeDeepLink({ kind: 'conversation', conversationId: C, messageId: M, cardId: 'k' }, handlers);
  assert.deepEqual(seen[0][1], { tab: 'messages', conversationId: C, messageId: M, card: 'k' });
  seen.length = 0;
  executeDeepLink({ kind: 'calendarEntry', entryId: 'ce1', open: true }, handlers);
  assert.deepEqual(seen[0][1], { tab: 'calendar', entryId: 'ce1', open: '1' });
  seen.length = 0;
  executeDeepLink({ kind: 'review', experienceId: 'x', ask: true }, handlers);
  assert.deepEqual(seen.at(-1), ['review', { experienceId: 'x' }]);
  seen.length = 0;
  executeDeepLink({ kind: 'review', experienceId: 'x' }, handlers);
  assert.equal(seen.some(([kind]) => kind === 'review'), false);
});

test('a tap that names a host page opens that page, never Home', () => {
  const page = { kind: 'route', path: '/b/lantern-room' };
  // A custom alert row or push carries the link and ids only.
  assert.deepEqual(go({ type: 'custom_alert', deepLink: 'mingla://b/lantern-room', brandId: E }), page);
  // A campaign with no offering carries the web address of the page.
  assert.deepEqual(go({ type: 'brand_campaign_push', deepLink: 'https://host.usemingla.com/b/lantern-room', brand_slug: 'lantern-room' }), page);
});
