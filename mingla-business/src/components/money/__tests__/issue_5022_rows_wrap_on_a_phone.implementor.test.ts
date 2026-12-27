/**
 * #5022: rows whose amount drops under the name when there isn't room for both.
 * A phone reads "grows and shrinks" on the only such child of a row as "starts
 * from nothing": its flexBasis is ignored, and the name is squeezed to a letter
 * a line instead of the row wrapping. A browser wraps either way.
 * FAILS ON REVERT: give one of these names flexShrink back.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(__dirname, "../../../..");

test.each([
  ["app/event/[id]/orders/[oid]/index.tsx", "heroCol"],
  ["app/event/[id]/reconciliation.tsx", "rowLabelCol"],
  ["src/components/brand/BrandPayoutOverview.tsx", "rateText"],
  ["src/components/venue/orderPad/VenueTabsCard.tsx", "rowText"],
  ["src/components/loyalty/LoyaltyPieces.tsx", "rowText"],
  ["src/components/money/OrderMoneyLinesView.tsx", "label"],
  ["../packages/brand-rendering/OrderMoneyReceipt.tsx", "label"],
  ["../app-mobile/src/components/loyalty/LoyaltyCardScreen.tsx", "rewardWords"],
])("%s: %s wraps before it shrinks", (file, name) => {
  const block = new RegExp(`\\n  ${name}: \\{([^}]*)\\}`).exec(readFileSync(resolve(root, file), "utf8"))?.[1] ?? "";
  expect(block).toContain("flexGrow: 1");
  expect(block).toContain('maxWidth: "100%"');
  expect(block).not.toContain("flexShrink");
});
