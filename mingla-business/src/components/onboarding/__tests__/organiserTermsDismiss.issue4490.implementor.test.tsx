/**
 * N135 (#4490) — the Organiser Terms sheet at the publish door closes on
 * Escape / a tap outside (the Sheet's onClose) without accepting; payout
 * onboarding is dismissible too (#4736).
 *
 * Fails-on-revert: going back to onClose={() => undefined} fails D-1.
 */
import React from "react";
import { describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sheetCloses: Array<() => void> = [];
jest.mock("../../ui/Sheet", () => ({
  Sheet: (p: { onClose: () => void; children?: unknown }) => {
    sheetCloses.push(p.onClose);
    return null;
  },
}));
jest.mock("../../ui/Spinner", () => ({ Spinner: (): null => null }));
jest.mock("expo-haptics", () => ({ notificationAsync: jest.fn(), NotificationFeedbackType: { Success: "s" } }));
const mockAccept = jest.fn();
const accepted = { data: null, isLoading: false, isError: false, refetch: jest.fn() };
jest.mock("../../../hooks/useMinglaToSAcceptance", () => ({
  useMinglaToSAcceptance: () => accepted,
  useAcceptMinglaToS: () => ({ isPending: false, mutate: mockAccept }),
  isCurrentMinglaToSAccepted: () => false,
  CURRENT_MINGLA_TOS_VERSION: "test",
  ORGANISER_TERMS_URL: "https://example.test/terms",
}));

import { MinglaToSAcceptanceGate } from "../MinglaToSAcceptanceGate";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (e: React.ReactElement) => unknown;
  act: (cb: () => void) => void;
};

describe("N135 Organiser Terms dismissal", () => {
  test("D-1 at the publish door, closing the sheet calls onDismiss", () => {
    const onDismiss = jest.fn();
    sheetCloses.length = 0;
    TestRenderer.act(() => {
      TestRenderer.create(<MinglaToSAcceptanceGate brandId="b" userId="u" onPassed={jest.fn()} onDismiss={onDismiss} />);
    });
    sheetCloses[sheetCloses.length - 1]?.();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  // [TEST-MOD-APPROVED #4736] 2026-12-04: Seth decided Nigeria payout
  // onboarding must be closable too. D-2 used to assert it stayed
  // non-dismissible; it now asserts the wiring dismisses and writes nothing.
  test("D-2 payout onboarding is dismissible and accepting nothing is written", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const src = (require("node:fs") as typeof import("node:fs")).readFileSync(
      (require("node:path") as typeof import("node:path")).resolve(__dirname, "../../brand/BrandPaystackOnboardView.tsx"),
      "utf8",
    );
    expect(src).toMatch(/<MinglaToSAcceptanceGate[\s\S]*onDismiss=/);
    expect(src).toContain('dismissLabel="Not now"');
    expect(src).toContain("paystack-reopen-terms");
    const onPassed = jest.fn();
    accepted.data = null;
    sheetCloses.length = 0;
    const onDismiss = jest.fn();
    TestRenderer.act(() => {
      TestRenderer.create(<MinglaToSAcceptanceGate brandId="b" userId="u" onPassed={onPassed} onDismiss={onDismiss} />);
    });
    sheetCloses[sheetCloses.length - 1]?.();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onPassed).not.toHaveBeenCalled();
    expect(mockAccept).not.toHaveBeenCalled();
  });
});
