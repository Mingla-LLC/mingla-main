// MINGLA-INVARIANT: I-4736-COUNTRY-CHANGE-REFRESHES-PAYOUT-CURRENCY | issue #4736 | A successful bank country change (change_country) refreshes every payment-state entry, including Payments' payout screen (brand_get_payout_screen, which carries the payout currency), so no screen keeps the old currency until a restart.
/**
 * #4736 pre-PR pass (P3) — after Nigeria -> Germany, Payments kept showing ₦
 * until the app restarted. The currency comes from the payout screen query
 * (brandKeys.payoutScreen), which no change path refreshed.
 *
 * FAILS-ON-REVERT: dropping the payout screen from the payment-state refresh
 * fails the first two tests; dropping refreshAfterBankCountryChange from the
 * payout country field's onDone fails the render test; dropping it from bank
 * setup or brand creation fails the wiring test.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
import fs from "fs";
import path from "path";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockSheetProps: { current: { onDone?: () => void } | null } = { current: null };

jest.mock("expo-haptics", () => ({ notificationAsync: jest.fn(), selectionAsync: jest.fn(), NotificationFeedbackType: { Success: "s", Warning: "w" } }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "47360000-0000-4000-a000-000000000001" } }) }));
jest.mock("../../../hooks/useBrands", () => ({ useUpdateBrand: () => ({ mutateAsync: jest.fn(async () => ({})) }) }));
jest.mock("../../../services/brandPaystackService", () => ({
  clearPaystackProvider: jest.fn(async () => undefined),
  selectPaystackProvider: jest.fn(async () => undefined),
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
    ChangeBankCountrySheet: (props: { onDone: () => void }) => {
      mockSheetProps.current = props;
      return <View testID="change-bank-country-sheet" />;
    },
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

const BRAND_ID = "47360000-0000-4000-b000-000000000011";
const PAYOUT_SCREEN_KEY = ["brand", BRAND_ID, "payout-screen"];

const nigeriaBrand = {
  id: BRAND_ID,
  displayName: "Harmattan Club",
  paymentProvider: "paystack",
  paymentCountry: "NG",
  payoutCountry: "NG",
  defaultCurrency: "NGN",
  countryCode: "NG",
  tagline: "",
  bio: "",
} as unknown as import("../../../types/brand").Brand;

const seededClient = (): QueryClient => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  client.setQueryData(PAYOUT_SCREEN_KEY, { currency: "NGN", releases: [] });
  return client;
};

const setOs = (os: "ios" | "web"): void => {
  Object.defineProperty(require("react-native").Platform, "OS", { configurable: true, get: () => os });
};

describe("#4736 P3 — a bank country change refreshes the Payments currency", () => {
  afterEach(() => setOs("web"));

  test("the payout screen key has one owner and is a payment-state entry", () => {
    const { brandKeys } = require("../../../hooks/brandKeys") as typeof import("../../../hooks/brandKeys");
    const { brandPayoutScreenKey } = require("../../../hooks/useBrandPayoutScreen") as typeof import("../../../hooks/useBrandPayoutScreen");
    const { brandPaymentStateQueryKeys } = require("../../../hooks/brandPaymentStateRefresh") as typeof import("../../../hooks/brandPaymentStateRefresh");
    expect(brandKeys.payoutScreen(BRAND_ID)).toEqual(PAYOUT_SCREEN_KEY);
    expect(brandPayoutScreenKey(BRAND_ID)).toEqual(PAYOUT_SCREEN_KEY);
    expect(brandPaymentStateQueryKeys(BRAND_ID)).toContainEqual(PAYOUT_SCREEN_KEY);
  });

  test("refreshAfterBankCountryChange marks the cached ₦ payout screen stale, plus the change answer", () => {
    const { refreshAfterBankCountryChange } = require("../../../hooks/brandPaymentStateRefresh") as typeof import("../../../hooks/brandPaymentStateRefresh");
    const client = seededClient();
    client.setQueryData(["bank-country-change", "u", BRAND_ID], { view: "change" });
    refreshAfterBankCountryChange(client, BRAND_ID);
    expect(client.getQueryState(PAYOUT_SCREEN_KEY)?.isInvalidated).toBe(true);
    expect(client.getQueryState(["bank-country-change", "u", BRAND_ID])?.isInvalidated).toBe(true);
    expect(() => refreshAfterBankCountryChange({ invalidateQueries: () => { throw new Error("x"); } } as never, BRAND_ID)).not.toThrow();
  });

  test("phone: the payout country field's change (Nigeria -> Germany) refreshes the payout screen", async () => {
    setOs("ios");
    mockSheetProps.current = null;
    const client = seededClient();
    const { BrandPayoutCountryField } = require("../BrandPayoutCountryField") as typeof import("../BrandPayoutCountryField");
    let tree!: Tree;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        <QueryClientProvider client={client}>
          <BrandPayoutCountryField brand={nigeriaBrand} defaultOpen />
        </QueryClientProvider>,
      );
    });
    await TestRenderer.act(async () => { await wait(0); });
    const list = host(tree, "country-list")[0];
    if (list === undefined) throw new Error("country list not open");
    await TestRenderer.act(async () => {
      (list.props.onPick as (c: string) => void)("DE");
      await wait(450);
    });
    const sheet = mockSheetProps.current as { onDone?: () => void } | null;
    expect(sheet?.onDone).toBeDefined();
    expect(client.getQueryState(PAYOUT_SCREEN_KEY)?.isInvalidated).toBe(false);
    await TestRenderer.act(async () => {
      sheet!.onDone!();
      await wait(0);
    });
    expect(client.getQueryState(PAYOUT_SCREEN_KEY)?.isInvalidated).toBe(true);
    await TestRenderer.act(async () => tree.unmount());
  });

  test("bank setup and brand creation call the same refresh when the change succeeds", () => {
    const read = (f: string): string => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
    const onDoneBody = (src: string): string => {
      const start = src.indexOf("onDone={(to)");
      expect(start).toBeGreaterThan(-1);
      return src.slice(start, src.indexOf("onSupport", start));
    };
    expect(onDoneBody(read("BrandOnboardView.tsx"))).toMatch(/refreshAfterBankCountryChange\(queryClient, brand\.id\)/);
    expect(onDoneBody(read("BrandCreationFlow.tsx"))).toMatch(/refreshAfterBankCountryChange\(queryClient, brandId\)/);
  });
});
