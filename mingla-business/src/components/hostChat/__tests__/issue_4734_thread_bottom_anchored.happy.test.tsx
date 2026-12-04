/**
 * #4734 fault 1 (the keyboard hides the newest message) — happy path.
 *
 * The kit's HostChatThread must be an `inverted` FlatList fed newest first and
 * must never call scrollToEnd (the old keyboard-aware ScrollView added a
 * keyboard-height spacer and scrollToEnd landed in it: a blank list, #2649).
 * While you are at the newest end a new message follows; while you are scrolled
 * up it does not move the view and a "New message" pill appears.
 *
 * FAILS ON REVERT: drop `inverted`, call scrollToEnd, or lose the pill rule in
 * HostChatThread and a test below fails. The four threads' own use of the kit
 * is pinned by issue_4734_one_kit.invariant.test.ts.
 */
import React from "react";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface ListProbe {
  props: Record<string, unknown>;
  calls: { method: string; arg: unknown }[];
}
const probe: ListProbe = { props: {}, calls: [] };

jest.mock("react-native", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require("react");
  const base = jest.requireActual("react-native");
  const FlatList = ReactModule.forwardRef((props: Record<string, unknown>, ref: React.Ref<unknown>) => {
    probe.props = props;
    ReactModule.useImperativeHandle(ref, () => ({
      scrollToOffset: (arg: unknown) => probe.calls.push({ method: "scrollToOffset", arg }),
      scrollToIndex: (arg: unknown) => probe.calls.push({ method: "scrollToIndex", arg }),
      scrollToEnd: (arg: unknown) => probe.calls.push({ method: "scrollToEnd", arg }),
    }));
    return ReactModule.createElement(base.View, { testID: props.testID });
  });
  return { ...base, FlatList };
});
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));

/* eslint-disable @typescript-eslint/no-require-imports */
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => {
    root: { findAll: (predicate: (node: { props: Record<string, unknown> }) => boolean) => { props: Record<string, unknown> }[] };
    update: (node: React.ReactElement) => void;
    unmount: () => void;
  };
  act: (work: () => void | Promise<void>) => Promise<void>;
};
const { HostChatThread } = require("../HostChatThread") as typeof import("../HostChatThread");
const { buildHostChatRows } = require("../hostChatRows") as typeof import("../hostChatRows");
/* eslint-enable @typescript-eslint/no-require-imports */

interface Msg { id: string; at: string; mine: boolean }
const message = (id: string, minute: number, mine = false): Msg => ({ id, at: new Date(2026, 11, 3, 10, minute).toISOString(), mine });
const rowsOf = (list: Msg[]) =>
  buildHostChatRows(list, (m) => ({ id: m.id, senderKey: m.mine ? "me" : "them", createdAt: m.at, mine: m.mine, kind: "message" }), new Date(2026, 11, 3, 12, 0));

function thread(list: Msg[]): React.ReactElement {
  const newest = list[list.length - 1];
  return (
    <HostChatThread<Msg>
      rows={rowsOf(list)}
      renderRow={() => null}
      status="ready"
      loadingLabel="Loading"
      retryLabel="Retry"
      newMessageLabel="New message"
      loadEarlierLabel="Load earlier messages"
      onRetry={() => undefined}
      newestMessageId={newest.id}
      newestIsMine={newest.mine}
      testID="t"
    />
  );
}

const scrollTo = async (y: number): Promise<void> => {
  const onScroll = probe.props.onScroll as (event: unknown) => void;
  await TestRenderer.act(async () => onScroll({ nativeEvent: { contentOffset: { y } } }));
};

beforeEach(() => {
  probe.calls = [];
  probe.props = {};
});

describe("#4734 the thread is bottom-anchored by construction", () => {
  test("it is an inverted FlatList fed newest first, with the newest end kept in place", async () => {
    let tree!: ReturnType<typeof TestRenderer.create>;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(thread([message("a", 0), message("b", 5), message("c", 10)]));
    });
    expect(probe.props.inverted).toBe(true);
    const keys = (probe.props.data as { key: string }[]).map((row) => row.key);
    expect(keys.slice(0, 3)).toEqual(["c", "b", "a"]);
    expect(probe.props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 0, autoscrollToTopThreshold: 80 });
    expect(probe.calls).toEqual([]);
    await TestRenderer.act(async () => tree.unmount());
  });

  test("a message arriving at the newest end follows it, and never through scrollToEnd", async () => {
    let tree!: ReturnType<typeof TestRenderer.create>;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(thread([message("a", 0), message("b", 5)]));
    });
    await TestRenderer.act(async () => tree.update(thread([message("a", 0), message("b", 5), message("c", 10)])));
    expect(probe.calls).toEqual([{ method: "scrollToOffset", arg: { offset: 0, animated: true } }]);
    await TestRenderer.act(async () => tree.unmount());
  });

  test("scrolled up, an incoming message leaves the view alone and shows the New message pill", async () => {
    let tree!: ReturnType<typeof TestRenderer.create>;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(thread([message("a", 0), message("b", 5)]));
    });
    await scrollTo(600);
    await TestRenderer.act(async () => tree.update(thread([message("a", 0), message("b", 5), message("c", 10)])));
    expect(probe.calls).toEqual([]);
    const pill = tree.root.findAll((node) => node.props.testID === "t-new-message" && typeof node.props.onPress === "function");
    expect(pill.length).toBeGreaterThan(0);
    await TestRenderer.act(async () => (pill[0].props.onPress as () => void)());
    expect(probe.calls).toEqual([{ method: "scrollToOffset", arg: { offset: 0, animated: true } }]);
    await TestRenderer.act(async () => tree.unmount());
  });

  test("a message you sent follows even when you were scrolled up", async () => {
    let tree!: ReturnType<typeof TestRenderer.create>;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(thread([message("a", 0), message("b", 5)]));
    });
    await scrollTo(600);
    await TestRenderer.act(async () => tree.update(thread([message("a", 0), message("b", 5), message("c", 10, true)])));
    expect(probe.calls).toEqual([{ method: "scrollToOffset", arg: { offset: 0, animated: true } }]);
    await TestRenderer.act(async () => tree.unmount());
  });

  test("loading earlier messages keeps the anchor: only the oldest end changes, no scroll call", async () => {
    let tree!: ReturnType<typeof TestRenderer.create>;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(thread([message("b", 5), message("c", 10)]));
    });
    await scrollTo(600);
    await TestRenderer.act(async () => tree.update(thread([message("a", 0), message("b", 5), message("c", 10)])));
    expect(probe.calls).toEqual([]);
    const keys = (probe.props.data as { key: string }[]).map((row) => row.key);
    expect(keys.slice(0, 3)).toEqual(["c", "b", "a"]);
    await TestRenderer.act(async () => tree.unmount());
  });
});
