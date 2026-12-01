// #4238: the "Where can we see your business online?" question (field type
// social) never refuses a real answer. Paid Host demo leads quit on it when
// "siroccolagos.com", "www.siroccolagos.com" and "instagram.com/name" were
// refused. A readable link or @name becomes a working link; anything else is
// kept as typed for the team to look up; only empty or over-long fails.
// The SQL mirror (forms_social_value) is held to the same results by the
// #4452 parity vectors (issue_4452_forms_contract_parity + the pg17 suite).
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  errorMessage,
  type FormDefinition,
  socialOf,
  validateAnswers,
} from "../formsContract.ts";

const READS_AS_LINK: [string, string, string][] = [
  ["website", "siroccolagos.com", "https://siroccolagos.com"],
  ["website", "www.siroccolagos.com", "https://www.siroccolagos.com"],
  ["website", "https://siroccolagos.com", "https://siroccolagos.com"],
  ["website", "  siroccolagos.com/menu ", "https://siroccolagos.com/menu"],
  [
    "instagram",
    "instagram.com/sirocco_lagos",
    "https://instagram.com/sirocco_lagos",
  ],
  [
    "instagram",
    "www.instagram.com/sirocco_lagos/",
    "https://www.instagram.com/sirocco_lagos/",
  ],
  [
    "instagram",
    "https://www.instagram.com/sirocco_lagos/?igsh=x",
    "https://www.instagram.com/sirocco_lagos/?igsh=x",
  ],
  ["tiktok", "tiktok.com/@sirocco", "https://tiktok.com/@sirocco"],
  ["youtube", "youtube.com/@sirocco", "https://youtube.com/@sirocco"],
  ["instagram", "  @sirocco_lagos ", "https://instagram.com/sirocco_lagos"],
  ["instagram", "@@sirocco", "https://instagram.com/sirocco"],
  ["instagram", "ada.films", "https://instagram.com/ada.films"],
  ["tiktok", "@sirocco.ng", "https://tiktok.com/@sirocco.ng"],
  // A website typed on the Instagram tab is kept as the website.
  ["instagram", "siroccolagos.com", "https://siroccolagos.com"],
  ["instagram", "linktr.ee/sirocco", "https://linktr.ee/sirocco"],
];

const KEPT_AS_TYPED: [string, string, string][] = [
  ["instagram", "sirocco lagos", "sirocco lagos"],
  ["instagram", "sirocco-lagos", "sirocco-lagos"],
  ["instagram", "  Sirocco Lagos  ", "Sirocco Lagos"],
  ["website", "Sirocco Lagos", "Sirocco Lagos"],
  ["website", "sirocco", "sirocco"],
  ["tiktok", "@a", "@a"],
];

Deno.test("#4238 every link, domain, profile link and @name becomes a working link", () => {
  for (const [platform, value, url] of READS_AS_LINK) {
    assertEquals(
      socialOf({ platform, value }),
      { url },
      `${platform} ${JSON.stringify(value)}`,
    );
  }
});

Deno.test("#4238 anything else that is not empty is kept as typed, never refused", () => {
  for (const [platform, value, text] of KEPT_AS_TYPED) {
    assertEquals(
      socialOf({ platform, value }),
      { text },
      `${platform} ${JSON.stringify(value)}`,
    );
  }
});

Deno.test("#4238 only empty, over-long or malformed answers fail", () => {
  assertEquals(socialOf({ platform: "instagram", value: "" }), {
    code: "invalid",
  });
  assertEquals(socialOf({ platform: "instagram", value: "   " }), {
    code: "invalid",
  });
  assertEquals(socialOf({ platform: "instagram", value: "x".repeat(301) }), {
    code: "too_long",
  });
  assertEquals(socialOf({ platform: "myspace", value: "@sirocco" }), {
    code: "invalid",
  });
  assertEquals(socialOf({ platform: "instagram", value: 5 }), {
    code: "invalid",
  });
  assertEquals(socialOf("instagram.com/sirocco"), { code: "invalid" });
});

Deno.test("#4238 the messages say what to do", () => {
  assertEquals(
    errorMessage("social", "required"),
    "Add your Instagram, website or page name.",
  );
  assertEquals(
    errorMessage("social", "invalid"),
    "Add your Instagram, website or page name.",
  );
  assertEquals(
    errorMessage("social", "too_long"),
    "That's too long. Paste just the link or the name.",
  );
});

const DEMO: FormDefinition = {
  v: 1,
  audience: "host",
  fields: [{
    key: "online",
    type: "social",
    label: "Where can we see your business online?",
    required: true,
  }],
  ads: { lead_on: true, goal: "call_booked" },
  routing: { card: { on: true, pipeline: "hosts" } },
};

Deno.test("#4238 the saved answer is {platform, url} or {platform, text}", () => {
  const link = validateAnswers(DEMO, {
    online: { platform: "website", value: "siroccolagos.com" },
  }, "2026-12-01");
  assertEquals(link.errors, []);
  assertEquals(link.values.online, {
    platform: "website",
    url: "https://siroccolagos.com",
  });
  const typed = validateAnswers(DEMO, {
    online: { platform: "instagram", value: "sirocco lagos" },
  }, "2026-12-01");
  assertEquals(typed.errors, []);
  assertEquals(typed.values.online, {
    platform: "instagram",
    text: "sirocco lagos",
  });
  const empty = validateAnswers(DEMO, {}, "2026-12-01");
  assertEquals(empty.errors, [{ key: "online", code: "required" }]);
});
