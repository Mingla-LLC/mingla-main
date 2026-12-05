// MINGLA-INVARIANT: I-4736-TERMS-SPACE-TOGGLE | issue #4736 | Space toggles the terms row once on web; Enter and click stay single.
/**
 * FAILS-ON-REVERT: removing the web Space handler fails "Space toggles once".
 */
import React from "react";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Node = { props: Record<string, unknown> };
type Tree = { root: { findByProps: (p: Record<string, unknown>) => Node }; unmount: () => void };
const TestRenderer = require("react-test-renderer") as { act: (cb: () => void) => void; create: (el: React.ReactElement) => Tree };

const mountRow = (os: string, onToggle: () => void, disabled = false): Tree => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require("react-native") as { Platform: { OS: string } }).Platform.OS = os;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { TermsCheckboxRow } = require("../Checkbox") as typeof import("../Checkbox");
  let tree!: Tree;
  TestRenderer.act(() => {
    tree = TestRenderer.create(<TermsCheckboxRow checked={false} onToggle={onToggle} label="Agree" acceptedLabel="Accepted" disabled={disabled} />);
  });
  return tree;
};
const rowProps = (t: Tree): Record<string, unknown> => t.root.findByProps({ testID: "terms-row" }).props;

describe("TermsCheckboxRow Space key (#4736)", () => {
  test("Space toggles once on web, with preventDefault", () => {
    const onToggle = jest.fn();
    const props = rowProps(mountRow("web", onToggle));
    const preventDefault = jest.fn();
    (props.onKeyDown as (e: unknown) => void)({ key: " ", preventDefault });
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  test("Other keys (Enter) do not go through the Space handler; click still toggles exactly once", () => {
    const onToggle = jest.fn();
    const props = rowProps(mountRow("web", onToggle));
    (props.onKeyDown as (e: unknown) => void)({ key: "Enter", preventDefault: jest.fn() });
    expect(onToggle).not.toHaveBeenCalled();
    (props.onPress as () => void)();
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  test("a disabled row ignores Space", () => {
    const onToggle = jest.fn();
    const props = rowProps(mountRow("web", onToggle, true));
    (props.onKeyDown as (e: unknown) => void)({ key: " ", preventDefault: jest.fn() });
    expect(onToggle).not.toHaveBeenCalled();
  });

  test("native has no key handler", () => {
    expect(rowProps(mountRow("ios", jest.fn())).onKeyDown).toBeUndefined();
  });
});
