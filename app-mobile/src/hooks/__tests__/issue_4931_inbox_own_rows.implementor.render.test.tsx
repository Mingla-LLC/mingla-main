/**
 * #4931 — what the Explorer bell may do to the notifications table.
 *
 *   - Clear read, mark all read and removing one row never touch a Host row.
 *   - A request whose Accept fails stays; Try again works.
 *   - Two fast taps on Accept send one answer.
 *   - An answer that went through, here or elsewhere, ends as the settled row.
 *   - Undo brings back exactly what was removed; a refresh that started before
 *     a removal can't bring the row back.
 *   - Live rows of the Host app never appear here, and news never counts.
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

let mockInbox = createFakeInbox();
jest.mock('../../services/supabase', () => ({
  get supabase() { return mockInbox.supabase; },
  trackedInvoke: jest.fn(async () => ({ data: null, error: null })),
}));
jest.mock('expo-haptics', () => ({
  notificationAsync: jest.fn(async () => undefined),
  NotificationFeedbackType: { Success: 'success' },
}));
jest.mock('../../services/mixpanelService', () => ({
  mixpanelService: {
    trackFriendRequestAccepted: jest.fn(),
    trackPairRequestAccepted: jest.fn(),
    trackCollaborationSessionJoined: jest.fn(),
  },
}));
jest.mock('../../services/oneSignalService', () => ({ clearNotificationBadge: jest.fn() }));

import { notificationKeys, useNotifications, type UseNotificationsReturn } from '../useNotifications';

let api: UseNotificationsReturn;
let client: QueryClient;
let mounted: import('react-test-renderer').ReactTestRenderer | null = null;

function Probe(): null {
  api = useNotifications('me');
  return null;
}

const flush = async (): Promise<void> => {
  await act(async () => { await new Promise((done) => setTimeout(done, 10)); });
};

async function open(rows: FakeRow[]): Promise<void> {
  mockInbox = createFakeInbox();
  mockInbox.seed(rows);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await act(async () => {
    mounted = TestRenderer.create(<QueryClientProvider client={client}><Probe /></QueryClientProvider>);
  });
  await flush();
}

const shown = (): string[] => api.notifications.map((n) => n.id);
const at = (minute: number): string => `2026-12-24T10:${String(minute).padStart(2, '0')}:00.000Z`;
const host = (id: string, over: Partial<FakeRow> = {}): FakeRow =>
  fakeRow({ id, type: 'business.order_paid', ...over });
const request = (id: string, over: Partial<FakeRow> = {}): FakeRow =>
  fakeRow({ id, type: 'friend_request_received', related_id: `req-${id}`, data: { requestId: `req-${id}` }, ...over });

afterEach(async () => {
  await act(async () => { mounted?.unmount(); });
  mounted = null;
  client?.clear();
  jest.clearAllMocks();
});

describe('#4931 each app touches only its own rows', () => {
  it('Clear read removes the read Explorer rows and leaves every Host row as it was', async () => {
    const hostRows = [host('h1', { is_read: true, read_at: 'x' }), host('h2')];
    await open([fakeRow({ id: 'a', is_read: true, read_at: 'x' }), fakeRow({ id: 'b' }), ...hostRows]);
    await act(async () => { await api.clearRead().settled; });
    await flush();
    expect(mockInbox.row('h1')).toEqual(hostRows[0]);
    expect(mockInbox.row('h2')).toEqual(hostRows[1]);
    expect(mockInbox.row('a')?.deleted_at).toBe('now');
    expect(shown()).toEqual(['b']);
  });

  it('Mark all read leaves every Host row unread', async () => {
    await open([fakeRow({ id: 'a' }), host('h1')]);
    await act(async () => { await api.markAllAsRead(); });
    await flush();
    expect(mockInbox.row('h1')?.is_read).toBe(false);
    expect(mockInbox.row('a')?.is_read).toBe(true);
    expect(api.unreadCount).toBe(0);
  });

  it('nothing in the hook writes to the table directly', async () => {
    await open([fakeRow({ id: 'a' }), fakeRow({ id: 'b', is_read: true }), request('r')]);
    await act(async () => {
      await api.markAsRead('a');
      await api.removeNotifications(['b']).settled;
      await api.markAllAsRead();
      await api.clearRead().settled;
    });
    expect(mockInbox.directWrites.filter((w) => w.table === 'notifications')).toEqual([]);
  });

  it('a live Host row never appears in the Explorer list', async () => {
    await open([fakeRow({ id: 'a' })]);
    await act(async () => { mockInbox.live('INSERT', host('h9')); });
    await flush();
    expect(shown()).toEqual(['a']);
    expect(api.unreadCount).toBe(1);
  });
});

describe('#4931 answering a request', () => {
  it('a failed Accept keeps the request, says so, and Try again works', async () => {
    await open([request('r')]);
    mockInbox.rpcOverrides.accept_friend_request_atomic = () => ({ data: null, error: { message: 'network' } });
    let failed: unknown = null;
    await act(async () => {
      try { await api.acceptFriendRequest('req-r', 'r'); } catch (e) { failed = e; }
    });
    await flush();
    expect(shown()).toEqual(['r']);
    expect(mockInbox.row('r')?.deleted_at).toBeNull();
    expect(failed).not.toBeNull();

    mockInbox.rpcOverrides.accept_friend_request_atomic = () => {
      mockInbox.set('r', { type: 'friend_request_settled', is_read: true, data: { outcome: 'accepted', name: 'Ada' } });
      return { data: null, error: null };
    };
    await act(async () => { await api.acceptFriendRequest('req-r', 'r'); });
    await flush();
    expect(api.notifications[0]).toMatchObject({ id: 'r', type: 'friend_request_settled' });
  });

  it('two fast taps send one answer, and Decline is locked while Accept is on its way', async () => {
    await open([request('r')]);
    await act(async () => {
      await Promise.all([
        api.acceptFriendRequest('req-r', 'r'),
        api.acceptFriendRequest('req-r', 'r'),
        api.declineFriendRequest('req-r', 'r'),
      ]);
    });
    expect(mockInbox.rpcCalls.filter((c) => c.name === 'accept_friend_request_atomic')).toHaveLength(1);
    expect(mockInbox.directWrites).toEqual([]);
  });

  it('answered elsewhere: the settled result shows, not an error', async () => {
    await open([request('r')]);
    mockInbox.set('r', { type: 'friend_request_settled', is_read: true, data: { outcome: 'declined' } });
    mockInbox.rpcOverrides.accept_friend_request_atomic = () => ({ data: null, error: { message: 'not pending' } });
    await act(async () => { await api.acceptFriendRequest('req-r', 'r'); });
    await flush();
    expect(api.notifications[0]).toMatchObject({ type: 'friend_request_settled', data: { outcome: 'declined' } });
  });

  it('withdrawn meanwhile: the row goes, with no error', async () => {
    await open([request('r')]);
    mockInbox.drop('r');
    mockInbox.rpcOverrides.accept_friend_request_atomic = () => ({ data: null, error: { message: 'not found' } });
    await act(async () => { await api.acceptFriendRequest('req-r', 'r'); });
    await flush();
    expect(shown()).toEqual([]);
  });

  it('Clear read leaves a request that still waits, even after it was opened', async () => {
    await open([request('r', { is_read: true, read_at: 'x' }), fakeRow({ id: 'a', is_read: true, read_at: 'x' })]);
    await act(async () => { await api.clearRead().settled; });
    await flush();
    expect(shown()).toEqual(['r']);
  });
});

describe('#4931 removing and Undo', () => {
  it('Undo brings back exactly what was removed', async () => {
    await open([
      fakeRow({ id: 'a', is_read: true, read_at: 'x', created_at: at(3) }),
      fakeRow({ id: 'b', created_at: at(2) }),
      fakeRow({ id: 'c', is_read: true, read_at: 'x', created_at: at(1) }),
    ]);
    const before = api.notifications;
    const removal: { current: ReturnType<UseNotificationsReturn['clearRead']> | null } = { current: null };
    await act(async () => { removal.current = api.clearRead(); await removal.current.settled; });
    await flush();
    expect(shown()).toEqual(['b']);
    await act(async () => { await removal.current?.undo(); });
    await flush();
    expect(shown()).toEqual(['a', 'b', 'c']);
    expect(api.notifications).toEqual(before);
    expect(mockInbox.row('a')?.deleted_at).toBeNull();
  });

  it('a list read that started before the removal cannot bring the row back', async () => {
    await open([fakeRow({ id: 'a' }), fakeRow({ id: 'b', created_at: at(1) })]);
    const release = mockInbox.holdReads();
    let refreshed: Promise<void> = Promise.resolve();
    await act(async () => { refreshed = api.refresh(); });
    await act(async () => { await api.removeNotifications(['a']).settled; });
    await act(async () => { release(); await refreshed; });
    await flush();
    expect(shown()).toEqual(['b']);
  });

  it('a list read that started before a live row arrived does not lose it', async () => {
    await open([fakeRow({ id: 'a' })]);
    const release = mockInbox.holdReads();
    let refreshed: Promise<void> = Promise.resolve();
    await act(async () => { refreshed = api.refresh(); });
    await act(async () => { mockInbox.live('INSERT', fakeRow({ id: 'new', created_at: at(9) })); });
    await act(async () => { release(); await refreshed; });
    await flush();
    expect(shown()).toEqual(['new', 'a']);
  });

  it('a failed removal puts the row back and reports it', async () => {
    await open([fakeRow({ id: 'a' })]);
    mockInbox.rpcOverrides.inbox_remove_v1 = () => ({ data: null, error: { message: 'down' } });
    let result: { ok: boolean } = { ok: true };
    await act(async () => { result = await api.removeNotifications(['a']).settled; });
    await flush();
    expect(result.ok).toBe(false);
    expect(shown()).toEqual(['a']);
  });

  it('removed on another device: the row leaves; restored there: it returns', async () => {
    await open([fakeRow({ id: 'a', created_at: at(2) }), fakeRow({ id: 'b', created_at: at(1) })]);
    const row = mockInbox.row('b') as FakeRow;
    await act(async () => { mockInbox.live('UPDATE', { ...row, deleted_at: 'now' }); });
    await flush();
    expect(shown()).toEqual(['a']);
    await act(async () => { mockInbox.live('UPDATE', { ...row, deleted_at: null }); });
    await flush();
    expect(shown()).toEqual(['a', 'b']);
  });
});

describe('#4931 what counts, and what loads', () => {
  it('50 unread Mingla updates and one unread ticket count as 1', async () => {
    const news = Array.from({ length: 50 }, (_, i) =>
      fakeRow({ id: `n${i}`, type: 'mingla_updates', stack: 'mingla_news', created_at: at(i) }));
    await open([...news, fakeRow({ id: 'ticket', created_at: '2026-12-01T00:00:00.000Z' })]);
    expect(api.unreadCount).toBe(1);
    expect(shown()).toEqual(['ticket']);
    expect(api.news).toHaveLength(20);
  });

  it('the stack column decides, not the kind: an important update and a custom alert are ordinary rows', async () => {
    await open([
      fakeRow({ id: 'important', type: 'mingla_updates', stack: null, created_at: at(2) }),
      fakeRow({ id: 'alert', type: 'custom_alert', stack: null, created_at: at(1) }),
    ]);
    expect(shown()).toEqual(['important', 'alert']);
    expect(api.unreadCount).toBe(2);
    expect(api.news).toEqual([]);
  });

  it('live news goes to its own list and does not change the count', async () => {
    await open([fakeRow({ id: 'a' })]);
    await act(async () => {
      mockInbox.live('INSERT', fakeRow({ id: 'n', type: 'mingla_updates', stack: 'mingla_news' }));
    });
    await flush();
    expect(shown()).toEqual(['a']);
    expect(api.news.map((n) => n.id)).toEqual(['n']);
    expect(api.unreadCount).toBe(1);
  });

  it('the main key stays a flat array, and paging adds 50 at a time without a gap', async () => {
    const many = Array.from({ length: 120 }, (_, i) =>
      fakeRow({ id: `r${String(i).padStart(3, '0')}`, created_at: at(Math.floor(i / 3)) }));
    await open(many);
    expect(shown()).toHaveLength(50);
    await act(async () => { await Promise.all([api.loadMore(), api.loadMore()]); });
    await flush();
    expect(shown()).toHaveLength(100);
    await act(async () => { await api.loadMore(); });
    await flush();
    expect(new Set(shown()).size).toBe(120);
    expect(api.hasMore).toBe(false);
    expect(Array.isArray(client.getQueryData(notificationKeys.all('me')))).toBe(true);
    await act(async () => { await api.refresh(); });
    await flush();
    expect(shown()).toHaveLength(120);
  });

  it('an old request still waiting loads with the first page', async () => {
    const many = Array.from({ length: 60 }, (_, i) => fakeRow({ id: `r${i}`, created_at: at(i % 60) }));
    await open([...many, request('old', { created_at: '2026-10-01T00:00:00.000Z', is_read: true })]);
    expect(shown()).toContain('old');
  });
});
