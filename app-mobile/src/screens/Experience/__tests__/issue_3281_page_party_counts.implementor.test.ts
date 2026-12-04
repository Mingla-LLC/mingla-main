/**
 * issue #3281 — on an open-daily experience, "1 Adult" set on the page became
 * "2 Adults" in the cart: the picker opened at a party of 2 on the first
 * option and its party size replaced the page's counts.
 * FAILS-ON-REVERT: drop the page start (P-2), let the picker's party always
 * win (P-3), or stop passing the start to the picker / seeding the cart from it
 * (P-4, P-5).
 */
import { readFileSync } from "fs";
import { join } from "path";

import {
  cartCountsAfterPicker,
  pagePartyCounts,
  pickerStartFromPage,
} from "../pagePartyCounts";

const options = [
  { ticketTypeId: "adult" },
  { ticketTypeId: "kids" },
  { ticketTypeId: "teen" },
];

describe("#3281 open-daily experience: page counts carry into the cart", () => {
  test("P-1 only counted per-person options seed a party; a group or block option does not", () => {
    expect(pagePartyCounts({ adult: 1, kids: 0 }, options)).toEqual({ adult: 1 });
    expect(pagePartyCounts({ adult: 1, kids: 2 }, options)).toEqual({ adult: 1, kids: 2 });
    expect(pagePartyCounts({}, options)).toBeUndefined();
    expect(
      pagePartyCounts({ adult: 1 }, [{ ticketTypeId: "adult", priceBasis: "group" }]),
    ).toBeUndefined();
    expect(
      pagePartyCounts({ adult: 1 }, [{ ticketTypeId: "adult", priceBasis: "block" }]),
    ).toBeUndefined();
  });

  test("P-2 the picker opens on the first counted option with the page's total", () => {
    expect(pickerStartFromPage({ adult: 1 }, options)).toEqual({ optionId: "adult", party: 1 });
    expect(pickerStartFromPage({ kids: 2, teen: 1 }, options)).toEqual({ optionId: "kids", party: 3 });
    expect(pickerStartFromPage(undefined, options)).toBeUndefined();
  });

  test("P-3 the cart keeps the page counts unless the buyer changed the picker", () => {
    const counts = { adult: 1, kids: 2 };
    const start = { optionId: "adult", party: 3 };
    // Kept as the page put it: the page's per-option counts stand.
    expect(cartCountsAfterPicker(counts, start, { ticketTypeId: "adult", partySize: 3 })).toBe(counts);
    // Party changed in the picker: the picker wins.
    expect(cartCountsAfterPicker(counts, start, { ticketTypeId: "adult", partySize: 2 })).toBeUndefined();
    // Option changed in the picker: the picker wins.
    expect(cartCountsAfterPicker(counts, start, { ticketTypeId: "kids", partySize: 3 })).toBeUndefined();
    // Nothing set on the page: the picker decides, as before.
    expect(cartCountsAfterPicker(undefined, undefined, { partySize: 2 })).toBeUndefined();
  });

  test("P-4 the picker starts from its initial option and party", () => {
    const src = readFileSync(
      join(__dirname, "../../../components/expandedCard/ExperienceReservePicker.tsx"),
      "utf8",
    );
    expect(src).toMatch(/initialOptionId\?: string \| null;/);
    expect(src).toMatch(/initialParty\?: number \| null;/);
    expect(src).toMatch(/\}, \[visible, optionList, initialOptionId, initialParty\]\);/);
  });

  test("P-5 the screen passes the page start to the picker and seeds the cart from it", () => {
    const src = readFileSync(join(__dirname, "../ConsumerExperienceDetailScreen.tsx"), "utf8");
    expect(src).toMatch(/initialOptionId=\{pickerStart\?\.optionId \?\? null\}/);
    expect(src).toMatch(/initialParty=\{pickerStart\?\.party \?\? null\}/);
    expect(src).toMatch(/setSeededQuantities\(\s*cartCountsAfterPicker\(/);
  });
});
