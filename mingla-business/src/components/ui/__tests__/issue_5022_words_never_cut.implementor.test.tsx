/* eslint-disable import/first, @typescript-eslint/no-require-imports */
/**
 * #5022 — with large text on a narrow phone, a button's words and a field's
 * hint wrap in full. There is no layout engine here, so the rules that produce
 * it are pinned; the sizes were looked at in a browser.
 * FAILS ON REVERT: keep the label on one line, leave the hint to the native
 * placeholder once it needs more room, change a hint that already fits, or
 * leave a sentence in these sheets as plain Text (its last word can end alone).
 */
import React from "react";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { StyleSheet } from "react-native";

jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: { View: "AnimatedView" },
  useAnimatedStyle: () => ({}),
  useReducedMotion: () => true,
  useSharedValue: (value: number) => ({ value }),
  withTiming: (value: number) => value,
}));
jest.mock("../Icon", () => ({ Icon: "Icon" }));
jest.mock("../Spinner", () => ({ Spinner: "Spinner" }));
jest.mock("../../../hooks/useTouchFloor", () => ({ useTouchFloor: () => 0 }));
jest.mock("../../../utils/hapticFeedback", () => ({ HapticFeedback: { buttonPress: jest.fn() } }));
jest.mock("../../../utils/devicePhoneRegion", () => ({ devicePhoneRegion: () => "US" }));
let mockPhone: Record<string, any> = {};
jest.mock("@mingla/phone-input", () => ({
  PhoneInput: (props: Record<string, any>) => {
    mockPhone = props;
    const Field = props.inputComponent;
    return Field
      ? require("react").createElement(Field, {
          placeholder: props.labels.phonePlaceholder,
          value: "",
          style: { flex: 1, height: "100%", minHeight: props.metrics.height - 2, fontSize: 16 },
        })
      : null;
  },
  getCountryByCode: () => undefined,
}));

import { Button } from "../Button";
import { HintInput } from "../HintInput";
import { PhoneField, type PhoneEntry } from "../PhoneField";
import { usePhoneHintBox } from "../usePhoneHintBox";
import { wholeEnding, Words } from "../Words";

interface Node {
  type: unknown;
  props: Record<string, any>;
  children: (Node | string)[];
  findAll: (match: (node: Node) => boolean) => Node[];
}
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => { root: Node };
  act: (run: () => void) => void;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const render = (element: React.ReactElement): Node => {
  let made!: { root: Node };
  TestRenderer.act(() => {
    made = TestRenderer.create(element);
  });
  return made.root;
};
const flat = (node: Node): Record<string, any> => (StyleSheet.flatten(node.props.style as never) ?? {}) as Record<string, any>;
const label = (props: { wrapLabel?: boolean }): Node => {
  const button = render(<Button label="You took the money" onPress={() => undefined} {...props} />);
  const [pressable] = button.findAll((node) => typeof node.props.children === "function");
  return render(pressable.props.children({ pressed: false })).findAll((node) => node.type === "Text")[0];
};
const HINT = "Why not? (needed to decline)";
const style = { minHeight: 64, paddingVertical: 4, paddingHorizontal: 8, borderWidth: 1, fontSize: 14, lineHeight: 20 };
const input = (root: Node): Node => root.findAll((node) => node.type === "TextInput")[0];
const hint = (root: Node): Node[] => root.findAll((node) => node.type === "Text" && node.children[0] === HINT);
const draw = (root: Node, height: number): void =>
  TestRenderer.act(() => hint(root)[0].props.onLayout({ nativeEvent: { layout: { height } } }));

const WholePhoneField = (props: React.ComponentProps<typeof PhoneField>): React.ReactElement => (
  <PhoneField {...props} hintBox={usePhoneHintBox()} />
);

describe("#5022 words are never cut", () => {
  it("a button asked to wrap has no line limit, and the others keep theirs", () => {
    expect(label({ wrapLabel: true }).props.numberOfLines).toBeUndefined();
    expect(flat(label({ wrapLabel: true })).textAlign).toBe("center");
    expect(label({}).props.numberOfLines).toBe(1);
  });

  it("a hint that fits leaves the field exactly as it was", () => {
    const root = render(<HintInput value="" placeholder={HINT} placeholderTextColor="#aaa" multiline style={style} />);
    draw(root, 40);
    expect(input(root).props).toMatchObject({ placeholder: HINT, placeholderTextColor: "#aaa" });
    expect(flat(input(root))).toEqual(style);
    expect(root.findAll((node) => flat(node).opacity === 0)).not.toHaveLength(0);
  });

  it("a hint that needs more room is drawn whole, and the field grows to hold it", () => {
    const root = render(<HintInput value="" placeholder={HINT} placeholderTextColor="#aaa" multiline style={style} />);
    draw(root, 120);
    expect(hint(root)[0].props.numberOfLines).toBeUndefined();
    expect(flat(hint(root)[0])).toMatchObject({ color: "#aaa", fontSize: 14 });
    expect(root.findAll((node) => flat(node).opacity === 0)).toHaveLength(0);
    // Never drawn twice, and still there for a screen reader.
    expect(input(root).props).toMatchObject({ placeholder: HINT, placeholderTextColor: "transparent" });
    expect(flat(input(root)).minHeight).toBe(130);
  });

  it("the hint goes once something is typed", () => {
    expect(hint(render(<HintInput value="No stock" placeholder={HINT} style={style} />))).toHaveLength(0);
  });

  it("a phone field asked to wrap grows its box with the hint; the others are unchanged", () => {
    const entry = { text: "", touched: false, isEmpty: true, countryIso: null, e164: null, result: { ok: true } } as unknown as PhoneEntry;
    render(<PhoneField entry={entry} accessibilityLabel="Phone" placeholder={HINT} />);
    expect(mockPhone.inputComponent).toBeUndefined();
    const usual = mockPhone.metrics.height as number;
    const root = render(
      <WholePhoneField entry={entry} accessibilityLabel="Phone" placeholder={HINT} />,
    );
    expect(mockPhone.metrics.height).toBe(usual);
    draw(root, 96);
    expect(mockPhone.metrics.height).toBe(98);
    // The box growing must not make the hint look as if it fits again.
    expect(input(root).props.placeholderTextColor).toBe("transparent");
    draw(root, 24);
    expect(mockPhone.metrics.height).toBe(usual);
    expect(input(root).props.placeholderTextColor).not.toBe("transparent");
  });

  const { PixelRatio, Platform } = require("react-native");
  const LINE = ["Where should it go? They'll get a receipt and a live", " status too."];
  const onPhone = (scale: number, run: () => void): void => {
    const os = Platform.OS;
    const size = jest.spyOn(PixelRatio, "getFontScale").mockReturnValue(scale);
    Platform.OS = "ios";
    try {
      run();
    } finally {
      Platform.OS = os;
      size.mockRestore();
    }
  };

  it("on the web a sentence's last words are one piece that can still wrap inside", () => {
    const text = render(<Words>{LINE}</Words>);
    const [piece] = text.findAll((node) => node.type === "span");
    expect(piece.children[0]).toBe("live ");
    // Wider than the box, it wraps inside, and the last two words still hold together.
    expect((piece.children[1] as typeof piece).children).toEqual(["status too."]);
    expect(piece.props.style).toEqual({ display: "inline-block" });
    // The words themselves are untouched, spaces included.
    expect(text.findAll((node) => node.type === "Text")[0].children[0]).toBe("Where should it go? They'll get a receipt and a ");
  });

  it("on a phone they hold together, fewer of them as text grows, and long words are left free", () => {
    onPhone(1, () => expect(wholeEnding(LINE.join(""))).toMatch(/ live\u00a0status\u00a0too\.$/));
    onPhone(2, () => {
      expect(wholeEnding("They pay on their own phone. The bill was sent.")).toMatch(/ was\u00a0sent\.$/);
      expect(wholeEnding(LINE.join(""))).not.toContain("\u00a0status");
      expect(wholeEnding("Sie haben das Geld entgegengenommen")).toBe("Sie haben das Geld entgegengenommen");
    });
  });

  it.each([
    ["venue/orderPad/VenueOrderPadSheet.tsx", "helper|payTitle|payBody|blocker|counterTitle|counterBody|freeOrder|settleBody|settleOffNote|cartNote"],
    ["venue/orderPad/VenueTabPhoneBill.tsx", "earlier"],
    ["venue/VenueOrderDetailSheet.tsx", "escalation|refundTitle|refundBody|terminalNote|lineNote"],
  ])("%s: every sentence keeps its last words together", (file, sentences) => {
    const source = readFileSync(resolve(__dirname, "../..", file), "utf8");
    expect(source).not.toMatch(new RegExp(`<Text\\s+style=\\{styles\\.(${sentences})\\}`));
    expect(source).toMatch(new RegExp(`<Words\\s+style=\\{styles\\.(${sentences})\\}`));
  });

  it("every button and sum on the loyalty pages wraps", () => {
    const home = resolve(__dirname, "../../loyalty");
    const files = [home, resolve(home, "screens")].flatMap((folder) =>
      readdirSync(folder).filter((name) => name.endsWith(".tsx")).map((name) => readFileSync(resolve(folder, name), "utf8")),
    );
    const uses = files.flatMap((source) => source.match(/<(?:Button|ProgramButton|SummaryLine)\s+\w+/g) ?? []);
    expect(uses.length).toBeGreaterThan(30);
    for (const use of uses) expect(use).toMatch(/<(?:(?:Program)?Button\s+wrapLabel|SummaryLine\s+wrapValue)$/);
    const kit = readFileSync(resolve(__dirname, "../../programs/ProgramKit.tsx"), "utf8");
    expect(kit).toContain("numberOfLines={wrapLabel ? undefined : 1}");
    expect(kit).toMatch(/buttonWrap: \{ height: "auto", minHeight: 36/);
    expect(kit).toMatch(/summaryValueWrap: \{ maxWidth: "60%"/);
    // Large text: the value goes under its label, and a tag takes a second line.
    expect(kit).toContain("const tall = wrapValue && PixelRatio.getFontScale() > 1.3;");
    expect(kit).toContain("tall && styles.summaryLineTall");
    expect(kit).toContain("!tall && styles.summaryValueWrap");
    expect(kit).toContain("numberOfLines={wrap ? undefined : 1}");
  });

  it.each(["venue/orderPad/VenueOrderPadSheet.tsx", "venue/VenueOrderDetailSheet.tsx"])(
    "%s: every button wraps and every hint is whole",
    (file) => {
      const source = readFileSync(resolve(__dirname, "../..", file), "utf8");
      expect(source).not.toMatch(/<TextInput\b/);
      const tags = (name: string): string[] => source.match(new RegExp(`<${name}\\n[\\s\\S]*?\\n\\s*/>`, "g")) ?? [];
      for (const tag of tags("Button")) expect(tag).toContain("wrapLabel");
      for (const tag of tags("PhoneField")) expect(tag).toContain("hintBox");
      expect(tags("HintInput").length).toBeGreaterThan(0);
    },
  );
});
