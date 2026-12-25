/**
 * #4764 — the waitlist form scrolls, clears the keyboard through the shared
 * sheet, and keeps its button pinned.
 * FAILS ON REVERT: a plain View with its own keyboard listener, no scrolling.
 */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

jest.mock("../../../hooks/useJoinWaitlistMutation", () => ({ useJoinWaitlistMutation: () => ({ isPending: false, mutateAsync: jest.fn() }) }));
jest.mock("../../ui/PhoneField", () => ({
  PhoneField: (): null => null,
  usePhoneEntry: () => ({ isEmpty: true, e164: null, reset: mockReset }),
}));
jest.mock("../../ui/Toast", () => ({ Toast: (): null => null }));
jest.mock("../../ui/Button", () => ({ Button: "ButtonProbe" }));
jest.mock("../../ui/FitSheet", () => ({
  FitSheet: (props: Record<string, unknown>) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const react = require("react") as typeof import("react");
    return react.createElement("FitSheetProbe", props,
      react.createElement("FitScroll", null, props.children as React.ReactNode),
      react.createElement("FitFooter", null, props.footer as React.ReactNode));
  },
}));
const mockReset = jest.fn();

/* eslint-disable import/first */
import { JoinWaitlistSheet } from "../JoinWaitlistSheet";
/* eslint-enable import/first */

interface Node { type: unknown; props: Record<string, unknown>; findAll(p: (n: Node) => boolean): Node[] }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as { create(el: React.ReactElement): { root: Node }; act(cb: () => void): void };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("#4764 join waitlist", () => {
  test("the fields scroll, the button is pinned, the shared sheet clears the keyboard", () => {
    let tree!: { root: Node };
    TestRenderer.act(() => {
      tree = TestRenderer.create(<JoinWaitlistSheet visible eventId="e1" ticket={{ id: "t1", name: "Regular" }} onClose={jest.fn()} />);
    });
    const area = (type: string): Node => tree.root.findAll((n) => n.type === type)[0]!;
    const inputs = (n: Node): boolean => n.props.accessibilityLabel === "Waitlist email" || n.props.accessibilityLabel === "Waitlist name";
    expect(area("FitSheetProbe").props.keyboardAware).toBe(true);
    expect(area("FitScroll").findAll(inputs).length).toBeGreaterThan(0);
    expect(area("FitScroll").findAll((n) => n.type === "ButtonProbe")).toHaveLength(0);
    expect(area("FitFooter").findAll((n) => n.type === "ButtonProbe")).toHaveLength(1);
  });
});
