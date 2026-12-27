/**
 * #4931 S-2 — the shell opens the pairing plan page for both ways in: from the
 * bell (the list closes first, and the page waits for its window to go) and from
 * a push. The real app/index.tsx and HomePage.tsx are mounted; everything else
 * they import is quiet.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs.
 */
import { readFileSync } from 'fs';
import { dirname, resolve } from 'path';
import React from 'react';

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require('react-test-renderer') as typeof import('react-test-renderer');
const { act } = TestRenderer;
Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });

/** Answers to any name and any call, and never settles as a promise. */
const quiet: any = new Proxy(function quietly() { /* nothing */ }, {
  get: (_t, name) => {
    if (name === Symbol.iterator) return function* nothing() { /* none */ };
    if (name === Symbol.toPrimitive || name === 'toString') return () => '';
    if (name === '$$typeof' || name === 'prototype') return undefined;
    return quiet;
  },
  apply: () => quiet,
  construct: () => ({}),
});
/** A component that shows its children; a service with a capital answers like the rest. */
const NOT_A_SERVICE = /^(\$\$typeof|prototype|name|length|displayName|defaultProps|propTypes|contextTypes?|childContextTypes|getDerived\w+|compare|render|_\w+)$/;
const Passes: any = new Proxy(({ children }: { children?: React.ReactNode }): React.ReactElement => <>{children}</>, {
  get: (shown, name) => (typeof name !== 'string' || NOT_A_SERVICE.test(name) ? Reflect.get(shown, name) : quiet),
});
const quietModule = (own: Record<string, unknown>): object => new Proxy({ __esModule: true, ...own }, {
  get: (known: Record<string, unknown>, name) => {
    if (typeof name !== 'string' || name in known) return known[name as string];
    return name === 'default' || /^[A-Z][a-z]/.test(name) ? Passes : quiet;
  },
});

const seen: { sheet?: any; plan?: any; push?: any } = {};
let waiting: (() => void)[] = [];
const user = { id: 'me' };
const profile = { id: 'me', has_completed_onboarding: true, onboarding_step: 99, setup_deferred_at: null };
const state = new Proxy({
  isAuthenticated: true, isLoadingAuth: false, _hasHydrated: true, user, profile, currentPage: 'home',
  showOnboardingFlow: false, hasCompletedOnboarding: true, viewingFriendProfileId: null,
  showPreferences: false, showCollabPreferences: false, showAccountSettings: false, showShareModal: false,
} as Record<string, unknown>, { get: (known, name) => (name in known ? known[name as string] : quiet) });

/** What the shell needs answered for real, by the end of the path. */
const OWN: Record<string, Record<string, unknown>> = {
  AppStateManager: { useAppState: () => state },
  useAppLayout: { useAppLayout: () => ({ insets: { top: 0, bottom: 0 }, bottomNavContentHeight: 0 }) },
  appStore: { useAppStore: (pick: (s: object) => unknown) => pick(state) },
  nativeSurfaceStore: {
    useNativeSurfaceStore: () => false,
    useRetainedWhilePresented: () => false,
    runAfterClosingWindowsGone: (then: () => void) => { waiting.push(then); },
  },
  usePushTaps: { usePushTaps: (options: object) => { seen.push = options; return { openNotification: quiet }; } },
  usePostExperienceCheck: { usePostExperienceCheck: () => ({ pendingReview: null, showReviewModal: false }) },
  useNotifications: { useNotifications: () => ({ unreadCount: 0 }) },
  NotificationsSheet: { default: (props: object) => { seen.sheet = props; return null; } },
  CustomPaywallScreen: { CustomPaywallScreen: (props: object) => { seen.plan = props; return null; } },
  'async-storage': { default: quiet },
  '@sentry/react-native': { wrap: (Screen: unknown) => Screen },
  'expo-router': { useLocalSearchParams: () => ({}) },
  responsive: { s: Number, vs: Number, ms: Number },
};

const app = resolve(__dirname, '../../..');
function quieten(file: string): void {
  const source = readFileSync(resolve(app, file), 'utf8').replace(/^import type [^;]*;/gm, '');
  for (const [, from] of source.matchAll(/(?:^(?:import|\} from|import [^;]*? from)\s*|(?:import|require)\()['"]([^'"]+)['"]/gm)) {
    if (from === 'react' || from === 'react-native' || from.endsWith('/HomePage')) continue;
    const id = from.startsWith('.') ? resolve(app, dirname(file), from) : from;
    const own = OWN[from] ?? OWN[from.split('/').pop() as string] ?? {};
    jest.doMock(id, () => quietModule(own), { virtual: true });
  }
}

let tree: import('react-test-renderer').ReactTestRenderer;
beforeAll(async () => {
  quieten('app/index.tsx');
  quieten('src/components/HomePage.tsx');
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  const Shell = require('../../../app/index').default as React.ComponentType;
  await act(async () => { tree = TestRenderer.create(<Shell />); });
}, 60_000);
beforeEach(() => { waiting = []; });
afterAll(async () => { await act(async () => { tree?.unmount(); }); });

it('from the bell: the list closes, and the plan page opens once its window has gone', async () => {
  expect(seen.sheet.visible).toBe(false);
  await act(async () => { tree.root.findAll((n) => typeof n.props.onOpenNotifications === 'function')[0].props.onOpenNotifications(); });
  expect(seen.sheet.visible).toBe(true);
  expect(seen.plan).toBeUndefined();

  await act(async () => { seen.sheet.onOpenPairingPlan(); });
  expect(seen.sheet.visible).toBe(false);
  expect(seen.plan).toBeUndefined();
  expect(waiting).toHaveLength(1);
  await act(async () => { waiting[0](); });
  expect(seen.plan).toMatchObject({ isVisible: true, feature: 'pairing', userId: 'me' });

  await act(async () => { seen.plan.onClose(); });
  seen.plan = undefined;
});

it('from a push: the same page', async () => {
  await act(async () => { seen.push.openPairingPlan(); });
  expect(seen.plan).toMatchObject({ isVisible: true, feature: 'pairing', userId: 'me' });
});
