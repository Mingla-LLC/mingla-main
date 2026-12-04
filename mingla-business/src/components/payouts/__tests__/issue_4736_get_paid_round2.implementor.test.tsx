// MINGLA-INVARIANT: I-4736-GET-PAID-ONE-ENTRY | issue #4736 | One standalone get-paid sheet (no wizard state), one terms row that never renders a disabled empty box once accepted, money-flow choices whose selected state reads at least 3:1 against unselected, the bank country change on Host web, one "waiting for your bank" amount, and no "You're all set" without a bank.
/**
 * FAILS-ON-REVERT (each block names the fix it guards):
 *  - terms row: the accepted state back to a disabled box, or no tick when on
 *  - contrast: `materials.selected.choice` reverting to the grey selected fill
 *  - web country change: any `Platform.OS !== "web"` gate back on a country
 *    change piece, or the null web sheet stand-in returning
 *  - get-paid entry: GetPaidSheet importing BrandCreationFlow (wizard state)
 *  - all set: the setup rail or F4 heading saying "You're all set" with no bank
 *  - one amount: the to-do / Payments hero showing one release, not the total
 *  - D6: an unfinished setup (nothing past due) painted red
 */
/* eslint-disable @typescript-eslint/no-require-imports */
import fs from "node:fs";
import path from "node:path";
import React from "react";

import { color, materials } from "../../../constants/designSystem";
import { Chip } from "../../ui/Chip";
import { TermsCheckboxRow } from "../../ui/Checkbox";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Node = { type: unknown; props: Record<string, unknown>; children: unknown[] };
type Tree = { root: { findAllByProps: (p: Record<string, unknown>) => Node[] }; unmount: () => void };
const TestRenderer = require("react-test-renderer") as { act: (cb: () => void) => void; create: (el: React.ReactElement) => Tree };
const ROOT = path.resolve(__dirname, "../../../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

const mount = (el: React.ReactElement): Tree => {
  let tree!: Tree;
  TestRenderer.act(() => {
    tree = TestRenderer.create(el);
  });
  return tree;
};

// WCAG relative luminance / contrast.
const lum = (hex: string): number => {
  const v = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const SHEET = "#1e1e22";

describe("#4736 — the shared terms row", () => {
  test("unticked → ticked shows a tick and checked state; the whole row is the control", () => {
    let checked = false;
    const tree = mount(<TermsCheckboxRow checked={checked} onToggle={() => { checked = !checked; }} label="I agree" acceptedLabel="You accepted" />);
    const row = tree.root.findAllByProps({ testID: "terms-row" }).find((n) => typeof n.props.onPress === "function");
    expect(row).toBeDefined();
    expect(row?.props.accessibilityRole).toBe("checkbox");
    expect(row?.props.accessibilityState).toEqual({ checked: false, disabled: false });
    expect(tree.root.findAllByProps({ testID: "terms-row-box-tick" })).toHaveLength(0);
    TestRenderer.act(() => (row?.props.onPress as () => void)());
    expect(checked).toBe(true);
    tree.unmount();
    const on = mount(<TermsCheckboxRow checked onToggle={() => undefined} label="I agree" acceptedLabel="You accepted" />);
    expect(on.root.findAllByProps({ testID: "terms-row-box-tick" }).length).toBeGreaterThan(0);
    on.unmount();
  });

  test("already accepted: the accepted line, checked, never a disabled empty box", () => {
    const tree = mount(<TermsCheckboxRow checked={false} accepted onToggle={() => undefined} label="I agree" acceptedLabel="You accepted the Organiser Terms" />);
    const accepted = tree.root.findAllByProps({ testID: "terms-row-accepted" })[0];
    expect(accepted).toBeDefined();
    expect(accepted?.props.accessibilityState).toEqual({ checked: true, disabled: true });
    expect(accepted?.props.accessibilityLabel).toBe("You accepted the Organiser Terms");
    expect(tree.root.findAllByProps({ testID: "terms-row" }).filter((n) => typeof n.props.onPress === "function")).toHaveLength(0);
    tree.unmount();
  });

  test("setup's Get paid step, the terms gate and web bank connect all use it", () => {
    expect(read("src/components/brand/BrandCreationFlow.tsx")).toMatch(/<TermsCheckboxRow[\s\S]{0,120}accepted=\{termsDone\}/);
    expect(read("src/components/brand/BrandCreationFlow.tsx")).toMatch(/if \(termsDone\) setTicked\(true\);/);
    expect(read("src/components/onboarding/MinglaToSAcceptanceGate.tsx")).toMatch(/<TermsCheckboxRow/);
    expect(read("src/components/onboarding/MinglaToSAcceptanceGate.tsx")).not.toMatch(/backgroundColor: color\.accent/);
    expect(read("src/components/brand/BrandBankConnectBody.web.tsx")).toMatch(/<TermsCheckboxRow/);
    // D2 — the setup flow's Nigerian bank form does not ask a second time.
    expect(read("src/components/brand/BrandCreationFlow.tsx")).toMatch(/hideIntro termsHandledByParent/);
  });
});

describe("#4736 D1 — selected choice contrast", () => {
  const choice = materials.selected.choice;
  test("selected fill vs unselected (transparent on the sheet) ≥ 3:1; outline ≥ 3:1; label ≥ 4.5:1", () => {
    expect(contrast(choice.fill, SHEET)).toBeGreaterThanOrEqual(3);
    expect(contrast(choice.outline, SHEET)).toBeGreaterThanOrEqual(3);
    expect(contrast(color.textOnSelected, choice.fill)).toBeGreaterThanOrEqual(4.5);
  });
  test("Chip tone=choice: radio role, checked state and a tick when selected", () => {
    const tree = mount(<Chip label="Nigeria" tone="choice" selected onPress={() => undefined} testID="pill" />);
    const pill = tree.root.findAllByProps({ testID: "pill" }).find((n) => n.props.accessibilityRole !== undefined);
    expect(pill?.props.accessibilityRole).toBe("radio");
    expect(pill?.props.accessibilityState).toMatchObject({ checked: true });
    expect(tree.root.findAllByProps({ testID: "pill-tick" }).length).toBeGreaterThan(0);
    tree.unmount();
  });
  test("both country pickers use the one shared row", () => {
    expect(read("src/components/brand/PayoutCountryList.tsx")).toMatch(/<CountryChoiceRow/);
    expect(read("src/components/brand/BrandStripeCountryPicker.tsx")).toMatch(/<CountryChoiceRow/);
  });
});

describe("#4736 — bank country change on Host web", () => {
  test("no web null stand-in for the sheet, and the web parts load the real pieces", () => {
    expect(fs.existsSync(path.join(ROOT, "src/components/brand/ChangeBankCountrySheet.web.tsx"))).toBe(false);
    const web = read("src/components/brand/bankCountryChangeParts.web.tsx");
    expect(web).toMatch(/import\("\.\/ChangeBankCountrySheet"\)/);
    expect(read("src/components/brand/loadPhonePayoutCountryField.web.ts")).toMatch(/import\("\.\/BrandPayoutCountryField"\)/);
  });
  test("no Platform.OS web gate on any country-change piece", () => {
    const flow = read("src/components/brand/BrandCreationFlow.tsx");
    const onboard = read("src/components/brand/BrandOnboardView.tsx");
    const payments = read("src/components/brand/BrandPaymentsView.tsx");
    for (const src of [flow, onboard, payments]) {
      expect(src).not.toMatch(/Platform\.OS !== "web"[^\n]{0,80}(countryChange|bankCountryChange|ChangeBankCountrySheet|ngCountryChangeOpen|loadChangeBankCountrySheet|BankCountryLockedNote)/);
      expect(src).not.toMatch(/(countryChange|ngCountryChangeOpen)[^\n]{0,40}Platform\.OS !== "web"/);
    }
    expect(onboard).toMatch(/<LazyChangeCountryButton/);
    expect(flow).toMatch(/useBankCountryChangeStatus\(brandId, facts\?\.payoutCountry != null\)/);
  });
});

describe("#4736 — GetPaidSheet is standalone", () => {
  const src = read("src/components/payouts/GetPaidSheet.tsx");
  test("no wizard state: never imports BrandCreationFlow or its stepper", () => {
    expect(src).not.toMatch(/from "[^"]*(BrandCreationFlow|brandSetupStepper)"/);
    expect(src).toMatch(/useBrandSetupChecklist\(visible \? brandId : null\)/);
    expect(src).toMatch(/snapPoint=\{0\.85\}/);
    expect(src).toMatch(/Math\.max\(insets\.bottom, 16\) \+ 24/);
  });
  test("Payments opens it (and a teammate gets it, not a cut-off toast)", () => {
    const payments = read("src/components/brand/BrandPaymentsView.tsx");
    expect(payments).toMatch(/<LazyGetPaidSheet/);
    expect(payments).toMatch(/if \(!canMutatePayouts \|\| stripeStatus === "not_connected"\) \{\s*setGetPaidOpen\(true\);/);
  });
  test("bank attached only with a real bank", () => {
    const { payoutBankAttached: getPaidBankAttached } = require("../../../utils/payoutBankAttached") as typeof import("../../../utils/payoutBankAttached");
    expect(src).toMatch(/payoutBankAttached\(facts\)/);
    expect(getPaidBankAttached({ provider: "paystack", bankConnected: false, stripeState: "none" })).toBe(false);
    expect(getPaidBankAttached({ provider: "paystack", bankConnected: true, stripeState: "none" })).toBe(true);
    expect(getPaidBankAttached({ provider: "stripe", bankConnected: false, stripeState: "started" })).toBe(false);
    expect(getPaidBankAttached({ provider: "stripe", bankConnected: false, stripeState: "submitted" })).toBe(true);
  });
});

describe("#4736 — never 'You're all set' without a bank", () => {
  test("the setup rail and F4 heading follow the bank", () => {
    const { brandSetupStepperSteps, setupBankAttached } = require("../../brand/brandSetupStepper") as typeof import("../../brand/brandSetupStepper");
    const { BRAND_SETUP_COPY: C } = require("../../brand/brandSetupCopy") as typeof import("../../brand/brandSetupCopy");
    const noBank = brandSetupStepperSteps("done", "none", false);
    expect(noBank[3]?.label).toBe(C.stepNames.doneNoBank);
    expect(noBank[3]?.label).not.toBe(C.stepNames.done);
    expect(noBank[2]).toMatchObject({ state: "locked", lockedReason: C.common.noBank });
    expect(brandSetupStepperSteps("done", "submitted", true)[3]?.label).toBe(C.stepNames.done);
    expect(setupBankAttached({ provider: "paystack", bankConnected: false, stripeState: "none" })).toBe(false);
    expect(read("src/components/brand/BrandCreationFlow.tsx")).toMatch(/bankConnected \? C\.f4\.done : C\.f4\.noBankTitle/);
  });
});

describe("#4736 — one 'waiting for your bank' amount", () => {
  test("every waiting payout summed, read by the to-do, the Home card and Payments", () => {
    const { waitingForBankCents } = require("../../../utils/payoutScreen") as typeof import("../../../utils/payoutScreen");
    expect(waitingForBankCents([
      { hostState: "waiting_for_bank", netReleaseCents: 47 },
      { hostState: "waiting_for_bank", netReleaseCents: 445 },
      { hostState: "scheduled", netReleaseCents: 437 },
    ])).toBe(492);
    expect(read("src/hooks/useBusinessTodos.ts")).toMatch(/waitingForBankCents\(data\.releases\)/);
    expect(read("src/components/home/BusinessPulsePanel.tsx")).toMatch(/waitingForBankCents\(payoutData\?\.releases/);
    expect(read("src/components/brand/BrandPayoutOverview.tsx")).toMatch(/waitingForBankCents\(data\?\.releases/);
  });
  test("D7 — Disconnect is behind the '…' menu, not beside Change", () => {
    const overview = read("src/components/brand/BrandPayoutOverview.tsx");
    expect(overview).toMatch(/testID="payout-bank-more"/);
    expect(overview).not.toMatch(/<Button label="Disconnect bank" onPress=\{onDisconnectBank\}/);
  });
});

describe("#4736 D6 — calm amber while setup is unfinished; red only for a real problem", () => {
  const ui = require("../../../utils/brandStripeUiState") as typeof import("../../../utils/brandStripeUiState");
  test("currently due, nothing past due → setup_unfinished (not destructive)", () => {
    const p = ui.deriveBrandStripePresentation({ status: "restricted", requirements: { currently_due: ["external_account"], past_due: [], disabled_reason: "requirements.past_due" }, statusQuerySucceeded: true });
    expect(p).toBe("setup_unfinished");
  });
  test("past due or rejected stays red", () => {
    expect(ui.deriveBrandStripePresentation({ status: "restricted", requirements: { currently_due: ["x"], past_due: ["x"] }, statusQuerySucceeded: true })).toBe("restricted");
    expect(ui.deriveBrandStripePresentation({ status: "restricted", requirements: { currently_due: ["x"], past_due: [], disabled_reason: "rejected.other" }, statusQuerySucceeded: true })).toBe("restricted");
  });
});
