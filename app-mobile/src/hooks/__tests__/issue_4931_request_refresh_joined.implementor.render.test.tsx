/**
 * #4931 with #4943 B11 — the bell's own cache writers and the hook that re-reads
 * friend and pair requests agree: a request that arrives or settles is noticed.
 * Undo either side (another cache key, another row shape) and this fails.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs.
 */
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { createFakeInbox, fakeRow, type FakeRow } from '../../test/fakeInbox';

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require('react-test-renderer') as typeof import('react-test-renderer');
const { act } = TestRenderer;

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });

const mockInbox = createFakeInbox();
jest.mock('../../services/supabase', () => ({
  get supabase() { return mockInbox.supabase; },
  trackedInvoke: jest.fn(async () => ({ data: null, error: null })),
}));
jest.mock('expo-haptics', () => ({
  notificationAsync: jest.fn(async () => undefined),
  NotificationFeedbackType: { Success: 'success' },
}));
jest.mock('../../services/mixpanelService', () => ({ mixpanelService: {} }));
jest.mock('../../services/oneSignalService', () => ({ clearNotificationBadge: jest.fn() }));
jest.mock('../useFriendsQuery', () => ({
  friendsKeys: { requests: (userId: string) => ['friends', 'requests', userId] },
}));
jest.mock('../usePairings', () => ({
  pairingKeys: { prefix: ['pairings'], incomingHidden: (userId: string) => ['pairings', 'incoming-hidden', userId] },
}));

import { patchNotificationsInCache, upsertNotificationsInCache } from '../useNotifications';
import { useRequestNotificationRefresh } from '../useRequestNotificationRefresh';

type Rows = Parameters<typeof upsertNotificationsInCache>[2];
const rowsOf = (...rows: FakeRow[]): Rows => rows as unknown as Rows;

function Probe(): null {
  useRequestNotificationRefresh('me');
  return null;
}

describe('#4931 the bell and the request lists', () => {
  it('a live request, and the same request settled, re-read the request lists; news and Host rows do not', async () => {
    const client = new QueryClient();
    const refreshed: string[] = [];
    jest.spyOn(client, 'invalidateQueries').mockImplementation(((filters: { queryKey: string[] }) => {
      refreshed.push(filters.queryKey.join('/'));
      return Promise.resolve();
    }) as never);
    // The list has been read: live rows join a read list and never make one.
    client.setQueryData(['notifications', 'me'], rowsOf(fakeRow({ id: 'a', type: 'new_message' })));

    let mounted!: import('react-test-renderer').ReactTestRenderer;
    await act(async () => {
      mounted = TestRenderer.create(<QueryClientProvider client={client}><Probe /></QueryClientProvider>);
    });

    const friend = fakeRow({ id: 'f', type: 'friend_request_received' });
    upsertNotificationsInCache(client, 'me', rowsOf(friend));
    expect(refreshed).toEqual(['friends/requests/me', 'pairings/incoming-hidden/me']);

    refreshed.length = 0;
    patchNotificationsInCache(client, 'me', rowsOf({ ...friend, type: 'friend_request_settled' }));
    expect(refreshed).toContain('friends/requests/me');

    refreshed.length = 0;
    upsertNotificationsInCache(client, 'me', rowsOf(fakeRow({ id: 'p', type: 'pair_request_received' })));
    expect(refreshed).toEqual(['pairings']);

    refreshed.length = 0;
    upsertNotificationsInCache(client, 'me', rowsOf(fakeRow({ id: 'm', type: 'new_message' })));
    expect(refreshed).toEqual([]);

    act(() => mounted.unmount());
    client.clear();
  });
});
