/**
 * #4734 fault 3 (the support thread is clipped under the banner) — happy path.
 *
 * With the keyboard up the composer's bottom space is the lifted one (not its
 * resting padding) and the tall status banner collapses to its title; with the
 * keyboard at height 0 both come back. The support thread wraps its list and
 * composer in the kit's one keyboard frame and no longer has its own wrapper.
 *
 * FAILS ON REVERT: give the composer back a fixed bottom padding, drop
 * collapseBanner from the support status line, or restore KeyboardWrap and a
 * test below fails.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../ui/Icon", () => ({ Icon: () => null }));

/* eslint-disable @typescript-eslint/no-require-imports */
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => {
    root: { findAll: (predicate: (node: { props: Record<string, unknown> }) => boolean) => { props: Record<string, unknown> }[] };
    unmount: () => void;
  };
  act: (work: () => void | Promise<void>) => Promise<void>;
};
const { StyleSheet } = require("react-native") as typeof import("react-native");
const { HostChatComposer } = require("../HostChatComposer") as typeof import("../HostChatComposer");
const { liftedBottomSpacer } = require("../../../wrappers/keyboardClearance") as typeof import("../../../wrappers/keyboardClearance");
const { hostChatChrome } = require("../hostChatLayout") as typeof import("../hostChatLayout");
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = join(__dirname, "..", "..", "..", "..");
const source = (relative: string): string => readFileSync(join(ROOT, relative), "utf8");

async function bottomSpaceWith(keyboardHeight: number): Promise<number> {
  let tree!: ReturnType<typeof TestRenderer.create>;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(
      <HostChatComposer
        value=""
        onChangeText={() => undefined}
        placeholder="Message"
        accessibilityLabel="Message"
        sendLabel="Send"
        canSend={false}
        sending={false}
        onSend={() => undefined}
        keyboardHeight={keyboardHeight}
        bottomInset={34}
        testID="c"
      />,
    );
  });
  const bar = tree.root.findAll((node) => node.props.testID === "c-bar")[0];
  const flat = StyleSheet.flatten(bar.props.style as never) as { paddingBottom: number };
  await TestRenderer.act(async () => tree.unmount());
  return flat.paddingBottom;
}

describe("#4734 the composer and banner follow the keyboard", () => {
  test("keyboard up: the composer's bottom space is the lifted spacer; keyboard 0 restores the resting one", async () => {
    const up = await bottomSpaceWith(336);
    const down = await bottomSpaceWith(0);
    expect(up).toBe(liftedBottomSpacer(true, 34));
    expect(down).toBe(liftedBottomSpacer(false, 34));
    expect(hostChatChrome(336, 34).collapseBanner).toBe(true);
    expect(hostChatChrome(0, 34).collapseBanner).toBe(false);
  });

  test("the support thread collapses its status line with the keyboard and hands the composer the keyboard height", () => {
    const core = source("src/components/support/SupportThreadCore.tsx");
    expect(core).toContain("const chrome = kit.hostChatChrome(keyboardHeight, Math.max(insets.bottom, space[2]));");
    expect(core).toMatch(/chrome\.collapseBanner \? null :/);
    expect(core).toContain("keyboardHeight={keyboardHeight}");
    expect(core).not.toMatch(/KeyboardWrap/);
  });

  test("the support list and composer sit inside the kit's one keyboard frame", () => {
    const core = source("src/components/support/SupportThreadCore.tsx");
    const open = core.indexOf("<HostChatKeyboardFrame>");
    const list = core.indexOf("<HostChatThread<SupportThreadMessage>");
    const composer = core.indexOf("<HostChatComposer");
    const close = core.indexOf("</HostChatKeyboardFrame>");
    expect(open).toBeGreaterThan(0);
    expect(list).toBeGreaterThan(open);
    expect(composer).toBeGreaterThan(list);
    expect(close).toBeGreaterThan(composer);
  });

  test("the composer's bottom space comes only from the chrome rule (one spacer, never a resting padding)", () => {
    const composer = source("src/components/hostChat/HostChatComposer.tsx");
    expect(composer).toContain("hostChatChrome(keyboardHeight, Math.max(bottomInset, space[2]))");
    expect(composer).toContain("paddingBottom: chrome.composerBottom");
  });
});
