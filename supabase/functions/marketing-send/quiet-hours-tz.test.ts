// A text goes at once wherever the guest is, at any hour (#4931). This file once pinned the hours a US
// number could be texted in, by area code; the rule is gone. The sends themselves are checked at 3 AM in
// issue_4892_sms_reach; this keeps the campaign text loop from looking up where a number is.
import { assert } from "jsr:@std/assert@1";

Deno.test("the campaign sender never works out a guest's local time", async () => {
  const source = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  for (const gone of ["smsLocalZones", "US_AREACODE_TZ", "quiet_hours", "Africa/Lagos", "retry_after_window"]) {
    assert(!source.includes(gone), gone);
  }
});
