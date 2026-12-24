// The shipped area-code table says where a US number is. It no longer decides when to text it (#4931).
import { assertEquals } from "jsr:@std/assert@1";
import { smsLocalZones, US_AREACODE_TZ } from "../_shared/smsCountries.ts";

Deno.test("the shipped map: real SF, NYC and Phoenix codes, and none for a made-up one", () => {
  assertEquals(US_AREACODE_TZ["415"][0], "America/Los_Angeles");
  assertEquals(US_AREACODE_TZ["212"][0], "America/New_York");
  assertEquals(US_AREACODE_TZ["602"][0], "America/Phoenix");
  assertEquals(smsLocalZones("+13035550000", "US"), ["America/Denver"]);
  assertEquals(smsLocalZones("+15005550000", "US"), null);
});
