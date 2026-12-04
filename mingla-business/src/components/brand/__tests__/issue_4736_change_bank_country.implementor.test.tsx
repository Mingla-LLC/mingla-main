// MINGLA-INVARIANT: I-4736-COUNTRY-CHANGE-NATIVE | issue #4736 | On a phone the bank country stays changeable until details are submitted, as the server's one rule answers it (brand-stripe-onboard country_change_status: the partner's details_submitted plus every local refusal), never the setup state; a change goes through the confirm sheet and change_country (idle, busy, refused, no connection, done); once refused or submitted the country shows locked with Contact support.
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

import { bankCountryChangeKeys, bankCountryChangeView } from "../../../hooks/useBankCountryChangeStatus";
import { healRememberedPayoutCountry } from "../../../services/brandPayoutCountryService";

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

describe("#4736 rework 4 — 1. the server's answer decides Change (never the setup state)", () => {
  test("action_needed with nothing submitted: the server says changeable, so Change is shown", () => {
    // P1-1: after one close of secure setup the setup state is
    // "action_needed" (information due), yet nothing was submitted.
    expect(bankCountryChangeView({ changeable: true, reason: null })).toBe("change");
  });
  test("could not check right now: Change stays offered (the change itself is checked again)", () => {
    expect(bankCountryChangeView({ changeable: null, reason: "stripe_state_unknown" })).toBe("change");
  });
  test("details submitted or money moved: locked; not an owner: nothing (owner banner); not read yet: nothing", () => {
    expect(bankCountryChangeView({ changeable: false, reason: "details_submitted" })).toBe("locked");
    expect(bankCountryChangeView({ changeable: false, reason: "local_money_movement" })).toBe("locked");
    expect(bankCountryChangeView({ changeable: false, reason: "forbidden" })).toBe("hidden");
    expect(bankCountryChangeView(undefined)).toBe("hidden");
  });
  test("the screens no longer gate Change on the setup state", () => {
    const ROOT = path.resolve(__dirname, "../../../..");
    const flow = fs.readFileSync(path.join(ROOT, "src/components/brand/BrandCreationFlow.tsx"), "utf8");
    const core = fs.readFileSync(path.join(ROOT, "src/services/brandSetupCore.ts"), "utf8");
    expect(core).not.toMatch(/bankCountryChangeable/);
    expect(flow).toMatch(/useBankCountryChangeStatus\(/);
    expect(flow).not.toMatch(/stripeState === "none" \|\| facts\.stripeState === "started"/);
  });
});

describe("#4736 rework 5 — the answer belongs to the person asking, and the Nigeria form follows it", () => {
  test("the query key is scoped to the signed-in user, then the brand", () => {
    expect(bankCountryChangeKeys.status("user-a", "brand-1")).toEqual(["bank-country-change", "user-a", "brand-1"]);
    expect(bankCountryChangeKeys.status("user-a", "brand-1")).not.toEqual(bankCountryChangeKeys.status("user-b", "brand-1"));
    expect(bankCountryChangeKeys.status("user-a", "brand-1").slice(0, 1)).toEqual([...bankCountryChangeKeys.all]);
  });
  test("leaving the Nigeria form on a phone: a lock shows the lock, anything else (incl. no answer) opens the sheet path", () => {
    const ROOT = path.resolve(__dirname, "../../../..");
    const onboard = fs.readFileSync(path.join(ROOT, "src/components/brand/BrandOnboardView.tsx"), "utf8");
    // rework 7 (P2-3): on a phone, only a lock stops the reroute; no answer
    // yet never falls through to clear-provider (behaviour: N2-phone).
    expect(onboard).toMatch(/countryChangeQuery\.data\?\.changeable === false && bankCountryChange === "locked"\) \{\s*setNigeriaChangeLocked\(true\);\s*return;\s*\}\s*startNigeriaCountryChange\(\);/);
    expect(onboard).toMatch(/\(paystackSelected \|\|/);
    expect(onboard).toMatch(/nigeriaChangeLocked \? <BankCountryLockedNote/);
  });
});

describe("#4736 rework 7 — P3: Keep puts the list back on the saved country", () => {
  test("the Country step's sheet close restores the saved selection", () => {
    const ROOT = path.resolve(__dirname, "../../../..");
    const flow = fs.readFileSync(path.join(ROOT, "src/components/brand/BrandCreationFlow.tsx"), "utf8");
    expect(flow).toMatch(/onClose=\{\(\) => \{[\s\S]{0,240}setConfirmTo\(null\);\s*setSelected\(current\);/);
  });
});

describe("#4736 rework 4 — P2-2: a detached account never rewrites the saved country", () => {
  test("Payments and bank setup pass the account country only while it is live", () => {
    const ROOT = path.resolve(__dirname, "../../../..");
    const payments = fs.readFileSync(path.join(ROOT, "src/components/brand/BrandPaymentsView.tsx"), "utf8");
    const onboard = fs.readFileSync(path.join(ROOT, "src/components/brand/BrandOnboardView.tsx"), "utf8");
    expect(payments).toMatch(/stripeStatusQuery\.data\?\.detached_at == null \? stripeStatusQuery\.data\?\.country \?\? null : null/);
    expect(onboard).toMatch(/statusQuery\.data\?\.detached_at == null \? statusQuery\.data\?\.country \?\? null : null/);
  });
  test("with no live account country, heal writes nothing", () => {
    const remember = jest.fn();
    jest.isolateModules(() => {
      jest.doMock("../../../services/supabase", () => ({ supabase: { from: jest.fn(), rpc: remember } }));
      const svc = require("../../../services/brandPayoutCountryService") as typeof import("../../../services/brandPayoutCountryService");
      svc.healRememberedPayoutCountry({ brandId: "4736a0b1-0000-4000-8000-000000004736", rememberedCountry: "NG", accountCountry: null });
    });
    expect(remember).not.toHaveBeenCalled();
    void healRememberedPayoutCountry;
  });
});

describe("#4736 S4 — 2. the confirm sheet (idle, busy, refused, no connection, done)", () => {
  const { ChangeBankCountrySheet } = require("../ChangeBankCountrySheet") as typeof import("../ChangeBankCountrySheet");
  const mount = async (change: (to: string) => Promise<"changed" | "refused" | "forbidden" | "offline">) => {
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
    await TestRenderer.act(async () => tree.unmount());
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
    await TestRenderer.act(async () => tree.unmount());
  });

  test("refused: the locked answer with Contact support; never onDone", async () => {
    const { tree, onDone, onRefused } = await mount(async () => "refused");
    await press(tree, "change-bank-country-confirm");
    expect(host(tree, "change-bank-country-refused")).toHaveLength(1);
    expect(textOf(tree.root as unknown as Node)).toContain("Your details were already submitted, so your bank country is now set.");
    expect(host(tree, "change-bank-country-support")).toHaveLength(1);
    expect(onRefused).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
    await TestRenderer.act(async () => tree.unmount());
  });

  test("no connection (or a thrown error): nothing changed, Try again stays", async () => {
    const change = jest.fn(async (): Promise<"offline"> => { throw new Error("offline"); });
    const { tree, onDone } = await mount(change);
    await press(tree, "change-bank-country-confirm");
    expect(host(tree, "change-bank-country-offline")).toHaveLength(1);
    expect(host(tree, "change-bank-country-confirm")).toHaveLength(1);
    expect(onDone).not.toHaveBeenCalled();
    await TestRenderer.act(async () => tree.unmount());
  });
});

describe("#4736 rework 3 — 2b. not a brand owner, and what each server answer means", () => {
  const { ChangeBankCountrySheet } = require("../ChangeBankCountrySheet") as typeof import("../ChangeBankCountrySheet");
  test("forbidden (403): the owner-only answer, never 'check your connection', never locked", async () => {
    const onRefused = jest.fn();
    const onDone = jest.fn();
    let tree!: Tree;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        <ChangeBankCountrySheet visible from="GB" to="IE" change={async () => "forbidden"} onClose={jest.fn()} onDone={onDone} onRefused={onRefused} onSupport={jest.fn()} />,
      );
    });
    await press(tree, "change-bank-country-confirm");
    const text = textOf(tree.root as unknown as Node);
    expect(host(tree, "change-bank-country-forbidden")).toHaveLength(1);
    expect(text).toContain("Only a brand owner can change the bank country.");
    expect(text).not.toContain("Check your connection");
    expect(onRefused).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    await TestRenderer.act(async () => tree.unmount());
  });

  test("changeBrandPayoutCountry: only 409 is locked; 403 forbidden; 503 and network are Try again", async () => {
    const invoke = jest.fn();
    jest.doMock("../../../services/supabase", () => ({ supabase: { functions: { invoke } } }));
    const { changeBrandPayoutCountry } = require("../../../services/brandSetupService") as typeof import("../../../services/brandSetupService");
    const answer = async (status: number | null): Promise<string> => {
      invoke.mockResolvedValueOnce(status === null ? { data: { payout_country: "IE" }, error: null } : { data: null, error: { context: { status } } });
      return changeBrandPayoutCountry("4736a0b1-0000-4000-8000-000000004736", "IE");
    };
    expect(await answer(null)).toBe("changed");
    expect(await answer(409)).toBe("refused");
    expect(await answer(403)).toBe("forbidden");
    expect(await answer(503)).toBe("offline");
    expect(await answer(500)).toBe("offline");
    invoke.mockResolvedValueOnce({ data: null, error: { message: "Failed to fetch" } });
    expect(await changeBrandPayoutCountry("4736a0b1-0000-4000-8000-000000004736", "IE")).toBe("offline");
    expect(invoke).toHaveBeenLastCalledWith("brand-stripe-onboard", {
      body: { action: "change_country", brand_id: "4736a0b1-0000-4000-8000-000000004736", country: "IE" },
    });
  });
});

describe("#4736 S4 — 3. wiring on the setup steps and Payments (phones only)", () => {
  const ROOT = path.resolve(__dirname, "../../../..");
  const flow = fs.readFileSync(path.join(ROOT, "src/components/brand/BrandCreationFlow.tsx"), "utf8");
  const onboard = fs.readFileSync(path.join(ROOT, "src/components/brand/BrandOnboardView.tsx"), "utf8");
  test("setup: Pay step and Country step read the server answer on a phone; web keeps its rule", () => {
    expect(flow).toMatch(/changeView=\{countryChange\}/);
    expect(flow).toMatch(/Platform\.OS !== "web"\s*\?\s*countryChange === "locked"/);
    expect(flow).toMatch(/if \(Platform\.OS !== "web" && current !== null\) \{\s*setConfirmTo\(selected\);/);
    expect(flow).toMatch(/changeBrandPayoutCountry\(brandId, to\)/);
    expect(flow).toMatch(/<BankCountryLockedNote/);
  });
  test("Payments: Change opens the list, a different pick opens the sheet, a locked account shows the note", () => {
    expect(onboard).toMatch(/testID="onboard-change-country"/);
    expect(onboard).toMatch(/if \(Platform\.OS === "web" \|\| !changingCountryRef\.current\) \{\s*cancelPendingSheet\(\);\s*return false;[\s\S]*?setCountryChangeTo\(countryCode\);[\s\S]{0,40}COUNTRY_LIST_CLOSE_MS\);\s*return true;/);
    expect(onboard).toMatch(/if \(interceptCountryChangeRef\.current\(countryCode\)\) return;/);
    expect(onboard).toMatch(/changeBrandPayoutCountry\(brand\.id, to\)/);
    expect(onboard).toMatch(/bankCountryChange === "locked" \? \(\s*<BankCountryLockedNote/);
    // P2-3: leaving the Nigeria form on a phone goes through the sheet.
    expect(onboard).toMatch(/setChangeFrom\(NIGERIA_COUNTRY\);\s*setChangingCountry\(true\);/);
    expect(onboard).toMatch(/showChooseCountry=\{Platform\.OS !== "web"\}/);
  });
});
