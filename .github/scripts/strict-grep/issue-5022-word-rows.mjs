#!/usr/bin/env node
// MINGLA-INVARIANT: I-5022-WORD-ROWS | issue #5022 | on the screens listed here, a row that puts words beside an amount or a control goes through WordRow, so large text puts the amount under the words instead of breaking or cutting them; and WordRow draws once, with nothing measured or kept.
//
// A phone keeps the text box of an earlier draw, so a row that measures itself and draws
// again can lose words with no sign of it. No drawing in Node shows that; this gate stops it.
//
// packages/offering-rendering/WordRow.tsx holds the rule, and
// mingla-business/src/components/money/__tests__/issue_5022_word_rows.implementor.test.tsx
// draws it at every text size.
// Fix: make the row a <WordRow>, words first; an icon goes in `before`, an arrow in `after`,
// and words inside a column of their own are <RowText>.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** CI's class B job installs typescript at the root; a checkout has the app's. */
function loadTypescript() {
  for (const from of [import.meta.url, path.join(REPO, "mingla-business/package.json")]) {
    try {
      return createRequire(from)("typescript");
    } catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
    }
  }
  console.error("issue-5022-word-rows: the `typescript` package is not installed. Refusing to pass without parsing.");
  process.exit(2);
}
const ts = loadTypescript();

/** The loyalty, discount and order money screens. A new screen with such a row belongs here too. */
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
mingla-business/app/exp/[brandSlug]/[experienceSlug].tsx
mingla-business/app/stay/[groupId].tsx
mingla-business/app/stay/pay/[token].tsx
mingla-business/src/components/brand/BrandFinanceReportsView.tsx
mingla-business/src/components/brand/BrandPayoutDetailView.tsx
mingla-business/src/components/brand/BrandPayoutOverview.tsx
mingla-business/src/components/brand/PublicBrandPage.tsx
mingla-business/src/components/buyer/BuyerLoyaltyLine.tsx
mingla-business/src/components/checkout/BuyerCheckoutReceipt.tsx
mingla-business/src/components/checkout/CartContext.tsx
mingla-business/src/components/discounts/DiscountReportView.tsx
mingla-business/src/components/door/DoorRefundSheet.tsx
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
mingla-business/src/components/money/LazyOrderMoney.tsx
mingla-business/src/components/money/OrderMoneyLinesView.tsx
mingla-business/src/components/orders/OrderListCard.tsx
mingla-business/src/components/orders/RefundSheet.tsx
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
mingla-business/src/components/venue/VenueOrderDetailSheet.tsx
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
`.trim().split("\n");

/** Rows that keep their own shape, by style name, and why. */
const EXEMPT = {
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

/** Rows on those screens with no order money, discount or loyalty in them, or with only a count or a close button of a fixed size beside the words: they keep the shape they had. A style's name, with the row's label where money rows share the style. */
const PLAIN = {
  "mingla-business/app/event/[id]/door/[saleId].tsx": ["ticketRow", "summaryRow: Name", "summaryRow: Email", "summaryRow: Phone"],
  "mingla-business/app/event/[id]/guests/[guestId].tsx": ["perTicketHeader", "otherRow"],
  "mingla-business/app/event/[id]/reconciliation.tsx": ["scannerCard"],
  "mingla-business/src/components/brand/BrandPayoutOverview.tsx": ["rateLine"],
  "mingla-business/src/components/door/DoorRefundSheet.tsx": ["reasonMetaRow"],
  "mingla-business/src/components/orders/RefundSheet.tsx": ["reasonMetaRow"],
  "mingla-business/src/components/scanner/loyalty/DoorLoyaltyCard.tsx": ["head"],
  "mingla-business/src/components/stay/StayReservationManagementDetail.tsx": ["rowBetween: Reservation group", "sectionHead", "rowBetween: Booking source", "rowBetween: Payment collection", "rowBetween: Booking mode", "rowBetween: Response deadline", "rowBetween: Payment deadline"],
  "mingla-business/src/components/venue/GuestVenueReservation.tsx": ["optIn", "yourTable"],
  "mingla-business/src/components/venue/VenueOrderDetailSheet.tsx": ["statusRow", "line"],
  "mingla-business/src/components/venue/offers/VisitPackageParts.tsx": ["stepRow"],
  "mingla-business/src/components/venue/orderPad/VenueOrderPadSheet.tsx": ["destinationRow", "itemRow", "cartLine"],
};

/** How many WordRows each screen has. A row turned back into a plain box is missed here, whatever it looks like; a new or removed row changes its number. */
const WORD_ROWS = {
  "app-mobile/src/components/loyalty/LoyaltyCardScreen.tsx": 2,
  "app-mobile/src/components/loyalty/LoyaltyCardsRow.tsx": 1,
  "app-mobile/src/components/loyalty/LoyaltyHero.tsx": 1,
  "app-mobile/src/components/loyalty/loyaltyParts.tsx": 1,
  "mingla-business/app/event/[id]/door/[saleId].tsx": 7,
  "mingla-business/app/event/[id]/door/index.tsx": 8,
  "mingla-business/app/event/[id]/guests/[guestId].tsx": 10,
  "mingla-business/app/event/[id]/orders/[oid]/index.tsx": 3,
  "mingla-business/app/event/[id]/reconciliation.tsx": 1,
  "mingla-business/app/stay/pay/[token].tsx": 2,
  "mingla-business/src/components/brand/BrandFinanceReportsView.tsx": 2,
  "mingla-business/src/components/brand/BrandPayoutDetailView.tsx": 1,
  "mingla-business/src/components/brand/BrandPayoutOverview.tsx": 5,
  "mingla-business/src/components/checkout/BuyerCheckoutReceipt.tsx": 2,
  "mingla-business/src/components/discounts/DiscountReportView.tsx": 1,
  "mingla-business/src/components/door/DoorRefundSheet.tsx": 2,
  "mingla-business/src/components/loyalty/LoyaltyEditSheets.tsx": 1,
  "mingla-business/src/components/loyalty/LoyaltyPieces.tsx": 3,
  "mingla-business/src/components/loyalty/screens/LoyaltyEditScreen.tsx": 1,
  "mingla-business/src/components/money/OrderMoneyLinesView.tsx": 1,
  "mingla-business/src/components/orders/OrderListCard.tsx": 1,
  "mingla-business/src/components/orders/RefundSheet.tsx": 5,
  "mingla-business/src/components/stay/StayReservationManagementDetail.tsx": 6,
  "mingla-business/src/components/venue/GuestVenueReservation.tsx": 4,
  "mingla-business/src/components/venue/VenueOrderDetailSheet.tsx": 2,
  "mingla-business/src/components/venue/offers/VisitHireParts.tsx": 1,
  "mingla-business/src/components/venue/offers/VisitPackageParts.tsx": 4,
  "mingla-business/src/components/venue/orderPad/VenueOrderPadSheet.tsx": 7,
  "mingla-business/src/components/venue/orderPad/VenueTabPhoneBill.tsx": 1,
  "mingla-business/src/components/venue/orderPad/VenueTabsCard.tsx": 1,
  "packages/brand-rendering/OrderMoneyReceipt.tsx": 1,
  "packages/brand-rendering/StayReservationDetail.tsx": 2,
  "packages/brand-rendering/venueOrdering/VenueOrderStatusPane.tsx": 1,
};
export const countWordRows = (source) => (source.match(/<WordRow\b/g) ?? []).length;

/** What makes a row draw twice, or draw from something it remembers. */
const SECOND_DRAW = /\bonLayout\b|\bonTextLayout\b|\bmeasure\w*\b|\buse(?:State|Reducer|Ref|Memo|Effect|LayoutEffect|SyncExternalStore)\b|\bLayoutAnimation\b|\bforceUpdate\b|\bflexBasis: (?!"auto"|undefined)/;

/** The lines of WordRow's own code that measure or keep something. */
export function secondDraws(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (note) => note.replace(/[^\n]/g, " ")).replace(/\/\/.*$/gm, "");
  return code.split("\n").flatMap((text, index) => (SECOND_DRAW.test(text) ? [{ line: index + 1, found: text.match(SECOND_DRAW)[0] }] : []));
}
const WORD_ROW = ["packages/offering-rendering/WordRow.tsx", "packages/offering-rendering/wordCap.ts", "packages/offering-rendering/wordCap.web.ts", "packages/offering-rendering/wordFit.ts"];

/** Every row that puts words beside something and doesn't go through WordRow. */
export function badRows(source, plain = []) {
  const file = ts.createSourceFile("x.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const styles = new Map();
  const collect = (node) => {
    if (ts.isPropertyAssignment(node) && ts.isObjectLiteralExpression(node.initializer)) styles.set(node.name.getText(), node.initializer.getText());
    ts.forEachChild(node, collect);
  };
  collect(file);
  const isTag = (node) => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node);
  const open = (tag) => (ts.isJsxElement(tag) ? tag.openingElement : tag);
  const nameOf = (tag) => open(tag).tagName.getText();
  const styleOf = (tag) =>
    open(tag).attributes.properties.find((one) => ts.isJsxAttribute(one) && one.name.getText() === "style")?.getText() ?? "";
  const stylesOf = (tag) => [...styleOf(tag).matchAll(/\w*[sS]tyles\.(\w+)/g)].map((one) => one[1]);
  const kids = (tag) => {
    const found = [];
    const walk = (node) => {
      if (isTag(node)) found.push(node);
      else ts.forEachChild(node, walk);
    };
    if (ts.isJsxElement(tag)) tag.children.forEach(walk);
    return found;
  };
  const WORDS = /<(\w*Text|Words|Say)\b/;
  const CONTROL = /<(\w*Text|Words|Say|Pressable|\w*Button|Pill|\w*Switch|\w*Tag|\w*Stepper|TextInput|TouchableOpacity)\b/;
  /** An icon, a dot, a photo, a tick: a fixed size, and nothing to read or press. */
  const decor = (tag) => {
    const name = nameOf(tag);
    if (/^(Icon|AccentLucideIcon|ActivityIndicator|\w*Avatar|Skeleton|Spinner|Check|Square|CheckInCircle)$/.test(name)) return true;
    if (/accessibilityElementsHidden/.test(open(tag).getText())) return true;
    const size = WORDS.test(tag.getText()) ? /\bwidth: \d+/ : /\b(min)?[wW]idth: \d+/;
    if (stylesOf(tag).some((one) => size.test(styles.get(one) ?? "") && !/maxWidth/.test(styles.get(one) ?? "")) && !/<(Pressable|\w*Button)/.test(tag.getText())) return true;
    // `{trailing}` can be anything, so it counts as something.
    return name === "View" && !CONTROL.test(tag.getText().replace(/^<View/, "")) && !/>\s*\{\w+\}|\}\s*\{\w+\}/.test(tag.getText());
  };
  const bad = [];
  const visit = (node) => {
    if (isTag(node)) {
      const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      const rows = stylesOf(node).filter((one) => /flexDirection: "row"/.test(styles.get(one) ?? ""));
      const stacked = stylesOf(node).some((one) => /flexDirection: "column"/.test(styles.get(one) ?? ""));
      const isRow = !stacked && rows.length > 0 || /flexDirection: "row"/.test(styleOf(node));
      const row = rows[0] ?? "inline style";
      if (nameOf(node) === "WordRow") {
        // WordRow lifts the limit of its own Text children, and RowText its own. Any other keeps cutting.
        const cuts = (tag) => nameOf(tag) !== "RowText" && /numberOfLines=/.test(open(tag).attributes.getText());
        const deep = (tag) => kids(tag).flatMap((one) => [one, ...deep(one)]);
        if (kids(node).some((one) => (nameOf(one) !== "Text" && cuts(one)) || deep(one).some(cuts))) bad.push({ line, row, problem: "cuts its words in large text" });
        if (/\bonLayout=/.test(open(node).attributes.getText())) bad.push({ line, row, problem: "is measured" });
      } else if (isRow && !(row in EXEMPT) && !plain.some((one) => { const [style, label] = one.split(": "); return style === row && (label === undefined || node.getText().includes(`>${label}</Text>`)); })) {
        const beside = kids(node).filter((one) => !decor(one));
        // Two buttons are two controls; words are what gets squeezed. A name that can be pressed is still words.
        const button = (one) => /^(Pressable|TouchableOpacity)$/.test(nameOf(one)) && !/<View\b/.test(one.getText());
        const words = beside.some((one) => WORDS.test(one.getText()) && !button(one));
        if (beside.length > 1 && words) bad.push({ line, row, problem: "words beside something, without WordRow" });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return bad;
}

function selfTest() {
  const styles = 'const styles = StyleSheet.create({ row: { flexDirection: "row" }, name: { flex: 1 } });';
  const row = (tag, more = "") =>
    `const A = () => <${tag} style={styles.row}><Icon name="a" /><Text style={styles.name}${more}>{name}</Text><Text>{amount}</Text></${tag}>; ${styles}`;
  const cases = [
    ["words beside an amount in a plain box", row("View"), 1],
    ["the same in a button", row("Pressable"), 1],
    ["words cut in a column inside a WordRow", `const A = () => <WordRow style={styles.row}><View><Text numberOfLines={1}>{name}</Text></View><Text>{amount}</Text></WordRow>; ${styles}`, 1],
    ["the same with RowText", `const A = () => <WordRow style={styles.row}><View><RowText numberOfLines={1}>{name}</RowText></View><Text>{amount}</Text></WordRow>; ${styles}`, 0],
    ["a line limit WordRow lifts itself", row("WordRow", " numberOfLines={1}"), 0],
    ["a WordRow that is measured", row("WordRow").replace("<WordRow", "<WordRow onLayout={measured}"), 1],
    ["a WordRow", row("WordRow"), 0],
    ["a name that opens something, beside whatever it was given", `const A = () => <View style={styles.row}><Pressable><View><Text>{name}</Text></View></Pressable><View>{trailing}</View></View>; ${styles}`, 1],
    ["a row whose second style stacks it", `const A = () => <View style={[styles.row, styles.stacked]}><Text>{name}</Text><Text>{amount}</Text></View>; ${styles.replace("name:", 'stacked: { flexDirection: "column" }, name:')}`, 0],
    ["words beside an amount with a least width", row("View").replace("<Text>{amount}", "<Text style={styles.sum}>{amount}").replace("name:", "sum: { minWidth: 60 }, name:"), 1],
    ["words beside an icon only", `const A = () => <View style={styles.row}><Icon name="a" /><Text>{name}</Text></View>; ${styles}`, 0],
  ];
  const failures = cases.filter(([, source, expected]) => badRows(source).length !== expected);
  if (badRows(row("View"), ["row"]).length !== 0) failures.push(["a row that keeps its shape"]);
  const labelled = (label) => badRows(row("View").replace("{name}", label), ["row: Name"]).length;
  if (labelled("Name") !== 0 || labelled("Total") !== 1) failures.push(["a row that keeps its shape by its label only"]);
  if (countWordRows(row("WordRow")) !== 1 || countWordRows(row("View")) !== 0) failures.push(["counting WordRows"]);
  const own = fs.readFileSync(path.join(REPO, WORD_ROW[0]), "utf8");
  const spot = "const { width, fontScale } = useWindowDimensions();";
  const draws = [
    ["WordRow as it is", own, false],
    ["a measured width", own.replaceAll("<Box {...props}", "<Box onLayout={keep} {...props}"), true],
    ["a kept width", own.replaceAll(spot, `${spot} const [room, setRoom] = useState(0);`), true],
    ["a width kept another way", own.replaceAll(spot, `${spot} const room = useRef(0);`), true],
    ["a worked out starting width", own.replaceAll('flexBasis: "auto"', "flexBasis: longest"), true],
    ["the word in a comment", `${own}\n// no onLayout here`, false],
  ];
  for (const [name, source, expected] of draws) {
    if (expected && source === own) failures.push([`${name}: nothing was changed`]);
    if (secondDraws(source).length > 0 !== expected) failures.push([name]);
  }
  for (const [name] of failures) console.error(`SELF-TEST FAIL: ${name}`);
  if (failures.length > 0) process.exit(1);
  console.log(`OK issue-5022-word-rows self-test: ${cases.length + draws.length + 3} cases`);
}

if (process.argv.includes("--self-test")) {
  selfTest();
} else {
  let bad = 0;
  for (const file of WORD_ROW) {
    for (const { line, found } of secondDraws(fs.readFileSync(path.join(REPO, file), "utf8"))) {
      bad += 1;
      console.error(`${file}:${line}: ${found}. The first draw is the only draw: work it out before.`);
    }
  }
  for (const file of FILES) {
    const full = path.join(REPO, file);
    if (!fs.existsSync(full)) {
      bad += 1;
      console.error(`${file}: listed here but gone. Take it off the list.`);
      continue;
    }
    const source = fs.readFileSync(full, "utf8");
    if (countWordRows(source) !== (WORD_ROWS[file] ?? 0)) {
      bad += 1;
      console.error(`${file}: ${countWordRows(source)} WordRows, ${WORD_ROWS[file] ?? 0} expected. If a row was added or taken away on purpose, change its number in WORD_ROWS.`);
    }
    for (const { line, row, problem } of badRows(source, PLAIN[file])) {
      bad += 1;
      console.error(`${file}:${line} (${row}): ${problem}. Use WordRow from @mingla/offering-rendering/WordRow.`);
    }
  }
  if (bad > 0) process.exit(1);
  console.log(`OK issue-5022-word-rows: ${FILES.length} files`);
}
