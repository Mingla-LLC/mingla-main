// Enforces I-4969-SHEET-HANDOFF (declared in scripts/sheet-handoff-check.cjs): closeThen runs `next` once, only after the sheet's onDismissed
import React from "react";
import { expect, it } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => { unmount: () => void };
  act: (callback: () => void) => void;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { useSheetHandoff } = require("../useSheetHandoff") as typeof import("../useSheetHandoff");

function mount(): { current: () => ReturnType<typeof useSheetHandoff>; unmount: () => void } {
  let latest: ReturnType<typeof useSheetHandoff> | null = null;
  const Probe: React.FC = () => {
    latest = useSheetHandoff();
    return null;
  };
  let tree: { unmount: () => void } | undefined;
  TestRenderer.act(() => { tree = TestRenderer.create(React.createElement(Probe)); });
  return { current: () => latest as ReturnType<typeof useSheetHandoff>, unmount: () => tree?.unmount() };
}

it("next runs once, only after onDismissed, never before", () => {
  const probe = mount();
  const calls: string[] = [];
  TestRenderer.act(() => probe.current().open());
  expect(probe.current().visible).toBe(true);
  TestRenderer.act(() => probe.current().closeThen(() => calls.push("next")));
  expect(probe.current().visible).toBe(false);
  expect(calls).toEqual([]);
  TestRenderer.act(() => probe.current().sheetProps.onDismissed());
  expect(calls).toEqual(["next"]);
  TestRenderer.act(() => probe.current().sheetProps.onDismissed());
  expect(calls).toEqual(["next"]);
  probe.unmount();
});

it("reopening before the sheet has gone drops the pending next", () => {
  const probe = mount();
  const calls: string[] = [];
  TestRenderer.act(() => probe.current().open());
  TestRenderer.act(() => probe.current().closeThen(() => calls.push("stale")));
  TestRenderer.act(() => probe.current().open());
  TestRenderer.act(() => probe.current().sheetProps.onDismissed());
  expect(calls).toEqual([]);
  probe.unmount();
});

it("a plain close runs nothing", () => {
  const probe = mount();
  const calls: string[] = [];
  TestRenderer.act(() => probe.current().open());
  TestRenderer.act(() => probe.current().sheetProps.onClose());
  TestRenderer.act(() => probe.current().sheetProps.onDismissed());
  expect(calls).toEqual([]);
  expect(probe.current().visible).toBe(false);
  probe.unmount();
});
