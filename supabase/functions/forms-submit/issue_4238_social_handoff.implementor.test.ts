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

// #4847 S2: the booking page still receives what was typed, but the booking refuses free text (a handle or a URL
// only), so it can never reach the calendar invite. The page asks again for the social.
Deno.test("#4238 a typed answer goes to the booking page as typed; the booking refuses free text (#4847)", () => {
  const p = handoff({ platform: "instagram", text: "Sirocco Lagos" });
  assertEquals(p.social_platform, "instagram");
  assertEquals(p.social_handle, "Sirocco Lagos");
  assertEquals(p.website, undefined);
  assertEquals(parseBookingContext(p), { ok: false, field: "social" });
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
  // #4847 S2: and the typed text is refused as a social too (a handle or a URL only).
  assertEquals(parseBookingContext(p), { ok: false, field: "social" });
});
