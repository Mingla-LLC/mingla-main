/**
 * #4764 contacts (app phase, W) — the invite link's honest full-page outcomes:
 * not invited, wrong number, inactive.
 */
import React from "react";
import { beforeEach, expect, jest, test } from "@jest/globals";

const push = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push }) }));
jest.mock("../../../ui/Button", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Pressable, Text } = require("react-native");
  return { Button: ({ label, onPress, testID }: { label: string; onPress: () => void; testID?: string }) => (
    <Pressable onPress={onPress} accessibilityLabel={label} testID={testID}><Text>{label}</Text></Pressable>
  ) };
});
jest.mock("../../../ui/GlassCard", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require("react-native");
  return { GlassCard: ({ children }: { children: React.ReactNode }) => <View>{children}</View> };
});

import { InviteOutcomeNotice } from "../InviteOutcomeNotice";

type Node = { props: Record<string, unknown>; findAll: (p: (n: Node) => boolean) => Node[] };
type Tree = { root: Node; toJSON: () => unknown };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (el: React.ReactElement) => Tree;
  act: (cb: () => Promise<void> | void) => Promise<void>;
};
let tree: Tree;
const has = (text: string): boolean => JSON.stringify(tree.toJSON()).includes(text);
const renderNotice = async (props: React.ComponentProps<typeof InviteOutcomeNotice>) => {
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(<InviteOutcomeNotice {...props} />);
  });
};

beforeEach(() => { push.mockReset(); });

test("not invited, with the brand page", async () => {
  await renderNotice({ outcome: "not_invited", brandName: "Lantern Room", brandSlug: "lantern-room" });
  expect(has("This event is guest list only")).toBe(true);
  expect(has("Only guests Lantern Room invites can open it. If you were invited, open the link from your text.")).toBe(true);
  const button = tree.root.findAll((n) => n.props.testID === "invite-outcome-brand")[0];
  await TestRenderer.act(async () => { (button.props.onPress as () => void)(); });
  expect(push).toHaveBeenCalledWith("/b/lantern-room");
});

test("not invited, brand unknown: no button", async () => {
  await renderNotice({ outcome: "not_invited", brandName: null, brandSlug: "lantern-room" });
  expect(has("Only guests the host invites can open it.")).toBe(true);
  expect(tree.root.findAll((n) => n.props.testID === "invite-outcome-brand")).toHaveLength(0);
});

test("wrong number", async () => {
  await renderNotice({ outcome: "wrong_number", brandName: "Lantern Room", brandSlug: "lantern-room" });
  expect(has("This invite went to a different number.")).toBe(true);
  expect(has("Try the number that got the text, or ask the host to send it again.")).toBe(true);
});

test("inactive", async () => {
  await renderNotice({ outcome: "inactive", brandName: "Lantern Room", brandSlug: "lantern-room" });
  expect(has("This invite isn't active anymore.")).toBe(true);
  expect(has("The host may have removed it, or the event has passed.")).toBe(true);
});
