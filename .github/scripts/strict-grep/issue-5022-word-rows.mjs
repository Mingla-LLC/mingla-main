#!/usr/bin/env node
// MINGLA-INVARIANT: I-5022-WORD-ROWS | issue #5022 | the order money, payout, reconciliation and loyalty rows named here go through WordRow, so large text puts the amount under the words instead of breaking or cutting them; and WordRow draws once, with nothing measured or kept.
//
// A phone keeps the text box of an earlier draw, so a row that measures itself and draws
// again can lose words with no sign of it. No drawing in Node shows that; this gate stops it.
//
// It looks at the named rows only. Any other row in these files, new or old, is free.
// packages/offering-rendering/WordRow.tsx holds the rule, and
// mingla-business/src/components/money/__tests__/issue_5022_word_rows.implementor.test.tsx
// draws it at every text size.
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

/** The rows this holds: per file, how many WordRows of each style. */
const ROWS = {
  "app-mobile/src/components/loyalty/LoyaltyCardScreen.tsx": { reward: 1, visit: 1 },
  "app-mobile/src/components/loyalty/LoyaltyCardsRow.tsx": { words: 1 },
  "app-mobile/src/components/loyalty/LoyaltyHero.tsx": { programHead: 1 },
  "app-mobile/src/components/loyalty/loyaltyParts.tsx": { fact: 1 },
  "mingla-business/app/event/[id]/door/[saleId].tsx": { summaryRow: 6, refundRow: 1 },
  "mingla-business/app/event/[id]/door/index.tsx": { reconRow: 7, scannerSubRow: 1 },
  "mingla-business/app/event/[id]/guests/[guestId].tsx": { summaryRow: 10 },
  "mingla-business/app/event/[id]/orders/[oid]/index.tsx": { discountError: 1, detailRow: 1, refundLedgerHeader: 1 },
  "mingla-business/app/event/[id]/reconciliation.tsx": { row: 1 },
  "mingla-business/app/stay/pay/[token].tsx": { line: 1, totalRow: 1 },
  "mingla-business/src/components/brand/BrandFinanceReportsView.tsx": { moneyLine: 1, reportRow: 1 },
  "mingla-business/src/components/brand/BrandPayoutDetailView.tsx": { line: 1 },
  "mingla-business/src/components/brand/BrandPayoutOverview.tsx": { payoutRow: 2, mapRow: 1, mapFoot: 1, headingRow: 1 },
  "mingla-business/src/components/checkout/BuyerCheckoutReceipt.tsx": { totalRow: 1, line: 1 },
  "mingla-business/src/components/discounts/DiscountReportView.tsx": { row: 1 },
  "mingla-business/src/components/door/DoorRefundSheet.tsx": { lineRow: 1, summaryRow: 1 },
  "mingla-business/src/components/loyalty/LoyaltyEditSheets.tsx": { switchRow: 1 },
  "mingla-business/src/components/loyalty/LoyaltyPieces.tsx": { faceHead: 2, rowWords: 1 },
  "mingla-business/src/components/loyalty/screens/LoyaltyEditScreen.tsx": { switchRow: 1 },
  "mingla-business/src/components/money/OrderMoneyLinesView.tsx": { row: 1 },
  "mingla-business/src/components/orders/OrderListCard.tsx": { host: 1 },
  "mingla-business/src/components/orders/RefundSheet.tsx": { lineRow: 3, summaryRow: 2 },
  "mingla-business/src/components/stay/StayReservationManagementDetail.tsx": { rowBetween: 6 },
  "mingla-business/src/components/venue/GuestVenueReservation.tsx": { priceRow: 4 },
  "mingla-business/src/components/venue/VenueOrderDetailSheet.tsx": { moneyRow: 2 },
  "mingla-business/src/components/venue/offers/VisitHireParts.tsx": { factRow: 1 },
  "mingla-business/src/components/venue/offers/VisitPackageParts.tsx": { moneyRow: 4 },
  "mingla-business/src/components/venue/orderPad/VenueOrderPadSheet.tsx": { moneyRow: 6, discountAmounts: 1 },
  "mingla-business/src/components/venue/orderPad/VenueTabPhoneBill.tsx": { line: 1 },
  "mingla-business/src/components/venue/orderPad/VenueTabsCard.tsx": { rowHead: 1 },
  "packages/brand-rendering/OrderMoneyReceipt.tsx": { row: 1 },
  "packages/brand-rendering/StayReservationDetail.tsx": { line: 1, receiptRow: 1 },
  "packages/brand-rendering/venueOrdering/VenueOrderStatusPane.tsx": { moneyRow: 1 },
};

/** What makes a row draw twice, or draw from something it remembers. */
const SECOND_DRAW = /\bonLayout\b|\bonTextLayout\b|\bmeasure\w*\b|\buse(?:State|Reducer|Ref|Memo|Effect|LayoutEffect|SyncExternalStore)\b|\bLayoutAnimation\b|\bforceUpdate\b|\bflexBasis: (?!"auto"|undefined)/;

/** The lines of WordRow's own code that measure or keep something. */
export function secondDraws(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (note) => note.replace(/[^\n]/g, " ")).replace(/\/\/.*$/gm, "");
  return code.split("\n").flatMap((text, index) => (SECOND_DRAW.test(text) ? [{ line: index + 1, found: text.match(SECOND_DRAW)[0] }] : []));
}
const WORD_ROW = ["packages/offering-rendering/WordRow.tsx", "packages/offering-rendering/wordCap.ts", "packages/offering-rendering/WordRow.web.tsx", "packages/offering-rendering/wordFit.ts"];

/** Each WordRow in a file, by its style's name, and what is wrong inside it. */
export function wordRows(source) {
  const file = ts.createSourceFile("x.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const isTag = (node) => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node);
  const open = (tag) => (ts.isJsxElement(tag) ? tag.openingElement : tag);
  const nameOf = (tag) => open(tag).tagName.getText();
  const attribute = (tag, name) => open(tag).attributes.properties.find((one) => ts.isJsxAttribute(one) && one.name.getText() === name);
  const found = [];
  const visit = (node, row, direct) => {
    if (isTag(node)) {
      if (nameOf(node) === "WordRow") {
        const at = { line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1, style: attribute(node, "style")?.getText().match(/\b\w*[sS]tyles\.(\w+)/)?.[1] ?? "no style", problems: [] };
        found.push(at);
        if (attribute(node, "onLayout")) at.problems.push("is measured");
        ts.forEachChild(node, (child) => visit(child, at, true));
        return;
      }
      // WordRow lifts the limit of its own Text, and RowText its own. Any other keeps cutting.
      if (row && attribute(node, "numberOfLines") && nameOf(node) !== "RowText" && !(direct && nameOf(node) === "Text")) row.problems.push("cuts its words in large text");
      // What stands in an attribute, a picture in `before`, is not the row's words.
      if (ts.isJsxElement(node)) node.children.forEach((child) => visit(child, row, false));
      return;
    }
    if (row && ts.isJsxAttributes(node)) return;
    ts.forEachChild(node, (child) => visit(child, row, direct));
  };
  visit(file, null, false);
  return found;
}

/** What broke among the named rows of one file: `named` is how many there are of each style, at least. */
export function brokenRows(source, named) {
  const rows = wordRows(source);
  return Object.entries(named).flatMap(([style, count]) => {
    const here = rows.filter((one) => one.style === style);
    const lost = here.length < count ? [`${style}: ${here.length} of ${count} rows go through WordRow`] : [];
    return [...lost, ...here.flatMap((one) => one.problems.map((problem) => `${style}, line ${one.line}: ${problem}`))];
  });
}

function selfTest() {
  const row = (tag, inside = "<Text style={styles.name}>{name}</Text><Text>{amount}</Text>", more = "") => `<${tag} style={styles.row}${more}>${inside}</${tag}>`;
  const page = (...rows) => `const A = () => <View>${rows.join("")}</View>;`;
  const named = { row: 2 };
  const cases = [
    ["both rows", page(row("WordRow"), row("WordRow")), 0],
    ["one turned plain", page(row("WordRow"), row("View")), 1],
    ["one turned into a plain button", page(row("Pressable"), row("WordRow")), 1],
    ["one given another style", page(row("WordRow"), row("WordRow").replace("styles.row", "styles.other")), 1],
    ["one more of them", page(row("WordRow"), row("WordRow"), row("WordRow")), 0],
    ["someone else's plain row in the file", page(row("WordRow"), row("WordRow"), row("View").replace("styles.row", "styles.title")), 0],
    ["someone else's cut words outside the rows", page(row("WordRow"), row("WordRow"), "<Text numberOfLines={1}>{name}</Text>"), 0],
    ["a measured one", page(row("WordRow"), row("WordRow", undefined, " onLayout={measured}")), 1],
    ["words cut in a column of its own", page(row("WordRow"), row("WordRow", "<View><Text numberOfLines={1}>{name}</Text></View><Text>{amount}</Text>")), 1],
    ["the same with RowText", page(row("WordRow"), row("WordRow", "<View><RowText numberOfLines={1}>{name}</RowText></View><Text>{amount}</Text>")), 0],
    ["a line limit WordRow lifts itself", page(row("WordRow"), row("WordRow", "<Text numberOfLines={1}>{name}</Text><Text>{amount}</Text>")), 0],
    ["one in a list, with a style of its own as well", page(row("WordRow"), "{all.map((one) => <WordRow key={one} style={[styles.row, extra]}><Text>{one}</Text></WordRow>)}"), 0],
  ];
  const failures = cases.filter(([, source, expected]) => brokenRows(source, named).length !== expected);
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
  console.log(`OK issue-5022-word-rows self-test: ${cases.length + draws.length} cases`);
}

if (process.argv.includes("--self-test")) {
  selfTest();
} else {
  const bad = WORD_ROW.flatMap((file) =>
    secondDraws(fs.readFileSync(path.join(REPO, file), "utf8")).map(({ line, found }) => `${file}:${line}: ${found}. The first draw is the only draw: work it out before.`));
  let rows = 0;
  for (const [file, named] of Object.entries(ROWS)) {
    rows += Object.values(named).reduce((sum, count) => sum + count, 0);
    const full = path.join(REPO, file);
    if (!fs.existsSync(full)) bad.push(`${file}: its rows are named here but the file is gone. Take it off the list.`);
    else for (const problem of brokenRows(fs.readFileSync(full, "utf8"), named)) bad.push(`${file}: ${problem}. Use WordRow, with RowText in a column; if a row was removed or renamed on purpose, change ROWS.`);
  }
  for (const line of bad) console.error(line);
  if (bad.length > 0) process.exit(1);
  console.log(`OK issue-5022-word-rows: ${rows} rows in ${Object.keys(ROWS).length} files`);
}
