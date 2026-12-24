// #4931 — a tap is kept 24 h, opened once, and only for the person it was for.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createHeldTapStore, HELD_TAP_KEY, HELD_TAP_MAX_AGE_MS, LAST_PERSON_KEY } from '../heldTap.ts';

function setup({ slow = false } = {}) {
  const map = new Map();
  const wait = () => (slow ? new Promise((r) => setTimeout(r, 5)) : Promise.resolve());
  const storage = {
    getItem: async (k) => { await wait(); return map.get(k) ?? null; },
    setItem: async (k, v) => { await wait(); map.set(k, v); },
    removeItem: async (k) => { await wait(); map.delete(k); },
  };
  const clock = { now: 1_000 };
  return { map, clock, store: createHeldTapStore(storage, () => clock.now) };
}
const data = { type: 'direct_message_received', notificationId: 'n1' };

test('a signed-out tap is opened once after sign-in, with its notification id', async () => {
  const { store } = setup();
  await store.hold({ data, signedInUserId: null, actionId: 'accept' });
  const held = await store.take('a');
  assert.equal(held.notificationId, 'n1');
  assert.equal(held.actionId, null, 'nobody is known, so no button is done for them');
  assert.equal(await store.take('a'), null);
});

test('it is for the last signed-in person when the push names nobody', async () => {
  const { store } = setup();
  await store.rememberPerson('a');
  await store.hold({ data, signedInUserId: null, actionId: 'accept' });
  assert.equal(await store.take('b'), null);
  assert.equal(await store.take('a'), null, 'a different person signing in drops it');
});

test('the same person gets the button action', async () => {
  const { store } = setup();
  await store.rememberPerson('a');
  await store.hold({ data, signedInUserId: null, actionId: 'decline' });
  assert.equal((await store.take('a')).actionId, 'decline');
});

test('it expires after 24 hours', async () => {
  const { store, clock } = setup();
  await store.hold({ data, signedInUserId: 'a' });
  clock.now += HELD_TAP_MAX_AGE_MS + 1;
  assert.equal(await store.take('a'), null);
});

test('hydration: take waits for a hold that storage has not finished', async () => {
  const { store } = setup({ slow: true });
  void store.hold({ data, signedInUserId: 'a' });
  assert.equal((await store.take('a')).notificationId, 'n1');
});

test('sign-out drops a tap held while signed in, not one tapped while signed out', async () => {
  const { store, map } = setup();
  await store.hold({ data, signedInUserId: 'a' });
  await store.clearOnSignOut('a');
  assert.equal(map.has(HELD_TAP_KEY), false);
  await store.rememberPerson('a');
  await store.hold({ data, signedInUserId: null });
  await store.clearOnSignOut('a');
  assert.ok(await store.take('a'));
});

test('a broken stored value or storage never throws, and keys escape the sign-out sweep', async () => {
  const { store, map } = setup();
  map.set(HELD_TAP_KEY, '{not json');
  assert.equal(await store.take('a'), null);
  const broken = createHeldTapStore({
    getItem: async () => { throw new Error('disk'); },
    setItem: async () => { throw new Error('disk'); },
    removeItem: async () => {},
  });
  await broken.hold({ data, signedInUserId: null });
  assert.equal(await broken.take('a'), null);
  for (const key of [HELD_TAP_KEY, LAST_PERSON_KEY]) assert.doesNotMatch(key, /^(@?mingla|sb-)/);
});

test('a push that names its recipient is held for them, whoever is signed in', async () => {
  const { store } = setup();
  await store.hold({ data: { ...data, recipientId: 'b' }, signedInUserId: 'a' });
  assert.equal(await store.take('a'), null);
  await store.hold({ data: { ...data, recipientId: 'b' }, signedInUserId: null });
  assert.ok(await store.take('b'));
});
