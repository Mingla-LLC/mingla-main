// #4847 M55 (Flows S8) gmail-sync: the headers that mark an automatic reply go to the ingest (p_msg.auto), so an
// out-of-office, ticket or meeting-recap email is marked auto_reply and never counts as a host's reply.
// FAILS-ON-REVERT: delete `auto: autoReplyHeaders(headers),` from parseGmail and "AR-1" fails (no auto object).
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { autoReplyHeaders, parseGmail } from "../gmail-sync/handler.ts";

const msg = (headers: { name: string; value: string }[]) => ({
  id: "g55",
  threadId: "t55",
  internalDate: String(Date.UTC(2029, 0, 28, 9)),
  payload: {
    mimeType: "text/plain",
    headers: [
      { name: "From", value: "Ada <ada@harmattan-m55.test>" },
      { name: "To", value: "kemi@usemingla.com" },
      { name: "Subject", value: "Out of office" },
      ...headers,
    ],
    body: { data: "" },
  },
});

Deno.test("AR-1 an out-of-office's headers reach the ingest as p_msg.auto", () => {
  const p = parseGmail(msg([
    { name: "Auto-Submitted", value: "auto-replied" },
    { name: "X-Autoreply", value: "yes" },
    { name: "Precedence", value: "auto_reply" },
  ]));
  assertEquals(p.auto, { auto_submitted: "auto-replied", x_autoreply: "yes", precedence: "auto_reply" });
});

Deno.test("AR-2 a person's reply carries no automatic headers", () => {
  assertEquals(parseGmail(msg([])).auto, {});
});

Deno.test("AR-3 header names are read case-insensitively, values trimmed and capped", () => {
  const h = new Map([["x-autorespond", "  yes  "], ["auto-submitted", "x".repeat(150)], ["precedence", "   "]]);
  const out = autoReplyHeaders(h);
  assertEquals(out.x_autorespond, "yes");
  assertEquals(out.auto_submitted.length, 100);
  assertEquals("precedence" in out, false, "a blank header is no header");
  const p = parseGmail(msg([{ name: "X-AUTORESPOND", value: "1" }]));
  assertEquals(p.auto, { x_autorespond: "1" });
});
