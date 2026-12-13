/**
 * #4832 — tapping a named guest in "Who's going" on an event, experience or
 * trip page crashed Explorer ("useToast must be used within a ToastProvider").
 *
 * Those detail routes render outside app/index.tsx (the only ToastProvider
 * before this fix) and draw ViewFriendProfileScreen themselves. The profile
 * mounts FriendActionsSheet -> CustomPaywallScreen, which calls useToast() on
 * render and throws without a provider. Live proof: store Explorer, OTA
 * 01a26c9a, 2026-12-13, logcat "root render error ... at CustomPaywallScreen
 * at FriendActionsSheet".
 *
 * The fix mounts a ToastProvider in app/_layout.tsx around <Stack/>, so every
 * route has one. This structural test fails if that provider is removed or
 * moved so it no longer wraps the Stack.
 *
 * Run: node --experimental-strip-types --test app/__tests__/issue_4832_root_toast_provider.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appMobile = join(here, '..', '..');
const read = (rel: string): string => readFileSync(join(appMobile, rel), 'utf8');

// Drop line and block comments so a mention in prose cannot satisfy the check.
const code = (src: string): string =>
  src.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('the root layout wraps <Stack/> in a ToastProvider', () => {
  const layout = code(read('app/_layout.tsx'));
  assert.match(layout, /import\s*\{\s*ToastProvider\s*\}\s*from\s*["']\.\.\/src\/components\/ToastManager["']/);
  const open = layout.indexOf('<ToastProvider>');
  const stack = layout.indexOf('<Stack');
  const close = layout.indexOf('</ToastProvider>');
  assert.ok(open !== -1 && close !== -1, 'app/_layout.tsx must mount <ToastProvider>');
  assert.ok(open < stack && stack < close, '<Stack/> must sit inside the root <ToastProvider>');
});

test('the detail screens that draw a guest profile render outside app/index.tsx', () => {
  // If any of these stops drawing ViewFriendProfileScreen, this guard can be
  // revisited; while they do, they need the root provider above.
  for (const rel of [
    'src/screens/Event/ConsumerEventDetailScreen.tsx',
    'src/screens/Experience/ConsumerExperienceDetailScreen.tsx',
    'src/screens/Trip/ConsumerTripDetailScreen.tsx',
  ]) {
    assert.match(code(read(rel)), /<ViewFriendProfileScreen\b/, `${rel} draws ViewFriendProfileScreen`);
  }
  assert.match(code(read('app/e/[brandSlug]/[eventSlug].tsx')), /<ConsumerEventDetailScreen\b/);
});
