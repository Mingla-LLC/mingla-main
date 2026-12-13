/**
 * #4764 tester adversarial (uncommitted). Renders the REAL FirstRunGreeting
 * with Ari unavailable (disabled) in every layout (phone, compact keyboard-up,
 * desktop) and proves "Set it up myself" still presses and sends nothing to
 * Ari, while every Ari chip is inert.
 */
/* eslint-disable @typescript-eslint/no-require-imports, import/first */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../AriOrb", () => ({ AriOrb: () => null }));

import { FirstRunGreeting } from "../FirstRunGreeting";
import { firstRunGreeting } from "../../../utils/firstRunState";

const TestRenderer = require("react-test-renderer") as {
  create: (el: React.ReactElement) => {
    root: { findAll: (p: (n: { props: Record<string, unknown> }) => boolean) => Array<{ props: Record<string, unknown> }> };
    unmount: () => void;
  };
  act: (fn: () => void) => void;
};

function render(el: React.ReactElement) {
  let r!: ReturnType<typeof TestRenderer.create>;
  TestRenderer.act(() => {
    r = TestRenderer.create(el);
  });
  return r;
}

const byTestId = (r: ReturnType<typeof render>, id: string) =>
  r.root.findAll((n) => n.props.testID === id && typeof n.props.onPress !== "undefined" || (n.props.testID === id && "accessibilityRole" in n.props));

describe("#4764 adversarial: the manual chip is never disabled", () => {
  const layouts: Array<[string, Record<string, unknown>]> = [
    ["phone", {}],
    ["compact (keyboard up)", { compact: true }],
    ["desktop", { desktop: true, composer: null }],
  ];

  test.each(layouts)("%s: Ari chips inert, manual chip presses", (_name, extra) => {
    const copy = firstRunGreeting({ brandName: "Harmattan Club", remembered: null, canCreate: true });
    const onChip = jest.fn();
    const onManual = jest.fn();
    const r = render(
      <FirstRunGreeting copy={copy} onChip={onChip} onManual={onManual} disabled {...extra} />,
    );
    const manual = byTestId(r, "ari-first-run-chip-manual");
    expect(manual.length).toBeGreaterThan(0);
    const node = manual[0];
    expect(node.props.disabled).not.toBe(true);
    expect(typeof node.props.onPress).toBe("function");
    TestRenderer.act(() => {
      (node.props.onPress as () => void)();
    });
    expect(onManual).toHaveBeenCalledTimes(1);
    expect(onChip).not.toHaveBeenCalled();

    // Every Ari chip is inert while disabled.
    const ariChips = r.root.findAll(
      (n) =>
        typeof n.props.testID === "string" &&
        (n.props.testID as string).startsWith("ari-first-run-chip-") &&
        n.props.testID !== "ari-first-run-chip-manual" &&
        n.props.accessibilityRole === "button",
    );
    for (const chip of ariChips) {
      expect(chip.props.onPress === undefined || chip.props.disabled === true).toBe(true);
    }
    r.unmount();
  });

  test("no manual chip without canCreate, even with onManual wired", () => {
    const copy = firstRunGreeting({ brandName: "Lantern Room", remembered: null, canCreate: false });
    const r = render(<FirstRunGreeting copy={copy} onChip={jest.fn()} onManual={jest.fn()} />);
    expect(byTestId(r, "ari-first-run-chip-manual")).toHaveLength(0);
    r.unmount();
  });
});
