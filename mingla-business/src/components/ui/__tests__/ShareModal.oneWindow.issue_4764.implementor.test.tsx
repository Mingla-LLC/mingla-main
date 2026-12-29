// Enforces I-4969-SHEET-HANDOFF (declared in scripts/sheet-handoff-check.cjs): on phones the share sheet's first window already holds the real body
/**
 * #4764 — the Hub loads ShareModal on demand. On iPhone its body then loaded on
 * demand too, so the sheet was built twice: a "Preparing share" window, and the
 * real one about 20 ms later, which iOS refused whenever the first was still
 * opening. Traced on a simulator by logging every native window.
 *
 * FAILS ON REVERT: render the lazy body on phones again and the first window
 * shows "Preparing share".
 */
import React from "react";
import { beforeEach, expect, jest, test } from "@jest/globals";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => { toJSON: () => unknown; unmount: () => void };
  act: (fn: () => Promise<void> | void) => Promise<void>;
};

const mockWindows: string[] = [];
jest.mock("../Sheet", () => ({
  Sheet: ({ children }: { children: React.ReactNode }) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const R = require("react") as typeof React;
    R.useLayoutEffect(() => { mockWindows.push("opened"); }, []);
    return R.createElement("MockWindow", null, children);
  },
}));
jest.mock("../ShareModalContent", () => ({
  ShareBody: () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const R = require("react") as typeof React;
    return R.createElement("RealShareBody");
  },
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// Jest resolves the web file; this suite is about phones.
jest.mock("../shareBodyInHand", () => jest.requireActual("../shareBodyInHand.native"));

// eslint-disable-next-line import/first
import { ShareModal } from "../ShareModal";

beforeEach(() => { mockWindows.length = 0; });

test("the very first frame is one window with the real body, never a loading one", async () => {
  let tree!: ReturnType<typeof TestRenderer.create>;
  // A synchronous act: anything still loading would show its fallback here.
  void TestRenderer.act(() => {
    tree = TestRenderer.create(
      <ShareModal visible onClose={() => undefined} url="https://host.usemingla.com/e/b/n" title="Night on Mingla" description="Night" contentKind="rsvp_event" />,
    );
  });
  const first = JSON.stringify(tree.toJSON());
  expect(first).toContain("RealShareBody");
  expect(first).not.toContain("Preparing share");
  expect(mockWindows).toEqual(["opened"]);
  await TestRenderer.act(async () => { await Promise.resolve(); });
  expect(JSON.stringify(tree.toJSON())).toBe(first);
  expect(mockWindows).toEqual(["opened"]);
  void TestRenderer.act(() => tree.unmount());
});

test("the website still loads the body on demand", () => {
  const web = jest.requireActual("../shareBodyInHand.ts") as { shareBodyInHand: unknown };
  expect(web.shareBodyInHand).toBeNull();
});
