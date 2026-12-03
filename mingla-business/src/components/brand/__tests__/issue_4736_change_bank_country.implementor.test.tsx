// MINGLA-INVARIANT: I-4736-COUNTRY-CHANGE-NATIVE | issue #4736 | On a phone the bank country stays changeable until details are submitted (bankCountryChangeable: no submission, no attached Nigerian bank); a change goes through the confirm sheet and change_country (idle, busy, refused, no connection, done); once refused or submitted the country shows locked with Contact support.
/**
 * #4736 S4 — the Change control, the confirm sheet and the locked state.
 *
 * FAILS-ON-REVERT: treating "started" as locked, or a submitted account as
 * changeable, fails block 1; the sheet calling onDone on a refusal or not
 * offering Try again when offline fails block 2; the setup steps losing the
 * phone sheet path fails block 3.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
import fs from "fs";
import path from "path";
import React from "react";

import { bankCountryChangeable } from "../../../services/brandSetupCore";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("expo-haptics", () => ({ notificationAsync: jest.fn(), NotificationFeedbackType: { Success: "s", Warning: "w" } }));
jest.mock("../../ui/Sheet", () => {
  const { View } = require("react-native");
  return { Sheet: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => (visible ? <View testID="sheet">{children}</View> : null) };
});
jest.mock("../../ui/Button", () => {
  const { Pressable, Text } = require("react-native");
  return {
    Button: ({ label, onPress, testID, disabled }: { label: string; onPress: () => void; testID?: string; disabled?: boolean }) => (
      <Pressable accessibilityLabel={label} onPress={onPress} testID={testID} accessibilityState={{ disabled: disabled === true }}>
        <Text>{label}</Text>
      </Pressable>
    ),
  };
});

type Node = { type: unknown; props: Record<string, unknown>; children: (Node | string)[] };
type Tree = { root: { findAllByProps: (p: Record<string, unknown>) => Node[] }; unmount: () => void };
const TestRenderer = require("react-test-renderer") as {
  act: (cb: () => Promise<void> | void) => Promise<void>;
  create: (el: React.ReactElement) => Tree;
};
const textOf = (n: Node | string): string => (typeof n === "string" ? n : n.children.map(textOf).join(""));
const host = (tree: Tree, testID: string): Node[] => tree.root.findAllByProps({ testID }).filter((n) => typeof n.type === "string");
const press = async (tree: Tree, testID: string): Promise<void> => {
  const node = tree.root.findAllByProps({ testID }).find((n) => typeof n.props.onPress === "function");
  if (node === undefined) throw new Error(`no ${testID}`);
  await TestRenderer.act(async () => {
    (node.props.onPress as () => void)();
    for (let i = 0; i < 3; i += 1) await new Promise<void>((r) => setTimeout(r, 0));
  });
};

describe("#4736 S4 — 1. when the bank country can still change", () => {
  test("nothing started or a started (unsubmitted) setup is changeable", () => {
    expect(bankCountryChangeable({ stripeState: "none", bankConnected: false })).toBe(true);
    expect(bankCountryChangeable({ stripeState: "started", bankConnected: false })).toBe(true);
  });
  test("submitted, more information due, or a Nigerian bank attached is locked", () => {
    expect(bankCountryChangeable({ stripeState: "submitted", bankConnected: false })).toBe(false);
    expect(bankCountryChangeable({ stripeState: "action_needed", bankConnected: false })).toBe(false);
    expect(bankCountryChangeable({ stripeState: "none", bankConnected: true })).toBe(false);
  });
});

describe("#4736 S4 — 2. the confirm sheet (idle, busy, refused, no connection, done)", () => {
  const { ChangeBankCountrySheet } = require("../ChangeBankCountrySheet") as typeof import("../ChangeBankCountrySheet");
  const mount = async (change: (to: string) => Promise<"changed" | "refused" | "offline">) => {
    const onDone = jest.fn();
    const onRefused = jest.fn();
    const onClose = jest.fn();
    let tree!: Tree;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        <ChangeBankCountrySheet visible from="GB" to="NG" change={change} onClose={onClose} onDone={onDone} onRefused={onRefused} onSupport={jest.fn()} />,
      );
    });
    return { tree, onDone, onRefused, onClose };
  };

  test("idle: says what happens to the unfinished setup, in plain words, no partner name", async () => {
    const { tree } = await mount(async () => "changed");
    const text = textOf(tree.root as unknown as Node);
    expect(text).toContain("Change bank country?");
    expect(text).toContain("We close the unfinished United Kingdom setup. Nothing was submitted, so nothing is lost.");
    expect(text).toContain("You'll add a bank in Nigeria next.");
    expect(text).toContain("New prices and payouts use NGN.");
    expect(text).toContain("Switch to Nigeria");
    expect(text).toContain("Keep United Kingdom");
    expect(text).not.toMatch(/stripe|paystack|business/i);
    tree.unmount();
  });

  test("busy then done: one call, the parent is told the new country", async () => {
    let release: (v: "changed") => void = () => undefined;
    const change = jest.fn(() => new Promise<"changed">((r) => { release = r; }));
    const { tree, onDone } = await mount(change);
    await press(tree, "change-bank-country-confirm");
    expect(textOf(tree.root as unknown as Node)).toContain("Switching…");
    await press(tree, "change-bank-country-confirm");
    expect(change).toHaveBeenCalledTimes(1);
    await TestRenderer.act(async () => { release("changed"); await Promise.resolve(); });
    expect(onDone).toHaveBeenCalledWith("NG");
    tree.unmount();
  });

  test("refused: the locked answer with Contact support; never onDone", async () => {
    const { tree, onDone, onRefused } = await mount(async () => "refused");
    await press(tree, "change-bank-country-confirm");
    expect(host(tree, "change-bank-country-refused")).toHaveLength(1);
    expect(textOf(tree.root as unknown as Node)).toContain("Your details were already submitted, so your bank country is now set.");
    expect(host(tree, "change-bank-country-support")).toHaveLength(1);
    expect(onRefused).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
    tree.unmount();
  });

  test("no connection (or a thrown error): nothing changed, Try again stays", async () => {
    const change = jest.fn(async (): Promise<"offline"> => { throw new Error("offline"); });
    const { tree, onDone } = await mount(change);
    await press(tree, "change-bank-country-confirm");
    expect(host(tree, "change-bank-country-offline")).toHaveLength(1);
    expect(host(tree, "change-bank-country-confirm")).toHaveLength(1);
    expect(onDone).not.toHaveBeenCalled();
    tree.unmount();
  });
});

describe("#4736 S4 — 3. wiring on the setup steps and Payments (phones only)", () => {
  const ROOT = path.resolve(__dirname, "../../../..");
  const flow = fs.readFileSync(path.join(ROOT, "src/components/brand/BrandCreationFlow.tsx"), "utf8");
  const onboard = fs.readFileSync(path.join(ROOT, "src/components/brand/BrandOnboardView.tsx"), "utf8");
  test("setup: Pay step and Country step read bankCountryChangeable on a phone; web keeps its rule", () => {
    expect(flow).toMatch(/changeable=\{bankCountryChangeable\(facts\)\}/);
    expect(flow).toMatch(/Platform\.OS !== "web"\s*\?\s*!bankCountryChangeable\(facts\)/);
    expect(flow).toMatch(/if \(Platform\.OS !== "web" && current !== null\) \{\s*setConfirmTo\(selected\);/);
    expect(flow).toMatch(/changeBrandPayoutCountry\(brandId, to\)/);
    expect(flow).toMatch(/<BankCountryLockedNote/);
  });
  test("Payments: Change opens the list, a different pick opens the sheet, a locked account shows the note", () => {
    expect(onboard).toMatch(/testID="onboard-change-country"/);
    expect(onboard).toMatch(/if \(Platform\.OS === "web" \|\| !changingCountryRef\.current\) return false;[\s\S]*?setCountryChangeTo\(countryCode\);\s*return true;/);
    expect(onboard).toMatch(/if \(interceptCountryChangeRef\.current\(countryCode\)\) return;/);
    expect(onboard).toMatch(/changeBrandPayoutCountry\(brand\.id, to\)/);
    expect(onboard).toMatch(/countryPickerLocked \? \(\s*<BankCountryLockedNote/);
    expect(onboard).toMatch(/showChooseCountry=\{Platform\.OS !== "web"\}/);
  });
});
