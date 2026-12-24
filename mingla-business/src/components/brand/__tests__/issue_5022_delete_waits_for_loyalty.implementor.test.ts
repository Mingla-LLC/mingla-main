/**
 * #5022 — a brand people are collecting with can't be deleted yet. The sheet
 * says the server's words, which name the day, never "money is on its way".
 *
 * FAILS ON REVERT: drop the loyalty_collecting case in brandDeleteBlockerCopy.
 */
import { describe, expect, jest, test } from "@jest/globals";

jest.mock("../../ui/Sheet", () => ({ Sheet: () => null }));
jest.mock("../../ui/SheetScrollLayout", () => ({ SheetScrollLayout: () => null }));
jest.mock("../../ui/Button", () => ({ Button: () => null }));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../../diagnostics/sentry", () => ({ captureException: jest.fn() }));
jest.mock("../../../hooks/useBrands", () => ({ useBrandCascadePreview: jest.fn(), useSoftDeleteBrand: jest.fn() }));

import { brandDeleteBlockerCopy } from "../BrandDeleteSheet";
import { BRAND_DELETE_COPY as C } from "../brandDeleteCopy";

const WORDS = "People are collecting on your loyalty card. It’s closing now, and you can delete the brand after Jun 22, 2027.";

describe("#5022 deleting a brand with a loyalty card", () => {
  test("says why and when", () => {
    expect(brandDeleteBlockerCopy([{ code: "loyalty_collecting", count: 3, message: WORDS }])).toBe(WORDS);
  });
  test("beside another reason, both are said; without words, never the money line", () => {
    expect(brandDeleteBlockerCopy([{ code: "upcoming_events" }, { code: "loyalty_collecting", message: WORDS }])).toBe(`${C.delete.blockedEvents} ${WORDS}`);
    expect(brandDeleteBlockerCopy([{ code: "loyalty_collecting" }])).not.toContain(C.delete.blockedPayout);
  });
});
