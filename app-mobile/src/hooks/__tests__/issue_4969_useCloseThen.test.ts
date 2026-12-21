// Enforces I-4969-SHEET-HANDOFF (declared in scripts/sheet-handoff-check.cjs): next runs once, only after the closing sheet's native dismiss, never before
import { describe, expect, jest, test } from "@jest/globals";

jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));
jest.mock("react", () => ({ useRef: (initial: unknown) => ({ current: initial }) }));

import { createCloseThen } from "../useCloseThen";

describe("createCloseThen (#4969)", () => {
  test("iOS: closes now, runs next only on the native dismiss, once", () => {
    const hand = createCloseThen(() => true);
    const calls: string[] = [];
    hand.closeThen(() => calls.push("close"), () => calls.push("next"));
    expect(calls).toEqual(["close"]);
    hand.onNativeDismiss();
    expect(calls).toEqual(["close", "next"]);
    hand.onNativeDismiss();
    expect(calls).toEqual(["close", "next"]);
  });

  test("cancel drops a pending next (sheet closed another way)", () => {
    const hand = createCloseThen(() => true);
    const calls: string[] = [];
    hand.closeThen(() => calls.push("close"), () => calls.push("next"));
    hand.cancel();
    hand.onNativeDismiss();
    expect(calls).toEqual(["close"]);
  });

  test("Android and web have no one-window rule: next runs straight after close", () => {
    const hand = createCloseThen(() => false);
    const calls: string[] = [];
    hand.closeThen(() => calls.push("close"), () => calls.push("next"));
    expect(calls).toEqual(["close", "next"]);
  });
});
