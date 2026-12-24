// #4931 — the phone is registered when known, and removed before sign-out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createPushRegistration, REFRESH_AFTER_MS } from '../pushRegistration.ts';

const HEX = 'AB'.repeat(32);

function setup({ rpc, platform = 'ios', session = () => 'a', permission = 'granted' } = {}) {
  const calls = [];
  const state = { now: 0, permission };
  const reg = createPushRegistration({
    platform,
    appBuild: () => '1.3.2 (10)',
    permission: async () => state.permission,
    sessionUserId: async () => session(),
    rpc: rpc ?? (async (name, args) => { calls.push([name, args]); return { error: null }; }),
    now: () => state.now,
    signOutTimeoutMs: 20,
  });
  return { reg, calls, state };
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

test('sign-out unregisters while the session is still that person', async () => {
  const { reg, calls } = setup();
  await reg.setToken(HEX);
  await reg.setUser('a');
  await reg.signOut();
  assert.equal(calls[1][0], 'unregister_push_device');
  await reg.onForeground();
  assert.equal(calls.length, 2, 'nothing is re-registered after sign-out');
});

test('a session that already belongs to someone else removes nothing', async () => {
  let session = 'a';
  const { reg, calls } = setup({ session: () => session });
  await reg.setToken(HEX);
  await reg.setUser('a');
  session = 'b';
  await reg.signOut();
  assert.equal(calls.length, 1);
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
