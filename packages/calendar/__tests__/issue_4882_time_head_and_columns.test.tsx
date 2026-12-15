/**
 * #4882 — the Explorer Schedule picker on Android: the time zone hung under the
 * summary, right-aligned against the screen edge, a section away from the
 * times; the time buttons wrapped raggedly; the list always opened at 00:00.
 *
 * Now (shared calendar, both apps): in datetime mode the zone sits on the
 * "Time" heading row and not in the footer; slots come in rows of equal
 * columns (4, or 2 beside a wide grid); the list opens on the chosen time
 * (or the last slot before it when the time is off the step).
 *
 * Runs under mingla-business/jest.issue4523.cfg.cjs (`--maxWorkers=2`).
 * FAILS ON 383eeecf22: `anchorSlot` does not exist, the zone is in the footer,
 * and the slots sit in one wrapping row.
 */
import React from "react";

import { CalendarConfigContext } from "../config";
import { CalendarSurface } from "../CalendarSurface";
import { TimeList, anchorSlot, timeSlots } from "../TimeList";
import { createCalendarStyles } from "../styles";
import type { CalendarConfig } from "../types";

type Node = { props: Record<string, any>; type: unknown; children: Array<Node | string>; parent: Node | null };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => {
    root: { findAll: (predicate: (n: Node) => boolean) => Node[]; find: (predicate: (n: Node) => boolean) => Node };
    unmount: () => void;
  };
  act: (callback: () => void) => void;
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const config: CalendarConfig = {
  tokens: {
    surface: "#fff",
    text: "#111",
    textMuted: "#555",
    textFaint: "#999",
    border: "#ddd",
    fieldFill: "#f2f2f2",
    selectedFill: "#ea580c",
    onSelected: "#fff",
    rangeFill: "#fde",
    todayDot: "#ea580c",
    error: "#c00",
    radius: 12,
    dayRadius: 12,
  },
  primitives: { Sheet: () => null },
};
const styles = createCalendarStyles(config.tokens);

function mount(element: React.ReactElement) {
  let tree!: ReturnType<typeof TestRenderer.create>;
  TestRenderer.act(() => {
    tree = TestRenderer.create(<CalendarConfigContext.Provider value={config}>{element}</CalendarConfigContext.Provider>);
  });
  return tree;
}

const hasStyle = (n: Node, s: object): boolean => {
  const st = n.props.style;
  return st === s || (Array.isArray(st) && st.includes(s));
};

describe("#4882 anchorSlot: where the time list opens", () => {
  const slots = timeSlots(15);
  it("opens on the chosen slot", () => expect(anchorSlot(slots, "21:15")).toBe("21:15"));
  it("opens on the last slot before an off-step time (21:19 → 21:15)", () => expect(anchorSlot(slots, "21:19")).toBe("21:15"));
  it("opens at the first offered slot when the time is before it", () => expect(anchorSlot(timeSlots(15, "09:00"), "07:10")).toBe("09:00"));
  it("has no anchor without a time", () => expect(anchorSlot(slots, "")).toBeNull());
});

describe("#4882 datetime picker layout", () => {
  const props = {
    label: "Date",
    timeZone: "America/New_York",
    testID: "cal",
    onDone: jest.fn(),
    onCancel: jest.fn(),
    config,
  };

  it("puts the time zone on the Time heading row, not in the footer", () => {
    const tree = mount(
      <CalendarSurface {...props} mode="datetime" value={{ date: "2027-03-12", time: "19:00" }} onChange={jest.fn()} />,
    );
    const tz = tree.root.findAll((n) => n.props.testID === "cal-tz");
    expect(tz.length).toBeGreaterThan(0);
    type Found = Node & { findAll: (p: (n: Node) => boolean) => Node[] };
    const textOf = (n: Node): string => n.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
    // The footer is the readout's parent: it must no longer hold the zone.
    const readout = tree.root.find((n) => n.props.testID === "cal-readout") as Found;
    const footer = readout.parent as Found;
    expect(footer.findAll((n) => n.props.testID === "cal-tz")).toHaveLength(0);
    // The zone's row (its nearest ancestor that also holds the "Time" label) is above the times.
    let p: Node | null = tz[0];
    let row: Found | null = null;
    while (p) {
      if (/^Time/.test(textOf(p)) && textOf(p) !== "Time") { row = p as Found; break; }
      p = p.parent;
    }
    expect(row).not.toBeNull();
    const rowText = textOf(row as Node);
    expect(rowText.startsWith("Time")).toBe(true);
    expect(rowText).not.toMatch(/\d{2}:\d{2}/); // the heading row holds no time slots
    tree.unmount();
  });

  it("still shows the zone in the footer for a date-only picker", () => {
    const tree = mount(<CalendarSurface {...props} mode="single" value="2027-03-12" onChange={jest.fn()} />);
    const tz = tree.root.findAll((n) => n.props.testID === "cal-tz");
    expect(tz.length).toBeGreaterThan(0);
    tree.unmount();
  });
});

describe("#4882 TimeList: equal columns, opens on the chosen time", () => {
  const rows = (tree: ReturnType<typeof mount>) =>
    tree.root.findAll((n) => typeof n.type !== "string" && n.props.style === styles.timeRow);
  const slotsIn = (row: Node) =>
    (row as unknown as { findAll: (p: (n: Node) => boolean) => Node[] })
      .findAll((n) => typeof n.props.onPress === "function" && typeof n.props.testID === "string")
      .map((n) => String(n.props.testID));

  it("lays 15-minute slots out four to a row, every slot flex 1", () => {
    const tree = mount(<TimeList value="21:15" onChange={jest.fn()} stepMinutes={15} styles={styles} testIDPrefix="t" columns={4} />);
    const all = rows(tree);
    expect(all).toHaveLength(24); // 96 slots / 4
    for (const row of all) expect(new Set(slotsIn(row)).size).toBe(4);
    expect(styles.timeItem.flex).toBe(1);
    expect(styles.timeRow.flexDirection).toBe("row");
    tree.unmount();
  });

  it("uses two columns beside a wide grid", () => {
    const tree = mount(<TimeList value="" onChange={jest.fn()} stepMinutes={15} styles={styles} testIDPrefix="t" columns={2} tall />);
    expect(rows(tree)).toHaveLength(48);
    tree.unmount();
  });

  it("pads the last row so its slots match the rows above", () => {
    // 30-minute steps from 21:00: 21:00 … 23:30 → a row of 4 and a row of 2 plus 2 spacers.
    const tree = mount(<TimeList value="" onChange={jest.fn()} stepMinutes={30} min="21:00" styles={styles} testIDPrefix="t" columns={4} />);
    const spacers = tree.root.findAll((n) => typeof n.type !== "string" && n.props.style === styles.timeSpacer);
    expect(spacers).toHaveLength(2);
    tree.unmount();
  });

  it("only the chosen time's row asks to be scrolled to (21:19 → the 21:00 row)", () => {
    const tree = mount(<TimeList value="21:19" onChange={jest.fn()} stepMinutes={15} styles={styles} testIDPrefix="t" columns={4} />);
    const withLayout = rows(tree).filter((r) => typeof r.props.onLayout === "function");
    expect(withLayout).toHaveLength(1);
    expect(new Set(slotsIn(withLayout[0]))).toEqual(new Set(["t-21:00", "t-21:15", "t-21:30", "t-21:45"]));
    // Calling it is safe even before the scroll view has a native node.
    expect(() => TestRenderer.act(() => withLayout[0].props.onLayout({ nativeEvent: { layout: { y: 1092 } } }))).not.toThrow();
    tree.unmount();
  });

  it("scrolls={false} lays the rows flat for a sheet that already scrolls (no nested list, no anchor scroll)", () => {
    // Phone check: inside the scrolling Likes schedule sheet, Android gave the
    // drag to the sheet and the nested list never moved past 02:45.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ScrollView } = require("react-native");
    const tree = mount(<TimeList value="21:19" onChange={jest.fn()} stepMinutes={30} styles={styles} testIDPrefix="t" columns={4} scrolls={false} />);
    expect(tree.root.findAll((n) => n.type === ScrollView)).toHaveLength(0);
    expect(rows(tree)).toHaveLength(12); // 48 half-hour slots / 4
    expect(rows(tree).filter((r) => typeof r.props.onLayout === "function")).toHaveLength(0);
    tree.unmount();
  });

  it("the datetime picker passes timeListScrolls={false} through to its time list", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ScrollView } = require("react-native");
    const tree = mount(
      <CalendarSurface
        mode="datetime"
        label="When"
        value={{ date: "2026-12-17", time: "19:30" }}
        onChange={jest.fn()}
        timeZone="America/New_York"
        timeStepMinutes={30}
        timeListScrolls={false}
        onDone={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    const list = tree.root.find((n) => n.props.testID === "calendar-time-list");
    expect(list.type).not.toBe(ScrollView);
    tree.unmount();
  });

  it("with no time chosen, no row scrolls (the list starts at the top)", () => {
    const tree = mount(<TimeList value="" onChange={jest.fn()} stepMinutes={15} styles={styles} testIDPrefix="t" columns={4} />);
    expect(rows(tree).filter((r) => typeof r.props.onLayout === "function")).toHaveLength(0);
    tree.unmount();
  });
});
