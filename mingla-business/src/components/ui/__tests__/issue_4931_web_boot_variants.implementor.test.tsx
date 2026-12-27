/**
 * #4931 — the web files that keep notification code out of the boot chunk behave
 * as the phones' ones do in a browser: a title that does not fit takes its own
 * line, there is no notifications-off card, and offline is still offline.
 */
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";

jest.mock("../useShareNetworkState", () => jest.requireActual("../useShareNetworkState.web"));

import { LazyPushOffBanner } from "../../notifications/LazyPushOffBanner.web";
import { FitHeader, FitLine } from "../FitHeader.web";
import { useTurnoutNetworkState } from "../useTurnoutNetworkState.web";

interface Node {
  type: unknown;
  props: Record<string, unknown>;
  parent: Node | null;
  findAll: (test: (node: Node) => boolean) => Node[];
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (run: () => void) => void;
  create: (element: React.ReactElement) => { root: Node; toJSON: () => unknown };
};
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const draw = (element: React.ReactElement) => {
  let tree!: ReturnType<typeof create>;
  act(() => { tree = create(element); });
  return tree;
};
const texts = (root: Node, id?: string): Node[] => root.findAll((n) => n.type === "Text" && n.props.testID === id);

describe("FitHeader on web", () => {
  /** Whether the title sits between the buttons, and that it is drawn once, as a heading. */
  const between = (need: number, slot: number): boolean => {
    const { root } = draw(<FitHeader title="Notifications" titleStyle={{ fontSize: 17 }} left={null} />);
    const room = root.findAll((n) => n.type === "View" && n.props.onLayout !== undefined)[0];
    const send = (node: Node, width: number): void =>
      act(() => (node.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { width } } }));
    send(room, slot);
    send(texts(root, "fit-title-line")[0], need);
    const shown = texts(root, "fit-title");
    expect(shown).toHaveLength(1);
    expect(shown[0].props.accessibilityRole).toBe("header");
    expect(shown[0].props.numberOfLines).toBeUndefined();
    let inside = false;
    for (let n = shown[0].parent; n !== null; n = n.parent) if (n === room) inside = true;
    return inside;
  };

  test("a title that fits stays between the buttons", () => expect(between(120, 160)).toBe(true));
  test("one that does not takes its own line", () => expect(between(190, 160)).toBe(false));
  test("a line shows its words whole, with no line limit", () => {
    const [line] = texts(draw(<FitLine text="Couldn't load" textStyle={{ fontSize: 17 }} />).root);
    expect(line.props.children).toBe("Couldn't load");
    expect(line.props.numberOfLines).toBeUndefined();
  });
});

test("web has no notifications-off card", () => {
  expect(draw(<LazyPushOffBanner />).toJSON()).toBeNull();
});

describe("the network on web", () => {
  const own = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  afterEach(() => {
    if (own) Object.defineProperty(globalThis, "navigator", own);
  });
  test.each([[false, "offline"], [true, "online"], [undefined, "online"]])("onLine %s is %s", (onLine, state) => {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine } });
    const Probe = (): React.ReactElement => <>{useTurnoutNetworkState()}</>;
    expect(draw(<Probe />).toJSON()).toBe(state);
  });
});
