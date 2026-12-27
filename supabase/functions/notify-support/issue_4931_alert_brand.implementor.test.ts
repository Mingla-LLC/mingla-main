// #4931 — a support alert names the brand only when that brand's team is told.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { alertBrandId, alertKind } from "./alertBrand.ts";

const BRAND = "49310000-0000-4000-8000-0000000000b1";
const shared = { visibility: "brand", brand_id: BRAND };
const own = { visibility: "requester", brand_id: BRAND };

Deno.test("support answers a brand's shared request: the brand's row", () => {
  assertEquals(alertBrandId(shared, true), BRAND);
});

Deno.test("a host writes to support: nobody at Mingla is on that brand, so no brand", () => {
  assertEquals(alertBrandId(shared, false), null);
  assertEquals(alertBrandId(own, false), null);
});

Deno.test("support answers a person's own request: theirs, whichever brand is open", () => {
  assertEquals(alertBrandId(own, true), null);
  assertEquals(alertBrandId({ visibility: "brand", brand_id: null }, true), null);
});

Deno.test("notify-support saves every reply alert with that brand", async () => {
  const source = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  assertEquals(source.match(/brandId: /g)?.length, 1);
  assertEquals(source.includes("brandId: alertBrandId(ticket, body?.senderIsStaff === true)"), true);
});

Deno.test("the backup alert to Mingla support is the kind that opens the staff view", async () => {
  assertEquals(alertKind(false), "business.support_ticket_reply");
  assertEquals(alertKind(true), "business.support_message");
  const source = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  assertEquals(source.includes("const type = alertKind(body?.senderIsStaff === true);"), true);
});
