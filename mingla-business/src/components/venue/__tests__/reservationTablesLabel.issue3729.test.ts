/**
 * #3729 — one owner for a reservation's table words (floorModel.ts).
 */
// MINGLA-INVARIANT: I-3729-RESERVATION-TABLES-LABEL | issue #3729 | a Host reservation's table words come only from reservationTablesLabel/reservationTableIds in floorModel.ts: main table first, " + " joined, cards shorten 5+ tables to "+ N more", the screen-reader label always names every table.
import { describe, expect, test } from "@jest/globals";

import {
  reservationTableIds,
  reservationTablesLabel,
} from "../features/floor/floorModel";

describe("#3729 reservationTablesLabel", () => {
  test("one table reads Table M1", () => {
    expect(reservationTablesLabel(["M1"], { max: 4 })).toEqual({
      text: "Table M1",
      a11y: "Table M1",
    });
  });

  test("three tables read Tables M1 + M2 + T1, spoken with commas and 'and'", () => {
    expect(reservationTablesLabel(["M1", "M2", "T1"], { max: 4 })).toEqual({
      text: "Tables M1 + M2 + T1",
      a11y: "Tables M1, M2 and T1",
    });
  });

  test("six tables on a card shorten to 3 names + N more; a11y and the sheet list all", () => {
    const six = ["M1", "M2", "M3", "M4", "M5", "M6"];
    const card = reservationTablesLabel(six, { max: 4 });
    expect(card.text).toBe("Tables M1 + M2 + M3 + 3 more");
    expect(card.a11y).toBe("Tables M1, M2, M3, M4, M5 and M6");
    expect(reservationTablesLabel(six, { max: Infinity }).text).toBe(
      "Tables M1 + M2 + M3 + M4 + M5 + M6",
    );
    expect(reservationTablesLabel(six.slice(0, 4), { max: 4 }).text).toBe(
      "Tables M1 + M2 + M3 + M4",
    );
  });

  test("ids: main table first, nulls and duplicates dropped", () => {
    expect(
      reservationTableIds({ tableId: "m1", joinedTableIds: ["m2", "m1", "t1", "m2"] }),
    ).toEqual(["m1", "m2", "t1"]);
    expect(reservationTableIds({ tableId: null, joinedTableIds: ["m2"] })).toEqual(["m2"]);
    expect(reservationTableIds({ tableId: null })).toEqual([]);
  });
});
