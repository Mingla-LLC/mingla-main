// @ts-nocheck — react-test-renderer has no local types (the existing #4764 render suites use the same).
// MINGLA-INVARIANT: I-4764-LAZY-SIGN-IN | issue #4764 | The sign-in screen loads behind one dynamic import (its own chunk, off the eager __common boot path); while it loads the boot spinner shows, and a failed load offers a retry that imports it again.
/**
 * #4764 PR build — LazyBusinessWelcomeScreen. `/` and `/auth` both render it,
 * so the sign-in screen is fetched only by signed-out visitors instead of
 * riding in every visitor's eager `__common` chunk (the bundle budget measured
 * -21,487 B against main's baseline with this split).
 *
 * fails-on-revert: render the screen without Suspense, drop the retry, or
 * pass the props through wrongly.
 */
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let loads = 0;
let failNext = false;
jest.mock("../BusinessWelcomeScreen", () => {
  const ReactLocal = require("react");
  loads += 1;
  if (failNext) {
    failNext = false;
    throw new Error("ChunkLoadError: Loading chunk failed");
  }
  return {
    __esModule: true,
    default: (props: { onBack?: () => void }) =>
      ReactLocal.createElement("SignInScreen", { testID: "sign-in-screen", hasBack: Boolean(props.onBack) }),
  };
});
jest.mock("react-native", () => {
  const ReactLocal = require("react");
  const host = (name: string) => (props: any) => ReactLocal.createElement(name, props, props.children);
  return {
    View: host("View"), Text: host("Text"), Pressable: host("Pressable"), ActivityIndicator: host("ActivityIndicator"),
    StyleSheet: { create: (styles: unknown) => styles, absoluteFillObject: {} },
    Platform: { OS: "web", select: (o: any) => o.web ?? o.default },
  };
});

jest.mock("../../ui/Icon", () => ({ __esModule: true, Icon: () => null, default: () => null }));
// The error view's real Button pulls in the icon set; a stand-in keeps label and onPress.
jest.mock("../../ui/Button", () => {
  const ReactLocal = require("react");
  const Button = (props: any) => ReactLocal.createElement("Button", props);
  return { __esModule: true, Button, default: Button };
});

import LazyBusinessWelcomeScreen from "../LazyBusinessWelcomeScreen";

const props = {
  onGoogleSignIn: jest.fn(() => Promise.resolve({ error: null })),
  onAppleSignIn: jest.fn(() => Promise.resolve({ error: null })),
  onEmailSignIn: jest.fn(() => Promise.resolve({ error: null })),
  onVerifyEmailOtp: jest.fn(() => Promise.resolve({ error: null })),
  onBack: jest.fn(),
};
const byID = (tree: TestRenderer.ReactTestRenderer, id: string) =>
  tree.root.findAll((n: any) => typeof n.type === "string" && n.props.testID === id);
const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve(); });
};

let tree: TestRenderer.ReactTestRenderer | null = null;
beforeEach(() => {
  jest.resetModules();
  loads = 0;
  failNext = false;
  jest.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  act(() => tree?.unmount());
  tree = null;
  jest.restoreAllMocks();
});

describe("#4764 the sign-in screen loads lazily", () => {
  test("L-1 the boot spinner first, then the screen with the props passed through", async () => {
    act(() => { tree = TestRenderer.create(<LazyBusinessWelcomeScreen {...props} />); });
    expect(byID(tree!, "welcome-loading")).toHaveLength(1);
    expect(byID(tree!, "sign-in-screen")).toHaveLength(0);
    await flush();
    expect(byID(tree!, "welcome-loading")).toHaveLength(0);
    const screen = byID(tree!, "sign-in-screen");
    expect(screen).toHaveLength(1);
    expect(screen[0].props.hasBack).toBe(true);
  });

  test("L-2 a failed load shows the error view, and Try again imports it again", async () => {
    failNext = true;
    act(() => { tree = TestRenderer.create(<LazyBusinessWelcomeScreen {...props} />); });
    await flush();
    expect(byID(tree!, "sign-in-screen")).toHaveLength(0);
    const retry = tree!.root.findAll((n: any) => n.props && n.props.label === "Try again" && typeof n.props.onPress === "function");
    expect(retry.length).toBeGreaterThan(0);
    const before = loads;
    await act(async () => { retry[0].props.onPress(); });
    await flush();
    expect(loads).toBeGreaterThan(before);
    expect(byID(tree!, "sign-in-screen")).toHaveLength(1);
  });
});
