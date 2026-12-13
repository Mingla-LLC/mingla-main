/**
 * issue #3281 (bundle 2) — the When step on a published event:
 *   - its dates could not be read (multiDatesUnverified): no date list, no
 *     mode switch, a plain notice and "Try again" — the list would be the
 *     published copy, which cannot tell a cancelled night from a live one;
 *   - "Make this a one-day event?" and "Switch mode?" never promise a save the
 *     server will refuse: buyers → refund first; guest list only → cancel
 *     first; unknown → may need either; nobody (or not a published edit) →
 *     the usual notice.
 * Harness shared with issue_3281_one_day_left_when_step.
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
      R.createElement("ButtonProbe", { label: props.label, onPress: props.onPress, testID: props.testID, loading: (props as { loading?: boolean }).loading }),
  };
});
jest.mock("../../ui/Icon", () => ({ __esModule: true, Icon: (): null => null }));
jest.mock("../../ui/Input", () => ({ __esModule: true, Input: (): null => null }));
jest.mock("../../ui/ConfirmDialog", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require("react") as typeof React;
  return {
    __esModule: true,
    ConfirmDialog: (props: { visible: boolean; title: string; description?: string }) =>
      props.visible
        ? R.createElement("ConfirmProbe", { title: props.title, description: props.description })
        : null,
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

const mount = async (dayCount: number, extra: Record<string, unknown> = {}) => {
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
        ...extra,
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


const ONE_DAY_LEAD =
  "Removing Sat, 19 Dec leaves only Sun, 20 Dec. Every ticket keeps only Sun, 20 Dec. ";
const editMode = (ticketHolders: unknown) => ({
  editMode: { soldCountByTier: {}, ticketHolders },
});
const sheetBody = async (extra: Record<string, unknown>): Promise<string> => {
  const { tree } = await mount(2, extra);
  await pressDelete(tree, 1);
  const texts = textIn(byType(tree, "SheetProbe")[0]!);
  tree.unmount();
  return texts.find((t) => t.startsWith("Removing")) ?? "";
};

describe("#3281 bundle 2: the one-day sheet tells the truth about tickets", () => {
  test("not a published edit: the usual notice", async () => {
    expect(await sheetBody({})).toBe(
      `${ONE_DAY_LEAD}Anyone who already has a ticket gets the usual date-change notice.`,
    );
  });

  test("a published edit with nobody holding tickets: the usual notice", async () => {
    expect(await sheetBody(editMode({ buyers: 0, guestList: 0 }))).toBe(
      `${ONE_DAY_LEAD}Anyone who already has a ticket gets the usual date-change notice.`,
    );
  });

  test("buyers: saving asks for a full refund first (one and many)", async () => {
    expect(await sheetBody(editMode({ buyers: 1, guestList: 0 }))).toBe(
      `${ONE_DAY_LEAD}1 buyer has tickets. Saving asks you to refund them in full first.`,
    );
    expect(await sheetBody(editMode({ buyers: 3, guestList: 0 }))).toBe(
      `${ONE_DAY_LEAD}3 buyers have tickets. Saving asks you to refund all 3 in full first.`,
    );
  });

  test("buyers and guest list: cancel the guest list first, then the refund", async () => {
    // The server refuses to drop a date a guest-list pass holds even after
    // every buyer is refunded, so the refund alone would not be enough.
    expect(await sheetBody(editMode({ buyers: 3, guestList: 2 }))).toBe(
      `${ONE_DAY_LEAD}3 buyers have tickets and 2 guest-list bookings are issued. Cancel the guest-list bookings first; then saving asks you to refund all 3 buyers in full.`,
    );
    expect(await sheetBody(editMode({ buyers: 1, guestList: 1 }))).toBe(
      `${ONE_DAY_LEAD}1 buyer has tickets and 1 guest-list booking is issued. Cancel the guest-list booking first; then saving asks you to refund the buyer in full.`,
    );
  });

  test("guest list only: the save is refused until they're cancelled", async () => {
    expect(await sheetBody(editMode({ buyers: 0, guestList: 2 }))).toBe(
      `${ONE_DAY_LEAD}2 guest-list bookings are issued. This can only be saved after they're cancelled.`,
    );
    expect(await sheetBody(editMode({ buyers: 0, guestList: 1 }))).toBe(
      `${ONE_DAY_LEAD}1 guest-list booking is issued. This can only be saved after it's cancelled.`,
    );
  });

  test("holders unknown (orders still loading or failed): never promised", async () => {
    expect(await sheetBody(editMode(null))).toBe(
      `${ONE_DAY_LEAD}If anyone already has a ticket, this can only be saved after their tickets are refunded or cancelled.`,
    );
  });
});

describe("#3281 bundle 2: Switch mode? carries the same warning", () => {
  const switchDescription = async (extra: Record<string, unknown>): Promise<string> => {
    const { tree } = await mount(3, extra);
    const single = tree.root.findAll(
      (n) => n.props?.accessibilityLabel === "Single" && typeof n.props?.onPress === "function",
    )[0]!;
    await TestRenderer.act(() => single.props.onPress());
    const dialog = byType(tree, "ConfirmProbe").find((c) => c.props.title === "Switch mode?");
    tree.unmount();
    if (dialog === undefined) throw new Error("no Switch mode? dialog");
    return String(dialog.props.description);
  };

  test("nobody, or not a published edit: unchanged", async () => {
    expect(await switchDescription({})).toBe("You'll keep date 1 and lose 2 other date(s).");
    expect(await switchDescription(editMode({ buyers: 0, guestList: 0 }))).toBe(
      "You'll keep date 1 and lose 2 other date(s).",
    );
  });

  test("buyers, guest list or unknown: the warning follows", async () => {
    expect(await switchDescription(editMode({ buyers: 2, guestList: 0 }))).toBe(
      "You'll keep date 1 and lose 2 other date(s). 2 buyers have tickets. Saving asks you to refund all 2 in full first.",
    );
    expect(await switchDescription(editMode({ buyers: 0, guestList: 1 }))).toContain(
      "This can only be saved after it's cancelled.",
    );
    expect(await switchDescription(editMode(null))).toContain(
      "this can only be saved after their tickets are refunded or cancelled.",
    );
  });
});

describe("#3281 bundle 2: dates that could not be read are locked", () => {
  test("a notice and Try again, and nothing that changes a date", async () => {
    const onRetryDates = jest.fn();
    const { tree, updateDraft } = await mount(2, { datesUnverified: true, onRetryDates });
    const notice = tree.root.findAll((n) => n.props?.testID === "issue-3281-dates-unverified");
    expect(notice.length).toBeGreaterThan(0);
    const texts = textIn(notice[0]!);
    expect(texts).toContain("We couldn't load this event's dates");
    expect(texts.some((t) => t.startsWith("They can't be changed until they load."))).toBe(true);
    // No date rows, no delete, no mode switch.
    expect(tree.root.findAll((n) => typeof n.props?.accessibilityLabel === "string" && n.props.accessibilityLabel.startsWith("Delete date"))).toHaveLength(0);
    expect(tree.root.findAll((n) => n.props?.accessibilityLabel === "Single")).toHaveLength(0);
    const retry = byType(tree, "ButtonProbe").find((b) => b.props.testID === "issue-3281-dates-retry")!;
    await TestRenderer.act(() => retry.props.onPress());
    expect(onRetryDates).toHaveBeenCalledTimes(1);
    expect(updateDraft).not.toHaveBeenCalled();
    tree.unmount();
  });

  test("Try again: busy while it runs; then 'Still couldn't load them.'", async () => {
    const busy = await mount(2, { datesUnverified: true, onRetryDates: jest.fn(), datesRetrying: true });
    const btn = byType(busy.tree, "ButtonProbe").find((b) => b.props.testID === "issue-3281-dates-retry")!;
    expect(btn.props.loading).toBe(true);
    expect(textIn(busy.tree.root)).not.toContain("Still couldn't load them.");
    busy.tree.unmount();
    const failed = await mount(2, { datesUnverified: true, onRetryDates: jest.fn(), datesRetryFailed: true });
    expect(textIn(failed.tree.root)).toContain("Still couldn't load them.");
    failed.tree.unmount();
  });

  test("the experience noun is used", async () => {
    const { tree } = await mount(2, { datesUnverified: true, onRetryDates: jest.fn(), offeringNoun: "experience" });
    expect(textIn(tree.root)).toContain("We couldn't load this experience's dates");
    tree.unmount();
  });

  test("dates that were read: the usual editor", async () => {
    const { tree } = await mount(2, { datesUnverified: false });
    expect(tree.root.findAll((n) => n.props?.testID === "issue-3281-dates-unverified")).toHaveLength(0);
    expect(tree.root.findAll((n) => n.props?.accessibilityLabel === "Delete date 1").length).toBeGreaterThan(0);
    tree.unmount();
  });

  // [TEST-MOD-APPROVED #3281] reversed on review: the flag is only ever set
  // on a multi-date event, so a draft staged to one day is still that event
  // and stays locked until its dates load.
  test("a multi-date event staged to one day stays locked while its dates are unread", async () => {
    const { CreatorStep2When } = require("../CreatorStep2When") as { // eslint-disable-line @typescript-eslint/no-require-imports
      CreatorStep2When: React.FC<Record<string, unknown>>;
    };
    const { buildDraftEvent } = require("../../../store/draftEventStore") as { // eslint-disable-line @typescript-eslint/no-require-imports
      buildDraftEvent: (brandId: string) => Record<string, unknown>;
    };
    let tree!: Tree;
    await TestRenderer.act(() => {
      tree = TestRenderer.create(
        React.createElement(CreatorStep2When, {
          draft: { ...buildDraftEvent("brand_3281"), whenMode: "single", date: "2026-12-19", doorsOpen: "11:00", endsAt: "18:00", timezone: "Africa/Lagos" },
          updateDraft: jest.fn(),
          errors: [],
          showErrors: false,
          onShowToast: jest.fn(),
          scrollToBottom: (): void => undefined,
          datesUnverified: true,
          onRetryDates: jest.fn(),
        }),
      );
    });
    expect(tree.root.findAll((n) => n.props?.testID === "issue-3281-dates-unverified").length).toBeGreaterThan(0);
    tree.unmount();
  });
});
