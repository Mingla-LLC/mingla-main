// MINGLA-INVARIANT: I-4736-PHONE-LEAVES-NIGERIA-VIA-CHANGE | issue #4736 | On a phone, leaving the Nigerian rail only ever goes through change_country (the confirm sheet): the payout country field, the Payments Nigeria form and bank setup never call clear_provider; web keeps clear_provider.
/**
 * #4736 pass 8 — the payout country field (creators' inline prompt, brand
 * creation) and the Payments Nigeria form.
 *
 * FAILS-ON-REVERT: removing the phone branch in BrandPayoutCountryField makes
 * the phone test send clear_provider; removing it in BrandPaymentsView fails
 * the wiring test.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
import fs from "fs";
import path from "path";
import React from "react";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockClear = jest.fn(async (_brandId: string) => undefined);
const mockSelect = jest.fn(async (_brandId: string) => undefined);
const mockUpdate = jest.fn(async (input: { patch: Record<string, unknown> }) => input.patch);

jest.mock("expo-haptics", () => ({ notificationAsync: jest.fn(), selectionAsync: jest.fn(), NotificationFeedbackType: { Success: "s", Warning: "w" } }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "47360000-0000-4000-a000-000000000001" } }) }));
jest.mock("../../../hooks/useBrands", () => ({ useUpdateBrand: () => ({ mutateAsync: (i: { patch: Record<string, unknown> }) => mockUpdate(i) }) }));
jest.mock("../../../services/brandPaystackService", () => ({
  clearPaystackProvider: (id: string) => mockClear(id),
  selectPaystackProvider: (id: string) => mockSelect(id),
}));
jest.mock("../../../services/brandPayoutCountryService", () => ({ rememberBrandPayoutCountry: jest.fn(async () => true) }));
jest.mock("../BrandStripeCountryPicker", () => {
  const { View } = require("react-native");
  return {
    PayoutCountrySheet: (props: { visible: boolean; onPick: (code: string) => void }) =>
      props.visible ? <View testID="country-list" onPick={props.onPick} /> : null,
  };
});
jest.mock("../ChangeBankCountrySheet", () => {
  const { View } = require("react-native");
  return {
    ChangeBankCountrySheet: (props: { from: string; to: string }) => (
      <View testID="change-bank-country-sheet" accessibilityHint={`${props.from}->${props.to}`} />
    ),
  };
});
jest.mock("../../ui/Button", () => {
  const { Pressable, Text } = require("react-native");
  return { Button: ({ label, onPress }: { label: string; onPress: () => void }) => <Pressable accessibilityLabel={label} onPress={onPress}><Text>{label}</Text></Pressable> };
});

type Node = { type: unknown; props: Record<string, unknown> };
type Tree = { root: { findAllByProps: (p: Record<string, unknown>) => Node[] }; unmount: () => void };
const TestRenderer = require("react-test-renderer") as {
  act: (cb: () => Promise<void> | void) => Promise<void>;
  create: (el: React.ReactElement) => Tree;
};
const host = (tree: Tree, testID: string): Node[] => tree.root.findAllByProps({ testID }).filter((n) => typeof n.type === "string");
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const nigeriaBrand = {
  id: "47360000-0000-4000-b000-000000000009",
  displayName: "Harmattan Club",
  paymentProvider: "paystack",
  paymentCountry: "NG",
  payoutCountry: "NG",
  defaultCurrency: "NGN",
  countryCode: "NG",
  tagline: "",
  bio: "",
} as unknown as import("../../../types/brand").Brand;

const setOs = (os: "ios" | "web"): void => {
  Object.defineProperty(require("react-native").Platform, "OS", { configurable: true, get: () => os });
};

const mountAndPick = async (code: string): Promise<Tree> => {
  const { BrandPayoutCountryField } = require("../BrandPayoutCountryField") as typeof import("../BrandPayoutCountryField");
  let tree!: Tree;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(<BrandPayoutCountryField brand={nigeriaBrand} defaultOpen />);
  });
  await TestRenderer.act(async () => { await wait(0); });
  const list = host(tree, "country-list")[0];
  if (list === undefined) throw new Error("country list not open");
  await TestRenderer.act(async () => {
    (list.props.onPick as (c: string) => void)(code);
    await wait(0);
  });
  return tree;
};

describe("#4736 pass 8 — the payout country field on a phone never clears Nigeria", () => {
  beforeEach(() => {
    mockClear.mockClear();
    mockSelect.mockClear();
    mockUpdate.mockClear();
  });
  afterEach(() => setOs("web"));

  test("phone: Nigeria -> United Kingdom opens the confirm sheet (after the list closes); no clear_provider, no currency write", async () => {
    setOs("ios");
    const tree = await mountAndPick("GB");
    expect(mockClear).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(host(tree, "change-bank-country-sheet")).toHaveLength(0);
    await TestRenderer.act(async () => { await wait(450); });
    const sheet = host(tree, "change-bank-country-sheet");
    expect(sheet).toHaveLength(1);
    expect(sheet[0]!.props.accessibilityHint).toBe("NG->GB");
    expect(mockClear).not.toHaveBeenCalled();
    await TestRenderer.act(async () => tree.unmount());
  });

  // #4736 round 2 — web now follows the same rule (no clear_provider).
  test("web too: leaving Nigeria opens the confirm sheet and never sends clear_provider", async () => {
    setOs("web");
    const tree = await mountAndPick("GB");
    await TestRenderer.act(async () => { await wait(450); });
    expect(mockClear).not.toHaveBeenCalled();
    expect(host(tree, "change-bank-country-sheet")).toHaveLength(1);
    await TestRenderer.act(async () => tree.unmount());
  });
});

describe("#4736 pass 8 — the Payments Nigeria form (phone and web)", () => {
  test("'Choose a different country' opens the change field before any clear_provider", () => {
    const ROOT = path.resolve(__dirname, "../../../..");
    const payments = fs.readFileSync(path.join(ROOT, "src/components/brand/BrandPaymentsView.tsx"), "utf8");
    const handler = payments.slice(payments.indexOf("const handleClearProvider = (): void => {"));
    // #4736 round 2 — phone and web: always the change field, never a clear.
    expect(handler).toMatch(/^const handleClearProvider = \(\): void => \{[\s\S]{0,400}setNgCountryChangeOpen\(true\);\s*\};/);
    expect(payments).not.toMatch(/clearPaystackMutation/);
    expect(payments).toMatch(/\{ngCountryChangeOpen \? \(\s*React\.createElement\(loadBrandPayoutCountryField\(\), \{\s*brand,\s*defaultOpen: true,/);
  });
});
