// #4238: the booking never refuses a host over how they wrote their page.
// A link or handle we can read keeps its profile link (parseSocial, the #4339
// table is unchanged); anything else that is not empty is kept as typed with
// a search link the team opens before the call.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  buildContextLines,
  buildPrivateProperties,
  MAX_SOCIAL_INPUT,
  parseBookingContext,
  parseSocial,
  parseSocialAnswer,
  socialLookupUrl,
} from "./bookingContext.ts";

Deno.test("#4238 a readable link or handle is exactly what parseSocial gives", () => {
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

Deno.test("#4238 a name with spaces or hyphens is kept as typed with a search link", () => {
  assertEquals(parseSocialAnswer("instagram", "  Sirocco Lagos "), {
    platform: "instagram",
    display: "Sirocco Lagos",
    url: "https://www.google.com/search?q=Sirocco%20Lagos%20Instagram",
    lookup: true,
  });
  assertEquals(parseSocialAnswer("instagram", "sirocco-lagos")?.lookup, true);
  assertEquals(
    parseSocialAnswer("website", "Sirocco Lagos")?.url,
    "https://www.google.com/search?q=Sirocco%20Lagos",
  );
});

Deno.test("#4238 empty, multi-line, over-long, script-link or unknown-platform answers are still refused", () => {
  assertEquals(parseSocialAnswer("instagram", ""), null);
  assertEquals(parseSocialAnswer("instagram", "   "), null);
  assertEquals(parseSocialAnswer("instagram", "Sirocco\nLagos"), null);
  assertEquals(parseSocialAnswer("instagram", "x ".repeat(200)), null);
  assertEquals(parseSocialAnswer("myspace", "Sirocco Lagos"), null);
  assertEquals(parseSocialAnswer("instagram", 5), null);
  assertEquals(parseSocialAnswer("website", "javascript:alert(1)"), null);
  assertEquals(parseSocialAnswer("instagram", "data:text/html,x"), null);
});

Deno.test("#4238 the search link always fits the 300-character limit", () => {
  const long = "Ọ̀run Lounge & Grill — Victoria Island ".repeat(7).slice(0, 290);
  const url = socialLookupUrl("instagram", long);
  assert(url.length <= MAX_SOCIAL_INPUT, String(url.length));
  assert(url.startsWith("https://www.google.com/search?q="));
});

Deno.test("#4238 a host books with a typed answer; the invite carries a search link for it", () => {
  const r = parseBookingContext({
    audience: "host",
    icp: "restaurants",
    social_platform: "instagram",
    social_handle: "Sirocco Lagos",
  });
  assert(r.ok);
  assertEquals(r.context.social.display, "Sirocco Lagos");
  assertEquals(
    buildContextLines(r.context)[0],
    "Social: https://www.google.com/search?q=Sirocco%20Lagos%20Instagram (Instagram)",
  );
  const props = buildPrivateProperties(r.context, "form");
  assert(props.mingla_social_url.startsWith("https://"));
});

Deno.test("#4238 a typed answer on the website tab does not become the website", () => {
  const r = parseBookingContext({
    audience: "host",
    icp: "restaurants",
    social_platform: "website",
    social_handle: "Sirocco Lagos",
  });
  assert(r.ok);
  if (r.context.audience === "host") assertEquals(r.context.website, null);
});

Deno.test("#4238 creators and locals: a typed name books, a website still does not count as their social", () => {
  assert(
    parseBookingContext({
      audience: "creator",
      city: "Lagos",
      social_platform: "tiktok",
      social_handle: "ada shoots",
      makes: "video",
    }).ok,
  );
  assertEquals(
    parseBookingContext({
      audience: "local",
      city: "Lagos",
      social_platform: "website",
      social_handle: "tobieats.com",
    }),
    { ok: false, field: "social" },
  );
});
