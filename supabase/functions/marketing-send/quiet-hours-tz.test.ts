// A text goes at once wherever the guest is, at any hour (#4931). This file once pinned the hours a
// US number could be texted in, by area code; the rule is gone, and this keeps it gone.
import { assertEquals } from "jsr:@std/assert@1";
import { decideSmsDisposition } from "./index.ts";

const t = (name: string, fn: () => void) => Deno.test({ name, sanitizeResources: false, sanitizeOps: false, fn });

t("every hour of the day, every country but Nigeria: send", () => {
  for (const country of ["US", "CA", "GB", "FR", "GH", null]) {
    for (let hour = 0; hour < 24; hour += 1) {
      assertEquals(decideSmsDisposition(country, new Date(Date.UTC(2026, 11, 20, hour, 30)), null), { action: "send" }, `${country} ${hour}:30Z`);
    }
  }
});

t("Nigeria waits from 8 PM to 8 AM in Lagos and at no other hour", () => {
  const held = Array.from({ length: 24 }, (_, hour) => hour)
    .filter((hour) => decideSmsDisposition("NG", new Date(Date.UTC(2026, 11, 20, (hour + 23) % 24, 30)), null).action === "defer");
  assertEquals(held, [0, 1, 2, 3, 4, 5, 6, 7, 20, 21, 22, 23]);
});
