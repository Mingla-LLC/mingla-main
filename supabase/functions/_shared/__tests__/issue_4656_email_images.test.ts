// #4656 — photos in an email Blast, server side.
//
// The composer stores a photo as `{{image:<public URL>}}`. The send path must
// turn ONLY a composer upload on this project's storage into an <img>, and
// remove every other image token (foreign host, other bucket or folder, query
// strings, unknown project) rather than render it.
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
Deno.env.set("DENO_TESTING", "1");
Deno.env.set("SUPABASE_URL", PROJECT);
Deno.env.set("MINGLA_FOOTER_ADDRESS", "Mingla, hello@usemingla.com");

const {
  imageBlockIsStandalone,
  isAllowedEmailImageUrl,
  renderEmailImageTokens,
} = await import("../marketingEmailImage.ts");
const { renderMarketingEmail } = await import("../marketingEmailRender.ts");

const BRAND = "1b2c3d4e-0000-4000-8000-000000004656";
const GOOD = `${PROJECT}/storage/v1/object/public/brand_covers/${BRAND}/marketing-email/mabc123xyz.jpg`;

const VARIABLES = {
  first_name: "Maya",
  event_name: null,
  event_date: null,
  event_date_short: null,
  event_time: null,
  doors_open: null,
  ends_at: null,
  brand_name: "Lantern Room",
  event_url: null,
  spots_left: null,
  previous_event_name: null,
  next_event_name: null,
  event_id: null,
};

function render(body: string) {
  return renderMarketingEmail({
    body_html: body,
    variables: VARIABLES,
    embedded_events: [],
    unsubscribe_url: "https://example.com/unsub",
    subject: "Friday",
    brand_name: "Lantern Room",
  });
}

Deno.test("#4656 only a composer upload on this project is an allowed photo", () => {
  assert(isAllowedEmailImageUrl(GOOD, PROJECT));
  assert(!isAllowedEmailImageUrl(GOOD, null), "no known project fails closed");
  assert(!isAllowedEmailImageUrl(GOOD.replace("abcdefghijklmnopqrst", "attackerproject0000"), PROJECT));
  assert(!isAllowedEmailImageUrl(GOOD.replace("marketing-email", "marketing-mms"), PROJECT));
  assert(!isAllowedEmailImageUrl(GOOD.replace("brand_covers", "event_covers"), PROJECT));
  assert(!isAllowedEmailImageUrl(`${GOOD}?x=1`, PROJECT));
  assert(!isAllowedEmailImageUrl(GOOD.replace("https://", "http://"), PROJECT));
  assert(!isAllowedEmailImageUrl(GOOD.replace(".jpg", ".svg"), PROJECT));
});

Deno.test("#4656 an allowed photo becomes an email-safe <img>; others are removed", () => {
  const out = renderEmailImageTokens(
    `a {{image:${GOOD}}} b {{image:https://evil.example/x.jpg}} c`,
    PROJECT,
  );
  assertStringIncludes(out, `<img src="${GOOD}" alt="" width="544"`);
  assert(!out.includes("evil.example"));
  assert(!out.includes("{{image:"));
});

Deno.test("#4656 a photo on its own line renders outside <p>, with no token left", () => {
  assert(imageBlockIsStandalone(`{{image:${GOOD}}}`));
  assert(!imageBlockIsStandalone(`hi {{image:${GOOD}}}`));
  const out = render(`Doors at nine.\n\n{{image:${GOOD}}}\n\nSee you there.`);
  assertStringIncludes(out.html, `<img src="${GOOD}"`);
  assert(!out.html.includes("{{image:"));
  assert(!/<p[^>]*>\s*<img/.test(out.html), "a lone photo is not wrapped in <p>");
  assert(!out.text.includes("{{image:"), "the text part has no token");
  assert(!out.links.some((link) => link.destination_url === GOOD), "a photo is not a tracked link");
});

Deno.test("#4656 a foreign photo token never reaches the email", () => {
  const out = render("Hi\n\n{{image:https://evil.example/storage/v1/object/public/brand_covers/x/marketing-email/a.jpg}}");
  assert(!out.html.includes("evil.example"));
  assertEquals(out.html.includes("{{image:"), false);
});
