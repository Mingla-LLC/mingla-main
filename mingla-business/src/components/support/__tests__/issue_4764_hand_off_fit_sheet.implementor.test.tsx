/**
 * #4764 — Hand to a teammate fits its content; Cancel is pinned under the list.
 * FAILS ON REVERT: the sheet was a plain View in a "half" sheet.
 */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: [{ userId: "u-1", name: "Ada Obi", available: true }], isLoading: false, isError: false, isRefetching: false, refetch: jest.fn() }),
}));
jest.mock("../../../services/supportStaffService", () => ({ listSupportTeammates: jest.fn(), handSupportTicket: jest.fn() }));
jest.mock("../../ui/Button", () => ({
  Button: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("ButtonProbe", props),
}));
jest.mock("../../ui/FitSheet", () => ({
  FitSheet: (props: Record<string, unknown>) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const react = require("react") as typeof import("react");
    // The two areas FitSheet draws: the scrolling body, and the pinned footer.
    return react.createElement("FitSheetProbe", props,
      react.createElement("FitScroll", null, props.children as React.ReactNode),
      react.createElement("FitFooter", null, props.footer as React.ReactNode));
  },
}));

/* eslint-disable import/first */
import { SupportHandOffSheet } from "../SupportHandOffSheet";
/* eslint-enable import/first */

interface Node { type: unknown; props: Record<string, unknown>; findAll(p: (n: Node) => boolean): Node[] }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as { create(el: React.ReactElement): { root: Node }; act(cb: () => void): void };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ids = (root: Node, type: string, id: string): number =>
  root.findAll((n) => n.type === type)[0]!.findAll((n) => typeof n.type === "string" && n.props.testID === id).length;

describe("#4764 Hand to a teammate", () => {
  test("teammates scroll, Cancel is in the footer", () => {
    let tree!: { root: Node };
    TestRenderer.act(() => {
      tree = TestRenderer.create(<SupportHandOffSheet visible ticketId="t" onClose={jest.fn()} onSettled={jest.fn()} />);
    });
    expect(tree.root.findAll((n) => n.type === "FitSheetProbe")).toHaveLength(1);
    expect(ids(tree.root, "FitFooter", "support-hand-cancel")).toBe(1);
    expect(ids(tree.root, "FitScroll", "support-hand-cancel")).toBe(0);
    expect(ids(tree.root, "FitScroll", "support-hand-mate-u-1")).toBeGreaterThan(0);
  });
});
