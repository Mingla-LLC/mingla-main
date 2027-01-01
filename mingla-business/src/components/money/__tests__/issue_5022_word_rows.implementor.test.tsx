/**
 * #5022: words beside an amount or a control. At ordinary text a WordRow is the
 * plain row its caller wrote. In larger text it stacks: the words get the whole
 * line, the amount goes under them, and nothing is broken or cut.
 *
 * This reads what WordRow asks a phone for, at every text size. It can't show what
 * a phone then does with it, so the row must never measure itself and draw again:
 * .github/scripts/strict-grep/issue-5022-word-rows.mjs holds that, and that rows use it.
 * FAILS ON REVERT: change the ordinary row, keep two things side by side in large
 * text, hold a line limit there, or let a word outgrow the line.
 */
import { readFileSync } from "fs";
import { join } from "path";
import React from "react";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import * as native from "react-native";
import { Text, View } from "react-native";

import { longestWord } from "@mingla/offering-rendering/wordFit";
import { orderHeroFit, orderPageWidth } from "../../orders/orderHeroFit";
import { ROW_STACKS_ABOVE, RowText, WordRow } from "../../../../../packages/offering-rendering/WordRow";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  act: (run: () => void) => void;
  create: (node: React.ReactElement) => { root: { findAll: (f: (n: Node) => boolean) => Node[] }; unmount: () => void };
};
interface Node { type: unknown; props: Record<string, any>; children: unknown[] }

/** The smallest phone to the largest, iPhone 17 (402) among them, and a tablet, at each step of the phone's own text setting. */
const PHONES = [320, 375, 393, 402, 430, 834];
const ORDINARY = [0.823, 1, 1.118, 1.235];
const LARGE = [1.3, 1.353, 1.786, 2.143, 2.643, 3.143, 3.571];
const LONG = "Harmattan Club Anniversary Celebrations with the Lantern Room Orchestra";
type Root = { findAll: (f: (n: Node) => boolean) => Node[] };

describe("WordRow on a phone", () => {
  afterEach(() => { jest.restoreAllMocks(); });
  /** Styles in lists inside lists, as a phone reads them. */
  const whole = (style: unknown): Record<string, any> => Object.assign({}, ...[style].flat(9).filter(Boolean));
  const draw = (node: React.ReactElement, width: number, fontScale: number): Root => {
    jest.spyOn(native, "useWindowDimensions").mockReturnValue({ width, height: 800, fontScale, scale: 3 });
    let tree!: ReturnType<typeof TestRenderer.create>;
    TestRenderer.act(() => { tree = TestRenderer.create(node); });
    return tree.root;
  };
  const words = (root: Root, said: string): Node => root.findAll((one) => one.type === Text && one.props.children === said)[0];
  const rowStyle = { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 } as const;
  const column = { flex: 1, minWidth: 0 };
  const row = (extra: object = {}): React.ReactElement => (
    <WordRow testID="row" style={rowStyle} {...extra}>
      <View testID="words" style={column}>
        <RowText style={{ fontSize: 16 }} numberOfLines={1}>{LONG}</RowText>
        <RowText style={{ fontSize: 12 }}>3 sales</RowText>
      </View>
      <View testID="side" style={{ alignItems: "flex-end" }}><RowText style={{ fontSize: 16 }}>$1,284,500.00</RowText></View>
    </WordRow>
  );
  const box = (root: Root, testID: string): Node => root.findAll((one) => one.type === View && one.props.testID === testID)[0];

  it("at ordinary text is exactly the row its caller wrote", () => {
    for (const width of PHONES) {
      for (const fontScale of ORDINARY) {
        const root = draw(row({ before: <View testID="icon" />, after: <View testID="arrow" /> }), width, fontScale);
        const line = box(root, "row");
        expect(line.props.style).toBe(rowStyle);
        expect(React.Children.toArray(line.props.children).map((one) => (one as React.ReactElement<{ testID: string }>).props.testID)).toEqual(["icon", "words", "side", "arrow"]);
        expect(box(root, "words").props.style).toBe(column);
        const name = words(root, LONG);
        expect(name.props.numberOfLines).toBe(1);
        expect(name.props.style).toEqual({ fontSize: 16 });
        expect(name.props.maxFontSizeMultiplier).toBeUndefined();
      }
    }
    expect(ROW_STACKS_ABOVE).toBeGreaterThan(Math.max(...ORDINARY));
    expect(ROW_STACKS_ABOVE).toBeLessThan(Math.min(...LARGE));
  });

  // FAILS ON REVERT: draw the guest's name on the order page as plain words, or keep it beside the picture in large text.
  it("a long first name on the order page has the whole line, and is never wider than it", () => {
    const page = readFileSync(join(__dirname, "../../../../app/event/[id]/orders/[oid]/index.tsx"), "utf8");
    expect(page).toMatch(/flexBasis: fontScale > ROW_STACKS_ABOVE \? "100%" : hero\.basis \}\]\}>\s*<Text style=\{\[styles\.heroName, \{ fontSize: hero\.fontSize \}\]\} maxFontSizeMultiplier=\{hero\.growth\}/);
    for (const width of PHONES) {
      for (const fontScale of LARGE) {
        for (const name of ["Oluwafunmilayo Adebayo-Ogunlesi", "Oluwadamilolaoluwa Ade"]) {
          const hero = orderHeroFit(name, 18, width, fontScale);
          const size = hero.fontSize * Math.min(fontScale, hero.growth);
          // 88: the page's edges and the card's.
          expect([name, width, fontScale, longestWord(name) * size <= width - 88]).toEqual([name, width, fontScale, true]);
          expect(size).toBeGreaterThanOrEqual(18);
        }
      }
    }
  });

  // FAILS ON REVERT: measure a wide page as if it were a phone, or forget the menu beside it.
  it("one very long name is drawn at its full size wherever the page has the room for it", () => {
    const page = readFileSync(join(__dirname, "../../../../app/event/[id]/orders/[oid]/index.tsx"), "utf8");
    expect(page).toContain("orderPageWidth(width, isWideDesktop)");
    const name = "Oluwaseunfunmilayoadebisiokonkwofeatherstonehaughadeyemi";
    for (const [window, menu] of [[1440, true], [1280, true], [1024, true], [1000, false], [768, false]] as const) {
      const wide = orderPageWidth(window, menu);
      // The whole menu, and the space on both sides of the page.
      expect(window - wide).toBe(menu ? 272 : 0);
      const hero = orderHeroFit(name, 18, wide, 1);
      expect([window, hero.fontSize]).toEqual([window, 18]);
      expect(longestWord(name) * 18).toBeLessThanOrEqual(wide - 88);
      expect(hero.basis).toBeLessThanOrEqual(wide - 88);
    }
    // A phone has less: smaller, and never too small to read.
    expect(orderHeroFit(name, 18, 390, 1).fontSize).toBe(11);
  });

  it.each(["on its own", "between an icon and an arrow"])("in larger text the words get the whole line and the amount goes under them: %s", (kind) => {
    const boxed = kind !== "on its own";
    for (const width of PHONES) {
      for (const fontScale of LARGE) {
        const root = draw(row(boxed ? { before: <View testID="icon" />, after: <View testID="arrow" /> } : {}), width, fontScale);
        const line = box(root, "row");
        if (boxed) {
          const [icon, stack, arrow] = React.Children.toArray((line.props.children as React.ReactElement<{ children: React.ReactNode }>).props.children) as React.ReactElement<Record<string, any>>[];
          expect([icon.props.testID, arrow.props.testID]).toEqual(["icon", "arrow"]);
          expect(whole(line.props.style)).toMatchObject({ flexDirection: "row", flexWrap: "nowrap" });
          expect(whole(stack.props.style)).toMatchObject({ flex: 1, minWidth: 0 });
          expect(whole(stack.props.style).flexDirection ?? "column").toBe("column");
        } else {
          expect(whole(line.props.style)).toMatchObject({ flexDirection: "column", alignItems: "stretch", flexWrap: "nowrap" });
        }
        for (const one of ["words", "side"]) {
          const style = whole(box(root, one).props.style);
          // The whole line, and never the share it had in the row: that would flatten it here.
          expect(style).toMatchObject({ alignSelf: "stretch", flexGrow: 0, flexShrink: 0, flexBasis: "auto" });
          expect(style.flex).toBeUndefined();
          expect(style.width).toBeUndefined();
        }
        const room = Math.min(width, 430) - 96;
        for (const [said, size] of [[LONG, 16], ["3 sales", 12], ["$1,284,500.00", 16]] as const) {
          const drawn = words(root, said);
          expect(drawn.props.numberOfLines).toBeUndefined();
          expect(whole(drawn.props.style).textAlign).toBe("left");
          expect(longestWord(said) * size * Math.min(fontScale, drawn.props.maxFontSizeMultiplier)).toBeLessThanOrEqual(room + 0.01);
          // As large as the reader asked, unless a word says otherwise.
          if (longestWord(said) * size * fontScale <= room) expect(drawn.props.maxFontSizeMultiplier).toBeGreaterThanOrEqual(fontScale);
        }
      }
    }
  });

  it("draws once, and nothing in it is measured", () => {
    for (const fontScale of [1, 3.571]) {
      const drawn = jest.fn();
      const Count = (): null => { drawn(); return null; };
      const root = draw(row({ before: <Count /> }), 375, fontScale);
      expect(drawn).toHaveBeenCalledTimes(1);
      expect(root.findAll((one) => one.props.onLayout !== undefined || one.props.onTextLayout !== undefined)).toHaveLength(0);
    }
  });

  it("plain words and a control in one row: the words lose their limit, the control its place but not its shape", () => {
    const Control = (props: { style: object }): React.ReactElement => <View testID="control" {...props} />;
    const shape = { width: 51, height: 31 };
    const root = draw(
      <WordRow style={rowStyle}><Text style={{ fontSize: 16, flex: 1, textAlign: "right" }} numberOfLines={2}>Free drink</Text><Control style={shape} /></WordRow>,
      375, 2.143,
    );
    const said = words(root, "Free drink");
    expect(said.props.numberOfLines).toBeUndefined();
    expect(whole(said.props.style)).toMatchObject({ alignSelf: "stretch", flexGrow: 0, textAlign: "left" });
    expect(box(root, "control").props.style).toBe(shape);
    expect(whole(root.findAll((one) => one.type === View && (one.props.children as React.ReactElement)?.type === Control)[0].props.style)).toMatchObject({ alignSelf: "stretch", alignItems: "flex-start" });
  });

  it("stacks at any size when its caller already knows the words need the line, and a button keeps its answer to a press", () => {
    const style = jest.fn((state: { pressed: boolean }) => ({ flexDirection: "row" as const, opacity: state.pressed ? 0.5 : 1 }));
    for (const [stacked, direction] of [[false, "row"], [true, "column"]] as const) {
      const root = draw(<WordRow as={native.Pressable} stacked={stacked} onPress={() => undefined} style={style}><Text>Name</Text><Text>$5</Text></WordRow>, 375, 1);
      const button = root.findAll((one) => one.type === native.Pressable)[0];
      expect(whole(button.props.style({ pressed: true }))).toMatchObject({ opacity: 0.5, flexDirection: direction });
    }
  });

  it("in a browser is always the row its caller wrote, with the picture and arrow where a phone has them", () => {
    const web = require("../../../../../packages/offering-rendering/WordRow.web.tsx") as { ROW_STACKS_ABOVE: number; WordRow: typeof WordRow; RowText: typeof RowText };
    expect(web.ROW_STACKS_ABOVE).toBe(ROW_STACKS_ABOVE);
    expect(web.RowText).toBe(Text);
    const root = draw(<web.WordRow testID="row" style={rowStyle} before={<View testID="icon" />} after={<View testID="arrow" />}><View testID="words" /><View testID="side" /></web.WordRow>, 402, 1);
    const line = box(root, "row");
    expect(line.props.style).toBe(rowStyle);
    expect(React.Children.toArray(line.props.children).map((one) => (one as React.ReactElement<{ testID: string }>).props.testID)).toEqual(["icon", "words", "side", "arrow"]);
  });
});
