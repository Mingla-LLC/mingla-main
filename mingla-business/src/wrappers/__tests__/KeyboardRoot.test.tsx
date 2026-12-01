/**
 * ORCH-0892-A: KeyboardRoot wrapper + pilot screen migration tests.
 *
 * Source-text contract tests per the repo's jest convention (testEnvironment
 * "node"; tests read file contents and grep). These tests document the
 * library-only keyboard contract: the web variant is a passthrough Fragment,
 * the native variant wraps in <KeyboardProvider>, and the three pilot
 * screens (BrandEditView, TripBrandWizard, CoverPicker) import their
 * <KeyboardAvoidingView> from the library NOT from 'react-native'.
 *
 * Per SPEC_ORCH-0892-A §11 (T-01..T-05). Implementor happy-path tests;
 * tester adversarial tests live in KeyboardRoot.adversarial.test.tsx.
 *
 * Invariant: I-PROPOSED-KEYBOARD-LIBRARY-ONLY (DRAFT — flips ACTIVE on
 * ORCH-0892-C close).
 */

import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "..", "..", "..");

const read = (relativePath: string): string =>
  fs.readFileSync(path.join(root, relativePath), "utf8");

describe("ORCH-0892-A KeyboardRoot + pilot migration", () => {
  // --- T-01: Web variant is a passthrough Fragment ---
  it("T-01: KeyboardRoot.tsx (web variant) returns <>{children}</> and does NOT import KeyboardProvider", () => {
    const source = read("src/wrappers/KeyboardRoot.tsx");
    // Returns Fragment wrapping children — passthrough contract.
    expect(source).toMatch(/<>\{children\}<\/>/);
    // No library import — proves the library is not pulled into web bundle.
    expect(source).not.toMatch(/from\s+["']react-native-keyboard-controller["']/);
    // No <KeyboardProvider> JSX element use. (Comments mentioning the
    // symbol are fine — the contract is that it's not actually wrapped.)
    expect(source).not.toMatch(/<KeyboardProvider[\s>]/);
  });

  // --- T-02: Native variant wraps children in <KeyboardProvider> ---
  it("T-02: KeyboardRoot.native.tsx (native variant) imports KeyboardProvider from the library and wraps children", () => {
    const source = read("src/wrappers/KeyboardRoot.native.tsx");
    expect(source).toMatch(
      /import\s+\{\s*KeyboardProvider\s*\}\s+from\s+["']react-native-keyboard-controller["']/,
    );
    // KeyboardProvider wraps the children JSX.
    expect(source).toMatch(/<KeyboardProvider>\{children\}<\/KeyboardProvider>/);
  });

  // --- T-03: BrandEditView v3 contract (ORCH-0892-B) — uses SmartScrollView, KAV wrapper deleted ---
  // [TEST-MOD-APPROVED ORCH-0892-B] — supersedes ORCH-0892-A v2 KAV-wrapper
  // contract. ORCH-0892-B deleted the KeyboardAvoidingView.{tsx,native.tsx}
  // wrapper pair; SmartScrollView (KAS on native, plain ScrollView on web)
  // is the new owner. Per SPEC_ORCH-0892-B_v2 §7.D + §11.A.
  it("T-03: BrandEditView.tsx imports ScrollView from SmartScrollView wrapper; no KAV anywhere (v3 / ORCH-0892-B)", () => {
    const source = read("src/components/brand/BrandEditView.tsx");
    const stripped = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((line) => line.replace(/\/\/.*$/, ""))
      .join("\n");
    expect(source).toMatch(
      /import\s+\{\s*ScrollView\s*\}\s+from\s+["']\.\.\/\.\.\/wrappers\/SmartScrollView["']/,
    );
    // No KAV import (wrapper or library) — KAS replaces KAV functionally.
    expect(stripped).not.toMatch(/\bKeyboardAvoidingView\b/);
    expect(stripped).not.toMatch(
      /from\s+["']react-native-keyboard-controller["']/,
    );
    // The react-native import block must NOT include ScrollView (the
    // wrapper is the single owner) and must NOT include KAV.
    const reactNativeImportBlockMatch = source.match(
      /import\s+\{[^}]+\}\s+from\s+["']react-native["']/,
    );
    expect(reactNativeImportBlockMatch).not.toBeNull();
    expect(reactNativeImportBlockMatch?.[0] ?? "").not.toMatch(
      /\bScrollView\b/,
    );
    expect(reactNativeImportBlockMatch?.[0] ?? "").not.toMatch(
      /\bKeyboardAvoidingView\b/,
    );
  });

  // --- T-03b: TripBrandWizard v3 contract ---
  // [ORCH-1062 pin-removal] The dedicated TripBrandWizard.tsx SmartScrollView
  // pin was deleted: META-ORCH-0972 (brand-kind decommission + universal
  // authoring) REMOVED src/components/brand/TripBrandWizard.tsx entirely, so
  // this pin read a non-existent file and threw. No behavioral coverage is
  // lost — the component no longer exists.

  // --- T-04: CoverPicker v3 contract — SmartScrollView, KAV deleted ---
  it("T-04: CoverPicker.tsx uses SmartScrollView, no parentScrollRef/keyboardScrollExtraOffset props, KAV deleted (v3 / ORCH-0892-B)", () => {
    const source = read("src/components/ui/CoverPicker.tsx");
    const stripped = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((line) => line.replace(/\/\/.*$/, ""))
      .join("\n");
    const interfaceMatch = source.match(
      /export\s+interface\s+CoverPickerProps\s*\{[\s\S]*?\n\}/,
    );
    expect(interfaceMatch).not.toBeNull();
    const interfaceBody = interfaceMatch?.[0] ?? "";
    expect(interfaceBody).not.toMatch(/parentScrollRef/);
    expect(interfaceBody).not.toMatch(/keyboardScrollExtraOffset/);
    expect(source).toMatch(
      /import\s+\{\s*ScrollView\s*\}\s+from\s+["']\.\.\/\.\.\/wrappers\/SmartScrollView["']/,
    );
    // No KAV (wrapper or library import or JSX element) in the actual code.
    expect(stripped).not.toMatch(/<KeyboardAvoidingView/);
    expect(stripped).not.toMatch(/\bKeyboardAvoidingView\b/);
    // Deleted ORCH-0884 #8 + #9 paths remain DELETED.
    expect(stripped).not.toMatch(/findNodeHandle/);
    expect(stripped).not.toMatch(/scrollResponderScrollNativeHandleToKeyboard/);
    expect(stripped).not.toMatch(/Keyboard\.addListener/);
  });

  // --- T-05: CoverPicker no longer wraps search section in KAV (v3) ---
  // [TEST-MOD-APPROVED ORCH-0892-B] — v2 asserted PRESENCE of the KAV wrap.
  // v3 asserts ABSENCE — keyboard avoidance now flows through parent screen's
  // SmartScrollView via KAS focused-input scroll, not a local KAV wrap.
  it("T-05: CoverPicker.tsx no longer wraps search section in KeyboardAvoidingView (v3 / ORCH-0892-B)", () => {
    const source = read("src/components/ui/CoverPicker.tsx");
    const stripped = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((line) => line.replace(/\/\/.*$/, ""))
      .join("\n");
    expect(stripped).not.toMatch(/<KeyboardAvoidingView/);
  });
});

describe("ORCH-0892-B v2 SmartScrollView + useKeyboardIsVisible wrappers (post ORCH-0892-A KAV teardown)", () => {
  // --- T-07: SmartScrollView web variant re-exports react-native's ScrollView ---
  it("T-07: SmartScrollView.tsx (web variant) re-exports from 'react-native' and does NOT import the library", () => {
    const source = read("src/wrappers/SmartScrollView.tsx");
    expect(source).toMatch(
      /export\s+\{\s*ScrollView\s*\}\s+from\s+["']react-native["']/,
    );
    expect(source).not.toMatch(
      /from\s+["']react-native-keyboard-controller["']/,
    );
  });

  // --- T-08: SmartScrollView native variant wraps KeyboardAwareScrollView ---
  it("T-08: SmartScrollView.native.tsx (native variant) imports KeyboardAwareScrollView from the library and exports as ScrollView", () => {
    const source = read("src/wrappers/SmartScrollView.native.tsx");
    expect(source).toMatch(
      /import\s+\{[^}]*\bKeyboardAwareScrollView\b[^}]*\}\s+from\s+["']react-native-keyboard-controller["']/,
    );
    expect(source).toMatch(/export\s+const\s+ScrollView\s*=/);
  });

  // --- T-09: useKeyboardIsVisible web variant returns false ---
  it("T-09: useKeyboardIsVisible.ts (web variant) returns false; zero library imports", () => {
    const source = read("src/wrappers/useKeyboardIsVisible.ts");
    expect(source).toMatch(/return\s+false\s*;/);
    expect(source).not.toMatch(
      /from\s+["']react-native-keyboard-controller["']/,
    );
  });

  // --- T-10: useKeyboardIsVisible native variant delegates to useKeyboardState ---
  it("T-10: useKeyboardIsVisible.native.ts (native variant) delegates to useKeyboardState from the library", () => {
    const source = read("src/wrappers/useKeyboardIsVisible.native.ts");
    expect(source).toMatch(
      /import\s+\{\s*useKeyboardState\s*\}\s+from\s+["']react-native-keyboard-controller["']/,
    );
    expect(source).toMatch(/return\s+useKeyboardState\(\)\.isVisible\s*;/);
  });

  // --- T-11: KeyboardAvoidingView wrapper files are DELETED ---
  it("T-11: KeyboardAvoidingView wrapper pair (ORCH-0892-A) no longer exists", () => {
    expect(() => read("src/wrappers/KeyboardAvoidingView.tsx")).toThrow();
    expect(() => read("src/wrappers/KeyboardAvoidingView.native.tsx")).toThrow();
  });
});

describe("ORCH-0892-B v2 Sheet primitive rewrite (no keyboard logic)", () => {
  // --- T-12: Sheet.tsx no longer registers layout-event Keyboard listener ---
  it("T-12: Sheet.tsx no longer registers Keyboard.addListener for layout events", () => {
    const source = read("src/components/ui/SheetMobile.tsx");
    expect(source).not.toMatch(
      /Keyboard\.addListener\s*\(\s*["']?keyboard(Will|Did)(Show|Hide)/,
    );
  });

  // --- T-13: Sheet.tsx no longer translates panel by keyboardHeight ---
  it("T-13: Sheet.tsx no longer computes openY = -keyboardHeight", () => {
    const source = read("src/components/ui/SheetMobile.tsx");
    expect(source).not.toMatch(/openY\s*=\s*-\s*keyboardHeight/);
    // openY = 0 is the new contract.
    expect(source).toMatch(/openY\s*=\s*0/);
  });

  // --- T-14: Sheet.tsx no longer destructures Keyboard / KeyboardEvent from react-native ---
  it("T-14: Sheet.tsx no longer imports Keyboard or KeyboardEvent from 'react-native'", () => {
    const source = read("src/components/ui/SheetMobile.tsx");
    const reactNativeImportBlockMatch = source.match(
      /import\s+\{[^}]+\}\s+from\s+["']react-native["']/,
    );
    expect(reactNativeImportBlockMatch).not.toBeNull();
    expect(reactNativeImportBlockMatch?.[0] ?? "").not.toMatch(
      /\bKeyboard\b/,
    );
  });
});

describe("ORCH-0892-B v2 form-screen migrations — SmartScrollView contract", () => {
  // T-V2-FORM: every migrated form-screen imports ScrollView from SmartScrollView
  // wrapper and no longer imports ScrollView from react-native or KAV from any source.
  // 14 form-screens (11 ORCH-0892-B targets + 3 ORCH-0892-A pilot teardowns +
  // additional discoveries from 4th gate pattern).
  const FORM_SCREENS = [
    // [#2262 pin-removal] app/(tabs)/marketing/campaigns/compose.tsx is no
    // longer a generic Template-A form screen and is asserted separately below,
    // against a STRONGER contract. The ORCH-0892-B v2 sweep recorded it as
    // migrated on the strength of an import that was never used —
    // `grep -c "<ScrollView"` in that file was 0 and eslint reported it unused —
    // so this list was certifying a screen that had no keyboard-aware container
    // at all. #2262 replaced the dead import with a real
    // `SmartKeyboardAvoidingView`, which is why the generic assertions (must
    // import ScrollView from the wrapper; must contain no KeyboardAvoidingView)
    // are now both factually wrong for this one file. See T-2262-COMPOSER below.
    "app/(tabs)/marketing/templates/[id].tsx",
    "app/venue/create.tsx",
    "app/account/delete.tsx",
    "app/account/edit-profile.tsx",
    "app/booking/[orderId]/cancel.tsx",
    "app/event/[id]/guests/[guestId].tsx",
    "src/components/venue/VenueCreatorWizard.tsx",
    "src/components/trip/TripCreatorWizard.tsx",
    "src/components/event/EventCreatorWizard.tsx",
    "src/components/event/EditPublishedScreen.tsx",
    "src/components/trip/EditPublishedTripScreen.tsx",
    "src/components/brand/BrandEditView.tsx",
    // [ORCH-1062 pin-removal] src/components/brand/TripBrandWizard.tsx was
    // DELETED by META-ORCH-0972 (brand-kind decommission + universal authoring);
    // the file no longer exists so this SmartScrollView pin is junk. The
    // invariant remains enforced for the surviving form screens below.
    "src/components/ui/CoverPicker.tsx",
    "src/components/brand/BrandStripeCountryPicker.tsx",
    "src/components/event/CreatorStep2When.tsx",
    // [ORCH-1062 pin-removal] src/components/trip/TripCreatorStep3Inclusions.tsx
    // was refactored to a plain-<View> leaf sub-step that no longer owns a
    // scroll container; keyboard avoidance is provided by its parents
    // (TripCreatorWizard / EditPublishedTripScreen — both still in this list and
    // both own the SmartScrollView). A nested ScrollView here would be an
    // anti-pattern, so the SmartScrollView pin on this leaf is junk.
    "src/screens/ari/AriSettingsScreen.tsx",
  ];

  it.each(FORM_SCREENS)("T-V2-FORM: %s imports ScrollView from SmartScrollView wrapper", (path) => {
    const source = read(path);
    expect(source).toMatch(
      /import\s+\{\s*ScrollView\s*\}\s+from\s+["'][^"']*wrappers\/SmartScrollView["']/,
    );
    const rnImportBlock = source.match(
      /import\s+\{[^}]+\}\s+from\s+["']react-native["']/,
    );
    if (rnImportBlock !== null) {
      expect(rnImportBlock[0]).not.toMatch(/\bScrollView\b/);
    }
  });

  it.each(FORM_SCREENS)("T-V2-FORM: %s no longer imports KeyboardAvoidingView from any source", (path) => {
    const source = read(path);
    // Strip comments + block comments before assertion — the deletion-rationale
    // comments mention KeyboardAvoidingView by name (correctly), but the actual
    // import/JSX use must be gone.
    const stripped = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((line) => line.replace(/\/\/.*$/, ""))
      .join("\n");
    expect(stripped).not.toMatch(/\bKeyboardAvoidingView\b/);
  });

  // ─── #2262 [composer-responsive-layout] ────────────────────────────────
  //
  // The composer's keyboard contract, asserted where the generic Template-A
  // shape no longer describes it. This is STRICTLY STRONGER than the two
  // assertions it replaces:
  //
  //   - the old pin demanded a `SmartScrollView` import that was DEAD (zero
  //     `<ScrollView` in the file, eslint reporting it unused) and could
  //     therefore be satisfied by a screen with no keyboard handling whatsoever
  //     — which is exactly what shipped;
  //   - the old pin forbade `KeyboardAvoidingView` from ANY source, which was
  //     right when the alternative was react-native's own, and is wrong now that
  //     the sanctioned wrapper exists. What matters is WHERE it comes from.
  //
  // So: the wrapper is required BY PATH, react-native's own is forbidden by
  // name, and no scroll container may appear at all — Stage F.7's constraint
  // (pell's WebView inside a ScrollView blocks taps on iOS) is separately proven
  // and stands. I-PROPOSED-KEYBOARD-LIBRARY-ONLY is preserved and tightened.
  describe("#2262 — the composer's keyboard container", () => {
    const COMPOSER = "app/(tabs)/marketing/campaigns/compose.tsx";
    const stripComments = (src: string): string =>
      src
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split("\n")
        .map((line) => line.replace(/\/\/.*$/, ""))
        .join("\n");

    it("T-2262-COMPOSER: KeyboardAvoidingView comes from the SmartKeyboardAvoidingView wrapper", () => {
      const source = stripComments(read(COMPOSER));
      expect(source).toMatch(
        /import\s+\{\s*KeyboardAvoidingView\s*\}\s+from\s+["'][^"']*wrappers\/SmartKeyboardAvoidingView["']/,
      );
      expect(source).toMatch(/<KeyboardAvoidingView/);
    });

    it("T-2262-COMPOSER: react-native's own KeyboardAvoidingView is NOT imported", () => {
      const source = stripComments(read(COMPOSER));
      const rnImportBlock = source.match(
        /import\s+\{[^}]+\}\s+from\s+["']react-native["']/,
      );
      expect(rnImportBlock).not.toBeNull();
      expect((rnImportBlock as RegExpMatchArray)[0]).not.toMatch(
        /\bKeyboardAvoidingView\b/,
      );
    });

    it("T-2262-COMPOSER: no scroll container is imported at all (the dead SmartScrollView import is gone)", () => {
      const source = stripComments(read(COMPOSER));
      expect(source).not.toMatch(/wrappers\/SmartScrollView/);
      const rnImportBlock = source.match(
        /import\s+\{[^}]+\}\s+from\s+["']react-native["']/,
      );
      if (rnImportBlock !== null) {
        expect(rnImportBlock[0]).not.toMatch(/\bScrollView\b/);
      }
      expect(source).not.toMatch(/<ScrollView/);
    });

    it("T-2262-COMPOSER: the Done-bar budget is READ, never re-typed", () => {
      const source = stripComments(read(COMPOSER));
      // The `+42` this replaced was a second magic constant living beside a
      // bespoke Keyboard.addListener. Both are deleted; the budget now comes
      // from the one derived source (53 on iOS 26+, 42 elsewhere, 0 on web).
      expect(source).toMatch(/wrappers\/keyboardClearance/);
      // #4656 adds the route root's MEASURED top (status bar + brand bar), never
      // a typed number, so the line being typed clears the keyboard.
      expect(source).toMatch(
        /keyboardVerticalOffset=\{DONE_BAR_OCCUPIED \+ MIN_VISIBLE_CLEARANCE \+ hostWindowTop\}/,
      );
      expect(source).not.toMatch(/keyboardVerticalOffset=\{[^}]*\d{2,}/);
      expect(source).not.toMatch(/Keyboard\.addListener/);
    });
  });

  // T-V2-FORM-LISTENERS: Template B files no longer register layout-event
  // Keyboard listeners (sweep deleted the Cycle 3 wizard root pattern).
  const TEMPLATE_B = [
    "src/components/trip/TripCreatorWizard.tsx",
    "src/components/event/EventCreatorWizard.tsx",
    "src/components/event/EditPublishedScreen.tsx",
    "src/components/trip/EditPublishedTripScreen.tsx",
    "app/account/delete.tsx",
    "app/account/edit-profile.tsx",
  ];

  it.each(TEMPLATE_B)("T-V2-LISTENER: %s no longer registers layout-event Keyboard listener", (path) => {
    const source = read(path);
    expect(source).not.toMatch(
      /Keyboard\.addListener\s*\(\s*["']?keyboard(Will|Did)(Show|Hide)/,
    );
  });
});

describe("ORCH-0892-B v2 sheet-consumer migrations — SmartScrollView contract", () => {
  // T-V2-SHEET-CONSUMER: every sheet consumer with an inner ScrollView
  // migrated to SmartScrollView wrapper. Sheet primitive itself dropped
  // keyboard logic, so each consumer owns its own KAS-driven scroll.
  const SHEET_CONSUMERS = [
    // ORCH-0989: BrandCoverPickerSheet retired → unified CoverPickerSheet.
    "src/components/ui/CoverPickerSheet.tsx",
    "src/components/brand/BrandDeleteSheet.tsx",
    "src/components/brand/BrandStripeDetachConfirmSheet.tsx",
    "src/components/door/DoorRefundSheet.tsx",
    // #4389: Door mode replaced the door sale sheet; its buyer fields live in this sheet.
    "src/components/door/DoorModeBuyerSheet.tsx",
    "src/components/event/ChangeSummaryModal.tsx",
    "src/components/event/MultiDateOverrideSheet.tsx",
    "src/components/event/TicketTierEditSheet.tsx",
    "src/components/guests/AddCompGuestSheet.tsx",
    "src/components/orders/RefundSheet.tsx",
    "src/components/scanners/InviteScannerSheet.tsx",
    "src/components/team/InviteBrandMemberSheet.tsx",
    "src/components/trip/IntakeQuestionEditor.tsx",
    "src/components/trip/RefundPreviewSheet.tsx",
  ];

  // #4389: a sheet may scroll through SheetScrollLayout instead; that layout's
  // body is the same SmartScrollView wrapper (pinned below).
  it.each(SHEET_CONSUMERS)("T-V2-SHEET-CONSUMER: %s imports ScrollView from SmartScrollView wrapper", (path) => {
    const source = read(path);
    const direct = /import\s+\{\s*ScrollView\s*\}\s+from\s+["'][^"']*wrappers\/SmartScrollView["']/.test(source);
    const viaLayout = /import\s+\{\s*SheetScrollLayout\s*\}\s+from\s+["'][^"']*ui\/SheetScrollLayout["']/.test(source);
    expect({ path, direct, viaLayout }).toEqual(expect.objectContaining({ path }));
    expect(direct || viaLayout).toBe(true);
  });

  it("T-V2-SHEET-CONSUMER: SheetScrollLayout's body is the SmartScrollView wrapper", () => {
    expect(read("src/components/ui/SheetScrollLayout.tsx")).toMatch(
      /import\s+\{[^}]*\bScrollView\b[^}]*\}\s+from\s+["'][^"']*wrappers\/SmartScrollView["']/,
    );
  });
});

describe("ORCH-0892-A caller cleanup (the 5 CoverPicker callers)", () => {
  // Sweep test: NO caller file still passes parentScrollRef or
  // keyboardScrollExtraOffset to CoverPicker. This is the implementor
  // counterpart to tester adversarial TA-3 (which greps the whole repo).
  const CALLER_FILES = [
    "src/components/trip/TripCreatorStep1Basics.tsx",
    "src/components/trip/TripCreatorWizard.tsx",
    "src/components/trip/EditPublishedTripScreen.tsx",
    "src/components/event/EventCreatorWizard.tsx",
    "src/components/event/EditPublishedScreen.tsx",
    "src/components/event/CreatorStep4Cover.tsx",
    "src/components/event/types.ts",
  ];

  it.each(CALLER_FILES)(
    "T-06: %s no longer references parentScrollRef or keyboardScrollExtraOffset as identifiers",
    (file) => {
      const source = read(file);
      // Identifier-as-prop or identifier-as-destructure pattern. The
      // explanatory comments in our edits use words like "wizard-scroll-ref"
      // instead of the deleted symbol names, so they don't match.
      expect(source).not.toMatch(/\bparentScrollRef\b/);
      expect(source).not.toMatch(/\bkeyboardScrollExtraOffset\b/);
    },
  );
});
