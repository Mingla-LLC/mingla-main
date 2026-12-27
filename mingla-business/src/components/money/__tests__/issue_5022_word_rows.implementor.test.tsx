/**
 * #5022: words beside an amount or a control. At large text a phone squeezes
 * such words to a letter a line, or cuts them, unless what's beside them drops
 * to the next line first. WordRow is the one place that decides it.
 *
 * Drawn here at every text size. That rows use WordRow at all is checked by
 * .github/scripts/strict-grep/issue-5022-word-rows.mjs.
 * FAILS ON REVERT: let the words shrink, or take away the wrap.
 */
import React from "react";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import * as native from "react-native";
import { Text, View } from "react-native";

import { longestWord } from "@mingla/offering-rendering/wordFit";
import { WordRow } from "../../../../../packages/offering-rendering/WordRow";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  act: (run: () => void) => void;
  create: (node: React.ReactElement) => { root: { findAll: (f: (n: Node) => boolean) => Node[] }; unmount: () => void };
};
interface Node { type: unknown; props: Record<string, any>; children: unknown[] }

/** iPhone SE and iPhone 17, at each step of the phone's own text setting. */
const PHONES = [375, 402];
const SIZES = [1, 1.118, 1.353, 1.786, 2.143, 2.643, 3.143, 3.571];
const LONG = "Harmattan Club Anniversary Celebrations with the Lantern Room Orchestra";

describe("WordRow on a phone", () => {
  afterEach(() => { jest.restoreAllMocks(); });
  /** Styles in lists inside lists, as a phone reads them. */
  const whole = (style: unknown): Record<string, any> => Object.assign({}, ...[style].flat(9).filter(Boolean));
  const draw = (node: React.ReactElement, width: number, fontScale: number): Node => {
    jest.spyOn(native, "useWindowDimensions").mockReturnValue({ width, height: 800, fontScale, scale: 3 });
    let tree!: ReturnType<typeof TestRenderer.create>;
    TestRenderer.act(() => { tree = TestRenderer.create(node); });
    return tree.root.findAll((one) => one.type === WordRow)[0];
  };
  const text = (root: { findAll?: unknown }, words: string): Node =>
    (root as { findAll: (f: (n: Node) => boolean) => Node[] }).findAll((one) => one.type === Text && one.props.children === words)[0];

  it.each(["words", "after an icon and before an arrow"])("%s: never narrower than the longest word, never squeezed, never cut", (kind) => {
    for (const width of PHONES) {
      for (const fontScale of SIZES) {
        const boxed = kind !== "words";
        const row = draw(
          <WordRow style={{ alignItems: "center", gap: 8 }} before={boxed ? <View style={{ width: 32 }} /> : null}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ fontSize: 16 }}>{LONG}</Text>
              <Text style={{ fontSize: 12 }}>3 sales</Text>
            </View>
            <View style={{ alignItems: "flex-end" }}><Text style={{ fontSize: 16 }}>$1,284,500.00</Text></View>
          </WordRow>,
          width,
          fontScale,
        );
        const room = width - 64;
        for (const [words, size] of [[LONG, 16], ["3 sales", 12], ["$1,284,500.00", 16]] as const) {
          const drawn = text(row as never, words);
          const grown = size * Math.min(fontScale, drawn.props.maxFontSizeMultiplier);
          // Whole on a line of its own…
          expect(longestWord(words) * grown).toBeLessThanOrEqual(room + 0.01);
          // …and as large as the reader asked, unless a word says otherwise.
          if (longestWord(words) * size * fontScale <= room) expect(drawn.props.maxFontSizeMultiplier).toBeGreaterThanOrEqual(fontScale);
        }
        const name = text(row as never, LONG);
        const box = whole(
          (row as unknown as { findAll: (f: (n: Node) => boolean) => Node[] })
            .findAll((one) => one.type === View && whole(one.props.style)?.flexGrow === 1)[0].props.style,
        );
        expect(box.flexBasis).toBeGreaterThanOrEqual(Math.min(room, longestWord(LONG) * 16 * Math.min(fontScale, name.props.maxFontSizeMultiplier)) - 1);
        // A phone would ignore the basis if this could shrink.
        expect(box).toMatchObject({ flexGrow: 1, flexShrink: 0, maxWidth: "100%" });
      }
    }
  });

  it("wraps, keeps a tag right after its title, and lets a button keep its answer to a press", () => {
    const row = draw(
      <WordRow style={{ gap: 8 }}>
        <Text style={{ fontSize: 16, flexShrink: 1 }}>Free drink</Text>
        <View style={{ width: 40 }} />
      </WordRow>,
      375,
      1,
    );
    const root = row as unknown as { findAll: (f: (n: Node) => boolean) => Node[] };
    expect(whole(root.findAll((one) => one.type === View)[0].props.style)).toMatchObject({ flexDirection: "row", flexWrap: "wrap" });
    expect(whole(text(row as never, "Free drink").props.style)).toMatchObject({ flexGrow: 0, flexBasis: "auto", flexShrink: 0 });
    const style = jest.fn((state: { pressed: boolean }) => ({ opacity: state.pressed ? 0.5 : 1 }));
    const pressed = draw(<WordRow as={native.Pressable} onPress={() => undefined} style={style}><Text>Name</Text><Text>$5</Text></WordRow>, 375, 1);
    const button = (pressed as unknown as typeof root).findAll((one) => one.type === native.Pressable)[0];
    expect(whole(button.props.style({ pressed: true }))).toMatchObject({ opacity: 0.5, flexDirection: "row" });
  });
});
