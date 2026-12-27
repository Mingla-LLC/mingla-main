/**
 * #4931 S-2 — Accept on a pair push at the free limit: the plan page the Friends
 * screen opens, no "Try again" words, and the request stays waiting. When the
 * other person's plan is full it says so and opens the request. Any other fault
 * keeps the old words.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs.
 */
import React from 'react';

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require('react-test-renderer') as typeof import('react-test-renderer');
const { act } = TestRenderer;
Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });

let mockTap: (data: Record<string, unknown>, actionId: string | null) => void;
const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn() };
const mockOpen = jest.fn();
jest.mock('expo-router', () => ({ router: { canGoBack: () => false, dismissAll: jest.fn() } }));
jest.mock('../../../i18n', () => ({ __esModule: true, default: { t: (key: string, o?: { name?: string }) => (o?.name ? `${key} ${o.name}` : key) } }));
jest.mock('../../../components/ui/Toast', () => ({ get toastManager() { return mockToast; } }));
jest.mock('../../../store/nativeSurfaceStore', () => ({ runAfterClosingWindowsGone: (then: () => void) => then() }));
jest.mock('../../mixpanelService', () => ({ mixpanelService: { track: jest.fn() } }));
jest.mock('../../supabase', () => ({ supabase: { rpc: async () => ({ error: null }) } }));
jest.mock('../../oneSignalService', () => ({
  onNotificationClicked: (run: typeof mockTap) => { mockTap = run; return () => undefined; },
  onForegroundNotification: () => () => undefined,
}));
jest.mock('../../deepLinkService', () => ({
  executeDeepLink: (...a: unknown[]) => mockOpen(...a),
  parseDeepLink: () => null,
  typeFallbackDestination: () => null,
}));
jest.mock('../pushRuntime', () => ({
  heldTaps: { hold: jest.fn(), rememberPerson: jest.fn(), take: async () => null },
  pushRegistration: { setUser: jest.fn() },
  startPushRegistration: jest.fn(),
}));

import { usePushTaps } from '../usePushTaps';

const planPage = jest.fn();
const closeShell = jest.fn();
let refusal: Error;
const no = async (): Promise<void> => { throw refusal; };
const actions = { acceptFriend: no, declineFriend: no, acceptPair: no, declinePair: no, acceptPlanInvite: no, declinePlanInvite: no };
function Probe(): null {
  usePushTaps({ userId: 'me', ready: true, handlers: {} as never, closeShell, actions, openPairingPlan: planPage });
  return null;
}
const limit = (limitedUserId: string | null): Error => Object.assign(new Error('pairing_limit_reached'), { limitedUserId });

async function accept(error: Error): Promise<void> {
  refusal = error;
  let tree!: import('react-test-renderer').ReactTestRenderer;
  await act(async () => { tree = TestRenderer.create(<Probe />); });
  await act(async () => {
    mockTap({ type: 'pair_request_received', requestId: 'req' }, 'accept');
    await new Promise((done) => setTimeout(done, 10));
  });
  await act(async () => { tree.unmount(); });
}
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

it.each([['named', 'me'], ['not named', null]])('this person’s own limit (%s): the plan page, over a clear screen, and no error', async (_how, who) => {
  await accept(limit(who));
  expect(closeShell).toHaveBeenCalledTimes(1);
  expect(planPage).toHaveBeenCalledTimes(1);
  expect(mockToast.error).not.toHaveBeenCalled();
  expect(mockToast.success).not.toHaveBeenCalled();
  expect(mockOpen).not.toHaveBeenCalled();
});

it('the other person’s limit: says it waits on them and opens the request', async () => {
  await accept(limit('ada'));
  expect(planPage).not.toHaveBeenCalled();
  expect(mockToast.info).toHaveBeenCalledWith('connections:fs_friends_pair_waiting connections:af_this_friend');
  expect(mockToast.error).not.toHaveBeenCalled();
  expect(mockOpen).toHaveBeenCalledTimes(1);
});

it('any other fault: the old words, and the request opens', async () => {
  await accept(new Error('network'));
  expect(planPage).not.toHaveBeenCalled();
  expect(mockToast.error).toHaveBeenCalledWith('notifications:push.action_failed');
  expect(mockOpen).toHaveBeenCalledTimes(1);
});
