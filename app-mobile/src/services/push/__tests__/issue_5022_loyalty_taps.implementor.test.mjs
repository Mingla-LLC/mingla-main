// #5022 — a loyalty message opens its card, and people can switch the messages off.
// FAILS ON REVERT: drop `loyalty` from the profile link or `loyalty_` from the push target and the taps
// open Profile; drop EMAIL_CAN_BE_OFF and the email switch is locked.
import test from 'node:test';
import assert from 'node:assert/strict';

import { resolvePushDestination } from '../pushTarget.ts';
import { executeDeepLink, parseDeepLink, typeFallbackDestination } from '../../deepLinkService.ts';
import { destinationOf } from '../../../components/notifications/notificationActions.ts';
import { buildNotificationMatrix, visiblePrefSections } from '../../../components/profile/notificationPrefsMatrix.ts';

const go = (data) => resolvePushDestination(data, { parseDeepLink, typeFallbackDestination });
const CARD = '50220000-0000-4000-8000-00000000000c';
const link = `mingla://profile?loyalty=${CARD}`;
const card = { kind: 'route', path: `/loyalty/${CARD}` };

test('a push, a bell row and a plain link all open the card', () => {
  assert.deepEqual(go({ type: 'loyalty_stamp_added', cardId: CARD, deepLink: link }), card);
  assert.deepEqual(go({ type: 'loyalty_closing', deepLink: link }), card);
  assert.deepEqual(go({ type: 'loyalty_a_kind_from_next_year', cardId: CARD }), card);
  assert.deepEqual(go({ deepLink: link }), card);
  assert.deepEqual(parseDeepLink(link.toUpperCase().replace('MINGLA://PROFILE?LOYALTY', 'mingla://profile?loyalty')), card);
  const row = { id: 'n1', type: 'loyalty_paused', title: 'x', body: 'y', data: { cardId: CARD, deepLink: link } };
  assert.deepEqual(destinationOf(row, go), card);
  const opened = [];
  executeDeepLink(card, { setCurrentPage: () => opened.push('page'), openRouterPath: (path) => opened.push(path) });
  assert.deepEqual(opened, [`/loyalty/${CARD}`]);
});

test('without a card to name, or with a strange one, every card opens instead of nothing', () => {
  for (const data of [{}, { cardId: '' }, { cardId: '../payout' }, { deepLink: 'mingla://profile?loyalty=../payout' }]) {
    assert.deepEqual(go({ type: 'loyalty_reward_ready', ...data }), { kind: 'route', path: '/loyalty' });
  }
  // A link that only looks like one opens Profile, where the cards are.
  assert.equal(parseDeepLink('mingla://profile?loyalty=../payout').page, 'profile');
  assert.equal(parseDeepLink('mingla://profile').page, 'profile');
  assert.deepEqual(parseDeepLink('mingla://profile/u1?loyalty=' + CARD), { kind: 'profile', userId: 'u1' });
});

const all = ['inapp', 'push', 'email'];
const seed = [
  { key: 'loyalty_updates', section: 'Loyalty', is_transactional: true, urgency: 'normal', default_channels: all, active: true },
  { key: 'loyalty_stamp_added', section: 'Loyalty messages', is_transactional: true, urgency: 'low', default_channels: all, active: true },
  { key: 'business.loyalty_question', section: 'Loyalty messages', is_transactional: true, urgency: 'normal', default_channels: all, active: true },
  { key: 'buyer_order_cancelled', section: 'Purchases', is_transactional: true, urgency: 'high', default_channels: all, active: true },
];

test('one row switches every loyalty message, push and email, for someone who has a card', () => {
  const sections = buildNotificationMatrix(seed, [{ category_key: 'loyalty_updates', channel: 'push', enabled: false }]);
  const rows = visiblePrefSections(sections, true).flatMap((section) => section.rows);
  assert.deepEqual(rows.map((row) => row.key), ['buyer_order_cancelled', 'loyalty_updates']);
  assert.deepEqual(rows[1].channels, [
    { channel: 'inapp', enabled: true, locked: true },
    { channel: 'push', enabled: false, locked: false },
    { channel: 'email', enabled: true, locked: false },
  ]);
  assert.equal(rows[0].channels[2].locked, true); // A receipt's email still can't be.
  assert.deepEqual(visiblePrefSections(sections, false).map((section) => section.section), ['Purchases']);
});
