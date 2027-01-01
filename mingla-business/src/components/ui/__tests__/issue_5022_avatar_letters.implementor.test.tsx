/**
 * #5022: letters in a fixed picture never outgrow it, wherever a picture is drawn, and
 * a buyer's name on their order is whole at every text size.
 * FAILS ON REVERT: let the letters grow with the phone's text, draw them with a plain
 * Text anywhere, break a word of the name, or draw the email bigger than the name.
 */
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import React from "react";
import { describe, expect, it } from "@jest/globals";
import { Text } from "react-native";

import { longestWord } from "@mingla/offering-rendering/wordFit";
import { orderHeroFit } from "../../orders/orderHeroFit";
import { Avatar, type AvatarSize } from "../Avatar";
import { AvatarLetters } from "../AvatarLetters";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (run: () => void) => void;
  create: (element: React.ReactElement) => { root: { findByType: (type: unknown) => { props: Record<string, unknown> } }; unmount: () => void };
};

const ROOT = join(__dirname, "../../../..");
const LETTERS_IN_TEXT = /<Text(?=[^>]*?style=\{\[?\s*styles\.\w*(?:vatar(?:Text|TextMingla|Initials|InitialsText|Initial|Letter)|nitials?(?:Text)?|brandLetter)\b)/;
const screens = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((one) =>
    one.isDirectory() ? (one.name === "__tests__" ? [] : screens(join(dir, one.name))) : one.name.endsWith(".tsx") ? [join(dir, one.name)] : []);

describe("letters in a picture", () => {
  it.each<AvatarSize>(["sm", "md", "row", "hero"])("don't grow with the phone's text: %s", (size) => {
    let tree!: ReturnType<typeof create>;
    act(() => { tree = create(<Avatar name="Ife Demo" size={size} />); });
    expect(tree.root.findByType(Text).props).toMatchObject({ children: "I", maxFontSizeMultiplier: 1 });
    act(() => tree.unmount());
  });

  it("nobody can ask them to grow", () => {
    let tree!: ReturnType<typeof create>;
    act(() => { tree = create(<AvatarLetters maxFontSizeMultiplier={3}>OO</AvatarLetters>); });
    expect(tree.root.findByType(Text).props.maxFontSizeMultiplier).toBe(1);
    act(() => tree.unmount());
  });

  // MINGLA-INVARIANT: I-5022-AVATAR-LETTERS-FIT | issue #5022 | initials in a fixed picture are drawn by AvatarLetters in every Host screen, so large text never cuts them
  it("every screen draws them with AvatarLetters", () => {
    expect(LETTERS_IN_TEXT.test('<Text style={styles.avatarText}>OO</Text>')).toBe(true);
    expect(LETTERS_IN_TEXT.test('<Text\n  style={[styles.heroAvatarText, big]}>')).toBe(true);
    const files = [...screens("src"), ...screens("app")];
    expect(files.length).toBeGreaterThan(300);
    expect(files.filter((file) => LETTERS_IN_TEXT.test(readFileSync(join(ROOT, file), "utf8")))).toEqual([]);
  });
});

describe("the buyer's name on their order", () => {
  const WIDTHS = [320, 375, 390, 402, 430, 834, 1440];
  const SCALES = [0.823, 1, 1.235, 1.353, 1.786, 2.643, 3.143, 3.571];
  const NAMES = ["Ada Obi", "Oluwaseunfunmilayoadebisi Okonkwo-Featherstonehaugh", "Wolfeschlegelsteinhausenbergerdorff Jr", "Anonymous", "山田太郎"];
  const all = NAMES.flatMap((name) => WIDTHS.flatMap((width) => SCALES.map((scale) => [name, width, scale] as const)));

  it("never breaks a word, and never draws the email bigger", () => {
    for (const [name, width, scale] of all) {
      const fit = orderHeroFit(name, 18, width, scale);
      const room = Math.min(width, 430) - 90;
      const drawn = fit.fontSize * Math.min(scale, fit.growth);
      if (fit.fontSize > 11) expect(longestWord(name) * drawn).toBeLessThanOrEqual(room + 0.01);
      expect(fit.emailSize * Math.min(scale, fit.emailGrowth ?? Infinity)).toBeLessThanOrEqual(drawn + 1e-9);
      // Beside the picture only when the longest word has room there; otherwise a line of its own.
      expect(fit.basis).toBeGreaterThanOrEqual(Math.min(room, longestWord(name) * drawn));
    }
  });

  it("stays at full size while every word has room, however long the name", () => {
    expect(orderHeroFit("Ada Obi Eze Ife Uche Ada Obi Eze Ife Uche", 18, 320, 3.143)).toMatchObject({ fontSize: 18, emailGrowth: undefined });
    expect(orderHeroFit("Ada Obi Eze Ife Uche Ada Obi Eze Ife Uche", 18, 320, 3.143).growth).toBeGreaterThan(3.143);
  });

  it("the order page draws it so", () => {
    const page = readFileSync(join(ROOT, "app/event/[id]/orders/[oid]/index.tsx"), "utf8");
    for (const part of ["fontSize: hero.fontSize", "fontSize: hero.emailSize", "maxFontSizeMultiplier={hero.growth}", "maxFontSizeMultiplier={hero.emailGrowth}", ": hero.basis"]) expect(page).toContain(part);
  });
});
