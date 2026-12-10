/**
 * issue #3281 — the organiser preview's "Show all" date list with a cancelled
 * date: the cancelled row is labelled and has no edit button, so the date
 * sheet cannot be opened for it from here either; live rows keep theirs.
 *
 * Fails on revert: drop the `cancelled` check in PreviewEventView and the
 * cancelled row gets an "Edit date 1" button and no label.
 */
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
jest.mock("../../ui/EventCoverMedia", () => ({ __esModule: true, EventCoverMedia: (): null => null }));
jest.mock("../../ui/GlassCard", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require("react") as typeof React;
  return {
    __esModule: true,
    GlassCard: ({ children }: { children?: React.ReactNode }) => R.createElement(R.Fragment, null, children),
  };
});
jest.mock("../../ui/Icon", () => ({ __esModule: true, Icon: (): null => null }));
jest.mock("../../ui/IconChrome", () => ({ __esModule: true, IconChrome: (): null => null }));
jest.mock("../../ui/Pill", () => ({ __esModule: true, Pill: (): null => null }));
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

test("#3281 preview date list: a cancelled date is labelled and cannot be edited", async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PreviewEventView } = require("../PreviewEventView") as {
    PreviewEventView: React.FC<Record<string, unknown>>;
  };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { buildDraftEvent } = require("../../../store/draftEventStore") as {
    buildDraftEvent: (brandId: string) => Record<string, unknown>;
  };
  const onEditMultiDateOverride = jest.fn();
  let tree!: Tree;
  await TestRenderer.act(() => {
    tree = TestRenderer.create(
      React.createElement(PreviewEventView, {
        draft: {
          ...buildDraftEvent("brand_3281"),
          name: "Lagos Edition",
          whenMode: "multi_date",
          timezone: "Africa/Lagos",
          multiDates: [
            { id: "md_sat", date: "2099-12-19", startTime: "11:00", endTime: "18:00", overrides: blank, cancelled: true },
            { id: "md_sun", date: "2099-12-20", startTime: "12:00", endTime: "20:00", overrides: blank },
          ],
        },
        brand: null,
        onBack: jest.fn(),
        onShareTap: jest.fn(),
        onEditStep: jest.fn(),
        onEditMultiDateOverride,
      }),
    );
  });
  const pressByLabel = (label: string): Node | undefined =>
    tree.root.findAll(
      (n) =>
        typeof n.type !== "string" &&
        n.props?.accessibilityLabel === label &&
        typeof n.props?.onPress === "function",
    )[0];
  await TestRenderer.act(() => pressByLabel("Show all dates")!.props.onPress());

  const texts = tree.root
    .findAll((n) => n.type === "Text")
    .map((n) => (Array.isArray(n.props.children) ? n.props.children.join("") : String(n.props.children ?? "")));
  expect(texts.filter((t) => t.includes("cancelled"))).toHaveLength(1);
  // The date line leads with the live Sunday, not the cancelled Saturday.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { formatShortDate } = require("../../../utils/eventDateDisplay") as {
    formatShortDate: (iso: string) => string;
  };
  // Saturday appears once (its list row, labelled); Sunday twice (the date
  // line and its list row), never labelled.
  const sat = texts.filter((t) => t.startsWith(formatShortDate("2099-12-19")));
  const sun = texts.filter((t) => t.startsWith(formatShortDate("2099-12-20")));
  expect(sat).toHaveLength(1);
  expect(sat[0]).toMatch(/ · cancelled$/);
  expect(sun).toHaveLength(2);
  expect(sun.some((t) => t.includes("cancelled"))).toBe(false);

  expect(pressByLabel("Edit date 1")).toBeUndefined();
  const liveEdit = pressByLabel("Edit date 2");
  expect(liveEdit).toBeDefined();
  await TestRenderer.act(() => liveEdit!.props.onPress());
  expect(onEditMultiDateOverride).toHaveBeenCalledWith("md_sun");
  tree.unmount();
});
