// MINGLA-INVARIANT: I-3281-ADD-ONS-OPEN-AFTER-OPTIONS-WRITTEN | issue #3281 | When its owner gives beforeOpen, the Add-ons card opens the editor only after beforeOpen succeeds and the offering is read again, so the editor lists the options on screen; a refusal keeps it closed.
/**
 * issue #3281 Fix 4 — the experience wizard's Add-ons card listed the draft's
 * stale starting option ("Standard · Free") before the first save.
 *
 * FAILS-ON-REVERT: open the editor straight on tap again -> it opens before
 * the options are written (and on a refusal), with the old read.
 */

import React from "react";
import { describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../../config/featureFlags", () => ({
  isFeatureEnabled: (key: string) => key === "extras",
  featureFlags: {},
}));
jest.mock("../../ui/ErrorBoundary", () => ({
  ErrorBoundary: ({ children }: { children?: React.ReactNode }) => children ?? null,
}));
const order: string[] = [];
const mockRefetch = jest.fn(async () => {
  order.push("refetch");
  return {};
});
jest.mock("../../../hooks/useOfferingAddOns", () => ({
  useOfferingAddOns: () => ({ data: undefined, refetch: mockRefetch }),
}));
jest.mock("../AddOnsEditorSheet", () => {
  const MockEditorSheet = (props: Record<string, unknown>) => React.createElement("MockEditorSheet", props);
  return { __esModule: true, default: MockEditorSheet, AddOnsEditorSheet: MockEditorSheet };
});

// eslint-disable-next-line import/first
import { AddOnsEntry } from "../AddOnsEntry";

type Node = { type: unknown; props: Record<string, unknown> };
type Tree = { root: { findAll: (p: (n: Node) => boolean) => Node[] } };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => Tree;
  act: (callback: () => void | Promise<void>) => Promise<void>;
};

const SAVED = "32813000-0000-4000-8300-000000000007";

const renderWith = async (beforeOpen: () => Promise<boolean>): Promise<Tree> => {
  let tree!: Tree;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(
      <AddOnsEntry eventId={SAVED} offering="experience" currency="NGN" beforeOpen={beforeOpen} />,
    );
  });
  return tree;
};
const tap = async (tree: Tree): Promise<void> => {
  const card = tree.root.findAll((n) => n.props.testID === "add-ons-entry" && typeof n.props.onPress === "function")[0];
  await TestRenderer.act(async () => {
    (card.props.onPress as () => void)();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};
const sheets = (tree: Tree): Node[] => tree.root.findAll((n) => n.type === "MockEditorSheet");

describe("#3281 the Add-ons card with beforeOpen", () => {
  test("writes first, reads again, then opens the editor", async () => {
    order.length = 0;
    mockRefetch.mockClear();
    const beforeOpen = jest.fn(async () => {
      order.push("beforeOpen");
      return true;
    });
    const tree = await renderWith(beforeOpen);
    expect(sheets(tree)).toHaveLength(0);
    await tap(tree);
    expect(order).toEqual(["beforeOpen", "refetch"]);
    expect(sheets(tree)).toHaveLength(1);
    expect(sheets(tree)[0].props).toMatchObject({ eventId: SAVED, visible: true });
  });

  test("a refusal keeps the editor closed and reads nothing", async () => {
    mockRefetch.mockClear();
    const tree = await renderWith(async () => false);
    await tap(tree);
    expect(mockRefetch).not.toHaveBeenCalled();
    expect(sheets(tree)).toHaveLength(0);
  });
});
