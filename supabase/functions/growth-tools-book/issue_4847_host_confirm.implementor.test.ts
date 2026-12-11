// #4847 M6 (Spec 7/8 SC-34): the Confirm link in a booking reminder.
// The host presses Confirm; booking_host_confirm ticks the "Confirm the booking"
// demo step on the host card (proved in issue_4847_automations.implementor.pg17).
// Here: the page and its guards. A malformed token never reaches the database;
// the page never echoes the token; each outcome reads in plain words.
//
// FAILS-ON-REVERT: before P3 growth-tools-book answers every GET with 405 and
// hostConfirm.ts does not exist.
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handleHostConfirm } from "./hostConfirm.ts";
import { handler } from "./index.ts";

const TOKEN = "a1".repeat(32);

Deno.test("SC-34 a good token confirms: one rpc call with the token, a thank-you page by first name", async () => {
  const calls: unknown[] = [];
  const res = await handleHostConfirm(TOKEN, (args) => {
    calls.push(args);
    return Promise.resolve({
      ok: true,
      data: { ok: true, already: false, first_name: "Tunde" },
    });
  });
  assertEquals(res.status, 200);
  assertEquals(calls, [{ p_token: TOKEN }]);
  const html = await res.text();
  assertStringIncludes(html, "You&#39;re confirmed");
  assertStringIncludes(html, "Thanks, Tunde.");
  assert(!html.includes(TOKEN), "the token is never echoed");
  assertEquals(res.headers.get("cache-control"), "no-store");
});

Deno.test("SC-34 a malformed token never reaches the database", async () => {
  let called = false;
  for (const bad of ["", "abc", "Z".repeat(64), TOKEN + "0", "<script>"]) {
    const res = await handleHostConfirm(bad, () => {
      called = true;
      return Promise.resolve({ ok: true, data: {} });
    });
    assertEquals(res.status, 400);
    assert(!(await res.text()).includes("<script>"));
  }
  assertEquals(called, false);
});

Deno.test("SC-34 unknown, past or cancelled calls and a server failure each say so", async () => {
  const unknown = await handleHostConfirm(
    TOKEN,
    () => Promise.resolve({ ok: true, data: { ok: false, reason: "unknown" } }),
  );
  assertEquals(unknown.status, 404);
  const past = await handleHostConfirm(
    TOKEN,
    () =>
      Promise.resolve({
        ok: true,
        data: { ok: false, reason: "not_upcoming" },
      }),
  );
  assertEquals(past.status, 410);
  assertStringIncludes(await past.text(), "This call is not coming up");
  const down = await handleHostConfirm(
    TOKEN,
    () => Promise.resolve({ ok: false, data: null }),
  );
  assertEquals(down.status, 503);
});

Deno.test("SC-34 the function answers GET ?confirm= (no sign-in) and still refuses other GETs", async () => {
  const bad = await handler(
    new Request("https://fn/growth-tools-book?confirm=nope"),
  );
  assertEquals(bad.status, 400);
  const other = await handler(new Request("https://fn/growth-tools-book"));
  assertEquals(other.status, 405);
});
