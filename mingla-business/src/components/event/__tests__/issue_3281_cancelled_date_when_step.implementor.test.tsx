/**
 * issue #3281 — Edit → When on a multi-date event with a cancelled date.
 *
 * The cancelled night (status "cancelled" in event_dates) was listed like any
 * other date: editable, removable, and the one a mode switch or "Keep <day>
 * only" kept. The When step is MOUNTED (harness shared with the one-day-left
 * suite) and proves:
 *   - the row reads "<date> · cancelled" and its edit and remove are locked,
 *     with the locked state and a reason read out;
 *   - the date sheet never opens for it, from the row or a forced id;
 *   - with [cancelled, live], removing the live date never offers "Keep
 *     <cancelled> only" (it says the event needs two dates instead);
 *   - switching to Single or Recurring keeps the first live date, and with
 *     every date cancelled the switch is refused (nothing to keep);
 *   - a new date's default times are the first live date's;
 *   - adding the cancelled slot again is refused, as any duplicate is;
 *   - a draft with no cancelled date reads exactly as before.
 *
 * Fails on revert: drop the `cancelled` checks from CreatorStep2When and the
 * label, locks and survivor cases go red.
 */
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
jest.mock("../../ui/DateField", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require("react") as typeof React;
  return {
    __esModule: true,
    DateField: (props: { testID?: string; onChangeValue: (v: string) => void }) =>
      R.createElement("DateFieldProbe", { testID: props.testID, onChangeValue: props.onChangeValue }),
  };
});
jest.mock("../../ui/ConfirmDialog", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require("react") as typeof React;
  return {
    __esModule: true,
    ConfirmDialog: (props: {
      visible: boolean;
      title: string;
      description: string;
      onConfirm: () => void;
    }) =>
      props.visible
        ? R.createElement("ConfirmProbe", {
            title: props.title,
            description: props.description,
            onConfirm: props.onConfirm,
          })
        : null,
  };
});
jest.mock("../CreatorStep2WhenRepeatPickerSheet", () => ({
  __esModule: true,
  CreatorStep2WhenRepeatPickerSheet: (): null => null,
}));
jest.mock("../MultiDateOverrideSheet", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require("react") as typeof React;
  return {
    __esModule: true,
    MultiDateOverrideSheet: (props: { visible: boolean; entry: { id: string } | null }) =>
      props.visible ? R.createElement("OverrideProbe", { entryId: props.entry?.id ?? null }) : null,
  };
});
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
// Far-future days so the "no past dates" rule never interferes.
// Sat 19, Sun 20, Mon 21 Dec 2099.
const SAT = { id: "md_sat", date: "2099-12-19", startTime: "11:00", endTime: "18:00", overrides: blank };
const SUN = { id: "md_sun", date: "2099-12-20", startTime: "12:00", endTime: "20:00", overrides: blank };
const MON = { id: "md_mon", date: "2099-12-21", startTime: "13:00", endTime: "21:00", overrides: blank };
// The row label is the display owner's long date (its exact words vary by ICU).
const long = (iso: string): string => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { formatLongDate } = require("../../../utils/eventDateDisplay") as {
    formatLongDate: (iso: string) => string;
  };
  return formatLongDate(iso);
};
const cancelled = <T extends object>(d: T): T & { cancelled: true } => ({ ...d, cancelled: true });

const mount = async (multiDates: Array<Record<string, unknown>>) => {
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
  let tree!: Tree;
  await TestRenderer.act(() => {
    tree = TestRenderer.create(
      React.createElement(CreatorStep2When, {
        draft: {
          ...buildDraftEvent("brand_3281"),
          whenMode: "multi_date",
          multiDates,
          date: "2099-12-19",
          doorsOpen: "11:00",
          endsAt: "18:00",
          timezone: "Africa/Lagos",
          tickets: [],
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

const byType = (tree: Tree, type: string): Node[] => tree.root.findAll((n) => n.type === type);
// The component-level Pressable (its props, not the host view's).
const button = (tree: Tree, label: string): Node => {
  const found = tree.root.findAll(
    (n) =>
      typeof n.type !== "string" &&
      n.props?.accessibilityLabel === label &&
      typeof n.props?.onPress === "function",
  )[0];
  if (found === undefined) throw new Error(`no ${label}`);
  return found;
};
const press = async (node: Node): Promise<void> => {
  await TestRenderer.act(() => node.props.onPress());
};
const allText = (tree: Tree): string[] =>
  tree.root
    .findAll((n) => n.type === "Text")
    .map((n) => (Array.isArray(n.props.children) ? n.props.children.join("") : String(n.props.children ?? "")));

describe("#3281 Edit → When shows a cancelled date as cancelled and locked", () => {
  test("the row reads '<day> · cancelled'; its edit and remove are locked and say why", async () => {
    const { tree } = await mount([cancelled(SAT), SUN, MON]);
    const texts = allText(tree);
    expect(texts).toContain(`${long("2099-12-19")} · cancelled`);
    expect(texts).toContain(long("2099-12-20"));
    expect(texts.some((t) => t.startsWith(`${long("2099-12-20")} ·`))).toBe(false);
    for (const label of ["Edit date 1", "Delete date 1"]) {
      const b = button(tree, label);
      expect(b.props.disabled).toBe(true);
      expect(b.props.accessibilityState).toEqual({ disabled: true });
      expect(b.props.accessibilityHint).toBe("This date is cancelled and can't be changed.");
    }
    for (const label of ["Edit date 2", "Delete date 2"]) {
      const b = button(tree, label);
      expect(b.props.disabled).toBe(false);
      expect(b.props.accessibilityState).toEqual({ disabled: false });
      expect(b.props.accessibilityHint).toBeUndefined();
    }
    tree.unmount();
  });

  test("a forced press on the locked buttons opens nothing and changes nothing", async () => {
    const { tree, updateDraft } = await mount([cancelled(SAT), SUN, MON]);
    await press(button(tree, "Edit date 1"));
    expect(byType(tree, "OverrideProbe")).toHaveLength(0);
    await press(button(tree, "Delete date 1"));
    expect(byType(tree, "ConfirmProbe")).toHaveLength(0);
    expect(byType(tree, "SheetProbe")).toHaveLength(0);
    expect(updateDraft).not.toHaveBeenCalled();
    // A live date's sheet still opens.
    await press(button(tree, "Edit date 2"));
    expect(byType(tree, "OverrideProbe").map((p) => p.props.entryId)).toEqual(["md_sun"]);
    tree.unmount();
  });

  test("[cancelled, live]: removing the live date never offers 'Keep <cancelled> only'", async () => {
    const { tree, updateDraft } = await mount([cancelled(SAT), SUN]);
    await press(button(tree, "Delete date 2"));
    const labels = byType(tree, "ButtonProbe").map((b) => b.props.label);
    expect(labels.filter((l) => l.startsWith("Keep "))).toEqual([]);
    expect(byType(tree, "SheetProbe")).toHaveLength(0);
    const confirm = byType(tree, "ConfirmProbe");
    expect(confirm.map((c) => c.props.title)).toEqual(["Can't remove this date"]);
    await TestRenderer.act(() => confirm[0]!.props.onConfirm());
    expect(updateDraft).not.toHaveBeenCalled();
    tree.unmount();
  });

  test("[live, cancelled, live]: removing a live date with two others keeps the usual confirm", async () => {
    const { tree } = await mount([SAT, cancelled(SUN), MON]);
    await press(button(tree, "Delete date 1"));
    expect(byType(tree, "ConfirmProbe").map((c) => c.props.title)).toEqual(["Remove this date?"]);
    tree.unmount();
  });

  test("switch to Single keeps the first LIVE date, and the dialog names it", async () => {
    const { tree, updateDraft } = await mount([cancelled(SAT), SUN, MON]);
    await press(button(tree, "Single"));
    const confirm = byType(tree, "ConfirmProbe")[0]!;
    expect(confirm.props.description).toBe("You'll keep date 2 and lose 2 other date(s).");
    await TestRenderer.act(() => confirm.props.onConfirm());
    expect(updateDraft.mock.calls[0][0]).toMatchObject({
      whenMode: "single",
      date: "2099-12-20",
      doorsOpen: "12:00",
      endsAt: "20:00",
      multiDates: null,
    });
    tree.unmount();
  });

  test("switch to Recurring seeds from the first LIVE date", async () => {
    const { tree, updateDraft } = await mount([cancelled(SAT), SUN, MON]);
    await press(button(tree, "Recurring"));
    const confirm = byType(tree, "ConfirmProbe")[0]!;
    expect(confirm.props.description).toBe(
      "You'll keep date 2, lose 2 other date(s), and convert to a recurring pattern.",
    );
    await TestRenderer.act(() => confirm.props.onConfirm());
    expect(updateDraft.mock.calls[0][0]).toMatchObject({
      whenMode: "recurring",
      date: "2099-12-20",
      doorsOpen: "12:00",
      recurrenceRule: { preset: "weekly", byDay: "SU" },
    });
    tree.unmount();
  });

  test("adding the cancelled slot again is refused like any duplicate", async () => {
    // The cancelled Saturday shares the live Sunday's 12:00 start, which the
    // sheet defaults to, so picking Saturday re-creates the cancelled slot.
    const { tree, updateDraft } = await mount([cancelled({ ...SAT, startTime: "12:00" }), SUN]);
    await press(button(tree, "Add date"));
    const dateField = byType(tree, "DateFieldProbe").find((p) => p.props.testID === "creator-adddate-date")!;
    await TestRenderer.act(() => dateField.props.onChangeValue("2099-12-19"));
    const add = byType(tree, "ButtonProbe").find((b) => b.props.label === "Add date")!;
    await TestRenderer.act(() => add.props.onPress());
    expect(allText(tree)).toContain("Already added that date+time.");
    expect(updateDraft).not.toHaveBeenCalled();
    tree.unmount();
  });

  test("a new date's default times come from the first LIVE date (fleet R4)", async () => {
    const { tree, updateDraft } = await mount([cancelled(SAT), SUN]);
    await press(button(tree, "Add date"));
    const dateField = byType(tree, "DateFieldProbe").find((p) => p.props.testID === "creator-adddate-date")!;
    await TestRenderer.act(() => dateField.props.onChangeValue("2099-12-22"));
    const add = byType(tree, "ButtonProbe").find((b) => b.props.label === "Add date")!;
    await TestRenderer.act(() => add.props.onPress());
    const added = (updateDraft.mock.calls[0][0].multiDates as Array<Record<string, unknown>>).find(
      (d) => d.date === "2099-12-22",
    );
    expect(added).toMatchObject({ startTime: "12:00", endTime: "20:00" });
    expect(added).not.toHaveProperty("cancelled");
    tree.unmount();
  });

  test.each([
    ["Single", "one-day"],
    ["Recurring", "recurring"],
  ])("every date cancelled: switching to %s is refused, nothing seeded (fleet R2)", async (pill, kind) => {
    const { tree, updateDraft } = await mount([cancelled(SAT), cancelled(SUN)]);
    await press(button(tree, pill));
    const confirm = byType(tree, "ConfirmProbe");
    expect(confirm.map((c) => c.props.title)).toEqual(["Can't switch mode"]);
    expect(confirm[0]!.props.description).toBe(
      `Every date of this event is cancelled, so there's no date to keep as a ${kind} event.`,
    );
    await TestRenderer.act(() => confirm[0]!.props.onConfirm());
    expect(byType(tree, "ConfirmProbe")).toHaveLength(0);
    expect(updateDraft).not.toHaveBeenCalled();
    tree.unmount();
  });

  test("one cancelled date alone: switching to Single is refused too", async () => {
    const { tree, updateDraft } = await mount([cancelled(SAT)]);
    await press(button(tree, "Single"));
    expect(byType(tree, "ConfirmProbe").map((c) => c.props.title)).toEqual(["Can't switch mode"]);
    expect(updateDraft).not.toHaveBeenCalled();
    tree.unmount();
  });

  test("no cancelled date: labels, buttons and the switch read as before", async () => {
    const { tree, updateDraft } = await mount([SAT, SUN, MON]);
    expect(allText(tree)).toEqual(expect.arrayContaining([long("2099-12-19"), long("2099-12-20"), long("2099-12-21")]));
    expect(allText(tree).some((t) => t.includes("cancelled"))).toBe(false);
    expect(button(tree, "Delete date 1").props.disabled).toBe(false);
    await press(button(tree, "Single"));
    const confirm = byType(tree, "ConfirmProbe")[0]!;
    expect(confirm.props.description).toBe("You'll keep date 1 and lose 2 other date(s).");
    await TestRenderer.act(() => confirm.props.onConfirm());
    expect(updateDraft.mock.calls[0][0]).toMatchObject({ whenMode: "single", date: "2099-12-19" });
    tree.unmount();
  });
});
