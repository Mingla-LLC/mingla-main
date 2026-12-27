/**
 * #4931 — what a row of the Explorer list says and where it goes.
 *
 * Run from app-mobile:
 *   node --experimental-strip-types --no-warnings --test src/components/notifications/__tests__/issue_4931_notification_rows.implementor.test.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import * as actions from '../notificationActions.ts';

const row = (over = {}) => ({
  id: 'x', type: 'ticket_confirmed', title: 'T', body: '', short_line: null, picture_url: null, stack: null, data: {},
  actor_id: null, related_id: null, is_read: true, created_at: '2026-12-24T10:00:00Z', ...over,
});

test('a row saved with the older id names reads like the push', () => {
  assert.deepEqual(
    actions.notificationData(row({ data: { order_id: 'o', orderId: 'kept' }, related_id: 'r', actor_id: 'a' })),
    { order_id: 'o', orderId: 'kept', relatedId: 'r', actor_id: 'a', type: 'ticket_confirmed', notificationId: 'x' },
  );
  assert.equal(actions.notificationData(row({ data: { conversation_id: 'c' } })).conversationId, 'c');
});

test('the line under the title is whole or absent', () => {
  const line = (over) => actions.shortLine(row(over));
  assert.equal(line({ body: 'a'.repeat(32), short_line: 'short' }), 'a'.repeat(32));
  assert.equal(line({ body: 'a'.repeat(33), short_line: 'short' }), 'short');
  assert.equal(line({ body: 'a'.repeat(33) }), null);
  assert.equal(line({ body: '🎉'.repeat(32) }), '🎉'.repeat(32));
});

test('the same words are not said twice', () => {
  const same = 'The Mingla team replied';
  assert.equal(actions.shortLine(row({ title: same, body: 'a'.repeat(40), short_line: same })), null);
  assert.equal(actions.shortLine(row({ title: same, body: same })), null);
  assert.equal(actions.shortLine(row({ title: same, body: 'a'.repeat(40), short_line: 'About your refund' })), 'About your refund');
});

test('the button words saved with a team message are used, and only there', () => {
  for (const type of ['mingla_updates', 'custom_alert']) {
    assert.equal(actions.savedButton(row({ type, data: { button: ' See the new events near you ' } })), 'See the new events near you');
    for (const data of [{}, { button: '' }, { button: '  ' }, { button: 7 }, null]) assert.equal(actions.savedButton(row({ type, data })), null);
  }
  assert.equal(actions.savedButton(row({ data: { button: 'Tap me' } })), null);
});

test('Home is a destination when the team named a button for it', () => {
  const home = () => ({ kind: 'page', page: 'home' });
  assert.deepEqual(actions.destinationOf(row({ type: 'custom_alert', data: { button: 'Explore' } }), home), home());
  assert.equal(actions.destinationOf(row({ type: 'custom_alert' }), home), null);
});

test('Home alone is no destination, and neither is a declined request', () => {
  const home = () => ({ kind: 'page', page: 'home' });
  const session = () => ({ kind: 'session', sessionId: 's' });
  assert.equal(actions.destinationOf(row(), home), null);
  assert.notEqual(actions.destinationOf(row(), session), null);
  assert.equal(actions.destinationOf(row({ type: 'plan_invite_settled', data: { outcome: 'declined' } }), session), null);
});

test('the button is named after the screen it opens', () => {
  const buy = (purchaseKind) => ({ kind: 'purchase', purchaseKind, purchaseId: 'p' });
  const go = (path) => ({ kind: 'route', path });
  const cases = [
    [buy('order'), 'viewTicket'], [buy('rsvp'), 'viewPass'], [buy('reservation'), 'viewBooking'],
    [buy('venue_booking'), 'viewBooking'], [buy('venue_order'), 'viewOrder'], [buy('venue_waitlist'), 'viewSpot'],
    [buy('venue_membership'), 'viewMembership'], [{ kind: 'conversation', conversationId: 'c' }, 'openChat'],
    [{ kind: 'session', sessionId: 's' }, 'openPlan'], [{ kind: 'profile', userId: 'u' }, 'viewProfile'],
    [{ kind: 'calendarEntry', entryId: 'e' }, 'openCalendar'],
    [{ kind: 'page', page: 'connections', params: { tab: 'requests' } }, 'seeRequests'],
    [{ kind: 'page', page: 'likes', params: { tab: 'calendar' } }, 'openCalendar'],
    [{ kind: 'page', page: 'likes' }, 'openLikes'], [{ kind: 'page', page: 'discover' }, 'openDiscover'],
    [go('/event/1'), 'viewEvent'], [go('/e/b/n'), 'viewEvent'], [go('/b/x'), 'viewHost'], [go('/support/1'), 'openReply'],
    [go('/support'), 'getHelp'], [go('/creator/gig/1'), 'openGig'], [go('/earnings'), 'viewEarnings'],
  ];
  for (const [dest, name] of cases) assert.equal(actions.buttonName(dest, row()), name, JSON.stringify(dest));
  assert.equal(actions.buttonName(buy('order'), row({ type: 'installment_reminder' })), 'viewOrder');
  assert.equal(actions.buttonName(go('/event/1'), row({ data: { eventKind: 'trip' } })), 'viewTrip');
});

test('needs you comes first; news is one row at its newest message', () => {
  const now = new Date(2026, 11, 24, 12);
  const at = (days) => new Date(2026, 11, 24 - days, 9).toISOString();
  const groups = actions.groupRows(
    [
      row({ id: 'old', created_at: at(20) }),
      row({ id: 'ask', type: 'friend_request_received', created_at: at(20) }),
      row({ id: 'pay', type: 'installment_reminder', is_read: false, created_at: at(3) }),
      row({ id: 'paid', type: 'installment_reminder', is_read: true, created_at: at(3) }),
      row({ id: 'kept', created_at: at(0) }),
    ],
    [row({ id: 'n1', type: 'mingla_updates', stack: 'mingla_news', created_at: at(9) }), row({ id: 'n2', stack: 'mingla_news', created_at: at(1) })],
    now,
    new Set(['kept']),
  );
  assert.deepEqual(groups.map((g) => [g.name, g.data.map((i) => i.id)]), [
    ['needsYou', ['kept', 'pay', 'ask']],
    ['yesterday', ['from-mingla']],
    ['thisWeek', ['paid']],
    ['earlier', ['old']],
  ]);
});

test('every language has every word, with the plural forms it needs', () => {
  const root = new URL('../../../i18n/locales/', import.meta.url);
  const read = (lang) => JSON.parse(fs.readFileSync(new URL(`${lang}/notifications.json`, root), 'utf8'));
  const flat = (o, at = '') => Object.entries(o).flatMap(([k, v]) => (typeof v === 'string' ? [[at + k, v]] : flat(v, `${at}${k}.`)));
  const plural = /_(zero|one|two|few|many|other)$/;
  const english = flat(read('en'));
  const names = new Map(english.filter(([k]) => !plural.test(k)).map(([k, v]) => [k, (v.match(/{{\w+}}/g) ?? []).sort().join()]));
  for (const lang of fs.readdirSync(root)) {
    const words = new Map(flat(read(lang)));
    for (const [key, holes] of names) {
      const value = words.get(key);
      assert.ok(value?.trim(), `${lang} ${key}`);
      assert.equal((value.match(/{{\w+}}/g) ?? []).sort().join(), holes, `${lang} ${key}`);
      assert.doesNotMatch(value, /…|\.\.\./, `${lang} ${key}`);
    }
    // Edo has no plural rules in the runtime, which then uses English ones.
    for (const form of new Intl.PluralRules(lang).resolvedOptions().pluralCategories) {
      for (const base of ['removed.count', 'news.updates']) assert.ok(words.get(`${base}_${form}`), `${lang} ${base}_${form}`);
    }
  }
});
