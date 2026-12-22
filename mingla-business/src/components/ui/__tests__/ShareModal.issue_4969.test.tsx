// Enforces I-4969-SHEET-HANDOFF (declared in scripts/sheet-handoff-check.cjs): the share sheet is ONE native window from the first frame, a fixed small height, with the link the screen already has live on frame one
/**
 * #4969 Items 2 + 5 — Host Share: no freeze, compact and instant.
 *
 *   S1  a suspending body renders inside exactly ONE Sheet, during suspense and after
 *   S2  the Sheet height is the same fixed pixel snap before, during and after prepare, and after a failure;
 *       only the QR changes it
 *   S3  the Sheet stays mounted (visible=false) when closed, so it gets its dismiss and onDismissed
 *   S4  frame one: Copy and Share are enabled on the `url` prop before the short link exists
 *   S5  the short link swaps in place when prepare returns; Copy then copies the short link
 *   S6  reopening the same item: short link on the first frame, prepare called once
 *
 * FAILS ON REVERT: the old shell rendered a placeholder Sheet as the Suspense fallback (two Sheets), an
 * `onLayout` re-snap (0.55 -> fitted) and held Share until a readiness round trip came back.
 */
/* eslint-disable @typescript-eslint/no-require-imports, import/first */
import React from 'react';
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PREPARED = {
  shortCode: 'Aa0Bb1Cc2Dd3Ee4F',
  version: 1,
  url: 'https://usemingla.com/s/Aa0Bb1Cc2Dd3Ee4F',
  shortShareUrl: 'https://usemingla.com/s/Aa0Bb1Cc2Dd3Ee4F',
  canonicalShareUrl: null,
  message: 'Yonder',
  shareMessage: 'Yonder\n\nhttps://usemingla.com/s/Aa0Bb1Cc2Dd3Ee4F',
  destination: null,
  s4Url: null,
  title: 'Yonder Coffee',
  media: null,
  facts: { kind: 'place', status: null },
};
let resolvePrepare: ((value: typeof PREPARED) => void) | null = null;
let failPrepare: ((reason: unknown) => void) | null = null;
const prepareBusinessContentShare = jest.fn(() => new Promise<typeof PREPARED>((resolve, reject) => { resolvePrepare = resolve; failPrepare = reject; }));
const sharePublicUrl = jest.fn(async () => undefined);
const copyPublicUrl = jest.fn(async () => undefined);

jest.mock('../../../services/contentShareAdapter', () => ({
  prepareBusinessContentShare: (...args: unknown[]) => (prepareBusinessContentShare as (...a: unknown[]) => unknown)(...args),
  trackBusinessShareEvent: () => undefined,
  selectCompactPreviewFacts: () => [],
  shareKindLabel: () => 'Place',
  statusLabel: () => '',
  adoptBusinessShareVersion: (value: unknown) => value,
  checkContentShareReadinessDetailed: (...args: unknown[]) => { mockReadinessCalls(...args); return mockReadinessResult(); },
}));
jest.mock('../../../utils/sharePublicUrl', () => ({
  sharePublicUrl: (...args: unknown[]) => (sharePublicUrl as (...a: unknown[]) => unknown)(...args),
  copyPublicUrl: (...args: unknown[]) => (copyPublicUrl as (...a: unknown[]) => unknown)(...args),
}));
jest.mock('react-native-qrcode-svg', () => ({ __esModule: true, default: () => null }));
const mockReadinessCalls = jest.fn();
let mockReadinessResult: () => Promise<{ state: string; version: number | null }> = () => Promise.resolve({ state: 'ready', version: null });
let mockOnline = true;
jest.mock('../useShareNetworkState', () => ({ useShareNetworkState: () => mockOnline }), { virtual: true });
let mockBottomInset = 34;
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: mockBottomInset }),
}));
jest.mock('../Sheet', () => ({
  Sheet: (props: { children: React.ReactNode }): React.ReactElement => React.createElement('Sheet', props, props.children),
}));

type Node = { type: unknown; props: Record<string, unknown>; children: Array<Node | string>; findAll: (p: (n: Node) => boolean) => Node[] };
type Tree = { root: Node; unmount: () => void; update?: (element: React.ReactElement) => void };
const TestRenderer = require('react-test-renderer') as {
  create: (element: React.ReactElement) => Tree;
  act: (callback: () => Promise<void> | void) => Promise<void>;
};
// A sync act commits the render at once (React 19 defers an async act's tree until it settles).
const actSync = (callback: () => void): void => { void (TestRenderer.act as unknown as (cb: () => void) => unknown)(callback); };
const { SHARE_SHEET_HEIGHT, SHARE_SHEET_BASE, SHARE_QR_EXTRA, shareSheetSnap } = require('../shareSheetLayout') as typeof import('../shareSheetLayout');
const { clearPreparedShares } = require('../shareSessionCache') as typeof import('../shareSessionCache');
const { ShareBody } = require('../ShareModalContent') as typeof import('../ShareModalContent');
const { ShareModal } = require('../ShareModal') as typeof import('../ShareModal');

const flush = async (): Promise<void> => {
  await new Promise<void>((resolve) => setImmediate(resolve));
  await Promise.resolve();
};
const textOf = (n: Node | string): string => (typeof n === 'string' ? n : n.children.map(textOf).join(''));
const base = { onClose: () => undefined, url: 'https://host.usemingla.com/b/yonder', title: 'Yonder Coffee', contentKind: 'place' as const };

let tree: Tree | undefined;
beforeEach(() => {
  mockReadinessResult = () => Promise.resolve({ state: 'ready', version: null });
  clearPreparedShares();
  prepareBusinessContentShare.mockClear();
  sharePublicUrl.mockClear();
  copyPublicUrl.mockClear();
  resolvePrepare = null;
  failPrepare = null;
});
afterEach(async () => {
  if (tree) await TestRenderer.act(() => { tree?.unmount(); });
  tree = undefined;
});

const sheets = (): Node[] => tree!.root.findAll((n) => n.type === 'Sheet');
const button = (label: string): Node => tree!.root.findAll((n) => n.type === 'Pressable' && n.props.accessibilityLabel === label)[0];
const copyButton = (): Node => button('Copy link') ?? button('Link copied');
const allText = (): string => textOf(tree!.root as unknown as Node);

test('S1 + S2 one Sheet and one fixed height through suspense, loading, ready and failure', async () => {
  actSync(() => { tree = TestRenderer.create(React.createElement(ShareModal, { ...base, visible: true })); });
  // The lazy body is still suspended: the one Sheet is already up, with its footprint.
  expect(sheets()).toHaveLength(1);
  expect(sheets()[0].props.snapPoint).toBe(SHARE_SHEET_HEIGHT);
  await TestRenderer.act(async () => { await flush(); });
  expect(sheets()).toHaveLength(1);
  expect(sheets()[0].props.snapPoint).toBe(SHARE_SHEET_HEIGHT);
  await TestRenderer.act(async () => { resolvePrepare?.(PREPARED); await flush(); });
  expect(sheets()).toHaveLength(1);
  expect(sheets()[0].props.snapPoint).toBe(SHARE_SHEET_HEIGHT);
  // Only the QR changes the height.
  await TestRenderer.act(async () => { (button('Show QR').props.onPress as () => void)(); await flush(); });
  expect(sheets()[0].props.snapPoint).toBe(SHARE_SHEET_HEIGHT + SHARE_QR_EXTRA);
});

test('S2 a failed prepare does not change the height', async () => {
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(React.createElement(ShareModal, { ...base, visible: true }));
    await flush();
  });
  await TestRenderer.act(async () => { failPrepare?.(Object.assign(new Error('x'), { reason: 'network' })); await flush(); });
  expect(sheets()[0].props.snapPoint).toBe(SHARE_SHEET_HEIGHT);
  expect(allText()).toContain("Couldn't make a short link. Sharing the full link.");
  expect(button('Copy link').props.disabled).toBe(false);
});

test('S3 the Sheet stays mounted when closed', async () => {
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(React.createElement(ShareModal, { ...base, visible: false }));
    await flush();
  });
  expect(sheets()).toHaveLength(1);
  expect(sheets()[0].props.visible).toBe(false);
  expect(prepareBusinessContentShare).not.toHaveBeenCalled();
});

test('S4 + S5 Copy works on frame one with the full link, then with the short link', async () => {
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(React.createElement(ShareBody, { ...base, visible: true }));
    await flush();
  });
  expect(button('Copy link').props.disabled).toBe(false);
  expect(button('Share elsewhere')?.props.disabled ?? false).toBe(false);
  expect(allText()).toContain('host.usemingla.com/b/yonder');
  expect(allText()).toContain('Making a short link');
  await TestRenderer.act(async () => { await (button('Copy link').props.onPress as () => Promise<void>)(); await flush(); });
  expect(copyPublicUrl).toHaveBeenLastCalledWith('https://host.usemingla.com/b/yonder');
  await TestRenderer.act(async () => { resolvePrepare?.(PREPARED); await flush(); });
  expect(allText()).toContain('usemingla.com/s/Aa0Bb1Cc2Dd3Ee4F');
  expect(allText()).toContain('Short link ready');
  await TestRenderer.act(async () => { await (copyButton().props.onPress as () => Promise<void>)(); await flush(); });
  expect(copyPublicUrl).toHaveBeenLastCalledWith(PREPARED.url);
});

test('S6 reopening the same item shows the short link on the first frame with no second prepare', async () => {
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(React.createElement(ShareBody, { ...base, visible: true }));
    await flush();
  });
  await TestRenderer.act(async () => { resolvePrepare?.(PREPARED); await flush(); });
  await TestRenderer.act(() => { tree?.unmount(); });
  actSync(() => { tree = TestRenderer.create(React.createElement(ShareBody, { ...base, visible: true })); });
  const secondFrameText = allText();
  await TestRenderer.act(async () => { await flush(); });
  expect(secondFrameText).toContain('usemingla.com/s/Aa0Bb1Cc2Dd3Ee4F');
  expect(prepareBusinessContentShare).toHaveBeenCalledTimes(1);
});

test('S7 the snap adds the REAL bottom safe area: 48dp Android 3-button nav is not under the status line', async () => {
  expect(SHARE_SHEET_HEIGHT).toBe(272); // iPhone (34dp) is unchanged
  expect(shareSheetSnap(false, 34)).toBe(272);
  expect(shareSheetSnap(false, 48)).toBe(SHARE_SHEET_BASE + 48);
  expect(shareSheetSnap(true, 48)).toBe(SHARE_SHEET_BASE + 48 + SHARE_QR_EXTRA);
  expect(shareSheetSnap(false, 0)).toBe(SHARE_SHEET_BASE);
  const { Platform } = require('react-native') as { Platform: { OS: string } };
  const originalOS = Platform.OS;
  // Web keeps today's 272 (no system bar there); native uses the real inset.
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  actSync(() => { tree = TestRenderer.create(React.createElement(ShareModal, { ...base, visible: true })); });
  expect(sheets()[0].props.snapPoint).toBe(272);
  tree?.unmount();
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  mockBottomInset = 48;
  actSync(() => { tree = TestRenderer.create(React.createElement(ShareModal, { ...base, visible: true })); });
  expect(sheets()[0].props.snapPoint).toBe(SHARE_SHEET_BASE + 48);
  mockBottomInset = 34;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
});

const PREVIEW_NOISE = ['Checking the preview', "Couldn't prepare the preview", 'Preview is still preparing', 'finish preparing the preview'];
const expectNoPreviewNoise = (): void => { for (const phrase of PREVIEW_NOISE) expect(allText()).not.toContain(phrase); };

test('S8 offline -> online re-runs the card check silently; the sheet says the link is ready throughout', async () => {
  mockOnline = false;
  const media = { posterUrl: 'https://x/p.jpg' };
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(React.createElement(ShareModal, { ...base, visible: true }));
    await flush();
  });
  await TestRenderer.act(async () => { resolvePrepare?.({ ...PREPARED, media } as unknown as typeof PREPARED); await flush(); });
  expect(allText()).toContain('Short link ready');
  expectNoPreviewNoise();
  mockReadinessCalls.mockClear();
  mockOnline = true;
  await TestRenderer.act(async () => {
    tree!.update?.(React.createElement(ShareModal, { ...base, visible: true }));
    await flush();
  });
  expect(mockReadinessCalls).toHaveBeenCalled();
  expect(allText()).toContain('Short link ready');
  expectNoPreviewNoise();
});

/**
 * #4969 live check (21 Dec 2026): on iPhone the sheet showed "Checking the
 * preview…" and then "Couldn't prepare the preview" while the cover was on
 * screen and Share worked. The link card is now checked silently: a slow,
 * still-drawing or failed check never shows; only a dead link does.
 * FAILS-ON-REVERT: bring back any of the preview-check lines.
 */
test.each([
  ['still checking', () => new Promise<never>(() => undefined)],
  ['still being drawn (503)', () => Promise.resolve({ state: 'waiting', version: null })],
  ['check failed', () => Promise.resolve({ state: 'transient', version: null })],
  ['check threw', () => Promise.reject(new Error('network'))],
])('S9 a working link whose card is %s shows "Short link ready" and no preview line', async (_label, result) => {
  mockReadinessResult = result as typeof mockReadinessResult;
  const media = { posterUrl: 'https://x/p.jpg' };
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(React.createElement(ShareModal, { ...base, visible: true }));
    await flush();
  });
  await TestRenderer.act(async () => { resolvePrepare?.({ ...PREPARED, media } as unknown as typeof PREPARED); await flush(); });
  expect(mockReadinessCalls).toHaveBeenCalled();
  expect(allText()).toContain('Short link ready');
  expectNoPreviewNoise();
  mockReadinessResult = () => Promise.resolve({ state: 'ready', version: null });
});

test('S10 a link that is gone still says so, with Prepare again', async () => {
  mockReadinessResult = () => Promise.resolve({ state: 'terminal', version: null });
  const media = { posterUrl: 'https://x/p.jpg' };
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(React.createElement(ShareModal, { ...base, visible: true }));
    await flush();
  });
  await TestRenderer.act(async () => { resolvePrepare?.({ ...PREPARED, media } as unknown as typeof PREPARED); await flush(); });
  expect(allText()).toContain('This share is no longer available.');
  expect(allText()).toContain('Prepare again');
  mockReadinessResult = () => Promise.resolve({ state: 'ready', version: null });
});
