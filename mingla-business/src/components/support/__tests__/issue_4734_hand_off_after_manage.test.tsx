/**
 * #4734: on iOS, "Hand to a teammate" closed Manage and opened the hand-off
 * sheet in the same tick; the second native modal never showed and the whole
 * thread stopped answering touches. The hand-off sheet must open only from
 * Manage's onDismissed, and the intent must be dropped if Manage closes any
 * other way.
 *
 * FAILS ON REVERT: open the hand-off sheet in the button handler and "not
 * visible while Manage is still mounted" fails.
 */
import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";

/* eslint-disable @typescript-eslint/no-require-imports */
const TestRenderer = require("react-test-renderer") as {
  act: (callback: () => void) => void;
  create: (element: React.ReactElement) => { root: { findAllByProps: (p: Record<string, unknown>) => { props: Record<string, unknown> }[] }; unmount: () => void };
};
const { Text } = require("react-native") as typeof import("react-native");
const { useOpenAfterSheetGone } = require("../useOpenAfterSheetGone") as typeof import("../useOpenAfterSheetGone");
/* eslint-enable @typescript-eslint/no-require-imports */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let manageDismissed: (() => void) | undefined;
let manageClose: (() => void) | undefined;

// Same wiring as SupportThreadCore: Manage stays mounted until its sheet reports gone.
function Harness(): React.ReactElement {
  const [manageOpen, setManageOpen] = React.useState(true);
  const [manageMounted, setManageMounted] = React.useState(true);
  const [handOpen, setHandOpen] = React.useState(false);
  const after = useOpenAfterSheetGone(() => setHandOpen(true));
  manageDismissed = () => { setManageMounted(false); after.onDismissed(); };
  manageClose = () => { after.cancel(); setManageOpen(false); };
  return (
    <>
      {manageMounted ? (
        <Text testID="manage" onPress={() => undefined}>{manageOpen ? "open" : "closing"}</Text>
      ) : null}
      {manageMounted ? (
        <Text testID="support-manage-hand" onPress={() => { after.request(); setManageOpen(false); }}>hand</Text>
      ) : null}
      {handOpen ? <Text testID="hand-sheet">hand sheet</Text> : null}
    </>
  );
}

const mount = (): ReturnType<typeof TestRenderer.create> => {
  let tree: ReturnType<typeof TestRenderer.create> | undefined;
  TestRenderer.act(() => { tree = TestRenderer.create(<Harness />); });
  return tree as ReturnType<typeof TestRenderer.create>;
};
const has = (t: ReturnType<typeof TestRenderer.create>, id: string): boolean => t.root.findAllByProps({ testID: id }).length > 0;

describe("#4734 hand-off opens after Manage has gone", () => {
  test("hand-off sheet is not visible while Manage is still mounted, and opens on onDismissed", () => {
    const t = mount();
    TestRenderer.act(() => { (t.root.findAllByProps({ testID: "support-manage-hand" })[0]!.props.onPress as () => void)(); });
    expect(has(t, "manage")).toBe(true);
    expect(has(t, "hand-sheet")).toBe(false);
    TestRenderer.act(() => { manageDismissed?.(); });
    expect(has(t, "hand-sheet")).toBe(true);
    t.unmount();
  });

  test("closing Manage any other way never opens the hand-off sheet", () => {
    const t = mount();
    TestRenderer.act(() => { (t.root.findAllByProps({ testID: "support-manage-hand" })[0]!.props.onPress as () => void)(); });
    TestRenderer.act(() => { manageClose?.(); });
    TestRenderer.act(() => { manageDismissed?.(); });
    expect(has(t, "hand-sheet")).toBe(false);
    t.unmount();
  });

  test("Manage closed by backdrop alone does not open it", () => {
    const t = mount();
    TestRenderer.act(() => { manageClose?.(); });
    TestRenderer.act(() => { manageDismissed?.(); });
    expect(has(t, "hand-sheet")).toBe(false);
    t.unmount();
  });

  test("SupportThreadCore wires the button through onDismissed, not a same-tick open", () => {
    const src = readFileSync(join(__dirname, "..", "SupportThreadCore.tsx"), "utf8");
    expect(src).toContain("onDismissed={handAfterManage.onDismissed}");
    expect(src).toContain("handAfterManage.request();");
    expect(src).toMatch(/handAfterManage\.request\(\);\s*setManageOpen\(false\);/);
    expect(src).toMatch(/<SupportManageSheet[\s\S]*?onDismissed=\{handAfterManage\.onDismissed\}/);
    expect(src).not.toMatch(/setManageOpen\(false\);\s*setHandOpen\(true\);/);
  });
});
