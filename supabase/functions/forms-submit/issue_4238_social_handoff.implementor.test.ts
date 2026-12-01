// #4238: an online-page answer kept as typed ("Sirocco Lagos") reaches the
// booking page as typed, so the host is not asked again; a readable link is
// passed on as before (website answers also fill the website).
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { parseBookingContext } from "../growth-tools-book/bookingContext.ts";
import { bookingHandoffPayload, type LiveForm } from "./submit.ts";

const FORM = {
  id: "42380000-0000-4000-8000-000000000001",
  key: "paid-host-demo-restaurants",
  audience: "host",
  status: "live",
  template: null,
  version: 1,
  definition: {
    v: 1,
    audience: "host",
    fields: [
      { key: "name", type: "name", label: "Your name", required: true },
      { key: "email", type: "email", label: "Work email", required: true },
      { key: "phone", type: "phone", label: "Phone number", required: true },
      {
        key: "online",
        type: "social",
        label: "Where can we see your business online?",
        required: true,
      },
    ],
    ads: { lead_on: true, goal: "call_booked" },
    routing: { card: { on: true, pipeline: "hosts" } },
    after_submit: {
      action: "book_call",
      scheduler_key: "host-demo",
      booking_defaults: { icp: "restaurants" },
    },
  },
} as LiveForm;
const WHO = {
  name: "Ada Host",
  email: "ada@example.com",
  phone_e164: "+2348012345678",
};
const handoff = (online: unknown) =>
  bookingHandoffPayload(FORM, {
    name: "Ada Host",
    email: "ada@example.com",
    phone: "+2348012345678",
    online,
  }, WHO);

Deno.test("#4238 a typed answer goes to the booking page as typed and the booking accepts it", () => {
  const p = handoff({ platform: "instagram", text: "Sirocco Lagos" });
  assertEquals(p.social_platform, "instagram");
  assertEquals(p.social_handle, "Sirocco Lagos");
  assertEquals(p.website, undefined);
  const ctx = parseBookingContext(p);
  assertEquals(ctx.ok, true);
  if (ctx.ok) {
    assertEquals(ctx.context.social.display, "Sirocco Lagos");
    assertEquals(ctx.context.social.lookup, true);
  }
});

Deno.test("#4238 a website answer still fills the website and books", () => {
  const p = handoff({ platform: "website", url: "https://siroccolagos.com" });
  assertEquals(p.social_handle, "https://siroccolagos.com");
  assertEquals(p.website, "https://siroccolagos.com");
  assertEquals(parseBookingContext(p).ok, true);
});

Deno.test("#4238 a typed website answer is not passed on as the website", () => {
  const p = handoff({ platform: "website", text: "Sirocco Lagos" });
  assertEquals(p.website, undefined);
  const ctx = parseBookingContext(p);
  assertEquals(ctx.ok, true);
  if (ctx.ok && ctx.context.audience === "host") {
    assertEquals(ctx.context.website, null);
  }
});
