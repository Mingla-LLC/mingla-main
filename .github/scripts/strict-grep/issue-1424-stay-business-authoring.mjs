#!/usr/bin/env node
// MINGLA-INVARIANT: I-1424-STAY-BUSINESS-AUTHORING | issue #1424 | Stay authoring is flag-gated and server-owned for currency and publish; a hotel opens in the ordinary venue layout, where its Stay screens (Rooms, room availability, room requests, the readiness card and Stay rules) load only through the Host venue owner, each render only at its own destination, and import no venue screen.
// Detail (#4691, superseding #4490 spec 07 J and 13): the Stay workspace (StaySuiteShell) is retired. Rooms is first under Offers when Rooms (`stays`) is on; Availability & pricing and Requests gain Rooms views; the Stay readiness card heads Overview; Settings gains Stay rules without repeating Venue type and features; Rooms has no staff capability.
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { listLane } from "../ci-discovery/load-plan.mjs";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

const paths = {
  picker: "mingla-business/src/components/brand/VenueCategoryPicker.tsx",
  create: "mingla-business/app/venue/create.tsx",
  claim: "mingla-business/src/components/venue/claim/ClaimStepCategory.tsx",
  management: "mingla-business/app/venue/[venueId]/index.tsx",
  // #4691: the retired Stay workspace's Overview card and Settings form.
  readinessCard: "mingla-business/src/components/stay/StayReadinessCard.tsx",
  rulesSettings: "mingla-business/src/components/stay/StayRulesSettings.tsx",
  requestsTabs: "mingla-business/src/components/stay/StayRequestsTabs.tsx",
  readiness: "mingla-business/src/components/stay/staySettingsReadiness.ts",
  featureService: "mingla-business/src/services/featureFlagService.ts",
  inventoryService: "mingla-business/src/services/stayInventoryService.ts",
  edge: "supabase/functions/manage-stay-inventory/index.ts",
  provider: "supabase/functions/run-business-place-authoring-pipeline/index.ts",
  migration:
    "supabase/migrations/20270131014240_issue_1424_stay_authoring_publish.sql",
  sqlTest: "supabase/migrations/__tests__/issue_1424_stay_authoring.test.sql",
  businessTest:
    "mingla-business/src/components/stay/__tests__/stayAuthoring.issue1424.test.ts",
  edgeTest: "supabase/functions/manage-stay-inventory/index.test.ts",
  workflow: ".github/workflows/supabase-migrations-and-stripe-deno.yml",
  // The shared nav rule, the venue shell that now hosts a hotel, its Settings,
  // the staff capability filter, the Host venue owner and the Stay screens.
  venueNav: "mingla-business/src/components/venue/venueModules.ts",
  venueShell: "mingla-business/src/components/venue/VenueSuiteShell.tsx",
  venueSettings: "mingla-business/src/components/venue/VenueSettingsModule.tsx",
  capabilityGate: "mingla-business/src/components/venue/venueCapabilityGate.ts",
  hostOwner: "mingla-business/src/components/venue/host/venueHostScreens.ts",
  stayInventory: "mingla-business/src/components/stay/StayInventoryManager.tsx",
  stayReservations: "mingla-business/src/components/stay/StayReservationsModule.tsx",
  stayStaffAvailability:
    "mingla-business/src/components/stay/StayStaffAvailabilityModule.tsx",
};

const expectedSuites = [
  ["migrations", paths.sqlTest, "psql-pg17-post-replay"],
  ["migrations", "supabase/migrations/__tests__/issue_1424_stay_authoring.tester_adversarial.test.sql", "psql-pg17-post-replay"],
  ["stripe-deno", paths.edgeTest, "deno-1.46-stripe"],
];

function effectiveSuites() {
  return {
    migrations: listLane("migrations"),
    "stripe-deno": listLane("stripe-deno"),
  };
}

function need(source, token, label, failures) {
  if (!source.includes(token)) failures.push(`${label}: missing ${token}`);
}

function forbid(source, token, label, failures) {
  if (source.includes(token)) failures.push(`${label}: forbidden ${token}`);
}

// [TEST-MOD-APPROVED #4691] the Stay workspace (StaySuiteShell) is retired:
// hotels open in VenueSuiteShell. Its pins move to the new equivalents.
//  1. The route mounts VenueSuiteShell for every venue and tells it a hotel is
//     one (`isStay`), so Rooms never flickers off while features load.
//  2. The nav shows Rooms first under Offers only when Rooms (`stays`) is on;
//     a hotel uses the feature layout; Requests shows for room requests; Orders
//     stays behind Menu or Table ordering.
//  3. Each Stay screen reaches the venue shell only through the Host venue
//     owner (one lazy load each, no static or direct dynamic import of
//     ../stay/), and renders only at its own destination: the inventory
//     manager for Rooms (inventory) and Availability & pricing (availability),
//     the staff availability read in Availability & pricing, the Rooms tab in
//     Requests and the readiness card on Overview.
//  4. The Stay screens stay Stay-only: none imports a venue screen, and Stay
//     rules does not repeat Venue type and features.
//  5. Settings has a Stay rules tab, loaded through the owner; Rooms has no
//     staff capability.
const VENUE_SCREEN_SPEC = /["'](\.\.\/venue\/(?:[\w-]+\/)*Venue\w*Module)["']/;
const HOTEL_SCREENS = [
  { name: "StayInventoryManager", renders: [["rooms", 'mode="inventory"'], ["availability", 'mode="availability"']] },
  { name: "StayStaffAvailabilityModule", renders: [["availability", ""]] },
  { name: "StayRequestsTabs", renders: [["requests", ""]] },
  { name: "StayReadiness", renders: [["overview", ""]] },
];

/** The `if (activeModule === "<key>" …)` block a source offset sits in. */
function destinationAt(source, offset) {
  const before = source.slice(0, offset);
  const matches = [...before.matchAll(/if \(activeModule === "([a-z_]+)"[^)\n]*\) \{/g)];
  return matches.length === 0 ? null : matches[matches.length - 1][1];
}

function checkHotelVenueLayout(files, failures) {
  const label = "Hotel in the venue layout";
  const route = files.management ?? "";
  if ((route.match(/<VenueSuiteShell\b/g) ?? []).length !== 1) {
    failures.push(`${label}: the venue route mounts VenueSuiteShell exactly once, for every venue`);
  }
  if (route.includes("StaySuiteShell")) {
    failures.push(`${label}: the venue route must not mount the retired StaySuiteShell`);
  }
  need(route, "isStay={isStayVenue}", label, failures);
  need(route, '!isWideDesktop && venueSelectModule !== null ? (', label, failures);

  const nav = files.venueNav ?? "";
  need(nav, 'const rooms = featureOn(features, "stays");', label, failures);
  if (!/\["overview", true\],\s*\["rooms", rooms\],\s*\["offers", BUILT_MODULES\.has\("offers"\)\],/.test(nav)) {
    failures.push(`${label}: Rooms must be first under Offers, shown only when Rooms (stays) is on`);
  }
  need(nav, 'featureOn(input.features, "stays")', `${label} (a hotel uses the feature layout)`, failures);
  need(nav, 'input.hasRequestOffers === true || rooms,', `${label} (Requests holds room requests)`, failures);
  if (
    !nav.includes('const orders = featureOn(features, "menu") || featureOn(features, "table_ordering");') ||
    (nav.match(/\["orders", orders\]/g) ?? []).length !== 2
  ) {
    failures.push(`${label}: Orders must stay behind Menu or Table ordering in deriveVenueNav`);
  }

  const shell = files.venueShell ?? "";
  if (/(?:from\s+|import\(\s*)["']\.\.\/stay\//.test(shell)) {
    failures.push(`${label}: VenueSuiteShell must reach Stay screens only through loadVenueHostScreens (no import of ../stay/)`);
  }
  const owner = files.hostOwner ?? "";
  if (owner.includes("StaySuiteShell")) {
    failures.push(`${label}: the Host venue owner must not export the retired StaySuiteShell`);
  }
  for (const { name, renders } of HOTEL_SCREENS) {
    const lazy = `(await loadVenueHostScreens()).${name}`;
    if (shell.split(lazy).length - 1 !== 1) {
      failures.push(`${label}: ${name} loads through exactly one lazy load (${lazy})`);
    }
    if (!new RegExp(`export \\{ ${name} \\} from "\\.\\./\\.\\./stay/`).test(owner)) {
      failures.push(`${label}: the Host venue owner must export ${name}`);
    }
    const found = [...shell.matchAll(new RegExp(`<Lazy${name}\\b[^>]*`, "g"))];
    if (found.length !== renders.length) {
      failures.push(`${label}: ${name} must render exactly ${renders.length} time(s), only at ${renders.map(([d]) => d).join(" and ")}`);
      continue;
    }
    renders.forEach(([destination, token], index) => {
      const match = found[index];
      if (destinationAt(shell, match.index) !== destination || !match[0].includes(token)) {
        failures.push(`${label}: ${name} must render only for activeModule === "${destination}"${token === "" ? "" : ` (${token})`}`);
      }
    });
  }

  for (const key of ["readinessCard", "rulesSettings", "requestsTabs", "stayInventory", "stayReservations", "stayStaffAvailability"]) {
    const source = files[key] ?? "";
    if (source.length === 0) {
      failures.push(`${label}: missing ${paths[key]}`);
      continue;
    }
    if (VENUE_SCREEN_SPEC.test(source) && /(?:from|import\()\s*["']\.\.\/venue\/(?:[\w-]+\/)*Venue\w*Module["']/.test(source)) {
      failures.push(`${label}: ${paths[key]} must not import a venue screen`);
    }
  }
  forbid(files.rulesSettings ?? "", "VenueTypeAndFeaturesPanel", `${label} (Stay rules does not repeat Venue type and features)`, failures);

  const settings = files.venueSettings ?? "";
  need(settings, '{ key: "stay", label: "Stay rules" }', label, failures);
  need(settings, "(await loadVenueHostScreens()).StayRulesSettings", label, failures);
  if (/from\s+["']\.\.\/stay\//.test(settings)) {
    failures.push(`${label}: Settings must load Stay rules through loadVenueHostScreens`);
  }
  forbid(files.capabilityGate ?? "", 'allowed.add("rooms")', `${label} (Rooms has no staff capability)`, failures);
}

export function check(files, plans = effectiveSuites()) {
  const failures = [];

  for (const token of [
    'id: "stay"',
    'label: "Stay"',
    // [TEST-MOD-APPROVED #4490] nine-venue defect N14 (fix round 1): the Stay
    // card reads "and", not "&", like every other type description.
    "Hotels, resorts and short stays",
    "includeStay = false",
    'value === "stay"',
  ]) {
    need(files.picker ?? "", token, "canonical category picker", failures);
  }
  forbid(
    files.picker ?? "",
    'id: "hotel"',
    "canonical category picker",
    failures,
  );
  forbid(
    files.picker ?? "",
    'id: "resort"',
    "canonical category picker",
    failures,
  );

  for (const key of ["create", "claim"]) {
    need(
      files[key] ?? "",
      'useFeatureFlag("STAY_VENUE_AUTHORING")',
      `${key} feature gate`,
      failures,
    );
    need(files[key] ?? "", "stayDisabled=", `${key} feature gate`, failures);
  }
  for (const token of [
    '.from("feature_flags")',
    '.eq("flag_key", flagKey)',
    "return false",
  ]) {
    need(
      files.featureService ?? "",
      token,
      "server-owned fail-closed flag read",
      failures,
    );
  }

  need(files.management ?? "", 'venue.venueCategory === "stay"', "Stay-only management shell", failures);
  // [TEST-MOD-APPROVED #4691] the Stay readiness and publish moved from the
  // retired Stay Overview to the hotel Overview's readiness card, and its
  // settings form to Settings › Stay rules.
  for (const token of [
    "Stay basics",
    "Amenities & accessibility",
    'title="Rooms"',
    "Availability & pricing",
    "Bank & currency",
    "Venue review",
    "router.push(`/brand/${brandId}/payments`",
    'currency.data?.authority === "settlement"',
    "canAcceptPaidReservations",
    "offering.hasOpenAvailability === true",
    // Live: the card hides (the rail reaches every Stay page).
    "} else if (!isActive) {",
    // Publish sits in the card on desktop and is pinned on phone.
    "const showPinnedPublish =",
    "isStaySettingsComplete",
  ]) {
    need(files.readinessCard ?? "", token, "Stay management readiness", failures);
  }
  for (const token of ["Property type (optional)", "isStaySettingsFormValid"]) {
    need(files.rulesSettings ?? "", token, "Stay management readiness", failures);
  }
  for (const key of ["readinessCard", "rulesSettings"]) {
    for (const token of ['id: "menu"', 'label: "Menus"', "StayMenuModule"]) {
      forbid(files[key] ?? "", token, "Stay-only menu ownership", failures);
    }
  }
  checkHotelVenueLayout(files, failures);
  forbid(
    files.readinessCard ?? "",
    'currencyCode ?? "USD"',
    "brand currency authority",
    failures,
  );
  forbid(
    files.readinessCard ?? "",
    'label={isActive ? "Stay is live" : "Publish Stay"}',
    "active Stay lifecycle honesty",
    failures,
  );
  forbid(
    files.readiness ?? "",
    "settings.property_kind !== null",
    "optional property metadata",
    failures,
  );
  forbid(
    files.readiness ?? "",
    "propertyKind !== null &&",
    "optional property metadata",
    failures,
  );

  for (const token of [
    'action: "save_settings"',
    'action: "publish_stay"',
    "expectedVersion: input.expectedVersion",
  ]) {
    need(
      files.inventoryService ?? "",
      token,
      "client authoring actions",
      failures,
    );
  }
  for (const token of [
    'body.action === "publish_stay"',
    'client.rpc("biz_publish_stay"',
    'body.action === "save_settings"',
    'client.rpc("biz_save_stay_settings_v2"',
    ': await client.rpc("biz_manage_stay_inventory"',
  ]) {
    need(files.edge ?? "", token, "exact RPC routing", failures);
  }

  for (const token of [
    "CREATE OR REPLACE FUNCTION public.biz_save_stay_settings_v2",
    "CREATE OR REPLACE FUNCTION public.biz_publish_stay",
    "issue_1424_guard_stay_activation",
    "STAY_VENUE_AUTHORING",
    "stay_authoring_disabled",
    "v_venue.claim_status <> 'verified'",
    "public.pg_brand_can_collect",
    "brand_currency_reconciliations",
    "price.currency_code = v_default_currency",
    "public.stay_room_nights",
    "public.stay_place_windows",
    "'hasOpenAvailability'",
    "'stay.publish'",
    "public.issue_1387_has_brand_capability",
    "GRANT EXECUTE ON FUNCTION public.biz_publish_stay",
    "TO authenticated",
  ]) {
    need(files.migration ?? "", token, "database publish boundary", failures);
  }
  forbid(
    files.migration ?? "",
    "GRANT EXECUTE ON FUNCTION public.biz_publish_stay(\n  uuid, bigint, uuid\n) TO anon",
    "database publish boundary",
    failures,
  );
  forbid(
    files.migration ?? "",
    "OR v_settings.property_kind IS NULL",
    "optional property metadata",
    failures,
  );
  need(
    files.provider ?? "",
    'if (category === "stay")',
    "provider-boundary Stay mapping",
    failures,
  );
  need(
    files.provider ?? "",
    'primaryType: "lodging"',
    "provider-boundary Stay mapping",
    failures,
  );

  for (const key of ["sqlTest", "businessTest", "edgeTest"]) {
    if (!(files[key] ?? "").includes("1424")) {
      failures.push(`${key}: missing executable issue marker`);
    }
  }
  for (const [lane, suitePath, profile] of expectedSuites) {
    const matches = (plans[lane] ?? []).filter((row) => row.path === suitePath && row.profile === profile);
    if (matches.length !== 1) {
      failures.push(`effective suite plan: expected exactly one ${lane}/${profile} row for ${suitePath}; found ${matches.length}`);
    }
  }
  return failures;
}

function readFiles() {
  return Object.fromEntries(
    Object.entries(paths).map(([key, relative]) => [
      key,
      fs.readFileSync(path.join(root, relative), "utf8"),
    ]),
  );
}

function selfTest() {
  const valid = readFiles();
  const plans = effectiveSuites();
  const baseline = check(valid, plans);
  if (baseline.length > 0) {
    throw new Error(`baseline invalid:\n${baseline.join("\n")}`);
  }
  const reversions = [
    ["picker", 'id: "stay"', 'id: "hotel"', 'id: "stay"'],
    [
      "create",
      'useFeatureFlag("STAY_VENUE_AUTHORING")',
      'useFeatureFlag("ALWAYS_ON")',
      "STAY_VENUE_AUTHORING",
    ],
    [
      "management",
      'venue.venueCategory === "stay"',
      "true",
      'venue.venueCategory === "stay"',
    ],
    // [TEST-MOD-APPROVED #4691] hotel-in-the-venue-layout reversions.
    ["management", "isStay={isStayVenue}", "", "isStay={isStayVenue}"],
    [
      "management",
      'import { VenueSuiteShell } from "../../../src/components/venue/host/LazyVenueSuites";',
      'import { StaySuiteShell, VenueSuiteShell } from "../../../src/components/venue/host/LazyVenueSuites";',
      "must not mount the retired StaySuiteShell",
    ],
    [
      "management",
      "!isWideDesktop && venueSelectModule !== null ? (",
      '!isWideDesktop && venue.venueCategory !== "stay" && venueSelectModule !== null ? (',
      "!isWideDesktop && venueSelectModule !== null ? (",
    ],
    [
      "readinessCard",
      'currency.data?.authority === "settlement"',
      "true",
      "settlement",
    ],
    ["readinessCard", "} else if (!isActive) {", "} else {", "} else if (!isActive) {"],
    [
      "readinessCard",
      'import { StayActionBar } from "./StayActionBar";',
      'import { StayActionBar } from "./StayActionBar";\nimport { VenueMenuModule } from "../venue/VenueMenuModule";',
      "StayReadinessCard.tsx must not import a venue screen",
    ],
    [
      "readinessCard",
      'label="Publish Stay"',
      'label={isActive ? "Stay is live" : "Publish Stay"}',
      "active Stay lifecycle honesty",
    ],
    ["rulesSettings", "Property type (optional)", "Property type", "Property type (optional)"],
    [
      "rulesSettings",
      'import { Button } from "../ui/Button";',
      'import { Button } from "../ui/Button";\nconst LazyVenueTypeAndFeaturesPanel = React.lazy(async () => ({ default: (await import("../venue/host/venueHostOwner")).VenueTypeAndFeaturesPanel }));',
      "Stay rules does not repeat Venue type and features",
    ],
    [
      "requestsTabs",
      'import { Tabs } from "../ui/Tabs";',
      'import { Tabs } from "../ui/Tabs";\nimport { VenueRequestsModule } from "../venue/features/requests/VenueRequestsModule";',
      "StayRequestsTabs.tsx must not import a venue screen",
    ],
    ["venueNav", 'const rooms = featureOn(features, "stays");', "const rooms = true;", 'const rooms = featureOn(features, "stays");'],
    [
      "venueNav",
      '["rooms", rooms],\n        ["offers", BUILT_MODULES.has("offers")],',
      '["offers", BUILT_MODULES.has("offers")],\n        ["rooms", rooms],',
      "Rooms must be first under Offers",
    ],
    ["venueNav", 'featureOn(input.features, "stays")', "false", "a hotel uses the feature layout"],
    ["venueNav", "input.hasRequestOffers === true || rooms,", "input.hasRequestOffers === true,", "Requests holds room requests"],
    [
      "venueNav",
      'const orders = featureOn(features, "menu") || featureOn(features, "table_ordering");',
      "const orders = true;",
      "Orders must stay behind Menu",
    ],
    [
      "venueShell",
      '<LazyStayInventoryManager key="rooms" brandId={brandId} venueId={venueId} mode="inventory" />',
      '<LazyStayInventoryManager key="rooms" brandId={brandId} venueId={venueId} mode="availability" />',
      'StayInventoryManager must render only for activeModule === "rooms" (mode="inventory")',
    ],
    [
      "venueShell",
      'const LazyStayReadiness = React.lazy(async () => {\n  return { default: (await loadVenueHostScreens()).StayReadiness };\n});',
      'const LazyStayReadiness = React.lazy(() => import("../stay/StayReadinessCard").then((m) => ({ default: m.StayReadiness })));',
      "only through loadVenueHostScreens",
    ],
    [
      "venueShell",
      'import { Tabs } from "../ui/Tabs";',
      'import { Tabs } from "../ui/Tabs";\nimport { StayInventoryManager } from "../stay/StayInventoryManager";',
      "only through loadVenueHostScreens",
    ],
    [
      "venueShell",
      "              <LazyStayReadiness",
      "              <LazyStayRequestsTabs venueId={venueId} showRooms showHire={false} hireRequests={null} />\n              <LazyStayReadiness",
      "StayRequestsTabs must render exactly 1",
    ],
    [
      "hostOwner",
      'export { StayReadiness } from "../../stay/StayReadinessCard";',
      "",
      "the Host venue owner must export StayReadiness",
    ],
    [
      "hostOwner",
      'export { VenueSuiteShell } from "../VenueSuiteShell";',
      'export { VenueSuiteShell } from "../VenueSuiteShell";\nexport { StaySuiteShell } from "../../stay/StaySuiteShell";',
      "must not export the retired StaySuiteShell",
    ],
    ["venueSettings", '{ key: "stay", label: "Stay rules" }', "", "Stay rules"],
    [
      "capabilityGate",
      'allowed.add("availability");\n  }\n  if (\n    capabilities.includes("stay.view_reservations")',
      'allowed.add("availability");\n    allowed.add("rooms");\n  }\n  if (\n    capabilities.includes("stay.view_reservations")',
      "Rooms has no staff capability",
    ],
    [
      "stayInventory",
      'import React',
      'import { VenueTablesModule } from "../venue/VenueTablesModule";\nimport React',
      "StayInventoryManager.tsx must not import a venue screen",
    ],
    [
      "stayReservations",
      'import React',
      'const LazyTables = React.lazy(() => import("../venue/VenueTablesModule"));\nimport React',
      "StayReservationsModule.tsx must not import a venue screen",
    ],
    [
      "stayStaffAvailability",
      'import React',
      'import { VenueAvailabilityModule } from "../venue/VenueAvailabilityModule";\nimport React',
      "StayStaffAvailabilityModule.tsx must not import a venue screen",
    ],
    [
      "picker",
      "Hotels, resorts and short stays",
      "Hotels, resorts & short stays",
      "Hotels, resorts and short stays",
    ],
    [
      "edge",
      'client.rpc("biz_publish_stay"',
      'client.rpc("biz_manage_stay_inventory"',
      "biz_publish_stay",
    ],
    [
      "migration",
      "public.pg_brand_can_collect",
      "true",
      "pg_brand_can_collect",
    ],
    [
      "migration",
      "price.currency_code = v_default_currency",
      "true",
      "price.currency_code",
    ],
    [
      "readiness",
      "settings !== null &&",
      "settings !== null &&\n    settings.property_kind !== null &&",
      "settings.property_kind !== null",
    ],
    [
      "migration",
      "OR char_length(pg_catalog.btrim(COALESCE(v_settings.summary, ''))) < 20",
      "OR v_settings.property_kind IS NULL\n     OR char_length(pg_catalog.btrim(COALESCE(v_settings.summary, ''))) < 20",
      "property_kind",
    ],
  ];
  for (const [key, from, to, expected] of reversions) {
    const broken = { ...valid, [key]: valid[key].replace(from, to) };
    if (!check(broken, plans).some((failure) => failure.includes(expected))) {
      throw new Error(`true-source reversion escaped: ${expected}`);
    }
  }
  for (const [label, mutate] of [
    ["delete", (rows) => rows.filter((row) => row.path !== paths.sqlTest)],
    ["duplicate", (rows) => [...rows, rows.find((row) => row.path === paths.sqlTest)]],
    ["wrong-profile", (rows) => rows.map((row) => row.path === paths.sqlTest ? { ...row, profile: "deno-1.46-stripe" } : row)],
  ]) {
    const brokenPlans = { ...plans, migrations: mutate(plans.migrations) };
    if (!check(valid, brokenPlans).some((failure) => failure.includes(paths.sqlTest))) {
      throw new Error(`effective-plan ${label} reversion escaped`);
    }
  }
  console.log(
    `issue-1424 Stay business authoring self-test: PASS (${reversions.length} reversions)`,
  );
}

if (process.argv.includes("--self-test")) {
  selfTest();
} else {
  const failures = check(readFiles());
  if (failures.length > 0) {
    console.error("I-1424-STAY-BUSINESS-AUTHORING violated:");
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
  }
  console.log(
    "I-1424-STAY-BUSINESS-AUTHORING: PASS (flag, shell, currency, publish, tests)",
  );
}
