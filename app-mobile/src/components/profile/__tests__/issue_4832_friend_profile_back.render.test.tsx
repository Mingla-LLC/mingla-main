/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 — Android Back on a friend's profile opened from a chat closed the app.
 * The profile is an in-tree overlay (app/index.tsx), not a route, and it had no
 * hardware-back handler, so Back fell through to Expo Router at the root.
 *
 * This mounts the REAL useAndroidBack hook (what ViewFriendProfileScreen now
 * calls with its onBack) against a BackHandler that, like React Native, calls
 * the most recently added listener first:
 *   - Android: one listener; a press calls the latest onBack once and is consumed;
 *     unmount removes it; a re-render with a new onBack does not re-register.
 *   - a sheet that registers after the profile (BaseBottomSheet, unwrapped)
 *     takes the press first and the profile stays open.
 *   - iOS: nothing is registered.
 * Plus the pure return resolver: a chat-opened profile reopens its chat.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs.
 * FAILS-ON-REVERT: drop useAndroidBack (or return false from it) and the
 * Android cases fail.
 */
import React from "react";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
const { act } = TestRenderer;

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

type Listener = () => boolean | null | undefined;
const mockRN: { os: string; listeners: Listener[]; adds: number } = { os: "android", listeners: [], adds: 0 };

jest.mock("react-native", () => ({
  Platform: {
    get OS() {
      return mockRN.os;
    },
  },
  BackHandler: {
    addEventListener: (event: string, listener: Listener) => {
      if (event !== "hardwareBackPress") throw new Error(`unexpected event ${event}`);
      mockRN.adds += 1;
      mockRN.listeners.push(listener);
      return {
        remove: () => {
          mockRN.listeners = mockRN.listeners.filter((l) => l !== listener);
        },
      };
    },
  },
}));

const { useAndroidBack } = require("../../../hooks/useAndroidBack");
const { resolveFriendProfileReturn } = require("../../../utils/friendProfileReturn");

/** React Native order: newest listener first; stop at the first that returns true. */
function pressBack(): boolean {
  for (let i = mockRN.listeners.length - 1; i >= 0; i -= 1) {
    if (mockRN.listeners[i]()) return true;
  }
  return false;
}

function Profile({ onBack }: { onBack: () => void }) {
  useAndroidBack(onBack);
  return null;
}

type Renderer = import("react-test-renderer").ReactTestRenderer;
function mount(onBack: () => void): Renderer {
  let renderer: Renderer | null = null;
  act(() => {
    renderer = TestRenderer.create(React.createElement(Profile, { onBack }));
  });
  return renderer as unknown as Renderer;
}

beforeEach(() => {
  mockRN.os = "android";
  mockRN.listeners = [];
  mockRN.adds = 0;
});

describe("#4832 friend profile hardware Back", () => {
  it("Android: registers one handler that calls onBack once and consumes the press", () => {
    const onBack = jest.fn();
    const renderer = mount(onBack);
    expect(mockRN.listeners).toHaveLength(1);
    expect(pressBack()).toBe(true);
    expect(onBack).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  it("Android: calls the LATEST onBack without re-registering", () => {
    const first = jest.fn();
    const second = jest.fn();
    const renderer = mount(first);
    act(() => renderer.update(React.createElement(Profile, { onBack: second })));
    expect(mockRN.adds).toBe(1);
    expect(pressBack()).toBe(true);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  it("Android: removes the handler on unmount (Back no longer reaches the profile)", () => {
    const onBack = jest.fn();
    const renderer = mount(onBack);
    act(() => renderer.unmount());
    expect(mockRN.listeners).toHaveLength(0);
    expect(pressBack()).toBe(false);
    expect(onBack).not.toHaveBeenCalled();
  });

  it("Android: a sheet opened over the profile closes first; the next Back leaves the profile", () => {
    const onBack = jest.fn();
    const closeSheet = jest.fn();
    const renderer = mount(onBack);
    // BaseBottomSheet (not wrapped in an RN Modal) registers when it becomes visible.
    const sheetSub = require("react-native").BackHandler.addEventListener("hardwareBackPress", () => {
      closeSheet();
      sheetSub.remove();
      return true;
    });
    expect(pressBack()).toBe(true);
    expect(closeSheet).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();
    expect(pressBack()).toBe(true);
    expect(onBack).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  it("iOS: registers no handler", () => {
    mockRN.os = "ios";
    const onBack = jest.fn();
    const renderer = mount(onBack);
    expect(mockRN.adds).toBe(0);
    expect(pressBack()).toBe(false);
    expect(onBack).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });
});

describe("#4832 leaving a chat-opened profile reopens the chat", () => {
  it("a conversation id reopens that conversation", () => {
    expect(resolveFriendProfileReturn({ conversationId: "c-1", dmUserId: "u-1" })).toEqual({
      kind: "conversation",
      conversationId: "c-1",
    });
  });
  it("a DM with no conversation yet reopens the DM with that person", () => {
    expect(resolveFriendProfileReturn({ dmUserId: "u-1" })).toEqual({ kind: "dm", userId: "u-1" });
  });
  it("no return target (Discover, Your circle, push) keeps the host's own back", () => {
    expect(resolveFriendProfileReturn(null)).toBeNull();
    expect(resolveFriendProfileReturn(undefined)).toBeNull();
    expect(resolveFriendProfileReturn({ conversationId: " ", dmUserId: "" })).toBeNull();
  });
});
