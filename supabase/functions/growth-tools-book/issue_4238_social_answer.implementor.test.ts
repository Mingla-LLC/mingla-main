// #4238 then #4847 S2: the booker's main social is a handle (@name) or a URL, checked on the server; free text is
// refused. A host once typed a password into this field and it reached the Google Calendar invite through a search
// link, so the invite now carries only the name, the business, the call link and the Admin link.
// MINGLA-INVARIANT: I-4847-INVITE-NO-FREE-TEXT | issue #4847 | no free-text answer (social, city, place, report, typed text) is ever copied into a booking's calendar invite; it carries only the name, the business, the call link and the Admin link.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  adminBookingUrl,
  buildInviteDescription,
  buildPrivateProperties,
  parseBookingContext,
  parseSocial,
  parseSocialAnswer,
} from "./bookingContext.ts";

Deno.test("#4847 a readable link or handle is exactly what parseSocial gives", () => {
  for (
    const [p, v] of [
      ["instagram", "@sirocco_lagos"],
      ["instagram", "instagram.com/sirocco"],
      ["website", "siroccolagos.com"],
      ["website", "www.siroccolagos.com"],
    ]
  ) {
    const read = parseSocial(p, v);
    assert(read !== null, `${p} ${v}`);
    assertEquals(parseSocialAnswer(p, v), read);
  }
});

Deno.test("#4847 adversarial: free text, a password-like value or a script link is refused on the server", () => {
  for (
    const [p, v] of [
      ["instagram", "Sirocco Lagos"],
      ["instagram", "my password is Hunter2!"],
      ["tiktok", "P@ssw0rd!2026#"],
      ["website", "Ọ̀run Lounge & Grill"],
      ["instagram", "javascript:alert(1)"],
    ]
  ) {
    assertEquals(parseSocialAnswer(p, v), null, `${p} ${v}`);
  }
  assertEquals(
    parseBookingContext({ audience: "host", icp: "restaurants", social_platform: "instagram", social_handle: "my password is Hunter2!" }),
    { ok: false, field: "social" },
  );
});

Deno.test("#4847 the invite carries only the name, the business, the call link and the Admin link", () => {
  const r = parseBookingContext({ audience: "host", icp: "restaurants", social_platform: "instagram", social_handle: "@sirocco_lagos" });
  assert(r.ok);
  const sub = "48470000-0000-4000-8000-0000000000a1";
  const text = buildInviteDescription({ name: "Tolu Bakare", venue: "Harmattan Club", adminUrl: adminBookingUrl("host", sub) });
  assertEquals(text.split("\n"), [
    "Mingla call",
    "Name: Tolu Bakare",
    "Business: Harmattan Club",
    "Join with the Google Meet link on this invite.",
    `In Mingla Admin: https://admin.usemingla.com/#/work-board?view=pipeline&tab=hosts&response=${sub}`,
  ]);
  assert(!text.includes("sirocco"), "the social stays off the invite");
  // The social is kept on the event's private properties (organiser only) and the booking row.
  assertEquals(buildPrivateProperties(r.context, "form").mingla_social_url, "https://instagram.com/sirocco_lagos");
});

Deno.test("#4847 adversarial: a password typed anywhere never reaches the invite body", () => {
  const secret = "Hunter2!Secret";
  for (const handle of [secret, `@${secret}`, `https://example.com/${secret}`]) {
    const r = parseBookingContext({ audience: "host", icp: "events", social_platform: "instagram", social_handle: handle });
    const text = buildInviteDescription({ name: "Tolu Bakare", venue: "", adminUrl: adminBookingUrl("host", null) });
    assert(!text.includes(secret), handle);
    if (r.ok) assert(!JSON.stringify(text).includes(secret));
  }
  assertEquals(adminBookingUrl("creator", "not-a-uuid"), "https://admin.usemingla.com/#/work-board?view=pipeline&tab=creators&demos=1");
});
