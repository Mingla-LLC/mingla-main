/**
 * #4894 (a): the Guest chat settings sheet scrolls, and its count is its rows.
 *
 * The panel is a fixed height and clips what does not fit. Before #4900 the
 * member list was a plain View, so rows past the fold could not be reached
 * (nor removed). #4900 pinned the title, toggle, note and count above a
 * scrolling list in a "half" sheet; on the shared Android phone (1080x2400,
 * default text size) that header filled the half sheet and left the list a
 * strip about half a row tall (15 Dec 2026). Now only the title is pinned:
 * the toggle, note, count and members scroll together in a tall ("full") sheet.
 *
 * T1 30 participants: every member row, the toggle and the count are inside
 *    the one scroll body; only the title is outside it.
 * T3 the sheet opens at the "full" snap point, so the list has room.
 * T2 the "All members · N" count equals the rows rendered (the server's list,
 *    which no longer holds Mingla staff), and the last guest can be removed.
 *
 * FAILS ON REVERT: put the member list back in a plain View, or pin the
 * toggle and count above it again → T1; open the sheet at "half" → T3.
 */
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";
import { ScrollView, Switch } from "react-native";

jest.mock("../../../wrappers/SmartScrollView", () => {
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { ScrollView: RN.ScrollView, DONE_BAR_OCCUPIED: 53 };
});
jest.mock("../../../wrappers/useKeyboardHeight", () => ({ useKeyboardHeight: () => 0 }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 20, bottom: 34, left: 0, right: 0 }) }));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
// The real Sheet pulls in native modules; this suite is about the sheet's body.
jest.mock("../../ui/Sheet", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require("react") as typeof React;
  return {
    Sheet: ({ visible, snapPoint, children }: { visible: boolean; snapPoint?: unknown; children?: React.ReactNode }) =>
      visible ? R.createElement("MockSheet", { snapPoint }, children) : null,
  };
});

/* eslint-disable import/first */
import { GroupChatModerationSheet } from "../GroupChatModerationSheet";
import type { EventGroupParticipant } from "../../../services/groupChatService";
/* eslint-enable import/first */

interface Node {
  type: unknown;
  props: Record<string, unknown>;
  parent: Node | null;
  children: Array<Node | string>;
  findAll(p: (n: Node) => boolean): Node[];
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create(el: React.ReactElement): { root: Node; unmount(): void };
  act(cb: () => void): void;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let tree: { root: Node; unmount(): void } | null = null;
afterEach(() => {
  if (tree !== null) TestRenderer.act(() => tree?.unmount());
  tree = null;
});

const isInside = (n: Node, a: Node): boolean => {
  for (let p: Node | null = n.parent; p !== null; p = p.parent) if (p === a) return true;
  return false;
};
const textOf = (n: Node): string =>
  n.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");

function participants(n: number): EventGroupParticipant[] {
  return Array.from({ length: n }, (_, i) => ({
    user_id: `u${i}`,
    display_name: i < 2 ? `Team ${i}` : `Guest ${i}`,
    avatar_url: null,
    joined_at: "2026-12-01T10:00:00.000Z",
    is_team: i < 2,
    shown_as_going: i % 3 === 0,
  }));
}

function render(list: EventGroupParticipant[], onRemove = jest.fn()): Node {
  TestRenderer.act(() => {
    tree = TestRenderer.create(
      <GroupChatModerationSheet
        visible
        onClose={() => undefined}
        broadcastOnly={false}
        participants={list}
        loading={false}
        onToggleBroadcastOnly={() => undefined}
        onRemoveParticipant={onRemove}
      />,
    );
  });
  return (tree as unknown as { root: Node }).root;
}

const host = (root: Node, id: string): Node[] =>
  root.findAll((n) => typeof n.type === "string" && n.props.testID === id);

describe("#4894 (a) Guest chat settings: pinned title, everything else scrolls", () => {
  test("T1: with 30 participants every row, the toggle and the count are inside the scroll body; the title is not", () => {
    const list = participants(30);
    const root = render(list);
    const scrolls = root.findAll((n) => n.type === ScrollView);
    expect(scrolls).toHaveLength(1);
    const scroll = scrolls[0] as Node;
    for (const p of list) {
      const row = host(root, `group-chat-member-${p.user_id}`);
      expect({ id: p.user_id, rows: row.length }).toEqual({ id: p.user_id, rows: 1 });
      expect({ id: p.user_id, inScroll: isInside(row[0] as Node, scroll) }).toEqual({ id: p.user_id, inScroll: true });
    }
    const title = host(root, "group-chat-moderation-header")[0] as Node;
    expect(isInside(title, scroll)).toBe(false);
    const toggle = root.findAll((n) => n.type === Switch)[0] as Node;
    expect(isInside(toggle, scroll)).toBe(true);
    const count = host(root, "group-chat-moderation-count")[0] as Node;
    expect(isInside(count, scroll)).toBe(true);
  });

  test("T3: the sheet opens tall (full), not half", () => {
    const root = render(participants(5));
    const sheet = root.findAll((n) => n.type === "MockSheet")[0] as Node;
    expect(sheet.props.snapPoint).toBe("full");
  });

  test("T2: the count equals the rows rendered, and the last guest can still be removed", () => {
    const list = participants(30);
    const onRemove = jest.fn();
    const root = render(list, onRemove);
    const rows = root.findAll((n) => typeof n.type === "string" && /^group-chat-member-/.test(String(n.props.testID ?? "")));
    const count = textOf(host(root, "group-chat-moderation-count")[0] as Node);
    expect(count).toBe(`All members · ${rows.length}`);
    expect(rows.length).toBe(30);

    const last = list[list.length - 1] as EventGroupParticipant;
    const remove = root.findAll(
      (n) => n.props.accessibilityLabel === `Remove ${last.display_name} from the Guest chat` && typeof n.props.onPress === "function",
    )[0] as Node;
    TestRenderer.act(() => (remove.props.onPress as () => void)());
    expect(onRemove).toHaveBeenCalledWith(last.user_id);
    // The team has no remove button.
    expect(root.findAll((n) => n.props.accessibilityLabel === "Remove Team 0 from the Guest chat")).toHaveLength(0);
  });
});
