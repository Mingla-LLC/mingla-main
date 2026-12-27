/**
 * #5022: words beside an amount or a control. At large text a phone squeezes
 * such words to a letter a line, or cuts them, unless what's beside them drops
 * to the next line first. WordRow is the one place that decides it.
 *
 * Part one reads every file below and fails on a row that puts words beside
 * something without WordRow, or that cuts words inside one. Part two draws
 * WordRow at every text size.
 * FAILS ON REVERT: turn one WordRow back into a View, or let the words shrink.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import React from "react";
import { afterEach, describe, expect, it, jest, test } from "@jest/globals";
import * as native from "react-native";
import { Text, View } from "react-native";
import ts from "typescript";

import { longestWord } from "@mingla/offering-rendering/wordFit";
import { WordRow } from "../../../../../packages/offering-rendering/WordRow";

const repo = resolve(__dirname, "../../../../..");

/** The screens loyalty and its discounts changed. A new screen with such a row belongs here too. */
const FILES = `
app-mobile/src/components/ProfilePage.tsx
app-mobile/src/components/loyalty/LoyaltyCardScreen.tsx
app-mobile/src/components/loyalty/LoyaltyCardsRow.tsx
app-mobile/src/components/loyalty/LoyaltyCardsScreen.tsx
app-mobile/src/components/loyalty/LoyaltyDealScreen.tsx
app-mobile/src/components/loyalty/LoyaltyHeldPanel.tsx
app-mobile/src/components/loyalty/LoyaltyHero.tsx
app-mobile/src/components/loyalty/LoyaltyOfferLine.tsx
app-mobile/src/components/loyalty/LoyaltySheets.tsx
app-mobile/src/components/loyalty/loyaltyParts.tsx
app-mobile/src/components/loyalty/loyaltyText.tsx
app-mobile/src/components/loyalty/loyaltyTheme.tsx
app-mobile/src/components/purchases/PurchaseMoneyLines.tsx
app-mobile/src/components/venueOrdering/ConsumerVenueOrderingSlots.tsx
app-mobile/src/screens/ConsumerBrandProfileScreen.tsx
app-mobile/src/screens/Event/ConsumerEventDetailScreen.tsx
app-mobile/src/screens/Experience/ConsumerExperienceDetailScreen.tsx
mingla-business/app/brand/[id]/loyalty/came/[eventId].tsx
mingla-business/app/brand/[id]/loyalty/edit.tsx
mingla-business/app/brand/[id]/loyalty/index.tsx
mingla-business/app/brand/[id]/loyalty/program/[programId].tsx
mingla-business/app/brand/[id]/loyalty/regulars/[holderId].tsx
mingla-business/app/brand/[id]/loyalty/regulars/index.tsx
mingla-business/app/brand/[id]/loyalty/requests.tsx
mingla-business/app/checkout-experience/[experienceEventId]/confirm.tsx
mingla-business/app/checkout/[eventId]/confirm.tsx
mingla-business/app/event/[id]/door/[saleId].tsx
mingla-business/app/event/[id]/door/index.tsx
mingla-business/app/event/[id]/guests/[guestId].tsx
mingla-business/app/event/[id]/index.tsx
mingla-business/app/event/[id]/orders/[oid]/index.tsx
mingla-business/app/event/[id]/orders/index.tsx
mingla-business/app/event/[id]/reconciliation.tsx
mingla-business/app/event/[id]/scanner/index.tsx
mingla-business/app/exp/[brandSlug]/[experienceSlug].tsx
mingla-business/app/stay/[groupId].tsx
mingla-business/app/stay/pay/[token].tsx
mingla-business/src/components/brand/BrandDeleteSheet.tsx
mingla-business/src/components/brand/BrandFinanceReportsView.tsx
mingla-business/src/components/brand/BrandPayoutDetailView.tsx
mingla-business/src/components/brand/BrandPayoutOverview.tsx
mingla-business/src/components/brand/PublicBrandPage.tsx
mingla-business/src/components/buyer/BuyerLoyaltyLine.tsx
mingla-business/src/components/checkout/BuyerCheckoutReceipt.tsx
mingla-business/src/components/checkout/CartContext.tsx
mingla-business/src/components/discounts/DiscountReportView.tsx
mingla-business/src/components/door/DoorRefundSheet.tsx
mingla-business/src/components/event/PublicEventPage.tsx
mingla-business/src/components/guests/GuestRosterExperience.tsx
mingla-business/src/components/loyalty/LoyaltyEditSheets.tsx
mingla-business/src/components/loyalty/LoyaltyFields.tsx
mingla-business/src/components/loyalty/LoyaltyGiveBack.tsx
mingla-business/src/components/loyalty/LoyaltyPieces.tsx
mingla-business/src/components/loyalty/LoyaltyStageSheet.tsx
mingla-business/src/components/loyalty/screens/LoyaltyCameScreen.tsx
mingla-business/src/components/loyalty/screens/LoyaltyCardScreen.tsx
mingla-business/src/components/loyalty/screens/LoyaltyEditScreen.tsx
mingla-business/src/components/loyalty/screens/LoyaltyPersonScreen.tsx
mingla-business/src/components/loyalty/screens/LoyaltyProgramScreen.tsx
mingla-business/src/components/loyalty/screens/LoyaltyRegularsScreen.tsx
mingla-business/src/components/loyalty/screens/LoyaltyRequestsScreen.tsx
mingla-business/src/components/marketing/BlastPromotionOverview.tsx
mingla-business/src/components/money/LazyOrderMoney.tsx
mingla-business/src/components/money/OrderMoneyLinesView.tsx
mingla-business/src/components/orders/OrderListCard.tsx
mingla-business/src/components/orders/RefundSheet.tsx
mingla-business/src/components/programs/ProgramBackBar.tsx
mingla-business/src/components/programs/ProgramKit.tsx
mingla-business/src/components/referrals/ReferralHomeView.tsx
mingla-business/src/components/referrals/ReferralOfferSheet.tsx
mingla-business/src/components/rsvp/RsvpAdmissionScanner.native.tsx
mingla-business/src/components/rsvp/RsvpGuestConsole.tsx
mingla-business/src/components/rsvp/RsvpGuestDetailSheet.tsx
mingla-business/src/components/scanner/DoorGuestSearchSheet.tsx
mingla-business/src/components/scanner/loyalty/DoorLoyalty.tsx
mingla-business/src/components/scanner/loyalty/DoorLoyaltyCard.tsx
mingla-business/src/components/scanner/loyalty/DoorLoyaltySlot.tsx
mingla-business/src/components/scanner/loyalty/LoyaltyCardButton.tsx
mingla-business/src/components/stay/StayReservationManagementDetail.tsx
mingla-business/src/components/ui/Button.tsx
mingla-business/src/components/ui/HintInput.tsx
mingla-business/src/components/ui/PhoneField.tsx
mingla-business/src/components/ui/Words.tsx
mingla-business/src/components/ui/usePhoneHintBox.tsx
mingla-business/src/components/venue/GuestVenueReservation.tsx
mingla-business/src/components/venue/ReservationDetailSheet.tsx
mingla-business/src/components/venue/VenueOrderDetailSheet.tsx
mingla-business/src/components/venue/VenueOrdersModule.tsx
mingla-business/src/components/venue/offers/VisitBooking.tsx
mingla-business/src/components/venue/offers/VisitHireParts.tsx
mingla-business/src/components/venue/offers/VisitMoney.tsx
mingla-business/src/components/venue/offers/VisitPackageParts.tsx
mingla-business/src/components/venue/orderPad/VenueOrderPadSheet.tsx
mingla-business/src/components/venue/orderPad/VenueTabPhoneBill.tsx
mingla-business/src/components/venue/orderPad/VenueTabsCard.tsx
mingla-business/src/components/venue/stock/OrderSoldOutSection.tsx
mingla-business/src/components/venueOrdering/BuyerVenueOrderingSlots.tsx
packages/brand-rendering/OrderMoneyReceipt.tsx
packages/brand-rendering/StayReservationDetail.tsx
packages/brand-rendering/venueOrdering/VenueOrderStatusPane.tsx
packages/calendar/fields.tsx
packages/offering-rendering/RsvpSuccessPopup.tsx
`.trim().split("\n");

/** Rows that keep their own shape, by style name, and why. */
const EXEMPT: Record<string, string> = {
  chromeRow: "a page's title bar: one title between two buttons of a fixed size",
  header: "a page's or sheet's title bar",
  sheetHead: "a sheet's title bar",
  stepper: "minus, a number, plus: no words",
  inline: "a field and its unit",
  tierRow: "fields and their units",
  slugRow: "a web address typed in one line",
  chip: "a filter pill, one short word and a count",
  picker: "one field-like button",
  legalRow: "links on one line",
  heroPills: "short status pills that wrap, no amount beside them",
  twoCols: "two fields that wrap",
};

type Seen = { line: number; row: string; problem: string };

/** Every row that puts words beside something and doesn't go through WordRow. */
function badRows(source: string): Seen[] {
  const file = ts.createSourceFile("x.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const styles = new Map<string, string>();
  const collect = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && ts.isObjectLiteralExpression(node.initializer)) styles.set(node.name.getText(), node.initializer.getText());
    ts.forEachChild(node, collect);
  };
  collect(file);
  type Tag = ts.JsxElement | ts.JsxSelfClosingElement;
  const isTag = (node: ts.Node): node is Tag => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node);
  const open = (tag: Tag) => (ts.isJsxElement(tag) ? tag.openingElement : tag);
  const nameOf = (tag: Tag): string => open(tag).tagName.getText();
  const styleOf = (tag: Tag): string =>
    open(tag).attributes.properties.find((one) => ts.isJsxAttribute(one) && one.name.getText() === "style")?.getText() ?? "";
  const stylesOf = (tag: Tag): string[] => [...styleOf(tag).matchAll(/\w*[sS]tyles\.(\w+)/g)].map((one) => one[1]);
  const kids = (tag: Tag): Tag[] => {
    const found: Tag[] = [];
    const walk = (node: ts.Node): void => {
      if (isTag(node)) found.push(node);
      else ts.forEachChild(node, walk);
    };
    if (ts.isJsxElement(tag)) tag.children.forEach(walk);
    return found;
  };
  const WORDS = /<(\w*Text|Words|Say)\b/;
  const CONTROL = /<(\w*Text|Words|Say|Pressable|\w*Button|Pill|\w*Switch|\w*Tag|\w*Stepper|TextInput|TouchableOpacity)\b/;
  /** An icon, a dot, a photo, a tick: a fixed size, and nothing to read or press. */
  const decor = (tag: Tag): boolean => {
    const name = nameOf(tag);
    if (/^(Icon|AccentLucideIcon|ActivityIndicator|\w*Avatar|Skeleton|Spinner|Check|Square|CheckInCircle)$/.test(name)) return true;
    if (/accessibilityElementsHidden/.test(open(tag).getText())) return true;
    if (stylesOf(tag).some((one) => /\b(min)?[wW]idth: \d+/.test(styles.get(one) ?? "") && !/maxWidth/.test(styles.get(one) ?? "")) && !/<(Pressable|\w*Button)/.test(tag.getText())) return true;
    // `{trailing}` can be anything, so it counts as something.
    return name === "View" && !CONTROL.test(tag.getText().replace(/^<View/, "")) && !/>\s*\{\w+\}|\}\s*\{\w+\}/.test(tag.getText());
  };
  const bad: Seen[] = [];
  const visit = (node: ts.Node): void => {
    if (isTag(node)) {
      const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      const rows = stylesOf(node).filter((one) => /flexDirection: "row"/.test(styles.get(one) ?? ""));
      const isRow = rows.length > 0 || /flexDirection: "row"/.test(styleOf(node));
      const row = rows[0] ?? "inline style";
      if (nameOf(node) === "WordRow") {
        if (/numberOfLines=\{\d/.test(node.getText())) bad.push({ line, row, problem: "cuts its words" });
      } else if (isRow && !(row in EXEMPT)) {
        const beside = kids(node).filter((one) => !decor(one));
        // Two buttons are two controls; words are what gets squeezed. A name that can be pressed is still words.
        const button = (one: Tag): boolean => /^(Pressable|TouchableOpacity)$/.test(nameOf(one)) && !/<View\b/.test(one.getText());
        const words = beside.some((one) => WORDS.test(one.getText()) && !button(one));
        if (beside.length > 1 && words) bad.push({ line, row, problem: "words beside something, without WordRow" });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return bad;
}

describe("every row with words beside an amount or a control goes through WordRow", () => {
  test.each(FILES)("%s", (file) => {
    expect(badRows(readFileSync(resolve(repo, file), "utf8"))).toEqual([]);
  });

  test("the check itself sees a new row, and a cut one", () => {
    const styles = 'const styles = StyleSheet.create({ row: { flexDirection: "row" }, name: { flex: 1 } });';
    const row = (tag: string, more = "") => `const A = () => <${tag} style={styles.row}><Icon name="a" /><Text style={styles.name}${more}>{name}</Text><Text>{amount}</Text></${tag}>; ${styles}`;
    expect(badRows(row("View"))).toEqual([{ line: 1, row: "row", problem: "words beside something, without WordRow" }]);
    expect(badRows(row("Pressable"))).toHaveLength(1);
    expect(badRows(row("WordRow", " numberOfLines={1}"))).toEqual([{ line: 1, row: "row", problem: "cuts its words" }]);
    expect(badRows(row("WordRow"))).toEqual([]);
    // A name that opens something, beside whatever it was given.
    expect(badRows(`const A = () => <View style={styles.row}><Pressable><View><Text>{name}</Text></View></Pressable><View>{trailing}</View></View>; ${styles}`)).toHaveLength(1);
    expect(badRows(`const A = () => <View style={styles.row}><Icon name="a" /><Text>{name}</Text></View>; ${styles}`)).toEqual([]);
  });
});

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
