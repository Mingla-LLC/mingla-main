/**
 * ORCH-1139 [stripe-connect-route-gate] — ROUTE-GATE CLOSURE invariant.
 *
 * Carries DRAFT invariant I-PROPOSED-1139-ROUTE-GATE-CLOSURE (flips ACTIVE at
 * CLOSE). Every top-level route under `mingla-business/app/` MUST be classified
 * into EXACTLY ONE bucket: gated-by-default, or one of the four exemption sets
 * (buyer / connect-seller / invite / bearer). A new route added to `app/` that is not
 * classified FAILS the build — converting "a new route silently inherits
 * redirect-to-sign-in" (the exact mechanism behind BOTH ORCH-1115 and ORCH-1139)
 * from a latent P0 into a CI failure.
 *
 * Mechanism:
 * 1. Enumerate top-level routes from the live `app/` dir: each `*.tsx`/`*.web.tsx`
 *    directly in `app/` (dedupe `.tsx`+`.web.tsx` pairs), plus each immediate
 *    SUBDIRECTORY (the dir name IS the route segment). Exclude Expo-router
 *    internals / dev-only files (`_layout`, `+html`, `+not-found`, `__styleguide`).
 * 2. Classify each route via membership in the actual exported constants:
 *    connect-exempt iff `/route` in SELF_AUTHENTICATING_CONNECT_ROUTE_PREFIXES,
 *    invite-exempt iff in INVITE_ACCEPT_ROUTE_PREFIXES, bearer-exempt iff it
 *    equals BEARER_TICKET_LINK_ROUTE_PREFIX, buyer-exempt iff `/route/` is in
 *    PUBLIC_BUYER_ROUTE_PREFIXES, else gated-default.
 * 3. Assert the live classification equals the SEEDED expected map (§5 inventory)
 *    AND every route lands in exactly one bucket.
 *
 * FAILS ON REVERT (T-C2): removing a connect prefix from the constant reclassifies
 * that route connect-exempt → gated-default, contradicting the expected map →
 * FAIL. Adding a new file to `app/` without seeding it here → the live
 * enumeration finds an unmapped route → FAIL. Restore → PASS.
 */

import { describe, expect, test } from "@jest/globals";
import fs from "node:fs";
import path from "node:path";

import {
  BEARER_TICKET_LINK_ROUTE_PREFIX,
  INVITE_ACCEPT_ROUTE_PREFIXES,
  PUBLIC_BUYER_ROUTE_PREFIXES,
  SELF_AUTHENTICATING_CONNECT_ROUTE_PREFIXES,
} from "../src/utils/coldLoadAuthGates";

// __dirname = mingla-business/__tests__ → up 1 = mingla-business.
const APP_DIR = path.resolve(__dirname, "..", "app");

// Expo-router internals + dev-only files that are NOT user-facing routes.
const NON_ROUTE_FILES = new Set([
  "_layout",
  "+html",
  "+not-found",
  "__styleguide",
  // #2180 — expo-router special, exactly like `+html` and `+not-found` above.
  // `app/+native-intent.tsx` exports a pure `redirectSystemPath` string function
  // that the router calls before any navigation state exists. It renders nothing
  // and is not addressable, so it has no auth gate to classify.
  "+native-intent",
]);

type Bucket =
  | "gated-default"
  | "buyer-exempt"
  | "connect-seller-exempt"
  | "invite-exempt"
  | "bearer-exempt";

// Strip the no-trailing-slash form of each prefix into a Set of bare segments.
const bareSet = (prefixes: readonly string[]): Set<string> =>
  new Set(
    prefixes.map((p) => (p.endsWith("/") && p.length > 1 ? p.slice(0, -1) : p)),
  );

const CONNECT = bareSet(SELF_AUTHENTICATING_CONNECT_ROUTE_PREFIXES);
const INVITE = bareSet(INVITE_ACCEPT_ROUTE_PREFIXES);
const BUYER = bareSet(PUBLIC_BUYER_ROUTE_PREFIXES);
const BEARER: Set<string> = new Set([BEARER_TICKET_LINK_ROUTE_PREFIX]);

const classify = (route: string): Bucket[] => {
  const p = `/${route}`;
  const buckets: Bucket[] = [];
  if (CONNECT.has(p)) buckets.push("connect-seller-exempt");
  if (INVITE.has(p)) buckets.push("invite-exempt");
  if (BEARER.has(p)) buckets.push("bearer-exempt");
  if (BUYER.has(p)) buckets.push("buyer-exempt");
  if (buckets.length === 0) buckets.push("gated-default");
  return buckets;
};

// Live enumeration of top-level routes.
const enumerateRoutes = (): string[] => {
  const entries = fs.readdirSync(APP_DIR, { withFileTypes: true });
  const routes = new Set<string>();
  for (const e of entries) {
    if (e.isDirectory()) {
      if (e.name === "__tests__") continue;
      routes.add(e.name);
      continue;
    }
    if (!e.isFile()) continue;
    const m = e.name.match(/^(.+?)(?:\.web)?\.tsx$/);
    if (!m) continue;
    const name = m[1];
    if (NON_ROUTE_FILES.has(name)) continue;
    routes.add(name);
  }
  return [...routes].sort();
};

// SEEDED expected classification — the verified §5 inventory at ORCH-1139 close.
// Buyer prefixes here are SINGLE-LETTER / short segments that ALSO appear as
// app/ subdirectories (e/ t/ b/ exp/ checkout/ checkout-trip/ checkout-experience/
// reserve/ o/ booking/) → those directories are the buyer-exempt routes.
const EXPECTED: Record<string, Bucket> = {
  // --- connect-seller-exempt (6) ---
  "connect-onboarding": "connect-seller-exempt",
  "connect-account-management": "connect-seller-exempt",
  "connect-partner-onboarding": "connect-seller-exempt",
  "connect-partner-account-management": "connect-seller-exempt",
  "connect-tax-registrations": "connect-seller-exempt",
  "stripe-onboarding-return": "connect-seller-exempt",
  // --- invite-exempt (3) ---
  "accept-brand-invitation": "invite-exempt",
  "accept-scanner-invitation": "invite-exempt",
  // [TEST-MOD-APPROVED #3872] signed-out promoter invitees must reach the
  // token landing before its explicit sign-in return path can authenticate.
  join: "invite-exempt",
  // --- buyer-exempt (11 — directory segments) ---
  e: "buyer-exempt",
  t: "buyer-exempt",
  b: "buyer-exempt",
  exp: "buyer-exempt",
  checkout: "buyer-exempt",
  "checkout-trip": "buyer-exempt",
  "checkout-experience": "buyer-exempt",
  reserve: "buyer-exempt",
  refund: "buyer-exempt",
  o: "buyer-exempt",
  // [TEST-MOD-APPROVED #4490] P2-6 /visit/<groupId>: a guest's venue booking and pass, in
  // PUBLIC_BUYER_ROUTE_PREFIXES ("/visit/"), token-authorized; buying never needs sign-in.
  visit: "buyer-exempt",
  // [TEST-MOD-APPROVED #4490] Explorer W1 /paid/visit and /paid/plan: the app payment
  // return page (no booking data, calls nothing), in PUBLIC_BUYER_ROUTE_PREFIXES ("/paid/").
  paid: "buyer-exempt",
  // [TEST-MOD-APPROVED #4490] spec 08 O1 /receipt/till/<paymentId>: a guest's Till receipt,
  // in PUBLIC_BUYER_ROUTE_PREFIXES ("/receipt/"), opened with its own token; no sign-in.
  receipt: "buyer-exempt",
  booking: "buyer-exempt",
  // [TEST-MOD-APPROVED #3645] `/pay/{token}` is the signed-out installment
  // handoff already governed by the exact public-buyer allowlist.
  pay: "buyer-exempt",
  // #4111 — /m/{token}, the signed-out guest's enquiry thread.
  m: "buyer-exempt",
  // #4514 — /form/{formId}#t=…, a brand form's link page (anonymous-tolerant;
  // the personal-link token rides the fragment). In PUBLIC_BUYER_ROUTE_PREFIXES.
  form: "buyer-exempt",
  // [TEST-MOD-APPROVED #3827] `/g/{token}` proves possession through its
  // bearer credential and must bypass both ambient-auth and buyer allowlists.
  g: "bearer-exempt",
  // --- gated-default (everything else) ---
  "(tabs)": "gated-default",
  account: "gated-default",
  ari: "gated-default",
  attendance: "gated-default",
  auth: "gated-default",
  brand: "gated-default",
  // #5023: the City report is a signed-in host's page, in no public, connect or invite set.
  "city-report": "gated-default",
  event: "gated-default",
  experience: "gated-default",
  // #3872 decision 1: the creator side lives in Explorer only; the Host app
  // has no top-level `creator` route any more.
  // [TEST-MOD-APPROVED ORCH-1403] — private listing Insights is an authenticated
  // route and is intentionally absent from every public/connect/invite exemption.
  insights: "gated-default",
  messages: "gated-default",
  partner: "gated-default",
  promoting: "gated-default",
  // #3660 — tokenless Accept/Decline for the signed-in invitee's own pending
  // invite (Home/Hub to-do). Requires auth; not in INVITE_ACCEPT (token deep
  // links stay on accept-brand-invitation / accept-scanner-invitation).
  "pending-brand-invite": "gated-default",
  recent: "gated-default",
  // [ORCH-1062 drift-update] The `app/rsvp` authed RSVP creator route
  // (create / [id]/{index,edit,guests,preview}; shipped ORCH-1355/#831,
  // mirrors `event`) was added to app/ but never seeded into this ORCH-1139
  // inventory. `/rsvp` is in NONE of the exempt prefix sets
  // (PUBLIC_BUYER / SELF_AUTHENTICATING_CONNECT / INVITE_ACCEPT), so it is
  // gated-default — proven from coldLoadAuthGates membership.
  rsvp: "gated-default",
  // [TEST-MOD #4847] S10: /setup/<token>, a host's "What we need" upload page, is token-authorized and web only
  // (coldLoadAuthGates PUBLIC_BUYER_ROUTE_PREFIXES), like the buyer pages.
  setup: "buyer-exempt",
  // [TEST-MOD #4847] B2/B3: /s/<code> (a host's setup page) and /u/<code> (a host's upload link) are code-authorized
  // and web only (coldLoadAuthGates PUBLIC_BUYER_ROUTE_PREFIXES), like /setup.
  s: "buyer-exempt",
  u: "buyer-exempt",
  // ORCH-1390 guest reservation lifecycle is authenticated and therefore
  // remains behind the root auth gate; public Stay discovery lives under /b/.
  stay: "gated-default",
  support: "gated-default",
  // #4255 W5 — Mingla team is signed-in and staff-gated (team_badge), not a
  // bottom tab and not public: in no exemption set, like messages and support.
  team: "gated-default",
  trip: "gated-default",
  venue: "gated-default",
  // [TEST-MOD-APPROVED #2830] — the native Website Studio return is an
  // authenticated handoff route and belongs to no public/connect/invite set.
  "website-return": "gated-default",
  index: "gated-default",
  notifications: "gated-default",
};

describe("ORCH-1139 T-C1 (closure) — every app/ route is classified into exactly one bucket", () => {
  const liveRoutes = enumerateRoutes();

  test("the live app/ route enumeration equals the seeded inventory (no unmapped route)", () => {
    expect(liveRoutes.sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  test.each(enumerateRoutes())(
    "%s is classified into EXACTLY ONE bucket, matching the expected map",
    (route) => {
      const buckets = classify(route);
      // Exactly one bucket — never double-counted across exemption sets.
      expect(buckets).toHaveLength(1);
      expect(EXPECTED[route]).toBeDefined();
      expect(buckets[0]).toBe(EXPECTED[route]);
    },
  );

  test("no route lives in two exemption sets simultaneously", () => {
    for (const route of liveRoutes) {
      const exemptHits = classify(route).filter((b) => b !== "gated-default");
      expect(exemptHits.length).toBeLessThanOrEqual(1);
    }
  });

  test("all 6 connect + 3 invite + 1 bearer exempt routes resolve to real classifications", () => {
    const connectRoutes = liveRoutes.filter(
      (r) => classify(r)[0] === "connect-seller-exempt",
    );
    const inviteRoutes = liveRoutes.filter(
      (r) => classify(r)[0] === "invite-exempt",
    );
    const bearerRoutes = liveRoutes.filter(
      (r) => classify(r)[0] === "bearer-exempt",
    );
    expect(connectRoutes.sort()).toEqual(
      [
        "connect-account-management",
        "connect-onboarding",
        "connect-partner-account-management",
        "connect-partner-onboarding",
        "connect-tax-registrations",
        "stripe-onboarding-return",
      ].sort(),
    );
    expect(inviteRoutes.sort()).toEqual(
      ["accept-brand-invitation", "accept-scanner-invitation", "join"].sort(),
    );
    expect(bearerRoutes).toEqual(["g"]);
  });
});
