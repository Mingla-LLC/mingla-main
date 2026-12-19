// MINGLA-INVARIANT: I-4969-SHEET-HANDOFF | issue #4969 | next runs once, only after the closing sheet's native dismiss, never before
/* eslint-disable @typescript-eslint/no-require-imports */
import React from "react";

jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => { unmount: () => void };
  act: (cb: () => void) => void;
};
const { useCloseThen } = require("../useCloseThen") as typeof import("../useCloseThen");
const rn = require("react-native") as { Platform: { OS: string } };

function mount(): { api: () => ReturnType<typeof useCloseThen>; unmount: () => void } {
  let latest: ReturnType<typeof useCloseThen> | null = null;
  const Probe: React.FC = () => {
    latest = useCloseThen();
    return null;
  };
  let tree: { unmount: () => void } | undefined;
  TestRenderer.act(() => { tree = TestRenderer.create(React.createElement(Probe)); });
  return { api: () => latest as ReturnType<typeof useCloseThen>, unmount: () => tree?.unmount() };
}

describe("useCloseThen (#4969)", () => {
  beforeEach(() => { rn.Platform.OS = "ios"; });

  it("iOS: closes now, runs next only on the native dismiss, once", () => {
    const probe = mount();
    const calls: string[] = [];
    probe.api().closeThen(() => calls.push("close"), () => calls.push("next"));
    expect(calls).toEqual(["close"]);
    probe.api().onNativeDismiss();
    expect(calls).toEqual(["close", "next"]);
    probe.api().onNativeDismiss();
    expect(calls).toEqual(["close", "next"]);
    probe.unmount();
  });

  it("cancel drops a pending next (sheet closed another way)", () => {
    const probe = mount();
    const calls: string[] = [];
    probe.api().closeThen(() => calls.push("close"), () => calls.push("next"));
    probe.api().cancel();
    probe.api().onNativeDismiss();
    expect(calls).toEqual(["close"]);
    probe.unmount();
  });

  it("Android and web have no one-window rule: next runs straight after close", () => {
    rn.Platform.OS = "android";
    const probe = mount();
    const calls: string[] = [];
    probe.api().closeThen(() => calls.push("close"), () => calls.push("next"));
    expect(calls).toEqual(["close", "next"]);
    probe.unmount();
  });
});
