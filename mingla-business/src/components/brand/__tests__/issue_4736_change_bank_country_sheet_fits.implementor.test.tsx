// MINGLA-INVARIANT: I-4736-COUNTRY-SHEET-FITS | issue #4736 | The change-bank-country confirm sheet opens taller than half the screen and scrolls, so the Switch and Keep buttons can never be cut off on a phone.
/**
 * FAILS-ON-REVERT: snapPoint back to "half" or the body leaving the ScrollView
 * fails this file (the Switch button was cut off under the gesture bar).
 */
/* eslint-disable @typescript-eslint/no-require-imports */
import React from "react";

import { ChangeBankCountrySheet } from "../ChangeBankCountrySheet";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("expo-haptics", () => ({ notificationAsync: jest.fn(), NotificationFeedbackType: { Success: "s", Warning: "w" } }));
jest.mock("../../ui/Sheet", () => {
  const { View } = require("react-native");
  return {
    Sheet: ({ visible, children, snapPoint }: { visible: boolean; children: React.ReactNode; snapPoint?: unknown }) =>
      visible ? (
        <View testID="sheet" accessibilityLabel={`snap:${String(snapPoint)}`}>
          {children}
        </View>
      ) : null,
  };
});
jest.mock("../../ui/Button", () => {
  const { Pressable, Text } = require("react-native");
  return {
    Button: ({ label, onPress, testID }: { label: string; onPress: () => void; testID?: string }) => (
      <Pressable accessibilityLabel={label} onPress={onPress} testID={testID}>
        <Text>{label}</Text>
      </Pressable>
    ),
  };
});

type Node = { type: unknown; props: Record<string, unknown>; parent: Node | null };
type Tree = { root: { findAllByProps: (p: Record<string, unknown>) => Node[] }; unmount: () => void };
const TestRenderer = require("react-test-renderer") as { act: (cb: () => void) => void; create: (el: React.ReactElement) => Tree };

describe("#4736 country-change confirm sheet fits the screen", () => {
  test("snap ratio is above 0.5 and the confirm and keep buttons sit inside the ScrollView", () => {
    let tree!: Tree;
    TestRenderer.act(() => {
      tree = TestRenderer.create(
        <ChangeBankCountrySheet visible from="NG" to="GB" change={async () => "changed"} onClose={() => undefined} onDone={() => undefined} onRefused={() => undefined} onSupport={() => undefined} />,
      );
    });
    const sheet = tree.root.findAllByProps({ testID: "sheet" })[0];
    const snap = Number(String(sheet.props.accessibilityLabel).replace("snap:", ""));
    expect(snap).toBeGreaterThan(0.5);
    expect(snap).toBeLessThanOrEqual(1);
    const inScroll = (id: string): boolean => {
      const node = tree.root.findAllByProps({ testID: id })[0];
      let cur: Node | null = node;
      while (cur !== null) {
        if (cur.props.testID === "change-bank-country-scroll") return true;
        cur = cur.parent;
      }
      return false;
    };
    expect(inScroll("change-bank-country-confirm")).toBe(true);
    expect(inScroll("change-bank-country-keep")).toBe(true);
    tree.unmount();
  });
});
