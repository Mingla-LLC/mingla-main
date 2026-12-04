/**
 * #4736 D8 — the brand delete confirm step.
 *  - The Delete button turns on only when the typed name matches.
 *  - A brand with a payment account (or bank payouts) is told plainly that the
 *    delete closes it for good and payouts stop.
 *  - When no signed-in token could be found, the host sees the truthful,
 *    retryable "Nothing was deleted" message (not "Finishing sign-in").
 *
 * FAILS-ON-REVERT: remove PaymentAccountCloseWarning from the confirm step →
 * T2 fails; drop the auth-not-ready branch in handleSubmit → T4 fails.
 */
/* eslint-disable @typescript-eslint/no-require-imports, import/first */
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";

const baseCounts = {
  pastEventCount: 0,
  upcomingEventCount: 0,
  liveEventCount: 0,
  teamMemberCount: 1,
  hasStripeConnect: false,
  isPaystackBrand: false,
  hasBankPayouts: false,
};
let mockPreview: { data: unknown; isLoading: boolean; isError: boolean } = { data: baseCounts, isLoading: false, isError: false };
const mockMutateAsync = jest.fn<(input: unknown) => Promise<unknown>>();

jest.mock("../../../wrappers/SmartScrollView", () => {
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { ScrollView: RN.ScrollView, DONE_BAR_OCCUPIED: 53 };
});
jest.mock("../../ui/Sheet", () => {
  const R = jest.requireActual("react") as typeof React;
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { Sheet: (p: { children?: React.ReactNode }) => R.createElement(RN.View, null, p.children) };
});
jest.mock("../../ui/Button", () => {
  const R = jest.requireActual("react") as typeof React;
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return {
    Button: (p: { label: string; onPress: () => void; disabled?: boolean }) =>
      R.createElement(RN.Pressable, { accessibilityLabel: p.label, onPress: p.onPress, accessibilityState: { disabled: p.disabled === true } }),
  };
});
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../../diagnostics/sentry", () => ({ captureException: jest.fn() }));
jest.mock("../../../hooks/useBrands", () => ({
  useBrandCascadePreview: () => mockPreview,
  useSoftDeleteBrand: () => ({ mutateAsync: mockMutateAsync, isPending: false }),
}));

import { BrandDeleteSheet, closesPaymentAccount } from "../BrandDeleteSheet";
import { BRAND_DELETE_COPY as C } from "../brandDeleteCopy";
import type { Brand } from "../../../store/currentBrandStore";

interface Node { type: unknown; props: Record<string, unknown>; children: Array<Node | string>; findAll(p: (n: Node) => boolean): Node[] }
const TestRenderer = require("react-test-renderer") as {
  create(el: React.ReactElement): { root: Node; unmount(): void };
  act(cb: () => void | Promise<void>): Promise<void> | void;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: { root: Node; unmount(): void } | null = null;
afterEach(() => {
  if (tree !== null) TestRenderer.act(() => tree?.unmount());
  tree = null;
  mockMutateAsync.mockReset();
  mockPreview = { data: baseCounts, isLoading: false, isError: false };
});
const textOf = (n: Node | string): string => (typeof n === "string" ? n : n.children.map(textOf).join(" "));
const brand = { id: "b-1", displayName: "Lantern Room", accountId: "u-1", role: "owner" } as unknown as Brand;

const press = (root: Node, label: string): void => {
  const btn = root.findAll((n) => typeof n.type === "string" && n.props.accessibilityLabel === label)[0] as Node;
  TestRenderer.act(() => (btn.props.onPress as () => void)());
};
const deleteButton = (root: Node): Node =>
  root.findAll((n) => typeof n.type === "string" && n.props.accessibilityLabel === "Delete brand")[0] as Node;
const typeName = (root: Node, value: string): void => {
  const input = root.findAll((n) => n.props.accessibilityLabel === "Confirmation brand name" && typeof n.props.onChangeText === "function")[0] as Node;
  TestRenderer.act(() => (input.props.onChangeText as (v: string) => void)(value));
};
const toConfirm = (): Node => {
  TestRenderer.act(() => {
    tree = TestRenderer.create(<BrandDeleteSheet visible brand={brand} accountId="u-1" onClose={() => undefined} />);
  });
  const root = (tree as unknown as { root: Node }).root;
  press(root, "Continue");
  press(root, "Type to confirm");
  return root;
};

describe("#4736 D8 — delete confirm", () => {
  test("T1: Delete stays off until the brand name is typed (case-insensitive, trimmed)", () => {
    const root = toConfirm();
    expect((deleteButton(root).props.accessibilityState as { disabled: boolean }).disabled).toBe(true);
    typeName(root, "Lantern");
    expect((deleteButton(root).props.accessibilityState as { disabled: boolean }).disabled).toBe(true);
    typeName(root, "  lantern room ");
    expect((deleteButton(root).props.accessibilityState as { disabled: boolean }).disabled).toBe(false);
  });

  test("T2: a brand with a live payment account is told the delete closes it for good", () => {
    mockPreview = { data: { ...baseCounts, hasStripeConnect: true }, isLoading: false, isError: false };
    const root = toConfirm();
    const text = textOf(root);
    expect(text).toContain(C.delete.paymentCloseTitle);
    expect(text).toContain(C.delete.paymentCloseBody);
    expect(C.delete.paymentCloseTitle).toBe("This also closes this brand's payment account for good.");
    expect(C.delete.paymentCloseBody).toMatch(/Payouts stop/);
    expect(C.delete.paymentCloseBody).toMatch(/can't reopen/);
    expect(text).not.toMatch(/stripe|paystack/i);
    expect(closesPaymentAccount({ hasStripeConnect: false, hasBankPayouts: true })).toBe(true);
  });

  test("T3: no payment account, no warning", () => {
    const root = toConfirm();
    expect(textOf(root)).not.toContain(C.delete.paymentCloseTitle);
  });

  test("T4: no signed-in token → the truthful retry message; the name stays typed", async () => {
    mockMutateAsync.mockRejectedValue(
      Object.assign(new Error("x"), { name: "BusinessAuthNotReadyError" }),
    );
    const root = toConfirm();
    typeName(root, "Lantern Room");
    await TestRenderer.act(async () => {
      await (deleteButton(root).props.onPress as () => Promise<void>)();
    });
    expect(mockMutateAsync).toHaveBeenCalledWith({ brandId: "b-1", accountId: "u-1", confirmName: "Lantern Room" });
    const text = textOf(root);
    expect(text).toContain("We couldn't confirm you're signed in. Nothing was deleted. Try again.");
    expect(text).not.toContain("Finishing sign-in");
    expect((deleteButton(root).props.accessibilityState as { disabled: boolean }).disabled).toBe(false);
  });
});
