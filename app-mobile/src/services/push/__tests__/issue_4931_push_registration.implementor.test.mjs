// #4931 — the phone is registered when known, and removed before sign-out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createPushRegistration, REFRESH_AFTER_MS } from '../pushRegistration.ts';

const HEX = 'AB'.repeat(32);

function setup({ rpc, platform = 'ios', session = () => null, permission = 'granted', saved = { value: null } } = {}) {
  const calls = [];
  const state = { now: 0, permission };
  const reg = createPushRegistration({
    platform,
    appBuild: () => '1.3.2 (10)',
    permission: async () => state.permission,
    sessionUserId: async () => session(),
    rpc: rpc ?? (async (name, args) => { calls.push([name, args]); return { error: null }; }),
    store: {
      get: async () => saved.value,
      set: async (value) => { saved.value = value; },
      remove: async () => { saved.value = null; },
    },
    now: () => state.now,
    signOutTimeoutMs: 20,
  });
  return { reg, calls, state, saved };
}

test('registers once signed in and the token is known; iOS token is lowercase', async () => {
  const { reg, calls } = setup();
  await reg.setToken(HEX);
  assert.equal(calls.length, 0);
  await reg.setUser('a');
  assert.deepEqual(calls[0], ['register_push_device', {
    p_app: 'consumer', p_platform: 'ios', p_token: HEX.toLowerCase(), p_permission: 'granted', p_app_build: '1.3.2 (10)',
  }]);
});

test('re-sends on token or permission change, and on foreground at most once a day', async () => {
  const { reg, calls, state } = setup();
  await reg.setUser('a');
  await reg.setToken(HEX);
  await reg.onForeground();
  await reg.refresh();
  assert.equal(calls.length, 1);
  state.now += REFRESH_AFTER_MS;
  await reg.onForeground();
  assert.equal(calls.length, 2);
  await reg.setToken('cd'.repeat(32));
  state.permission = 'denied';
  await reg.refresh();
  assert.equal(calls.length, 4);
});

test('another person signing in registers the phone for them', async () => {
  const { reg, calls } = setup();
  await reg.setToken(HEX);
  await reg.setUser('a');
  await reg.setUser('b');
  assert.equal(calls.length, 2);
});

test('sign-out removes the phone by its address and person, so it needs no session', async () => {
  const { reg, calls, saved } = setup();
  await reg.setToken(HEX);
  await reg.setUser('a');
  await reg.signOut();
  assert.deepEqual(calls[1], ['unregister_push_device', {
    p_app: 'consumer', p_platform: 'ios', p_token: HEX.toLowerCase(), p_user_id: 'a',
  }]);
  assert.equal(saved.value, null);
  await reg.setUser(null);
  await reg.onForeground();
  assert.equal(calls.length, 2, 'nothing more after sign-out');
});

test('signed out with no signal: the phone is removed the next time the app opens', async () => {
  const saved = { value: null };
  let online = true;
  const first = setup({ saved, rpc: async () => { if (!online) throw new Error('offline'); return { error: null }; } });
  await first.reg.setToken(HEX);
  await first.reg.setUser('a');
  online = false;
  await first.reg.signOut();
  assert.ok(saved.value, 'still remembered');
  const next = setup({ saved });
  await next.reg.setUser(null);
  assert.deepEqual(next.calls.map(([name, args]) => [name, args.p_user_id]), [['unregister_push_device', 'a']]);
  assert.equal(saved.value, null);
});

test('a session that ended by itself removes the phone; one still being restored does not', async () => {
  let session = 'a';
  const { reg, calls } = setup({ session: () => session });
  await reg.setToken(HEX);
  await reg.setUser('a');
  await reg.setUser(null);
  assert.equal(calls.length, 1, 'the session is still there');
  session = null;
  await reg.onForeground();
  assert.equal(calls[1][0], 'unregister_push_device');
});

test('the next person takes the phone over; nothing late removes it from them', async () => {
  const { reg, calls, saved } = setup();
  await reg.setToken(HEX);
  await reg.setUser('a');
  const leaving = reg.signOut();
  const arriving = reg.setUser('b');
  await Promise.all([leaving, arriving]);
  await reg.setUser('b');
  assert.equal(calls.at(-1)[0], 'register_push_device');
  assert.equal(JSON.parse(saved.value).userId, 'b');
});

test('a server without the function stops until next launch, silently', async () => {
  let count = 0;
  const { reg } = setup({ rpc: async () => { count += 1; return { error: { code: 'PGRST202' } }; } });
  await reg.setUser('a');
  await reg.setToken(HEX);
  await reg.setToken('cd'.repeat(32));
  await reg.signOut();
  assert.equal(count, 1);
});

test('a throwing or hanging server never throws and never hangs sign-out', async () => {
  let hang = false;
  const { reg } = setup({
    rpc: () => (hang ? new Promise(() => {}) : Promise.resolve({ error: null })),
  });
  await reg.setToken(HEX);
  await reg.setUser('a');
  hang = true;
  await reg.signOut();
  const broken = setup({ rpc: async () => { throw new Error('offline'); } });
  await broken.reg.setUser('a');
  await broken.reg.setToken(HEX);
});

test('sign-out order: the phone is removed before the OneSignal logout and the cleanup every sign-out runs first', () => {
  const source = readFileSync(new URL('../../../utils/authCleanup.ts', import.meta.url), 'utf8');
  const remove = source.indexOf('await pushRegistration.signOut()');
  assert.ok(remove > 0 && remove < source.indexOf('logoutOneSignal }'));
});

test('cleanups that run after the session changed never touch the registration', () => {
  const source = readFileSync(new URL('../../../utils/authCleanup.ts', import.meta.url), 'utf8');
  const list = source.slice(source.indexOf('const SESSION_ALREADY_CHANGED_REASONS'), source.indexOf('export async function performPrivateAuthCleanup'));
  for (const reason of ['auth-user-switch', 'initial-no-session', 'auth-state-signed-out']) {
    assert.ok(list.includes(`"${reason}"`), reason);
  }
  assert.match(source, /!SESSION_ALREADY_CHANGED_REASONS\.includes\(reason\)/);
});

test('signing out while a registration is still on its way removes the phone after it lands', async () => {
  const calls = [];
  const { reg } = setup({
    rpc: async (name) => {
      if (name === 'register_push_device') await new Promise((r) => setTimeout(r, 5));
      calls.push(name);
      return { error: null };
    },
  });
  await reg.setToken(HEX);
  void reg.setUser('a');
  await new Promise((r) => setTimeout(r, 1));
  await reg.signOut();
  assert.deepEqual(calls, ['register_push_device', 'unregister_push_device']);
});
