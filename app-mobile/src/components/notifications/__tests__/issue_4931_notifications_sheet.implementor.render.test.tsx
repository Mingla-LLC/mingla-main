/**
 * #4931 — the Explorer notifications list on screen, over a fake inbox table.
 *
 *   - The first tap opens a row in place and marks it read. It never removes it.
 *   - The button and the second tap open the screen the push would open.
 *   - Accept that fails keeps the request and offers Try again.
 *   - A pair accepted at the free limit opens the plan page; the request waits.
 *   - Android's Back with the menu open closes the menu, not the list.
 *   - Removing shows Undo; a failed removal brings the row back.
 *   - Nothing on the list is cut, and every control says what it is.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs.
 */
import React from 'react';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';

import { createFakeInbox, fakeRow, type FakeRow } from '../../../test/fakeInbox';

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require('react-test-renderer') as typeof import('react-test-renderer');
const { act } = TestRenderer;
type Node = import('react-test-renderer').ReactTestInstance;

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });

let mockInbox = createFakeInbox();
let mockOnline = true;
let mockFontScale = 1;
jest.mock('../../../services/supabase', () => ({
  get supabase() { return mockInbox.supabase; },
  trackedInvoke: jest.fn(async () => ({ data: null, error: null })),
}));
jest.mock('expo-haptics', () => ({
  notificationAsync: jest.fn(async () => undefined),
  NotificationFeedbackType: { Success: 'success' },
}));
jest.mock('../../../services/mixpanelService', () => ({
  mixpanelService: { trackFriendRequestAccepted: jest.fn(), trackPairRequestAccepted: jest.fn(), trackCollaborationSessionJoined: jest.fn() },
}));
jest.mock('../../../services/oneSignalService', () => ({ clearNotificationBadge: jest.fn() }));
jest.mock('@react-native-community/netinfo', () => ({ useNetInfo: () => ({ isConnected: mockOnline }) }), { virtual: true });
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }) }));
jest.mock('react-native-reanimated', () => {
  const RN = jest.requireActual('react-native');
  return {
    __esModule: true,
    default: { View: RN.View },
    Easing: { bezier: () => 0 },
    runOnJS: (fn: unknown) => fn,
    useAnimatedStyle: (make: () => unknown) => make(),
    useSharedValue: (value: unknown) => jest.requireActual('react').useRef({ value }).current,
    withTiming: (value: unknown) => value,
  };
});
/** The last swipe each row registered, by render order, so a test can drag it. */
const mockPans: Record<string, (event: { translationX: number }) => void>[] = [];
jest.mock('react-native-gesture-handler', () => ({
  Gesture: {
    Pan: () => {
      const pan: Record<string, unknown> = {};
      for (const name of ['enabled', 'activeOffsetX', 'failOffsetY', 'onUpdate', 'onEnd']) {
        pan[name] = (value: unknown) => { pan[`_${name}`] = value; return pan; };
      }
      mockPans.push(pan as never);
      return pan;
    },
  },
  GestureDetector: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('../../ui/Icon', () => ({ Icon: () => null }));
jest.mock('../../../hooks/useA11yPreferences', () => ({ useA11yPreferences: () => ({ reduceMotion: true, reduceTransparency: false }) }));
let mockBack: (() => boolean) | undefined;
jest.mock('../../ui/BaseBottomSheet', () => ({
  BaseBottomSheet: ({ header, children, overlay, scrollProps, onBack }: Record<string, any>) => {
    mockBack = onBack;
    const R = jest.requireActual('react');
    return R.createElement(R.Fragment, null, header, children,
      ...(scrollProps?.sections ?? []).map((section: any) => R.createElement(R.Fragment, { key: section.name },
        scrollProps.renderSectionHeader({ section }),
        ...section.data.map((item: any, index: number) =>
          R.createElement(R.Fragment, { key: item.id }, scrollProps.renderItem({ item, index, section }))))),
      overlay);
  },
}));
jest.mock('react-i18next', () => {
  const words = jest.requireActual('../../../i18n/locales/en/notifications.json');
  const t = (key: string, options: Record<string, unknown> = {}): string => {
    const [ns, path] = key.includes(':') ? key.split(':') : ['', key];
    if (ns !== 'notifications') return path;
    const read = (p: string) => p.split('.').reduce<any>((o, k) => o?.[k], words);
    const found = typeof options.count === 'number'
      ? read(`${path}_${options.count === 1 ? 'one' : 'other'}`) ?? read(path)
      : read(path);
    if (typeof found !== 'string') throw new Error(`no words for ${key}`);
    return found.replace(/{{(\w+)}}/g, (_m: string, k: string) => String(options[k]));
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

import { StyleSheet, Text } from 'react-native';
import NotificationsSheet from '../NotificationsSheet';
import { useNotifications } from '../../../hooks/useNotifications';
import { parseDeepLink, typeFallbackDestination } from '../../../services/deepLinkService';
import { resolvePushDestination } from '../../../services/push/pushTarget';

const resolve = (data: Record<string, unknown>) => resolvePushDestination(data, { parseDeepLink, typeFallbackDestination });
const navigate = jest.fn();
const close = jest.fn();
const settings = jest.fn();
const planPage = jest.fn();

function Host({ visible = true }: { visible?: boolean }): React.ReactElement {
  return (
    <NotificationsSheet visible={visible} onClose={close} inbox={useNotifications('me')} onNavigate={navigate} onOpenSettings={settings} onOpenPairingPlan={planPage} />
  );
}

let tree: import('react-test-renderer').ReactTestRenderer;
let client: QueryClient;
/** There is no layout here, so a measured view sits at a fixed place. */
const mockNode = (): object => ({
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  setAttribute: () => undefined,
  getBoundingClientRect: () => ({ left: 300, top: 100, x: 300, y: 100, width: 44, height: 44 }),
  nodeType: 1,
  isConnected: true,
});
const flush = async (): Promise<void> => {
  await act(async () => { await new Promise((done) => setTimeout(done, 15)); });
};
const screen = (visible = true): React.ReactElement => (
  <QueryClientProvider client={client}><Host visible={visible} /></QueryClientProvider>
);
async function open(rows: FakeRow[]): Promise<void> {
  mockInbox.seed(rows);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await act(async () => { tree = TestRenderer.create(screen(), { createNodeMock: mockNode }); });
  await flush();
}

const byId = (id: string): Node | null =>
  tree.root.findAll((n) => n.props.testID === id && typeof n.props.onPress === 'function' && n.props.accessibilityRole)[0]
  ?? tree.root.findAll((n) => n.props.testID === id)[0] ?? null;
const press = async (id: string): Promise<void> => {
  const node = byId(id);
  if (!node) throw new Error(`nothing called ${id} on screen`);
  await act(async () => { node.props.onPress(); });
  await flush();
};
const texts = (): string[] => tree.root.findAllByType(Text)
  .map((n) => [n.props.children].flat(9).join(''))
  .filter((s) => s.length > 0);
const label = (id: string): string => byId(`notification-main-${id}`)!.props.accessibilityLabel;
const iso = (minutesAgo: number): string => new Date(Date.now() - minutesAgo * 60_000).toISOString();

beforeEach(() => {
  mockInbox = createFakeInbox();
  mockOnline = true;
  mockFontScale = 1;
  mockPans.length = 0;
  jest.clearAllMocks();
  jest.spyOn(require('react-native'), 'useWindowDimensions')
    .mockImplementation(() => ({ width: 375, height: 812, scale: 3, fontScale: mockFontScale }));
});
afterEach(async () => {
  await act(async () => { tree?.unmount(); });
  client?.clear();
});

describe('#4931 a tap opens, it does not remove', () => {
  const ticket = fakeRow({
    id: 't', type: 'ticket_confirmed', title: 'Your ticket is ready', body: 'Doors open at nine. Show the code on your phone at the entrance.',
    short_line: 'Night by Harmattan', data: { order_id: 'order-1', deepLink: 'mingla://home' }, created_at: iso(5),
  });

  it('the first tap opens the row, marks it read and leaves it in the table and on screen', async () => {
    await open([ticket]);
    expect(texts()).toContain('Night by Harmattan');
    await press('notification-main-t');
    expect(navigate).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(mockInbox.row('t')).toMatchObject({ is_read: true, deleted_at: null });
    expect(texts()).toContain('Doors open at nine. Show the code on your phone at the entrance.');
    expect(texts()).not.toContain('Night by Harmattan');
    expect(byId('notification-main-t')!.props.accessibilityState.expanded).toBe(true);
  });

  it('the button is named after its screen and opens the ticket, not Home', async () => {
    await open([ticket]);
    await press('notification-main-t');
    expect(texts()).toContain('View ticket');
    await press('notification-go-t');
    expect(close).toHaveBeenCalledTimes(1);
    expect(resolve(navigate.mock.calls[0][0])).toMatchObject({ kind: 'purchase', purchaseKind: 'order', purchaseId: 'order-1' });
  });

  it('a second tap opens the same screen, and the chevron folds', async () => {
    await open([ticket]);
    await press('notification-main-t');
    await press('notification-fold-t');
    expect(byId('notification-opened-t')).toBeNull();
    await press('notification-main-t');
    await press('notification-main-t');
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('a row that only knows Home has no button, and its second tap folds it', async () => {
    await open([fakeRow({ id: 'w', type: 'weekly_digest', title: 'Your week', data: { deepLink: 'mingla://home' } })]);
    await press('notification-main-w');
    expect(byId('notification-opened-w')).not.toBeNull();
    expect(byId('notification-go-w')).toBeNull();
    await press('notification-main-w');
    expect(byId('notification-opened-w')).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('opening one row folds the other', async () => {
    await open([ticket, fakeRow({ id: 'b', created_at: iso(9) })]);
    await press('notification-main-t');
    await press('notification-main-b');
    expect(byId('notification-opened-t')).toBeNull();
    expect(byId('notification-opened-b')).not.toBeNull();
  });

  it('a chat that is gone is said in the list, which stays open', async () => {
    await open([fakeRow({ id: 'c', type: 'direct_message_received', data: { conversationId: 'gone-chat', deepLink: 'mingla://messages/gone-chat' } })]);
    await press('notification-main-c');
    await press('notification-go-c');
    expect(texts()).toContain("That chat isn't available anymore");
    expect(navigate).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });
});

describe('#4931 the row and the push open the same screen', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const cases: [string, Record<string, unknown>, Record<string, unknown>, Record<string, unknown>][] = [
    ['ticket', { type: 'order_confirmed', orderId: id }, { order_id: id }, { kind: 'purchase', purchaseId: id }],
    ['RSVP pass', { type: 'rsvp_confirmed', deepLink: `mingla://purchases/rsvp/${id}` }, { deepLink: `mingla://purchases/rsvp/${id}` }, { purchaseKind: 'rsvp' }],
    ['invitation', { type: 'brand_offering_invite', brand_slug: 'harmattan', event_slug: 'night' }, { brand_slug: 'harmattan', event_slug: 'night' }, { path: '/e/harmattan/night' }],
    ['shared card', { type: 'direct_card_message', conversationId: id, messageId: 'm1', cardId: 'c1', deepLink: `mingla://messages/${id}` }, { conversation_id: id, message_id: 'm1', card_id: 'c1', deepLink: `mingla://messages/${id}` }, { kind: 'conversation', messageId: 'm1', cardId: 'c1' }],
    ['support reply', { type: 'support.reply', deepLink: `mingla://support/${id}` }, { deepLink: `mingla://support/${id}` }, { path: `/support/${id}` }],
  ];
  it.each(cases)('%s', async (_name, push, saved, expected) => {
    const { type } = push as { type: string };
    // The push names the kind and the ids; the saved row may use the older names for them.
    mockInbox.rpcOverrides['conversations.select'] = () => ({ data: [{ id }], error: null });
    await open([fakeRow({ id: 'x', type, data: saved })]);
    await press('notification-main-x');
    await press('notification-go-x');
    const fromRow = resolve(navigate.mock.calls[0][0]);
    expect(fromRow).toMatchObject(expected);
    expect(fromRow).toEqual(resolve({ ...push, notificationId: 'x' }));
  });
});

describe('#4931 answering from the list', () => {
  const request = fakeRow({
    id: 'r', type: 'friend_request_received', title: 'Ada wants to be friends', related_id: 'req', actor_id: 'ada',
    data: { requestId: 'req', senderName: 'Ada Obi' }, created_at: iso(3),
  });

  it('a failed Accept keeps the request, says so, and Try again works', async () => {
    await open([request]);
    mockInbox.rpcOverrides.accept_friend_request_atomic = () => ({ data: null, error: { message: 'network' } });
    await press('notification-accept-r');
    expect(texts()).toEqual(expect.arrayContaining(['Ada wants to be friends', 'That didn’t go through.', 'Try again', 'Decline']));
    expect(mockInbox.row('r')?.deleted_at).toBeNull();

    mockInbox.rpcOverrides.accept_friend_request_atomic = () => {
      mockInbox.set('r', { type: 'friend_request_settled', title: 'server words', is_read: true, data: { outcome: 'accepted', name: 'Ada', deepLink: 'mingla://profile/ada' } });
      return { data: null, error: null };
    };
    await press('notification-accept-r');
    expect(texts()).toContain('You and Ada are connected');
    expect(byId('notification-accept-r')).toBeNull();
    // It keeps its place until the list opens again.
    expect(texts()).toContain('Needs you');
    await act(async () => { tree.update(screen(false)); });
    await act(async () => { tree.update(screen(true)); });
    await flush();
    expect(texts()).not.toContain('Needs you');
    expect(texts()).toContain('You and Ada are connected');
  });

  describe('a pair at the free limit', () => {
    const ME = '11111111-1111-4111-8111-111111111111';
    const pair = fakeRow({ id: 'p', type: 'pair_request_received', title: 'Ada wants to pair', related_id: 'req', actor_id: 'ada', data: { requestId: 'req', senderName: 'Ada' }, created_at: iso(3) });
    const refuse = (message: string, code = 'P0001') => {
      mockInbox.rpcOverrides.accept_pair_request_atomic = () => ({ data: null, error: { message, code } }) as never;
    };
    const waiting = (): void => {
      expect(mockInbox.row('p')).toMatchObject({ type: 'pair_request_received', deleted_at: null });
      expect(byId('notification-accept-p')!.props.accessibilityState).toMatchObject({ busy: false, disabled: false });
      expect(byId('notification-decline-p')).not.toBeNull();
      expect(texts()).not.toContain('Try again');
    };

    it('this person’s limit opens the plan page and the request stays waiting', async () => {
      await open([pair]);
      refuse('pairing_limit_reached');
      await press('notification-accept-p');
      expect(planPage).toHaveBeenCalledTimes(1);
      expect(texts()).not.toContain('That didn’t go through.');
      waiting();
    });

    it('the other person’s limit is said, with no plan page', async () => {
      await open([pair]);
      refuse(`pairing_limit_reached: ${ME}`);
      await press('notification-accept-p');
      expect(planPage).not.toHaveBeenCalled();
      expect(texts()).toContain('fs_friends_pair_waiting');
      waiting();
    });

    it('a no that will stay no is not offered again', async () => {
      await open([pair]);
      refuse('request_not_found');
      await press('notification-accept-p');
      expect(planPage).not.toHaveBeenCalled();
      expect(texts()).toContain('That didn’t go through.');
      waiting();
    });
  });

  it('two fast taps on Accept send one answer, and both buttons are locked meanwhile', async () => {
    await open([request]);
    let done: () => void = () => undefined;
    mockInbox.rpcOverrides.accept_friend_request_atomic = () =>
      new Promise((finish) => { done = () => finish({ data: null, error: null }); }) as never;
    const accept = byId('notification-accept-r')!;
    await act(async () => { accept.props.onPress(); accept.props.onPress(); });
    expect(byId('notification-accept-r')!.props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    expect(byId('notification-decline-r')!.props.disabled).toBe(true);
    expect(mockInbox.rpcCalls.filter((c) => c.name === 'accept_friend_request_atomic')).toHaveLength(1);
    await act(async () => { done(); });
    await flush();
  });

  it('a tap on the request opens the person', async () => {
    await open([request]);
    await press('notification-main-r');
    expect(resolve(navigate.mock.calls[0][0])).toEqual({ kind: 'profile', userId: 'ada' });
  });
});

describe('#4931 Android’s Back', () => {
  it('closes the open menu and nothing else; the next Back is the list’s', async () => {
    await open([fakeRow({ id: 'a', title: 'Only row' })]);
    expect(mockBack!()).toBe(false);
    await press('notifications-more');
    expect(byId('notifications-clear-read')).not.toBeNull();
    let used = false;
    await act(async () => { used = mockBack!(); });
    expect(used).toBe(true);
    expect(byId('notifications-clear-read')).toBeNull();
    expect(texts()).toContain('Only row');
    expect(close).not.toHaveBeenCalled();
    expect(mockBack!()).toBe(false);
  });
});

describe('#4931 removing', () => {
  const swipe = async (distance: number): Promise<void> => {
    const pan = mockPans[mockPans.length - 1] as unknown as { _onUpdate: (e: object) => void; _onEnd: () => void };
    await act(async () => { pan._onUpdate({ translationX: distance }); pan._onEnd(); });
    await flush();
  };

  it('a swipe past the mark removes the row; Undo brings it back', async () => {
    await open([fakeRow({ id: 'a', title: 'Only row' })]);
    await swipe(-40);
    expect(texts()).toContain('Only row');
    await swipe(-120);
    expect(mockInbox.row('a')?.deleted_at).toBe('now');
    expect(texts()).toEqual(expect.arrayContaining(['Removed', 'You’re all caught up']));
    await press('notifications-undo');
    expect(mockInbox.row('a')?.deleted_at).toBeNull();
    expect(texts()).toContain('Only row');
  });

  it('a removal that fails brings the row back and says so', async () => {
    await open([fakeRow({ id: 'a', title: 'Only row' })]);
    mockInbox.rpcOverrides.inbox_remove_v1 = () => ({ data: null, error: { message: 'no' } });
    await swipe(-120);
    expect(texts()).toEqual(expect.arrayContaining(['Only row', 'Couldn’t remove that. Try again.']));
  });

  it('Clear read counts what went, and says when there was nothing', async () => {
    await open([fakeRow({ id: 'a', is_read: true, read_at: 'x' }), fakeRow({ id: 'b', is_read: true, read_at: 'x' }), fakeRow({ id: 'c' })]);
    const openMenu = async (): Promise<void> => {
      // The test renderer has no layout, so the menu is placed by hand.
      const more = byId('notifications-more')!;
      await act(async () => { more.props.onPress(); });
      await flush();
    };
    await openMenu();
    await press('notifications-clear-read');
    expect(texts()).toContain('2 cleared');
    await openMenu();
    await press('notifications-clear-read');
    expect(texts()).toContain('Nothing read to clear');
  });
});

describe('#4931 what is on screen', () => {
  it('news is one row that never counts, opens in place and is read as one', async () => {
    const news = Array.from({ length: 3 }, (_, i) => fakeRow({
      id: `n${i}`, type: 'mingla_updates', stack: 'mingla_news', title: `News ${i}`, body: `All about ${i}`, created_at: iso(60 + i),
    }));
    // The same kind without a stack is an ordinary row.
    await open([...news, fakeRow({ id: 'imp', type: 'mingla_updates', title: 'Important', created_at: iso(2) })]);
    expect(texts()).toEqual(expect.arrayContaining(['From Mingla · \u20683 updates\u2069', 'Tips and news to read later', 'Important']));
    expect(texts()).not.toContain('News 1');
    await press('notification-main-from-mingla');
    expect(texts()).toEqual(expect.arrayContaining(['News 0', 'All about 2']));
    expect(mockInbox.row('n2')?.is_read).toBe(true);
    expect(mockInbox.row('imp')?.is_read).toBe(false);
  });

  it('a long text without a short line shows the title alone until opened; “Why you got this” stays on brand messages', async () => {
    await open([
      fakeRow({ id: 'l', title: 'Long one', body: 'This text is much too long to sit under the title.' }),
      fakeRow({ id: 'k', type: 'brand_campaign_push', title: 'Harmattan', body: 'Doors at 9. You follow Harmattan.', data: { reason: 'follower', brand_name: 'Harmattan' } }),
    ]);
    expect(texts()).not.toContain('This text is much too long to sit under the title.');
    await press('notification-main-k');
    expect(texts()).toEqual(expect.arrayContaining(['Doors at 9.', 'You follow Harmattan.']));
  });

  it('offline: saved rows with the reason, no answers and no removing', async () => {
    await open([fakeRow({ id: 'r', type: 'friend_request_received', related_id: 'q', data: { requestId: 'q' } })]);
    mockOnline = false;
    await act(async () => { tree.update(screen()); });
    expect(texts()).toContain('You’re offline');
    expect(byId('notification-accept-r')!.props.disabled).toBe(true);
    expect(byId('notification-main-r')!.props.accessibilityActions.map((a: { name: string }) => a.name)).toEqual(['activate']);
    expect((mockPans[mockPans.length - 1] as unknown as { _enabled: boolean })._enabled).toBe(false);
  });

  it('did not load: says so, and Try again loads it', async () => {
    mockInbox.failReads('offline');
    await open([fakeRow({ id: 'a', title: 'Here now' })]);
    expect(texts()).toContain('Couldn’t load your notifications');
    mockInbox.failReads(null);
    const retry = tree.root.findAll((n) => typeof n.props.onPress === 'function'
      && n.findAllByType(Text).some((x) => x.props.children === 'Try again'))[0];
    await act(async () => { retry.props.onPress(); });
    await flush();
    expect(texts()).toContain('Here now');
  });

  it('a screen reader hears the title, line, date, unread and open state, and every action', async () => {
    await open([fakeRow({ id: 'a', type: 'ticket_confirmed', title: 'Your ticket', short_line: 'Friday!', data: { order_id: 'o' }, created_at: '2026-12-20T18:30:00.000Z' })]);
    expect(label('a')).toMatch(/^Your ticket\. Friday! .*December 20, 2026.*\. Unread\.$/);
    const main = byId('notification-main-a')!;
    expect(main.props.accessibilityState.expanded).toBe(false);
    expect(main.props.accessibilityActions).toEqual([
      { name: 'activate' }, { name: 'go', label: 'View ticket' }, { name: 'remove', label: 'Remove' },
    ]);
    await act(async () => { main.props.onAccessibilityAction({ nativeEvent: { actionName: 'remove' } }); });
    await flush();
    expect(mockInbox.row('a')?.deleted_at).toBe('now');
  });

  it('no words on the list are ever cut, at any text size', async () => {
    mockFontScale = 3;
    await open([
      fakeRow({ id: 'r', type: 'friend_request_received', related_id: 'q', data: { requestId: 'q' } }),
      fakeRow({ id: 'a', type: 'ticket_confirmed', data: { order_id: 'o' } }),
    ]);
    await press('notification-main-a');
    for (const node of tree.root.findAllByType(Text)) {
      // Only the list's own title is one line: it shrinks to fit, so a long word is not broken in two.
      const isHeader = node.props.children === 'Notifications';
      expect(node.props.numberOfLines).toBe(isHeader ? 1 : undefined);
      expect(!!node.props.adjustsFontSizeToFit).toBe(isHeader);
      expect(node.props.ellipsizeMode).toBeUndefined();
      const style = StyleSheet.flatten(node.props.style) as Record<string, unknown>;
      expect(style.height).toBeUndefined();
      expect(style.maxHeight).toBeUndefined();
    }
    // Large text: buttons fill the row, one under the other.
    const accept = StyleSheet.flatten(byId('notification-accept-r')!.props.style({ pressed: false })) as Record<string, unknown>;
    expect(accept.alignSelf).toBe('stretch');
  });
});

// The list and the From Mingla rows are two reads. Whatever one of them did, what is on screen must
// say so when it is not the whole list (#4931, phone test E1: only "From Mingla" showed).
describe('#4931 the button says what the team wrote', () => {
  const WORDS = 'See every new event near you this weekend';
  const alert = (data: Record<string, unknown>) => fakeRow({
    id: 'c', type: 'custom_alert', title: 'Two days left', body: 'Come and see what is on.', data: { deepLink: 'mingla://home', ...data }, created_at: iso(3),
  });

  it.each([1, 3])('the saved words are on the button, whole, at text × %d, and a screen reader hears them', async (size) => {
    mockFontScale = size;
    await open([alert({ button: WORDS })]);
    await press('notification-main-c');
    const words = tree.root.findAllByType(Text).filter((n) => n.props.children === WORDS);
    expect(words).toHaveLength(1);
    expect(words[0].props.numberOfLines).toBeUndefined();
    expect(words[0].props.lineBreakStrategyIOS).toBe('push-out');
    const button = StyleSheet.flatten(byId('notification-go-c')!.props.style({ pressed: false })) as Record<string, unknown>;
    expect(button.height).toBeUndefined();
    const slop = byId('notification-go-c')!.props.hitSlop as { top: number; bottom: number };
    expect(Number(button.minHeight) + slop.top + slop.bottom).toBeGreaterThanOrEqual(44);
    expect(byId('notification-main-c')!.props.accessibilityActions).toContainEqual({ name: 'go', label: WORDS });
    await press('notification-go-c');
    expect(resolve(navigate.mock.calls[0][0])).toMatchObject({ kind: 'page', page: 'home' });
  });

  it('with none saved, today\'s words stay', async () => {
    await open([alert({ deepLink: 'mingla://discover' })]);
    await press('notification-main-c');
    expect(texts()).toContain('Open Discover');
  });

  it('each message inside From Mingla has its own words', async () => {
    await open([
      fakeRow({ id: 'n1', type: 'mingla_updates', stack: 'mingla_news', title: 'New', data: { deepLink: 'mingla://home', button: WORDS }, created_at: iso(3) }),
      fakeRow({ id: 'n2', type: 'mingla_updates', stack: 'mingla_news', title: 'Older', data: { deepLink: 'mingla://discover' }, created_at: iso(4) }),
    ]);
    const news = tree.root.findAll((n) => String(n.props.testID ?? '').startsWith('notification-main-'))[0].props.testID as string;
    await press(news);
    expect(texts()).toEqual(expect.arrayContaining([WORDS, 'Open Discover']));
  });
});

describe('#4931 part of the list is never shown as all of it', () => {
  const own = fakeRow({ id: 'own', title: 'My ticket', created_at: iso(3) });
  const news = fakeRow({ id: 'n', type: 'mingla_updates', stack: 'mingla_news', title: 'News', created_at: iso(4) });
  const FAILED = 'Couldn’t load your notifications';
  const NEWS_ROW = 'From Mingla · \u20681 update\u2069';
  const LIST = ['notifications', 'me'];
  const NEWS = ['notifications-news', 'me'];

  /** What one read has behind it: rows saved from before, and how this start's read goes. */
  interface Part { saved?: FakeRow[]; read: 'ok' | 'empty' | 'slow' | 'fails' | 'no-network' }
  const parts: Record<string, Part & { shows: 'rows' | 'nothing'; says: 'failed' | 'loading' | null }> = {
    'read': { read: 'ok', shows: 'rows', says: null },
    'read, none': { read: 'empty', shows: 'nothing', says: null },
    'loading': { read: 'slow', shows: 'nothing', says: 'loading' },
    'failed': { read: 'fails', shows: 'nothing', says: 'failed' },
    'never asked (no network)': { read: 'no-network', shows: 'nothing', says: 'failed' },
    'saved, failed': { saved: [own], read: 'fails', shows: 'rows', says: null },
    'saved, refreshing': { saved: [own], read: 'slow', shows: 'rows', says: null },
    'saved none, failed': { saved: [], read: 'fails', shows: 'nothing', says: 'failed' },
  };
  const combos = Object.keys(parts).flatMap((list) => Object.keys(parts).map((other) => [list, other]));

  afterEach(() => onlineManager.setOnline(true));

  async function start(listPart: Part, newsPart: Part): Promise<void> {
    mockInbox.seed([...(listPart.read === 'empty' ? [] : [own]), ...(newsPart.read === 'empty' ? [] : [news])]);
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    for (const [key, part, only, row] of [[LIST, listPart, 'list', own], [NEWS, newsPart, 'news', news]] as const) {
      if (part.saved) client.setQueryData(key, part.saved.map(() => row), { updatedAt: 1 });
      if (part.read === 'fails') mockInbox.failReads('server down', only);
      if (part.read === 'slow') mockInbox.holdReads(only);
      // React Query holds a read back without failing it while it believes there is no network.
      if (part.read !== 'no-network') client.setQueryDefaults(key, { networkMode: 'always' });
      else onlineManager.setOnline(false);
    }
    await act(async () => { tree = TestRenderer.create(screen(), { createNodeMock: mockNode }); });
    await flush();
  }

  it.each(combos)('list %s, From Mingla %s', async (listName, newsName) => {
    const list = parts[listName];
    const other = parts[newsName];
    await start(list, other);
    const shown = texts();
    const rows = { list: list.shows === 'rows', news: other.shows === 'rows' };
    const says = [list.says, other.says];
    expect(shown.includes('My ticket')).toBe(rows.list);
    expect(shown.includes(NEWS_ROW)).toBe(rows.news);
    const loading = byId('notifications-loading') !== null;
    const failed = shown.includes(FAILED);
    const whole = !says.includes('failed') && !says.includes('loading');
    // Missing something: say it failed, or else show it is still coming.
    expect(failed).toBe(says.includes('failed') && (rows.list || rows.news || !says.includes('loading')));
    expect(loading).toBe(says.includes('loading') && !failed);
    expect(shown.includes('Try again')).toBe(failed);
    expect(shown.includes('You’re all caught up')).toBe(whole && !rows.list && !rows.news);
  });

  it('the phone case: only From Mingla came back from the last start and the server is down', async () => {
    mockInbox.seed([own, news]);
    mockInbox.failReads('server down');
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    client.setQueryData(NEWS, [news], { updatedAt: 1 });
    await act(async () => { tree = TestRenderer.create(screen(), { createNodeMock: mockNode }); });
    await flush();
    expect(texts()).toEqual(expect.arrayContaining([FAILED, 'Try again', NEWS_ROW]));
    mockInbox.failReads(null);
    await press('notifications-retry');
    expect(texts()).toEqual(expect.arrayContaining(['My ticket', NEWS_ROW]));
    expect(texts()).not.toContain(FAILED);
  });

  it('a live row after a failed read does not pass for the list; the list is read again', async () => {
    mockInbox.failReads('server down', 'list');
    await open([own, news]);
    const arrived = fakeRow({ id: 'new', title: 'Just in', created_at: iso(1) });
    mockInbox.seed([arrived, own, news]);
    await act(async () => { mockInbox.live('INSERT', arrived); });
    await flush();
    expect(texts()).toContain(FAILED);
    expect(texts()).not.toContain('Just in');
    mockInbox.failReads(null);
    await act(async () => { mockInbox.live('INSERT', arrived); });
    await flush();
    expect(texts()).toEqual(expect.arrayContaining(['Just in', 'My ticket']));
    expect(texts()).not.toContain(FAILED);
  });

  it('offline keeps its own words over a part that failed', async () => {
    mockInbox.failReads('offline', 'list');
    await open([own, news]);
    mockOnline = false;
    await act(async () => { tree.update(screen()); });
    expect(texts()).toContain('You’re offline');
    expect(texts()).not.toContain(FAILED);
  });
});
