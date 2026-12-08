/**
 * issue #3281 (one-day-left events) — removing one of a multi-date event's last
 * two dates asks "Make this a one-day event?" instead of refusing.
 *
 * The brand admin cut the Lagos Edition to one day; Host blocked a multi-date
 * event below two dates, so the change landed half-way and buyers were locked
 * out. The When step is MOUNTED (harness shared with #2160) with the Sheet,
 * Button and ConfirmDialog as thin probes, and proves:
 *   - two dates: Remove opens the sheet with the approved words;
 *   - Keep <day> only: the draft becomes single on the kept date (not date 1)
 *     and the toast says "Now a one-day event on <day>. Save to publish.";
 *   - Cancel, or closing the sheet (tap outside / swipe down), changes nothing;
 *   - three dates: Remove keeps the usual confirm, no sheet.
 *
 * Fails on revert: restore the `existing.length <= 2` early return and the
 * sheet never opens.
 */
import React from "react";

jest.mock("@react-native-community/datetimepicker", () => ({
  __esModule: true,
  default: (): null => null,
}));
jest.mock("../../../wrappers/SmartScrollView", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require("react") as typeof React;
  return {
    __esModule: true,
    ScrollView: ({ children }: { children?: React.ReactNode }) =>
      R.createElement(R.Fragment, null, children),
  };
});
jest.mock("../../ui/Sheet", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require("react") as typeof React;
  return {
    __esModule: true,
    Sheet: (props: { visible: boolean; onClose: () => void; children?: React.ReactNode }) =>
      props.visible ? R.createElement("SheetProbe", { onClose: props.onClose }, props.children) : null,
  };
});
jest.mock("../../ui/Button", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require("react") as typeof React;
  return {
    __esModule: true,
    Button: (props: { label: string; onPress: () => void; testID?: string }) =>
      R.createElement("ButtonProbe", { label: props.label, onPress: props.onPress, testID: props.testID }),
  };
});
jest.mock("../../ui/Icon", () => ({ __esModule: true, Icon: (): null => null }));
jest.mock("../../ui/Input", () => ({ __esModule: true, Input: (): null => null }));
jest.mock("../../ui/ConfirmDialog", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require("react") as typeof React;
  return {
    __esModule: true,
    ConfirmDialog: (props: { visible: boolean; title: string }) =>
      props.visible ? R.createElement("ConfirmProbe", { title: props.title }) : null,
  };
});
jest.mock("../CreatorStep2WhenRepeatPickerSheet", () => ({
  __esModule: true,
  CreatorStep2WhenRepeatPickerSheet: (): null => null,
}));
jest.mock("../MultiDateOverrideSheet", () => ({
  __esModule: true,
  MultiDateOverrideSheet: (): null => null,
}));
jest.mock(
  "react-native-svg",
  () => ({ __esModule: true, default: (): null => null, Svg: (): null => null, Path: (): null => null }),
  { virtual: true },
);

type Node = {
  type: unknown;
  props: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  findAll: (p: (n: Node) => boolean) => Node[];
};
type Tree = { root: Node; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (el: React.ReactElement) => Tree;
  act: (cb: () => Promise<void> | void) => Promise<void>;
};

const blank = { title: null, description: null, venueName: null, address: null, onlineUrl: null };

const mount = async (dayCount: number) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { CreatorStep2When } = require("../CreatorStep2When") as {
    CreatorStep2When: React.FC<Record<string, unknown>>;
  };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { buildDraftEvent } = require("../../../store/draftEventStore") as {
    buildDraftEvent: (brandId: string) => Record<string, unknown>;
  };
  const updateDraft = jest.fn();
  const onShowToast = jest.fn();
  // Sat 19 Dec, Sun 20 Dec (, Mon 21 Dec).
  const multiDates = Array.from({ length: dayCount }, (_, i) => ({
    id: `md_${i}`,
    date: `2026-12-${19 + i}`,
    startTime: i === 1 ? "12:00" : "11:00",
    endTime: i === 1 ? "20:00" : "18:00",
    overrides: blank,
  }));
  let tree!: Tree;
  await TestRenderer.act(() => {
    tree = TestRenderer.create(
      React.createElement(CreatorStep2When, {
        draft: {
          ...buildDraftEvent("brand_3281"),
          whenMode: "multi_date",
          multiDates,
          date: "2026-12-19",
          doorsOpen: "11:00",
          endsAt: "18:00",
          timezone: "Africa/Lagos",
          tickets: [{ id: "t1", name: "Free Registration", priceGbp: 0, validDayIds: ["md_0"] }],
        },
        updateDraft,
        errors: [],
        showErrors: false,
        onShowToast,
        scrollToBottom: (): void => undefined,
      }),
    );
  });
  return { tree, updateDraft, onShowToast };
};

const isHost = (n: Node): boolean => typeof n.type === "string";
const byType = (tree: Tree, type: string): Node[] => tree.root.findAll((n) => n.type === type);
const pressDelete = async (tree: Tree, index: number): Promise<void> => {
  const btn = tree.root.findAll(
    (n) =>
      n.props?.accessibilityLabel === `Delete date ${index}` &&
      typeof n.props?.onPress === "function",
  )[0];
  if (btn === undefined) throw new Error(`no Delete date ${index}`);
  await TestRenderer.act(() => btn.props.onPress());
};
const textIn = (node: Node): string[] =>
  node
    .findAll((n) => isHost(n) && n.type === "Text")
    .map((n) => (Array.isArray(n.props.children) ? n.props.children.join("") : String(n.props.children ?? "")));

describe("#3281 removing the second-to-last date", () => {
  test("two dates: Remove opens 'Make this a one-day event?' with the approved words", async () => {
    const { tree, updateDraft } = await mount(2);
    await pressDelete(tree, 1);
    const sheet = byType(tree, "SheetProbe");
    expect(sheet).toHaveLength(1);
    const texts = textIn(sheet[0]!);
    expect(texts).toContain("Make this a one-day event?");
    expect(texts).toContain(
      "Removing Sat, 19 Dec leaves only Sun, 20 Dec. Every ticket keeps only Sun, 20 Dec. Anyone who already has a ticket gets the usual date-change notice.",
    );
    const labels = byType(tree, "ButtonProbe").map((b) => b.props.label);
    expect(labels).toContain("Keep Sun, 20 Dec only");
    expect(labels).toContain("Cancel");
    expect(byType(tree, "ConfirmProbe")).toHaveLength(0);
    expect(updateDraft).not.toHaveBeenCalled();
    tree.unmount();
  });

  test("Keep <day> only: single on the KEPT date, tickets on it, and the toast", async () => {
    const { tree, updateDraft, onShowToast } = await mount(2);
    await pressDelete(tree, 1);
    const keep = byType(tree, "ButtonProbe").find((b) => b.props.testID === "issue-3281-keep-one-day")!;
    await TestRenderer.act(() => keep.props.onPress());
    expect(updateDraft).toHaveBeenCalledTimes(1);
    const patch = updateDraft.mock.calls[0][0] as Record<string, unknown>;
    expect(patch).toMatchObject({
      whenMode: "single",
      date: "2026-12-20",
      doorsOpen: "12:00",
      endsAt: "20:00",
      multiDates: null,
      recurrenceRule: null,
    });
    // A ticket limited to the removed day now covers the one date left.
    expect((patch.tickets as Array<{ validDayIds?: unknown }>)[0]?.validDayIds ?? null).toBeNull();
    expect(onShowToast).toHaveBeenCalledWith("Now a one-day event on Sun, 20 Dec. Save to publish.");
    expect(byType(tree, "SheetProbe")).toHaveLength(0);
    tree.unmount();
  });

  test("Cancel, or closing the sheet (tap outside / swipe down), changes nothing", async () => {
    const { tree, updateDraft, onShowToast } = await mount(2);
    await pressDelete(tree, 2);
    const cancel = byType(tree, "ButtonProbe").find((b) => b.props.label === "Cancel")!;
    await TestRenderer.act(() => cancel.props.onPress());
    expect(byType(tree, "SheetProbe")).toHaveLength(0);
    await pressDelete(tree, 2);
    await TestRenderer.act(() => byType(tree, "SheetProbe")[0]!.props.onClose());
    expect(byType(tree, "SheetProbe")).toHaveLength(0);
    expect(updateDraft).not.toHaveBeenCalled();
    expect(onShowToast).not.toHaveBeenCalled();
    tree.unmount();
  });

  test("three dates: Remove keeps the usual confirm and no sheet", async () => {
    const { tree } = await mount(3);
    await pressDelete(tree, 1);
    expect(byType(tree, "SheetProbe")).toHaveLength(0);
    expect(byType(tree, "ConfirmProbe").map((c) => c.props.title)).toEqual(["Remove this date?"]);
    tree.unmount();
  });
});
