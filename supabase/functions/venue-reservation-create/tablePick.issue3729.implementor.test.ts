// #3729 — table groups at the edge: up to 100 ids, de-duplicated in order,
// accepted from any surface (the native Explorer app included).
//
// MINGLA-INVARIANT: I-3729-EDGE-TABLE-IDS | issue #3729 | the booking edge accepts 1..100 table uuids from every surface (web, native), de-duplicated with the first chosen table first; more than 100, a non-uuid or an empty list is table_ids_invalid; whether the set books is the database resolver's call alone.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { parseTableIds, TABLE_IDS_MAX } from "./tablePick.ts";

const id = (n: number): string =>
  `00000000-3729-4000-8000-${n.toString(16).padStart(12, "0")}`;

Deno.test("absent or null tableIds means no pick", () => {
  assertEquals(parseTableIds(undefined), { ids: [], error: null });
  assertEquals(parseTableIds(null), { ids: [], error: null });
});

Deno.test("a native Explorer body with a table group passes (above the old 2-id cap)", () => {
  const body = {
    surface: "native",
    tableIds: [id(3), id(1), id(2)].map((x) => x.toUpperCase()),
  };
  assertEquals(parseTableIds(body.tableIds), {
    ids: [id(3), id(1), id(2)],
    error: null,
  });
});

Deno.test("duplicates collapse, keeping the first-chosen order", () => {
  assertEquals(parseTableIds([id(2), id(1), id(2)]).ids, [id(2), id(1)]);
});

Deno.test("100 ids pass; 101, empty, or a non-uuid is table_ids_invalid", () => {
  const hundred = Array.from({ length: TABLE_IDS_MAX }, (_, i) => id(i + 1));
  assertEquals(parseTableIds(hundred).ids.length, 100);
  assertEquals(parseTableIds([...hundred, id(101)]).error, "table_ids_invalid");
  assertEquals(parseTableIds([]).error, "table_ids_invalid");
  assertEquals(parseTableIds(["T1"]).error, "table_ids_invalid");
  assertEquals(parseTableIds(id(1)).error, "table_ids_invalid");
});
