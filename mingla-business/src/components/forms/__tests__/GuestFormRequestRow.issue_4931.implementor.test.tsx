/* eslint-disable import/first */
/**
 * #4931 SC-6 — the Ask card is one row: form name, "a of n answered" (or "a+" when the read was
 * capped), and a short Ask button that opens the request sheet.
 * FAILS ON REVERT: restore the two-line title/line copy, or drop the truncated "a+" branch.
 */
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockIndex: unknown = null;
jest.mock("../../../hooks/useBrandForms", () => ({ useRosterAnswers: () => ({ data: mockIndex }) }));
jest.mock("../FormRequestSheet", () => ({ FormRequestSheet: "FormRequestSheetProbe" }));
jest.mock("../useFormsToast", () => ({ useFormsToast: () => ({ show: jest.fn(), toast: null }) }));
jest.mock("../../ui/Button", () => ({ Button: "ButtonProbe" }));
jest.mock("../../ui/Icon", () => ({ Icon: "Icon" }));

interface Node { type: unknown; props: Record<string, unknown>; children: Array<Node | string>; findAll: (p: (n: Node) => boolean) => Node[] }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as { create: (e: React.ReactElement) => { root: Node }; act: (fn: () => void) => void };

import { GuestFormRequestRow } from "../GuestFormRequestRow";

const index = (total: number, notAnswered: number, truncated: boolean): unknown => ({
  formName: "Dietary needs and plus-one names for the long weekend",
  page: { total, form: { id: "f1", status: "live" } },
  notAnswered: new Map(Array.from({ length: notAnswered }, (_, i) => [`g${i}`, {}])),
  truncated,
});
const render = (): { root: Node } => {
  let r!: { root: Node };
  TestRenderer.act(() => { r = TestRenderer.create(<GuestFormRequestRow eventId="e1" />); });
  return r;
};
const text = (n: Node): string => n.children.map((c) => (typeof c === "string" ? c : text(c))).join("");

describe("GuestFormRequestRow (#4931)", () => {
  test("one 60pt row: one-line name, 'a of n answered', and a short Ask button", () => {
    mockIndex = index(4, 6, false);
    const r = render();
    const [count] = r.root.findAll((n) => n.props.testID === "guest-form-request-count");
    expect(text(count)).toBe("4 of 10 answered");
    const names = r.root.findAll((n) => n.type === "Text" && text(n).startsWith("Dietary"));
    // Neither line is cut at the largest text.
    expect([names.length, names[0].props.numberOfLines, count.props.numberOfLines]).toEqual([1, undefined, undefined]);
    const [ask] = r.root.findAll((n) => n.type === "ButtonProbe");
    expect(ask.props.label).toBe("Ask");
  });

  test("ADVERSARIAL: zero answers and a capped read never lie", () => {
    mockIndex = index(0, 0, false);
    expect(text(render().root.findAll((n) => n.props.testID === "guest-form-request-count")[0])).toBe("0 of 0 answered");
    mockIndex = index(200, 50, true);
    expect(text(render().root.findAll((n) => n.props.testID === "guest-form-request-count")[0])).toBe("200+ answered");
  });

  test("no live form: nothing is drawn", () => {
    mockIndex = null;
    expect(render().root.findAll((n) => n.props.testID === "guest-form-request-row")).toHaveLength(0);
  });
});
