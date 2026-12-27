// MINGLA-INVARIANT: I-4931-ONE-ACCEPT-ONE-ALERT | issue #4931 | Every place that accepts a friend or pair request goes through its service, which also tells the asker.
/**
 * #4931 — accepting tells the asker once, from the bell, a push and the friends screen alike.
 *
 * FAILS-ON-REVERT: give the bell its own accept call again, or take the sender out of a service.
 * Runs under app-mobile/jest.issue2774.render.cjs.
 */
import React from 'react';
import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { createFakeInbox, fakeRow } from '../../test/fakeInbox';

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require('react-test-renderer') as typeof import('react-test-renderer');
const { act } = TestRenderer;
Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });

let mockInbox = createFakeInbox();
const mockInvoke = jest.fn();
const mockJoined = jest.fn();
jest.mock('../../services/supabase', () => ({
  get supabase() { return mockInbox.supabase; },
  trackedInvoke: (...a: unknown[]) => mockInvoke(...a),
}));
jest.mock('expo-haptics', () => ({ notificationAsync: jest.fn(async () => undefined), NotificationFeedbackType: { Success: 'success' } }));
jest.mock('../../services/mixpanelService', () => ({ mixpanelService: new Proxy({}, { get: () => () => undefined }) }));
jest.mock('../../services/appsFlyerService', () => ({ logAppsFlyerEvent: jest.fn() }));
jest.mock('../../services/oneSignalService', () => ({ clearNotificationBadge: jest.fn() }));
jest.mock('../../services/sessionUser', () => ({ getSessionUser: async () => ({ data: { user: { id: 'me' } } }) }));
jest.mock('../../services/blockService', () => ({ blockService: {} }));
jest.mock('../../services/profileAccessService', () => ({ resolvePerson: jest.fn() }));
jest.mock('../../services/collaborationInviteService', () => ({ acceptCollaborationInvite: (...a: unknown[]) => mockJoined(...a) }));
jest.mock('../../store/appStore', () => ({ useAppStore: (pick: (s: unknown) => unknown) => pick({ user: { id: 'me' } }) }));
jest.mock('../useFriendsQuery', () => ({
  friendsKeys: { all: ['friends'], requests: () => ['friends', 'requests'] },
  useFriendsList: () => ({}), useFriendRequests: () => ({}), useBlockedUsers: () => ({}),
}));

import { useNotifications } from '../useNotifications';
import { useFriends } from '../useFriends';
import { useAcceptPairRequest } from '../usePairings';
import { acceptPairRequest } from '../../services/pairingService';

let on: { bell: ReturnType<typeof useNotifications>; friends: ReturnType<typeof useFriends>; pair: ReturnType<typeof useAcceptPairRequest> };
let mounted: import('react-test-renderer').ReactTestRenderer;
let warn: jest.SpyInstance;
function Probe(): null {
  on = { bell: useNotifications('me'), friends: useFriends(), pair: useAcceptPairRequest() };
  return null;
}
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)); });
const told = () => mockInvoke.mock.calls.map(([name, { body }]) => [name, body]);
const quietly = (work: () => Promise<unknown>) => work().catch(() => undefined);

beforeEach(async () => {
  mockInbox = createFakeInbox();
  mockInbox.seed([
    fakeRow({ id: 'f', type: 'friend_request_received', related_id: 'req' }),
    fakeRow({ id: 'p', type: 'pair_request_received', related_id: 'req' }),
    fakeRow({ id: 'c', type: 'collaboration_invite_received', related_id: 'req' }),
  ]);
  // As the server does: the first accept wins, the next is refused.
  const pending = { friend: true, pair: true };
  mockInbox.rpcOverrides.accept_friend_request_atomic = () => {
    if (!pending.friend) return { data: { success: false, error: 'already processed' }, error: null };
    pending.friend = false;
    mockInbox.set('f', { type: 'friend_request_settled', is_read: true });
    return { data: {
      success: true, sender_id: 'ada', receiver_id: 'me',
      revealed_invite_ids: [{ id: 'i1', session_id: 's1', inviter_id: 'ada', invited_user_id: 'me', session_name: 'Dinner' }],
      revealed_pair_request_ids: [{ id: 'theirs', sender_id: 'ada', receiver_id: 'me' }, { id: 'mine', sender_id: 'me', receiver_id: 'ada' }],
    }, error: null };
  };
  mockInbox.rpcOverrides.accept_pair_request_atomic = () => {
    if (!pending.pair) return { data: null, error: { message: 'no longer pending' } };
    pending.pair = false;
    mockInbox.set('p', { type: 'pair_request_settled', is_read: true });
    return { data: { pairing_id: 'x', paired_with_user_id: 'ada' }, error: null };
  };
  mockInvoke.mockReset().mockResolvedValue({ data: {}, error: null });
  mockJoined.mockReset().mockResolvedValue({ success: true, sessionId: 's1', sessionName: 'Dinner' });
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await act(async () => { mounted = TestRenderer.create(<QueryClientProvider client={client}><Probe /></QueryClientProvider>); });
  await settle();
});
afterEach(async () => {
  await act(async () => { mounted.unmount(); });
  warn.mockRestore();
});

const FRIEND = [
  ['send-friend-accepted-notification', { accepterId: 'me', senderId: 'ada', requestId: 'req' }],
  ['send-collaboration-invite', { inviterId: 'ada', invitedUserId: 'me', sessionId: 's1', sessionName: 'Dinner', inviteId: 'i1' }],
  ['notify-pair-request-visible', { pairRequestId: 'mine' }],
];
const PAIR = [['send-pair-accepted-notification', { accepterId: 'me', senderId: 'ada', requestId: 'req' }]];
const places: [string, () => Promise<unknown>, unknown[]][] = [
  ['a friend, in the bell', () => on.bell.acceptFriendRequest('req', 'f'), FRIEND],
  ['a friend, on the friends screen or from a push', () => on.friends.acceptFriendRequest('req'), FRIEND],
  ['a pair, in the bell', () => on.bell.acceptPairRequest('req', 'p'), PAIR],
  ['a pair, on the friends screen', () => on.pair.mutateAsync('req'), PAIR],
  ['a pair, from a push', () => acceptPairRequest('req'), PAIR],
];

describe('#4931 accepting tells the asker', () => {
  it.each(places)('%s: one alert, and a double tap adds none', async (_place, accept, alerts) => {
    await act(async () => { await Promise.all([quietly(accept), quietly(accept)]); });
    await settle();
    await act(async () => { await quietly(accept); });
    await settle();
    expect(told()).toEqual(alerts);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(places)('%s: a refused alert is logged and the answer stands', async (_place, accept, alerts) => {
    mockInvoke.mockResolvedValue({ data: null, error: new Error('503') });
    await act(async () => { await accept(); });
    await settle();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(String((alerts[0] as unknown[])[0])), expect.objectContaining({ message: '503' }));
  });

  it('a refused accept tells nobody, and declining is silent', async () => {
    mockInbox.rpcOverrides.accept_friend_request_atomic = () => ({ data: { success: false, error: 'gone' }, error: null });
    await act(async () => { await quietly(() => on.bell.acceptFriendRequest('req', 'f')); });
    await act(async () => { await quietly(() => on.bell.declineFriendRequest('req', 'f')); await quietly(() => on.bell.declinePairRequest('req', 'p')); });
    await settle();
    expect(told()).toEqual([]);
  });

  it('a plan in the bell joins through the shared service, once', async () => {
    await act(async () => {
      await Promise.all([quietly(() => on.bell.acceptCollaborationInvite('req', 'c')), quietly(() => on.bell.acceptCollaborationInvite('req', 'c'))]);
    });
    expect(mockJoined.mock.calls).toEqual([[{ userId: 'me', inviteId: 'req' }]]);
  });

  it('no other file accepts a request or tells the asker by itself', () => {
    const app = join(__dirname, '../../..');
    const files = ['src', 'app'].flatMap((dir) => readdirSync(join(app, dir), { recursive: true, withFileTypes: true }))
      .filter((f) => f.isFile() && /\.tsx?$/.test(f.name) && !/__tests__/.test(f.parentPath))
      .map((f) => relative(app, join(f.parentPath, f.name)));
    const having = (call: RegExp) => files.filter((f) => call.test(readFileSync(join(app, f), 'utf8'))).sort();
    expect(having(/rpc\(\s*['"]accept_friend_request_atomic/)).toEqual(['src/services/friendsService.ts']);
    expect(having(/rpc\(\s*['"]accept_pair_request_atomic/)).toEqual(['src/services/pairingService.ts']);
    expect(having(/\(\s*['"]send-pair-accepted-notification/)).toEqual(['src/services/pairingService.ts']);
    // The second is a friend's share link, which makes the friendship in its own claim.
    expect(having(/\(\s*['"]send-friend-accepted-notification/)).toEqual(['src/services/friendsService.ts', 'src/services/pendingFriendInvite.ts']);
  });
});
