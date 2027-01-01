#!/usr/bin/env node
// #2435 / #2148 Phase 1; #3643 additive registry. Fail-closed validator for the
// deterministic CI registry. The sealed bootstrap remains historical authority;
// issue-owned local descriptors extend one loader-derived effective registry.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
// [#2882] The ONE origin-pattern grammar. `select-phase3b-suites.mjs` has owned
// it since #2148 and its self-test already pins the contract that separates it
// from fnmatch and from GitHub's own filter syntax. A second matcher with
// different semantics is how a derived inventory gets published wrong twice, so
// routing, Phase 3B selection and this validator all bind to the same two
// functions. The import is circular (that module imports this one) and is safe:
// every binding either side reads is a hoisted function declaration, and neither
// module body touches the other's exports at evaluation time.
import { compileOriginPattern, parseOriginPattern } from "./select-phase3b-suites.mjs";
import { BOOTSTRAP_SHA256, loadEffectiveManifest, trustedRegistryViews } from "./load-manifest.mjs";
import { POSTGRES_WAVE, postgresAdditionalDatabaseName, postgresDatabaseName } from "./postgres-batch-contract.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(HERE, "../../..");
export const DEFAULT_MANIFEST = path.join(DEFAULT_ROOT, ".github/ci-batch/MANIFEST.json");
const LIVE_ORIGIN = /^(?:issue-|orch-|meta-).*\.ya?ml$/;
const ALLOWED_DISPOSITIONS = new Set([
  "batched-active",
  "shadow-active",
  "batched-historical",
  "full-suite-superset",
  "build-assertion-consumer",
  "database-special",
  "operational-excluded",
  "approved-retired",
  // [#2591] A live origin whose lane was folded into a shared capability
  // workflow. Distinct from batched-historical, which hardcodes ci-batch.yml as
  // the provider, and from every other value, which requires the origin file to
  // still exist. Here the origin file is GONE and the provider is a named
  // workflow that is not the origin's own. Nothing else in the set can say that
  // without lying about one of the two.
  "consolidated-provider",
]);
// [#2591] The nine migration-gated Postgres lanes folded into
// postgres-contract-suites.yml. Their workflow files are deleted; their
// legacyOrigins entries stay (legacyOrigins.length is pinned at 200 and entries
// are re-dispositioned, never removed).
const CONSOLIDATED_ORIGIN_PROVIDER = ".github/workflows/postgres-contract-suites.yml";
const LOCKED_ASSERTION_CAPABILITY_SHA256 = "bb9c0e598a08ab91d8714ec2db80100c8b4d966d980a3cc290c3bcad93990a3f";
const LOCKED_SHADOW_CAPABILITY_SHA256 = "335f4729ce53bebb8f1e6e9732cfb4e6fa58f900e9b7c831dbabe6a53cb2b80c";
const LOCKED_SHADOW_CONTRACT_SHA256 = "b54121cb297f466d1d4d0ed4fae467e5c895804898018b752aa8e191159e673c";
const LOCKED_PHASE3B_CONTRACT_SHA256 = "ed21e7fa388d9eb7ab66feb2f578c617d2b2d5977c7f954471003fc2522efb87";
const LOCKED_PHASE3C_CONTRACT_SHA256 = "4be7a18c0ebd8e44046925ed57fd60ef257f75a1ce375f6d883e6b4243bc8849";
const LOCKED_SETUP_PROFILES_SHA256 = "982809d5c0f79590410647543013b8bd71d40b1ae47d1ae4728761e1659adc47";
// [#2897] Suites registered AFTER the #2442 seal, declared by id in ONE place.
// Every count below is derived from this set rather than hand-typed, for the same
// reason #2591 gave for PROVIDERS_ADDED_SINCE_SEAL: two literals that must agree
// is how a number lands where two sides had said different things and auto-merged
// clean. An UNDECLARED extra suite is still red - the derived floor moves only
// when a name is added here, in the diff, on its own issue.
export const SUITES_ADDED_SINCE_SEAL = Object.freeze([
  { suite: "issue-2897-agent-guard-selftest", issue: 2897, steps: 1 },
]);
// [#3643] Phase 3D: lanes FOLDED into the batch after the seal. This is a
// different shape from SUITES_ADDED_SINCE_SEAL and must not be merged into it:
// an added suite brings a new origin with it, while a folded suite re-dispositions
// an origin that is already registered (its legacyOrigins row flips from
// database-special to batched-historical and its workflow file is deleted). So a
// folded suite moves the suite, capability and primary-host counts, and never the
// origin count. Every Phase 3D number below is derived from this one list.
//
// All twenty origins were recorded as `database-special` by the Phase 1
// generator, and that label was wrong: each one ran only Deno and/or plain
// `node --test`/`node <gate>`, with no Postgres, no install, no jest, no retry
// loop and no secrets. They are hosted as PRIMARY suites of two new
// deno-capable matrix classes, so no sealed Phase 3A/3B/3C contract, class or
// host vector moves.
export const PHASE3D_WAVE = "phase3d-fold-wave";
export const PHASE3D_HOSTS = Object.freeze([
  Object.freeze({
    class: "deno146-node20-noinstall",
    // 15 suites, ~2 min measured locally; the ceiling sits above the largest
    // single suite deadline (1500s) so a hung suite is reported, not killed.
    hostTimeoutMinutes: 45,
    primaryDeno: "1.46.x",
    profile: Object.freeze({
      runtime: Object.freeze({ name: "node+deno", nodeVersion: "20",
        deno: Object.freeze({ version: "1.46.x", action: "denoland/setup-deno@11b63cf76cfcafb4e43f97b6cad24d8e8438f62d" }) }),
      install: null,
      classes: Object.freeze(["deno146-node20-noinstall"]),
    }),
  }),
  Object.freeze({
    class: "deno2x-node22-noinstall",
    // 5 suites, ~1 min measured locally; same reasoning as above.
    hostTimeoutMinutes: 35,
    primaryDeno: "v2.x",
    profile: Object.freeze({
      runtime: Object.freeze({ name: "node+deno", nodeVersion: "22",
        deno: Object.freeze({ version: "v2.x", action: "denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed" }) }),
      install: null,
      classes: Object.freeze(["deno2x-node22-noinstall"]),
    }),
  }),
]);
export const SUITES_FOLDED_SINCE_SEAL = Object.freeze([
  Object.freeze({ suite: "issue-1002-campaign-builder-multi-destination-tests", issue: 1002, class: "deno146-node20-noinstall", steps: 2 }),
  Object.freeze({ suite: "issue-1014-free-publish-currency-tests", issue: 1014, class: "deno146-node20-noinstall", steps: 1 }),
  Object.freeze({ suite: "issue-1039-1043-theme-readback-rsvp-tests", issue: 1039, class: "deno146-node20-noinstall", steps: 1 }),
  Object.freeze({ suite: "issue-1184-video-phase-a-tests", issue: 1184, class: "deno146-node20-noinstall", steps: 3 }),
  Object.freeze({ suite: "issue-1185-reddit-video-tests", issue: 1185, class: "deno146-node20-noinstall", steps: 4 }),
  Object.freeze({ suite: "issue-1392-stay-activation-tests", issue: 1392, class: "deno146-node20-noinstall", steps: 12 }),
  Object.freeze({ suite: "issue-1456-edge-deploy-idempotency", issue: 1456, class: "deno2x-node22-noinstall", steps: 2 }),
  Object.freeze({ suite: "issue-1789-spots-print-menu-depth-tests", issue: 1789, class: "deno146-node20-noinstall", steps: 3 }),
  Object.freeze({ suite: "issue-1791-orders-queue-alerting-tests", issue: 1791, class: "deno146-node20-noinstall", steps: 3 }),
  Object.freeze({ suite: "issue-1792-waiter-mode-tests", issue: 1792, class: "deno146-node20-noinstall", steps: 1 }),
  Object.freeze({ suite: "issue-1979-ari-venue-ops", issue: 1979, class: "deno146-node20-noinstall", steps: 9 }),
  Object.freeze({ suite: "issue-2198-paystack-return-verify-tests", issue: 2198, class: "deno2x-node22-noinstall", steps: 6 }),
  Object.freeze({ suite: "issue-2240-email-app-link-tests", issue: 2240, class: "deno2x-node22-noinstall", steps: 13 }),
  Object.freeze({ suite: "issue-2347-wrong-day-pass", issue: 2347, class: "deno2x-node22-noinstall", steps: 10 }),
  Object.freeze({ suite: "issue-2418-bank-list-native-identity", issue: 2418, class: "deno2x-node22-noinstall", steps: 7 }),
  Object.freeze({ suite: "issue-989-campaign-builder-targeting-tests", issue: 989, class: "deno146-node20-noinstall", steps: 2 }),
  Object.freeze({ suite: "issue-992-campaign-builder-google-snap-targeting-tests", issue: 992, class: "deno146-node20-noinstall", steps: 2 }),
  Object.freeze({ suite: "issue-997-video-c-tests", issue: 997, class: "deno146-node20-noinstall", steps: 4 }),
  Object.freeze({ suite: "issue-997-video-d1-tests", issue: 997, class: "deno146-node20-noinstall", steps: 4 }),
  Object.freeze({ suite: "issue-997-video-d2-tests", issue: 997, class: "deno146-node20-noinstall", steps: 4 }),
]);
// [#3643] The Phase 3D seal. It binds every folded suite's identity, host,
// runtime, deadline, routing, file inventory, exact command capabilities and
// the digest of the workflow it replaced. A change to any of them is a reviewed
// re-seal of THIS constant; the Phase 3A/3B/3C seals are never touched by it.
// #4334: register the Google places migration and its PostgreSQL proofs, and point the issue-992 lane at the renamed server geocode helper.
const LOCKED_PHASE3D_CONTRACT_SHA256 = "96c929094dbff13ee3549f562a10567c8c9ee11f5fb191a11c9cbc9e081135cc";
// [#4420] Reviewed heap raise, approved by Seth on #4420. ts-jest type-checks
// every file it transforms, and on these jest steps that program outgrew the
// runner's ~2 GB default V8 heap ("JavaScript heap out of memory", exit 134).
// Only these exact assertion commands get the one literal below; nothing reads
// it from the job, the registry or a step, and no other step's env changes.
// validateHeapRaisedCommands pins that every id names a real jest step.
export const HEAP_RAISED_ENV = Object.freeze({ NODE_OPTIONS: "--max-old-space-size=4096" });
export const HEAP_RAISED_COMMAND_IDS = Object.freeze([
  "assert:issue-948-w2-bank-route-web-tests:01",
  "assert:orch-1404-invite-error-recovery-tests:01",
  "assert:issue-2399-multiday-picker-ticket-box:01",
  "assert:issue-1985-ari-task-state:06",
  "assert:issue-1972-ari-event-lifecycle:03",
  "assert:issue-1973-ari-experience-lifecycle:02",
  "assert:issue-1974-ari-ticket-pricing:04",
  "assert:issue-1995-contact-book-blast:25",
  "assert:issue-1995-contact-book-blast:26",
  "assert:issue-1995-contact-book-blast:27",
  "assert:issue-1421-venue-organic-insights-tests:02",
  "assert:issue-873-guest-status-roster-tests:02",
  "assert:issue-873-guest-status-roster-tests:03",
  "assert:issue-873-guest-status-roster-tests:04",
  "assert:issue-873-guest-status-roster-tests:05",
  "assert:issue-1902-public-event-lifecycle-tests:03",
]);
// A heap-raised step may carry no env except this one reviewed literal, which
// the runner already admits for jest steps (allowNodePath).
const HEAP_RAISED_ALLOWED_STEP_ENV = JSON.stringify({ NODE_PATH: "./node_modules" });
// [#4420] The raise reaches every plain mingla-business jest step, not only the
// ids above (the ones first seen running out of memory): those lanes sit near
// the 2 GB default on main too, and one-by-one listing kept missing the next.
// A step qualifies when it runs mingla-business jest or tsc: from that cwd, a script
// that calls `npx jest` / `npm test` / `npx tsc`, or a script that `cd mingla-business` and
// then calls one of those. Any other step (no business jest, children, or any
// other env) never gets it.
// [#3643] `npx --no-install jest` is the same jest, and `(cd mingla-business && ...)`
// is the same cd in a subshell: #1857's Edge-contracts step uses both forms, so
// the raise missed it and that jest run died at the 2 GB default on main.
const BUSINESS_JEST_RUN = /\b(?:npx (?:--no-install )?jest|npm (?:run )?test|npx (?:--no-install )?tsc)\b/;
const BUSINESS_JEST_AFTER_CD = /(?:^|\n|&&\s*|;\s*|\(\s*)cd mingla-business\b[\s\S]*\b(?:npx (?:--no-install )?jest|npm (?:run )?test|npx (?:--no-install )?tsc)\b/;
export function isHeapRaisedStep(step) {
  if (!step || step.children || typeof step.run !== "string") return false;
  const runsBusinessJest = (step.cwd === "mingla-business" && BUSINESS_JEST_RUN.test(step.run))
    || BUSINESS_JEST_AFTER_CD.test(step.run);
  if (!runsBusinessJest) return false;
  return !step.env || JSON.stringify(step.env) === HEAP_RAISED_ALLOWED_STEP_ENV;
}
// [#3643] The exact inert literal environment the folded origins set on a step,
// byte for byte, keyed by the command that carries it. #2198's two Paystack maps
// are test-mode strings that only satisfy env-presence guards at import time
// (every call is stubbed); #2240's flag opts its live-destination test in.
// No other folded step may carry env.
const PHASE3D_AUTHORISED_ENV = Object.freeze({
  "assert:issue-2198-paystack-return-verify-tests:03": Object.freeze({
    SUPABASE_URL: "https://example-test.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key-not-real",
    PAYSTACK_MODE: "test",
    PAYSTACK_SECRET_KEY_TEST: "sk_test_issue2198_return_secret",
  }),
  "assert:issue-2198-paystack-return-verify-tests:04": Object.freeze({
    SUPABASE_URL: "https://example-test.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key-not-real",
  }),
  "assert:issue-2198-paystack-return-verify-tests:06": Object.freeze({
    SUPABASE_URL: "https://example-test.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key-not-real",
    PAYSTACK_MODE: "test",
    PAYSTACK_SECRET_KEY_TEST: "sk_test_issue2198_sibling_secret",
  }),
  "assert:issue-2240-email-app-link-tests:13": Object.freeze({
    ISSUE_2240_LIVE: "1",
  }),
});
// [#3643] The four folded origins that hold a provider record. Each transitions
// retained-live-provider -> batched-provider and is carried, unchanged, into the
// provider-seal reconstruction exactly as the Phase 3B/3C records are.
const PHASE3D_PROVIDER_NAMES = new Set([
  "issue-1014-free-publish-currency-tests.yml",
  "issue-1184-video-phase-a-tests.yml",
  "issue-2198-paystack-return-verify-tests.yml",
  "issue-2418-bank-list-native-identity.yml",
]);
const PHASE3D_SUITE_IDS = new Set(SUITES_FOLDED_SINCE_SEAL.map((item) => item.suite));
const PHASE3D_HOST_CLASSES = new Set(PHASE3D_HOSTS.map((host) => host.class));
const FOLDED_STEPS = SUITES_FOLDED_SINCE_SEAL.reduce((sum, item) => sum + item.steps, 0);
// #3643 Phase 3E owns a separate lock from frozen Phase 3B/3C/3D. The first
// wave is deliberately declared here before measurement; later waves extend
// this declaration without changing any earlier-wave seal.
export const PHASE3E_HOSTS = Object.freeze([
  Object.freeze({ class: "postgres17-deno2-node20-noinstall", hostTimeoutMinutes: 180, primaryDeno: "v2.x", profile: Object.freeze({"runtime":{"name":"node+deno","nodeVersion":"20","deno":{"version":"v2.x","action":"denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed"}},"installs":[{"cwd":"mingla-business","invocation":{"kind":"argv","command":"npm","argv":["ci"]}},{"cwd":"mingla-admin","invocation":{"kind":"argv","command":"npm","argv":["ci"]}}],"classes":["postgres17-deno2-node20-noinstall"]}) }),
  Object.freeze({ class: "postgres17-deno2714-node20-noinstall", hostTimeoutMinutes: 180, primaryDeno: "v2.7.14", profile: Object.freeze({"runtime":{"name":"node+deno","nodeVersion":"20","deno":{"version":"v2.7.14","action":"denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed"}},"install":null,"classes":["postgres17-deno2714-node20-noinstall"]}) }),
  Object.freeze({ class: "postgres17-deno146-node22-noinstall", hostTimeoutMinutes: 180, primaryDeno: "1.46.x", profile: Object.freeze({"runtime":{"name":"node+deno","nodeVersion":"22","deno":{"version":"1.46.x","action":"denoland/setup-deno@11b63cf76cfcafb4e43f97b6cad24d8e8438f62d"}},"installs":[{"cwd":"mingla-business","invocation":{"kind":"argv","command":"npm","argv":["ci","--ignore-scripts"]}},{"cwd":"app-mobile","invocation":{"kind":"argv","command":"npm","argv":["ci","--ignore-scripts"]}}],"classes":["postgres17-deno146-node22-noinstall"]}) }),
  Object.freeze({ class: "postgres17-deno295-node20-cli2982", hostTimeoutMinutes: 180, primaryDeno: "v2.9.5", primarySupabase: "2.98.2", profile: Object.freeze({"runtime":{"name":"node+deno","nodeVersion":"20","deno":{"version":"v2.9.5","action":"denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed"}},"install":null,"classes":["postgres17-deno295-node20-cli2982"]}) }),
  Object.freeze({ class: "postgres17-node20-noinstall", hostTimeoutMinutes: 180, primaryDeno: "", profile: Object.freeze({"runtime":{"name":"node","version":"20"},"install":{"cwd":"mingla-business","invocation":{"kind":"argv","command":"npm","argv":["ci"]}},"classes":["postgres17-node20-noinstall"]}) }),
  Object.freeze({ class: "postgres17-deno295-node20-noinstall", hostTimeoutMinutes: 180, primaryDeno: "v2.9.5", profile: Object.freeze({"runtime":{"name":"node+deno","nodeVersion":"20","deno":{"version":"v2.9.5","action":"denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed"}},"install":{"cwd":"mingla-business","invocation":{"kind":"argv","command":"npm","argv":["ci"]}},"classes":["postgres17-deno295-node20-noinstall"]}) }),
  Object.freeze({ class: "postgres17-deno295-node20-pre1857", hostTimeoutMinutes: 180, primaryDeno: "v2.9.5", profile: Object.freeze({"runtime":{"name":"node+deno","nodeVersion":"20","deno":{"version":"v2.9.5","action":"denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed"}},"install":{"cwd":"mingla-business","invocation":{"kind":"argv","command":"npm","argv":["ci"]}},"classes":["postgres17-deno295-node20-pre1857"]}) }),
  Object.freeze({ class: "postgres17-deno2-node22-noinstall", hostTimeoutMinutes: 180, primaryDeno: "v2.x", profile: Object.freeze({"runtime":{"name":"node+deno","nodeVersion":"22","deno":{"version":"v2.x","action":"denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed"}},"installs":[{"cwd":"mingla-business","invocation":{"kind":"argv","command":"npm","argv":["ci"]}},{"cwd":"app-mobile","invocation":{"kind":"argv","command":"npm","argv":["ci"]}}],"classes":["postgres17-deno2-node22-noinstall"],"toolExposures":[{"id":"tool:postgres17-deno2-node22-noinstall:jest-29.7.0","providerCwd":"mingla-business","consumerCwd":"app-mobile","packageName":"jest","executableName":"jest","version":"29.7.0","providerPackage":"mingla-business/node_modules/jest/package.json","providerExecutable":"mingla-business/node_modules/jest/bin/jest.js","consumerPackageLink":"app-mobile/node_modules/jest","consumerPackageLinkTarget":"../../mingla-business/node_modules/jest","consumerBinLink":"app-mobile/node_modules/.bin/jest","consumerBinLinkTarget":"../jest/bin/jest.js","authorityLock":"mingla-business/package-lock.json","authorityKey":"node_modules/jest"}]}) }),
  Object.freeze({ class: "postgres17-deno2-node22-foundation2060", hostTimeoutMinutes: 180, primaryDeno: "v2.x", profile: Object.freeze({"runtime":{"name":"node+deno","nodeVersion":"22","deno":{"version":"v2.x","action":"denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed"}},"install":{"cwd":"mingla-business","invocation":{"kind":"argv","command":"npm","argv":["ci"]}},"classes":["postgres17-deno2-node22-foundation2060"]}) }),
  Object.freeze({ class: "postgres17-deno2-node22-pre1931", hostTimeoutMinutes: 120, primaryDeno: "v2.x", profile: Object.freeze({"runtime":{"name":"node+deno","nodeVersion":"22","deno":{"version":"v2.x","action":"denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed"}},"install":null,"classes":["postgres17-deno2-node22-pre1931"]}) }),
  Object.freeze({ class: "postgres17-deno146-node20-dualdb", hostTimeoutMinutes: 180, primaryDeno: "1.46.x", profile: Object.freeze({"runtime":{"name":"node+deno","nodeVersion":"20","deno":{"version":"1.46.x","action":"denoland/setup-deno@11b63cf76cfcafb4e43f97b6cad24d8e8438f62d"}},"install":{"cwd":"mingla-business","invocation":{"kind":"argv","command":"npm","argv":["ci","--ignore-scripts"]}},"classes":["postgres17-deno146-node20-dualdb"]}) }),
  Object.freeze({ class: "postgres17-deno146-node20-noinstall", hostTimeoutMinutes: 180, primaryDeno: "1.46.x", profile: Object.freeze({"runtime":{"name":"node+deno","nodeVersion":"20","deno":{"version":"1.46.x","action":"denoland/setup-deno@11b63cf76cfcafb4e43f97b6cad24d8e8438f62d"}},"install":null,"classes":["postgres17-deno146-node20-noinstall"]}) }),
  Object.freeze({ class: "postgres17-deno2-node20-pre2117", hostTimeoutMinutes: 120, primaryDeno: "v2.x", profile: Object.freeze({"runtime":{"name":"node+deno","nodeVersion":"20","deno":{"version":"v2.x","action":"denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed"}},"install":null,"classes":["postgres17-deno2-node20-pre2117"]}) }),
  Object.freeze({ class: "postgres17-node22-noinstall", hostTimeoutMinutes: 180, primaryDeno: "", profile: Object.freeze({"runtime":{"name":"node","version":"22"},"install":{"cwd":"mingla-business","invocation":{"kind":"argv","command":"npm","argv":["ci"]}},"classes":["postgres17-node22-noinstall"]}) }),
]);
export const SUITES_FOLDED_IN_POSTGRES_WAVE = Object.freeze([
  Object.freeze({ suite: "issue-1406-customer-patterns-performance-tests", issue: 1406, class: "postgres17-deno2-node20-noinstall", steps: 1 }),
  Object.freeze({ suite: "issue-1858-explicit-brand-export-tests", issue: 1858, class: "postgres17-deno2-node20-noinstall", steps: 3 }),
  Object.freeze({ suite: "issue-2160-tester-adversarial-tests", issue: 2160, class: "postgres17-deno2-node20-noinstall", steps: 3 }),
  Object.freeze({ suite: "issue-2168-revocation-refund-handoff-tests", issue: 2168, class: "postgres17-deno2-node20-noinstall", steps: 2 }),
  Object.freeze({ suite: "issue-2269-verified-phone-claim-tests", issue: 2269, class: "postgres17-deno2-node20-noinstall", steps: 8 }),
  Object.freeze({ suite: "issue-875-customer-patterns-tests", issue: 875, class: "postgres17-deno2-node20-noinstall", steps: 1 }),
  Object.freeze({ suite: "issue-1447-rsvp-admission-tests", issue: 1447, class: "postgres17-deno2714-node20-noinstall", steps: 10 }),
  Object.freeze({ suite: "issue-1529-notification-country-code-tests", issue: 1529, class: "postgres17-deno2714-node20-noinstall", steps: 10 }),
  Object.freeze({ suite: "issue-1719-unified-sharing", issue: 1719, class: "postgres17-deno146-node22-noinstall", steps: 27 }),
  Object.freeze({ suite: "issue-1773-reservation-stay-ingest-tests", issue: 1773, class: "postgres17-deno295-node20-cli2982", steps: 5 }),
  Object.freeze({ suite: "issue-1774-people-page-tests", issue: 1774, class: "postgres17-node20-noinstall", steps: 2 }),
  Object.freeze({ suite: "issue-1775-csv-contact-import-tests", issue: 1775, class: "postgres17-deno295-node20-noinstall", steps: 6 }),
  Object.freeze({ suite: "issue-1857-phone-country-authority-tests", issue: 1857, class: "postgres17-deno295-node20-pre1857", steps: 7 }),
  Object.freeze({ suite: "issue-1902-rsvp-backend-safety-tests", issue: 1902, class: "postgres17-deno2714-node20-noinstall", steps: 10 }),
  Object.freeze({ suite: "issue-1929-hidden-direct-checkout-tests", issue: 1929, class: "postgres17-deno2-node22-noinstall", steps: 7 }),
  Object.freeze({ suite: "issue-1931-private-event-access", issue: 1931, class: "postgres17-deno2-node22-pre1931", steps: 17 }),
  Object.freeze({ suite: "issue-1972-ari-event-lifecycle", issue: 1972, class: "postgres17-deno2-node20-noinstall", steps: 4 }),
  Object.freeze({ suite: "issue-1973-ari-experience-lifecycle", issue: 1973, class: "postgres17-deno2-node20-noinstall", steps: 3 }),
  Object.freeze({ suite: "issue-1974-ari-ticket-pricing", issue: 1974, class: "postgres17-deno2-node20-noinstall", steps: 4 }),
  Object.freeze({ suite: "issue-1985-ari-task-state", issue: 1985, class: "postgres17-deno146-node20-dualdb", steps: 7 }),
  Object.freeze({ suite: "issue-1995-contact-book-blast", issue: 1995, class: "postgres17-deno2-node20-noinstall", steps: 28 }),
  Object.freeze({ suite: "issue-2009-published-event-visibility", issue: 2009, class: "postgres17-deno146-node20-noinstall", steps: 19 }),
  Object.freeze({ suite: "issue-2015-app-network-bindings", issue: 2015, class: "postgres17-deno2-node20-noinstall", steps: 9 }),
  Object.freeze({ suite: "issue-2060-ari-reliability", issue: 2060, class: "postgres17-deno2-node22-foundation2060", steps: 6 }),
  Object.freeze({ suite: "issue-2063-ari-brand-management", issue: 2063, class: "postgres17-deno146-node22-noinstall", steps: 6 }),
  Object.freeze({ suite: "issue-2117-offering-visibility-gate-tests", issue: 2117, class: "postgres17-deno2-node20-pre2117", steps: 14 }),
  Object.freeze({ suite: "issue-2150-free-resubmit-idempotent-tests", issue: 2150, class: "postgres17-deno2-node20-noinstall", steps: 10 }),
  Object.freeze({ suite: "issue-2160-multiday-multiselect-tests", issue: 2160, class: "postgres17-deno2-node20-noinstall", steps: 26 }),
  Object.freeze({ suite: "issue-2217-confirmation-app-cta-tests", issue: 2217, class: "postgres17-deno2-node20-noinstall", steps: 8 }),
  Object.freeze({ suite: "issue-2267-marketing-tenancy", issue: 2267, class: "postgres17-node20-noinstall", steps: 3 }),
  Object.freeze({ suite: "issue-2323-free-order-claim-and-cta-tests", issue: 2323, class: "postgres17-node20-noinstall", steps: 6 }),
  Object.freeze({ suite: "issue-2333-online-event-publish", issue: 2333, class: "postgres17-node20-noinstall", steps: 6 }),
  Object.freeze({ suite: "issue-2353-format-truth-and-edit-grant", issue: 2353, class: "postgres17-node20-noinstall", steps: 8 }),
  Object.freeze({ suite: "issue-871-attendance-entitlement-tests", issue: 871, class: "postgres17-deno2-node22-noinstall", steps: 15 }),
  Object.freeze({ suite: "issue-1020-discover-geo-fallback-tests", issue: 1020, class: "postgres17-deno146-node20-noinstall", steps: 3 }),
  Object.freeze({ suite: "issue-1175-paystack-refunds-tests", issue: 1175, class: "postgres17-deno2-node20-noinstall", steps: 5 }),
  Object.freeze({ suite: "issue-1179-cancel-refund-fanout-tests", issue: 1179, class: "postgres17-deno2-node20-noinstall", steps: 4 }),
  Object.freeze({ suite: "issue-1403-listing-insights-tests", issue: 1403, class: "postgres17-node20-noinstall", steps: 20 }),
  Object.freeze({ suite: "issue-1421-venue-organic-insights-tests", issue: 1421, class: "postgres17-deno2-node20-noinstall", steps: 8 }),
  Object.freeze({ suite: "issue-1463-permitted-staff-venue-submit-tests", issue: 1463, class: "postgres17-deno2-node22-noinstall", steps: 3 }),
  Object.freeze({ suite: "issue-1469-stay-authoring-permissions", issue: 1469, class: "postgres17-node22-noinstall", steps: 3 }),
  Object.freeze({ suite: "issue-1614-onconflict-arbiter-audit", issue: 1614, class: "postgres17-deno2-node22-noinstall", steps: 7 }),
  Object.freeze({ suite: "issue-1810-guest-roster-export-compat-tests", issue: 1810, class: "postgres17-node20-noinstall", steps: 2 }),
  Object.freeze({ suite: "issue-1812-brand-people-export-search-tests", issue: 1812, class: "postgres17-node20-noinstall", steps: 1 }),
  Object.freeze({ suite: "issue-2101-named-buyer-checkout-tests", issue: 2101, class: "postgres17-deno2-node22-noinstall", steps: 8 }),
  Object.freeze({ suite: "issue-2136-free-checkout-contract-tests", issue: 2136, class: "postgres17-deno2-node20-noinstall", steps: 5 }),
  Object.freeze({ suite: "issue-2393-valid-marketing-test-fixtures", issue: 2393, class: "postgres17-node20-noinstall", steps: 4 }),
  Object.freeze({ suite: "issue-873-guest-status-roster-tests", issue: 873, class: "postgres17-deno2-node20-noinstall", steps: 13 }),
]);
const PHASE3E_SUITE_IDS = new Set(SUITES_FOLDED_IN_POSTGRES_WAVE.map((item) => item.suite));
const PHASE3E_HOST_CLASSES = new Set(PHASE3E_HOSTS.map((host) => host.class));
const PHASE3E_STEPS = SUITES_FOLDED_IN_POSTGRES_WAVE.reduce((sum, item) => sum + item.steps, 0);
const SEALED_SUITES = 84;
const SEALED_CAPABILITIES = 240;
const SEALED_ORIGINS = 200;
const SEALED_PRIMARY_HOSTS = 55;
const EXPECTED_SUITES = SEALED_SUITES + SUITES_ADDED_SINCE_SEAL.length + SUITES_FOLDED_SINCE_SEAL.length + SUITES_FOLDED_IN_POSTGRES_WAVE.length;
const EXPECTED_ORIGINS = SEALED_ORIGINS + SUITES_ADDED_SINCE_SEAL.length;
const EXPECTED_PRIMARY_HOSTS = SEALED_PRIMARY_HOSTS + SUITES_ADDED_SINCE_SEAL.length + SUITES_FOLDED_SINCE_SEAL.length + SUITES_FOLDED_IN_POSTGRES_WAVE.length;
const EXPECTED_CAPABILITIES = SEALED_CAPABILITIES
  + SUITES_ADDED_SINCE_SEAL.reduce((sum, item) => sum + item.steps, 0) + FOLDED_STEPS + PHASE3E_STEPS;

/**
 * [#3643] THE Phase 3D seal input, exported so the registry author and the
 * validator cannot compute it two different ways.
 */
export function phase3dContractRows(manifest) {
  const capabilities = manifest.commandCapabilities?.commands || [];
  const origins = manifest.legacyOrigins || [];
  return (manifest.suites || []).filter((suite) => suite.migrationWave === PHASE3D_WAVE).map((suite) => ({
    id: suite.id, origin: suite.origin, class: suite.class, lifecycle: suite.lifecycle, ownerIssue: suite.ownerIssue,
    runtime: suite.runtime, setupProfile: suite.setupProfile, timeoutSeconds: suite.timeoutSeconds,
    originPaths: suite.originPaths, expectedFiles: suite.expectedFiles,
    steps: (suite.steps || []).map((step) => ({ name: step.name, cwd: step.cwd, run: step.run, env: step.env || null, commandId: step.commandId })),
    capabilities: capabilities.filter((capability) => capability.suiteId === suite.id),
    workflowSha256: origins.find((item) => `.github/workflows/${item.stem}.${item.extension}` === suite.origin)?.workflowMetadata?.sourceSha256 ?? null,
  }));
}

export function phase3dContractDigest(manifest) {
  return crypto.createHash("sha256").update(JSON.stringify(phase3dContractRows(manifest))).digest("hex");
}
// [TEST-MOD-APPROVED #3643] Final 48-suite Phase 3E command/runtime/routing seal.
// #3643: include the two insights lanes' pre-fold live-provider routing scopes.
// #2829/#3645: register the new Sites and installment migration/test inputs
// selected by the three preserved full-history replay commands.
// #3872: register the Ari census prerequisite repair and its executable proofs
// selected by those same preserved replay commands, while the deliberately
// filtered pre-#1931 replay excludes the exact repair beside both censuses.
// #4137: register the four Blog migrations and both declared PostgreSQL suites
// selected by those same full-history replay commands, with exact-filename
// exclusions for the deliberately pre-#1931 historical replay.
// #1318: register the VAT migration selected by the same full-history replay
// commands on top of the #4137 Blog additions.
// #2829 / #3872: register the two activation migrations selected by those
// replay commands on top of the #4137 Blog and #1318 VAT additions, and keep
// #3872 out of the deliberately pre-foundation #1931 replay by exact filename.
// #4037: register the Home Pulse lifetime-sales and analytics listing-type
// migrations and their proofs selected by the preserved replay commands.
// #4173: register the Brand group roster migration and its declared local
// PostgreSQL proof selected by the same preserved replay commands.
// #4174: register the Explorer internal-brand isolation migration and its
// declared local PostgreSQL proof selected by those replay commands, with
// exact exclusions beside #4073 in the filtered historical replays.
// #4179: register the Feature Guide reconciliation migration and its declared
// PostgreSQL and structural proofs in the same preserved inventories.
// #4179: register the explicit JSON-null repair and its two proofs in those
// same inventories so every preserved selector remains exact.
// #4182 / #4187 / #4188: register the Local/Creator lifecycle, Admin
// program-chat, and Stay staff-reservation migrations plus their declared
// PostgreSQL proofs in the same inventories without changing any command.
// #3355: register Ari's improvement-system migration and its declared proof in
// the same inventories, with its exact exclusion from the pre-#1931 replay.
// #3281: register PR7 public schedule-card migrations and structural proofs in
// the same inventories, with exact exclusions from the pre-#1931 replay.
// #3281: register PR8 door scan day-label migration in the three preserved
// full-history inventories (1857/1931/2117).
// #3281: register PR9 cancel-date migration in the same inventories.
// #3281: register PR10 byDate quantities migration in the same inventories.
// #4202 / #4203: register the retained-purchase and hidden-event read migration
// plus its declared PostgreSQL proof in those same inventories.
// #3281 / #3645: register the terminal by-date + Paystack finalizer re-emit,
// including its exact exclusions from the filtered historical replays.
// #3281: register the production-order repair and its proofs the same way.
// #4202: register the Explorer phone-identity release migration in the three
// preserved full-history inventories; the existing #4202/#4203 PostgreSQL
// suite owns its executable proof.
// #4202: register the Local audit-row auth detach in the same inventories;
// its local PostgreSQL suite proves deletion plus immutable evidence retention.
// #4202: register the GoTrue pending-phone sentinel repair in those inventories;
// the existing phone-release suite proves its executable representation contract.
// #4202: register retained shared-identity event-chat repair in the same three
// inventories; the existing #4202/#4203 suite owns its executable proof.
// #4216: re-seal after the Creator rights migration and its declared proof
// entered the full-history inventories, plus its exact-file exclusion from
// the deliberately pre-#1931 replay that has no Creator/gig schema.
// #3281: register the per-date maximum migration the same way.
// #3281: register the day-limited tickets migration and its proof the same way.
// #3281: register the door active date migration the same way.
// #4226: register the ticket buyer people migration and its proof the same way.
// #3281: register the Extras schema migration the same way.
// #4226: register the host contacts people migration and its proof the same way;
// the #1995 blast suite now watches packages/brand-rendering/emailFooter.ts.
// #3281: register the webhook fee migration the same way.
// #3281: register the Extras checkout migration and its proof the same way.
// #3355 / #2830: register the renumbered #3355 and #2830 migrations and their
// proofs the same way, plus the exact-file exclusion of brand readiness,
// paid-tier terms and event seed truth from the deliberately pre-#1931 replay.
// #3355: the Ari flow runs migration joins that exact-file exclusion.
// #3281: register the Extras authoring migration and its proof the same way.
// #3281: register the public Extras migration and its proof the same way.
// #3355: register the Ari flow engine flag migration and its proof the same way.
// #4238: register the list-audience migration, its proof and the tester's adversarial proof the same way.
// #4250: register the profiles admin-flag drop, its proof and its adversarial proof the same way.
// #3281: register the Explorer buyable-date migration and its proof the same way.
// #4251: register the going-RSVPs cover type migration and its proof the same way.
// #4256: register the no-auto-promo-cards migration the same way.
// #4255: register the admin access and Work closed-range migrations the same way.
// #3281: register the fast Explorer listing rule migration and its proof the same way.
// #3281: register the per-date Explorer listing rule migration and its proof the same way.
// #4261: register the friend-share, plan, place-vote, referral and repin migrations.
// #4261: register the friend-request decline fix migration and its proof the same way.
// #3682: register the follow closeout migrations (waves 1-3) and their proofs the same way.
// #3682: register the tester send-time switch migration and adversarial proofs the same way.
// #3682: the roster suite runs the closeout subject and empty-roster proofs.
// #3281: register the Discover card price and bookable experiences migration (20280402004265) and its proof the same way.
// #4273: register the Invite step sources-and-methods migration and its proofs the same way.
// #4273: register the Blast combined-audience migration and its proofs the same way.
// #4273: register the tester adversarial proofs the same way.
// #4273: register the rework proofs the same way.
// #4261: renumber the #4261 migrations after #3682, then after #4265 and #4270, before #4273 (20280403034261-20280403084261).
// #4273: register the tester retest proofs the same way.
// #4273: register the segment-count proofs the same way.
// #3281: register the door extras migration and test
// #3281: register the private link dates migration and test
// #3281: skip the private link dates migration on the pre-feature lanes
// #3281: skip the private link dates migration on the pre-feature lanes
// #4275: register the signal batch and cron stagger migrations and their proofs the same way.
// #4283: register the accept single-member-row migration and its proofs
// #4276: register the place-pipeline migrations and their proofs.
// #4271: the door pay migration and its proof join the preserved inventories, and the
// migration joins the pre-#1931 replay's exact-file exclusion (#2492).
// #4271: register the tester adversarial PostgreSQL proof the same way.
// #4271: register the rework implementor PostgreSQL proof the same way.
// #4271: register the Apple build PostgreSQL proof the same way.
// #4271: register the final tester PostgreSQL proof the same way.
// #4271: re-sealed after merging origin/main (#4261/#4273/#4275/#4276/#4283/#2830 rows kept beside the #4271 rows).
// #3645: register the stay flat-net migration the same way.
// #4271: register the resumable stuck-refund tester PostgreSQL proof (PR #4303).
// #4271: PR #4303 rework renamed the migration and both proofs (failed-refund guard).
// #4276: re-sealed after merging origin/main (#4271/#2830 rows kept beside the #4276 rows).
// #4294: the Mingla connector migration and its proof join the preserved inventories, and the
// migration joins the pre-#1931 replay's exact-file exclusion (#2492).
// #4294: re-sealed after the connector's tester PostgreSQL proof joined the pre-#1931 template suites' inventories.
// #4294: re-sealed after merging origin/main (#4303 and #4296 rows kept beside the #4294 rows).
// #4273: register the buyer/follower auto opt-in, honest-quote and account-opt-out migrations and their proofs.
// #4270: register the brand plan migrations (20280427004270-20280427024270) and their proofs the same way.
// #3645: register the unpaid-release-holds migration and its PostgreSQL proof the same way.
// #4294: the company sign-in migration and its proof join the preserved inventories, and the
// migration joins the pre-#1931 replay's exact-file exclusion.
// #4294 (tester): the company sign-in tester proof joins the preserved inventories.
// #4271: register the tap buyer-name migration and its PostgreSQL proofs the same way.
// #4271: the tap buyer-name migration joins the pre-#1931 replay's exact-file exclusion beside door pay.
// #3645: register the sell-and-publish integrity migration, its PostgreSQL proof and its re-emit guard.
// #3645: the sell-and-publish migration joins the pre-#1931 and pre-#2117 replay skip lists by exact filename.
// #4304: register the Brand group live migration and its PostgreSQL proof the same way.
// #4270 W7: register the admin Brand group inbox suites; migration 20280502004270; re-sealed after merging origin/main (#4322).
// #4273 polish: register the sent-previews migration, its PostgreSQL proofs (implementor + tester) and the campaign-screen render proof.
// #1023: register the theme migrations (20280430001023, 20280430011023) and their proofs; skip wave 2 in the #1931/#2117 replays.
// #1023: re-sealed after merging origin/main (#3645, #4294, #4271, #4304, #4270 W7 rows kept beside the #1023 rows).
// #1023: re-sealed after merging origin/main 4ace6deafa (#4331 rows kept beside the #1023 rows).
// #1023: re-sealed after merging origin/main 5dd7f103ca (#4273 polish rows kept beside the #1023 rows).
// #1023: re-sealed after merging origin/main 6038982e1a.
// #4318: register the /links migration (20280508004318) and its implementor and tester PostgreSQL proofs; it joins the pre-#1931 replay skip list by exact filename.
// #4318: register the /links live-cities (20280514004318) and strip end-date (20280515004318) migrations and their PostgreSQL proofs; the end-date migration joins the pre-#1931 replay skip list by exact filename.
// #4318: register the /links per-city places migration (20280516004318) and its PostgreSQL proof the same way.
// #4334: register the Google places migration and its PostgreSQL proofs, and point the issue-992 lane at the renamed server geocode helper.
// #4273 unpriced country: register the sms-unpriced-country migration and its PostgreSQL proofs (implementor + tester); re-sealed after merging origin/main.
// #4273 all countries: register the all-countries / automatic-prices PostgreSQL proof.
// #4273 all countries (tester): register the tester adversarial PostgreSQL proof.
// #4273: re-sealed for the SMS opt-out link suite.
// #4273: re-sealed after merging origin/main (#4318) and moving the migration to 20280522004273.
// #4273 tester retest 3: register the SMS opt-out scope PostgreSQL proof.
// #4273: re-sealed after moving the migration to 20280522004273 (above production's 20280521004334).
// #4273: re-sealed after merging origin/main (#4350).
// #4339: register the Ari draft hand-off migration (20280512004339) and its implementor PostgreSQL proof in the #1857, #1931 and #2117 replay lanes, after merging origin/main 2e6e331749 (#4318).
// #4339: the #1931 lane skips 20280512004339_issue_4339_site_prompt_drafts.sql by exact filename (#2492 closure guard: CREATE TABLE columns are not credited as definitions).
// #4339 round A: register the Book a call leads migration (20280520004339) and its implementor PostgreSQL proof in the #1857, #1931 and #2117 replay lanes (the #2492 closure guard passes without a skip).
// #4339 round B: register the ad marketing destinations migration (20280522004339) and its implementor PostgreSQL proof in the #1857, #1931 and #2117 replay lanes.
// #4339: re-sealed after merging origin/main 85dba1f14e (#4349 /links rows kept beside the #4339 rows).
// #4339: re-sealed after merging origin/main 28f88fea6d (#4334 and #4273 rows kept beside the #4339 rows) and adding marketing-capture.ts to the issue-905 path scope; MANIFEST.json phase3eContractSha256 matches.
// #4255: register the work card email migration (20280524004255) and its implementor PostgreSQL proof in the #1857, #1931 and #2117 replay lanes.
// #4334: register the tester place-id re-pick PostgreSQL proof (issue_4334_place_id_repick.tester.pg17) in the #1931 and #2117 replay lanes.
// #4273 country switches: register the sms-country-switches migration and its PostgreSQL proof.
// #4273: re-sealed after merging origin/main be7ffb3fbd (#4255 and #4353 rows kept beside the #4273 rows).
// #4273: re-sealed after renumbering the country switches migration 20280523004273 -> 20280526004273 (above #4255's 20280524004255 and #4334's reserved 20280525004334).
// #4273: re-sealed after merging origin/main fff9cf9e16 (#4334 tester proof rows kept beside the #4273 rows).
// #4273: re-sealed after merging origin/main cb00e54bf8 (#4360 rows kept beside the #4273 rows).
// #4334: register the place-id follow-ups migration (20280526004334) in the #1857, #1931 and #2117 replay lanes, and its implementor PostgreSQL proof in the #1931 and #2117 lanes.
// #4334: re-sealed after merging origin/main d27f8b82c0 (#4273 country switch rows kept beside the #4334 follow-up rows).
// #4334: re-sealed after registering the tester follow-ups PostgreSQL proof (issue_4334_place_id_followups.tester) beside the implementor proof in the #1931 and #2117 lanes.
// #4334: re-sealed after merging origin/main b9d9ba3bab (#3645 payout ledger rows kept beside the #4334 follow-up rows).
// #4382: register the Support Desk migrations (20280613004382, 20280613014382, 20280613024382) and their implementor PostgreSQL proof in the #1857, #1931 and #2117 replay lanes.
// #4382: register the ticket Product stage migration (20280613044382) in the #1857, #1931 and #2117 replay lanes.
// #4382: register the tester adversarial PostgreSQL proof (issue_4382_support_desk.tester.adversarial.pg17) in the #1931 and #2117 lanes.
// #4382: register the support write guards migration (20280613054382) in the #1857, #1931 and #2117 replay lanes.
// #4383: register the Communications scheduling migration (20280608004383) and its implementor PostgreSQL proof in the #1857, #1931 and #2117 replay lanes.
// #4383: and the tester adversarial PostgreSQL proof.
// #4382: re-sealed after merging origin/main 2aa45c6da1 (#4383 rows kept beside the #4382 rows).
// #4382: renumber the Support Desk migrations to 20280613*4382 (above production's applied 20280608004383 and sibling 20280612004255) in the replay lanes.
// #3355 Wave A: register the flow-run park/expire migration (20280628013355) in the #1857, #1931 and #2117 replay lanes, and its implementor PostgreSQL proof in the #1931 and #2117 lanes.
// #3355 Wave A: register the brand time zone from country migration (20280628023355) in the #1857, #1931 and #2117 replay lanes, and its implementor PostgreSQL proof in the #1931 and #2117 lanes.
// #3355 Wave A: register the Feature Guide content migration (20280628033355) in the #1857, #1931 and #2117 replay lanes.
// #3355 Wave B: register the Feature Guide search migration (20280628043355) and the Feature Guide content migration (20280628053355) in the #1857, #1931 and #2117 replay lanes, and the search's implementor PostgreSQL proof in the #1931 and #2117 lanes.
// #3355 Wave D: register 20280628063355/073355/083355 in the #1857, #1931 and #2117 replay lanes (063355 and 073355 skipped by exact filename in #1931) and the two PostgreSQL proofs in #1931 and #2117.
// #3355 Wave D step 0: skip 20280628013355 and 20280628023355 by exact filename in the #1931 replay lane (they reference objects only skipped migrations define).
// #3355 rework 1: re-sealed after merging origin/main 1d23fd97e8 (#4383 rows kept) and renaming the nine #3355 migrations out of the 20280606xx3355 range (since renumbered to 20280628xx3355, rework 3).
// #3355 rework 1: register 20280628103355 (discount-codes Feature Guide sync) in the #1857, #1931 and #2117 replay lanes (skipped by exact filename in #1931), and the rework and tester adversarial PostgreSQL proofs in #1931 and #2117.
// #3355 rework 2: register 20280628113355 (memory brand voice at read; skipped by exact filename in #1931) and 20280628123355 (quality panel follow-up runs) in the #1857, #1931 and #2117 lanes, and the rework 2 PostgreSQL proof in #1931 and #2117.
// #3355 rework 2: re-sealed after merging origin/main 62aabbdc6d (#4382 rows kept beside the #3355 rows).
// #3355 rework 3: register 20280628133355 (a follow-up setup run never cancels a parked or live one) in the #1857, #1931 and #2117 lanes, and the rework 3 PostgreSQL proof in #1931 and #2117.
// #3355 rework 3: merged origin/main 4ba9ec5ec3 (#4382 retire-beta-feedback rows kept) and renumbered the thirteen #3355 migrations into 20280628xx3355 (after production's 20280622004382); re-sealed.
// #4382: register the retire-beta-feedback migration (20280622004382) in the #1857, #1931 and #2117 replay lanes.
// #4382: renumber the Support Desk migrations to 20280613*4382 (above production's applied 20280608004383 and the sibling #4255 migrations of the time) in the replay lanes.
// #4255: register the Work board v2 and Mingla team migrations (20280624004255 to 20280624044255) in the #1857, #1931 and #2117 replay lanes, and their implementor PostgreSQL proofs in the #1931 and #2117 lanes.
// #4255: and the tester adversarial PostgreSQL proof.
// #4255: and the rework migration (20280624054255) in the #1857, #1931 and #2117 lanes, with its implementor PostgreSQL proof in the #1931 and #2117 lanes.
// #4255: and the rework tester adversarial PostgreSQL proof.
// #4255: re-sealed after merging origin/main 62aabbdc6d (#4382 rows kept beside the #4255 rows).
// #4255: renumber the Work board v2 and Mingla team migrations to 20280624004255 to 20280624054255 (above production's applied 20280613054382) in the replay lanes.
// #4255: and the rework 2 migration (20280624064255) in the #1857, #1931 and #2117 lanes, with its implementor PostgreSQL proof in the #1931 and #2117 lanes.
// #4255: and the rework 2 tester adversarial PostgreSQL proof.
// #4255: re-sealed after merging origin/main 4ba9ec5ec3 (#4382 retire-beta-feedback rows kept beside the #4255 rows).
// #4255: renumber the seven Work board v2 and Mingla team migrations to 20280624004255 to 20280624064255 (above production's applied 20280622004382) in the replay lanes.
// #3355 rework 4: re-sealed after merging origin/main 3dc6c44093 (#4255 rows kept beside the #3355 rows).
// #3355 rework 6: re-sealed after merging origin/main 559e3e6902 (#3281 rows kept beside the #3355 rows).
// #3355 rework 6: register 20280628143355 (payout readiness for brand members) in the #1857, #1931 and #2117 replay lanes, and its PostgreSQL proof in #1931 and #2117; re-sealed.
// #3355 rework 7: register the retest 7 payout readiness callers PostgreSQL proof in the #1931 and #2117 replay lanes; re-sealed.
// #3355 rework 8: merged origin/main 811c033211 (#4398 rows kept) and renumbered the fourteen #3355 migrations to 20280628013355 … 20280628143355 (above main's 20280626044398), in order; re-sealed.
// #3355 final fix: register 20280628153355 (Ari understands first on for all brands, idempotent) in the #1857, #1931 (skipped by exact filename) and #2117 replay lanes, and its PostgreSQL proof in #1931 and #2117; re-sealed.
// #4389: register the brand setup, Ari brand operation, native connect flag and BGN retirement migrations (20280701004389, 20280701104389, 20280701204389, 20280701304389; renumbered above main's 20280626*4398) in the #1857, #1931 and #2117 replay lanes, their implementor PostgreSQL proofs in the #1931 and #2117 lanes, and skip 20280701004389 in the #1931 template replay (it needs the skipped #3355 brand_readiness_catalog). Re-sealed after merging origin/main 811c033211 (#3281 and #4398 rows kept beside the #4389 rows).
// #4389: skip 20280701004389 and 20280701104389 in the #2117 pre-landing replay (brand setup re-emits resolve_event_pricing_inputs, a #2117-gated reader). Re-sealed.
// #4389: renumber the four #4389 migrations to 20280701004389 to 20280701304389 (above main's 20280630004402) in the replay lanes; re-sealed after merging origin/main b638986fc0 (#4402 rows kept beside the #4389 rows).
// #4402: register the shared payee bank account migration (20280701904402) and its implementor PostgreSQL proof in the #1857, #1931 and #2117 replay lanes, skipping it by exact filename in the #1931 template replay beside the skipped #3872 payee foundation; re-sealed.
// #4402: register the creator review migration (20280702004402) in the #1857, #1931 and #2117 replay lanes.
// #4402 rework: the tester's creator review pg17 proof joins the #1931 and #2117 lanes.
// #4402: the admin band-change migration (20280702104402) joins the #1857, #1931 and #2117 lanes and the #1931 template-replay skip list.
// #4402: re-sealed after merging origin/main 87e922d58f (the shared payee bank rows kept beside the creator review and band-change rows).
// #3355 merge of #4404 (origin/main 7ace80fa0a; #4389 and #4402 rows kept beside the #3355 rows): renumbered the fifteen #3355 migrations to 20280702013355 … 20280702153355 (above main's 20280701304389), in order; re-sealed.
// #3355 rework 9: register 20280702163355 (deleting a chat closes its Ari flow runs) in the #1857, #1931 (skipped by exact filename) and #2117 replay lanes, and its PostgreSQL proof in #1931 and #2117; re-sealed.
// #3355 CI fix 1: skip 20280702133355 (flow follow-up never cancels, typed on the skipped ari_flow_runs) by exact filename in the #1931 pre-landing replay, and M2 in the #2117 one; re-sealed.
// #4402 merge of origin/main d116790964 (#4422 rows and #1931 skips kept beside the #4402 ones); re-sealed.
// #3355 CI fix 1b: withdraw 20280702103355 (discount codes Feature Guide sync) from the #1857, #1931 skip and #2117 lanes; re-sealed.
// #4402: register 20280704504402 (NGN minimum creator fee is ₦100) in the #1857, #1931 and #2117 replay lanes; re-sealed.
// #4402: register 20280704604402 (upload deadline follows the agreed due) and its PostgreSQL proof; re-sealed.
// #4402 merge of origin/main a5a5c59094 (#4419 20280706004419 rows kept after the #4402 rows); re-sealed.
// #4402 CI fix: skip the seven polish migrations (gig tables from skipped #3872) by exact filename in the #1931 pre-landing replay, and M2 in the #2117 one; re-sealed.
// #4402 merge of origin/main d116790964 (#4422 rows and #1931 skips kept beside the #4402 ones); re-sealed.
// #4423 Wave 2: re-sealed after registering the four Wave 2 migrations and two pg17 proofs; MANIFEST.json phase3eContractSha256 matches.
// #4423 Wave 3: re-sealed after registering the two Wave 3 migrations and their pg17 proof; MANIFEST.json phase3eContractSha256 matches.
// #4423 Wave 4a: re-sealed after registering the Wave 4a migration and its pg17 proof; MANIFEST.json phase3eContractSha256 matches.
// #4423 Wave 4a CI fix: re-sealed after adding the Wave 4a migration to the #1931 and #2117 skip lists; MANIFEST.json phase3eContractSha256 matches.
// #4423 integration: merged origin/main a5a5c59094 (#4419 20280706004419 rows kept beside the #4423 rows) and renamed the thirteen #4423 migrations 20280705*4423 to 20280707*4423 (after 20280706004419), in order; re-sealed.
// #4423 integration 2: merged origin/main ce482c996c; re-sealed.
// #4238 Wave 1: re-sealed after registering M-1 (click-id type + tracking health) and its pg17 proof; MANIFEST.json phase3eContractSha256 matches.
// #4238 Wave 4: re-sealed after registering M-3 (ticket_checkout_sessions.checkout_surface) and its pg17 proof; MANIFEST.json phase3eContractSha256 matches.
// #4238 Wave 3: registered M-2 (host funnel: ad_match_contexts, host event types, sign-up and first-publish triggers) and its pg17 proof in the 1857/1931/2117 suites; re-sealed.
// #4238 integration: merged origin/main 10ffda1eb5 (#4430 20280707424430 kept before the three #4238 rows); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4238 integration 2: merged origin/main ad97118a28 (#4339 20280708004339 and its implementor/tester proofs kept after the three #4238 rows); re-sealed.
// #4238 order after production: renamed the three #4238 migrations (M-1, M-3, M-2) from 20280707*4238 to 20280708014238/20280708024238/20280708034238 (after 20280708004339, already applied in production), same relative order; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4430 Local review owner-read RLS test (after merging origin/main ad97118a28): re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4238 integration 3: merged origin/main f512401461 (#4438 #4430 local review owner-read pg17 suite kept beside the #4238 rows); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4420 experience venue-line privacy and Stay other-contact migrations listed in the #1857, #1931 and #2117 replay inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4435 Phase 0 characterization: listed the four new pg17 suites and their sidecars in the #1931 and #2117 replay inventories beside the #4436 rows; re-sealed.
// #4436 follow-up 20280708046436 (invited self-join, own prefs): listed the migration after the #4436 guard migration in the #1857, #1931 and #2117 lanes and its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4435 W2: listed migrations 20280708054435 (group lifecycle) and 20280708064435 (chat reopen and clear) after 20280708046436 in the #1857, #1931 and #2117 lanes, and their four pg17 suites and sidecars in the #1931 and #2117 inventories; re-sealed.
// #4435 W3c: registered the concurrent-add cap race suite (issue_4435_group_cap_race) and its sidecar in the #1931 and #2117 inventories; re-sealed.
// #4435 CI fix: re-sealed after skipping 20280708054435 by exact filename in the #1931 filtered replay; MANIFEST.json phase3eContractSha256 matches.
// #4435 QA follow-up: listed migration 20280709004435 (group QA fixes) after 20280708064435 in the #1857, #1931 and #2117 lanes, skipped it by exact filename in the #1931 filtered replay (it re-emits functions over chat_plans, which only the skipped #4261 migrations create), and registered the group-edges tester suite and the group QA fixes suite with their sidecars in the #1931 and #2117 inventories; re-sealed.
// #4238 W4c: re-sealed after the W2, W3 and W4b migrations (ads follow event, builder intelligence, Host ad notices and roles) were listed after 20280709004435 in the #1857, #1931 and #2117 lanes and their three pg17 proofs with sidecars joined the #1931 and #2117 inventories; MANIFEST.json phase3eContractSha256 matches.
// #4238 W6a: merged origin/4420-host-graphite-glass (its MANIFEST row change kept beside the #4238 W2/W3/W4b rows); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4238 rework 1 (tester P1-4): re-sealed after the three #4238 W2/W3/W4b migrations were skipped by exact filename in the #1931 filtered replay and the tester's host_ad_roles adversarial pg17 suite and sidecar joined the #1931 and #2117 inventories; MANIFEST.json phase3eContractSha256 matches.
// #4435 leftovers: listed migration 20280710004435 (leftovers) after 20280709004435 in the #1857, #1931 and #2117 lanes (the #1931 filtered replay runs it: it passes there), and registered the group QA fixes tester suite, the leftovers suite and the leftovers tester suite with their sidecars in the #1931 and #2117 inventories; re-sealed.
// #4238 rework 2: merged origin/main 3c6bbd0d81 (#4435 leftovers row 20280710004435 kept in filename order between the #4238 rows); re-sealed.
// #4238 rework 3: re-sealed after the three #4238 migrations were renumbered to 20280715004238 / 20280716004238 / 20280717004238 (lane inventories and the #1931 exact-filename skip list); MANIFEST.json phase3eContractSha256 matches.
// #4452 rework 1: registered the tester adversarial pg17 suite and the rework SQL suite (with sidecars) in the #1931 and #2117 inventories; re-sealed.
// #4452 retest 1: registered the tester rework adversarial pg17 suite (with its sidecar) in the #1931 and #2117 inventories; re-sealed.
// #4452 merge of main after #4454: kept the #4435 leftovers migration ahead of the #4452 migrations in the #1857, #1931 and #2117 lanes; re-sealed.
// #4452 PR checks: skipped the five #4452 migrations the #2492 closure gate cannot prove on the filtered #1931 template replay, by exact filename; re-sealed.
// #4452 PR checks round 2: also skipped the #4452 tool follow-ups migration (it seeds the skipped forms tables at run time) on the #1931 template replay, by exact filename; re-sealed.
// #4238 rework 5: merged origin/main e4cb2564bd (#4452 rows kept in filename order ahead of the #4238 rows; both #1931 exact-filename skip blocks kept); re-sealed.
// #4238 W7: merged origin/4420-host-graphite-glass a196ecfd7a (its 20280719004420 migration row kept after the #4238 rows); re-sealed.
// #4420 experience venue-line privacy and Stay other-contact migrations listed in the #1857, #1931 and #2117 replay inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4238 W8: re-sealed after merging origin/4420-host-graphite-glass c37722672d; MANIFEST.json phase3eContractSha256 matches.
// #4238 rework 6: merged origin/main (#4452 B8 row and skip kept beside the #4238/#4420 rows); re-sealed.
// #4420 merge of main after #4455: kept the #4420 Stay other-contact and experience venue-line privacy migrations after the #4452 migrations in the #1857, #1931 and #2117 replay inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4420 Stay other-contact recovery migration 20280721004420 and its pg17 suite listed in the #1857, #1931 and #2117 replay inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4420 experience stop-detail visibility migration and pg17 suite listed in the #1857, #1931 and #2117 replay inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4420 discovery coarse-point migration and pg17 suite listed in the #1857, #1931 and #2117 replay inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4238 rework 7: merged origin/4420-host-graphite-glass 33f59ce94a (its 20280721/22/23004420 rows kept beside the #4238 and #4452 B8 rows); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4452 follow-up B8: registered the dashboard last-lead migration in the #1857, #1931 and #2117 lanes and its pg17 suite (with sidecar) in the #1931 and #2117 inventories, and skipped it on the filtered #1931 template replay by exact filename; re-sealed.
// #4452 follow-up B21/B22/B25: registered the flow-validator migration in the #1857, #1931 and #2117 lanes and its pg17 suite (with sidecar) in the #1931 and #2117 inventories, and skipped it on the filtered #1931 template replay by exact filename; re-sealed.
// #4238 rework 8: merged origin/main 09a16113f2 (#4452 B21/B22/B25 flow-validator row and #1931 skip kept beside the #4238/#4420 rows) and origin/4420-host-graphite-glass; re-sealed.
// #4420 event location migration and pg17 suite listed in the #1857, #1931 and #2117 replay inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4452 follow-up B8: registered the dashboard last-lead migration in the #1857, #1931 and #2117 lanes and its pg17 suite (with sidecar) in the #1931 and #2117 inventories, and skipped it on the filtered #1931 template replay by exact filename; re-sealed.
// #4453 6a: added the 6a design-keys migration to the post-replay lanes and its pg17 suite; re-sealed.
// #4453 6b: added the 6b design-keys migration to the post-replay lanes and its pg17 suite; re-sealed.
// #4453 6c: added the 6c design-keys migration to the post-replay lanes and its pg17 suite; re-sealed.
// #4453 milestone 5 (after the 6c merge): re-sealed.
// #4453 milestone 7: the ari-design-pass migration on the post-replay lanes and its pg17 suite; re-sealed.
// #4453 milestone 7 tester: adversarial design-pass pg17 suite registered; re-sealed.
// #4453 milestone 9: offering-detail migration and pg17 suites registered; re-sealed.
// #4453 milestone 7 merged with milestone 9 (0b096f08f0): union of both registrations; re-sealed.
// #4453 milestone 10: plan-preview migration and pg17 suite registered; re-sealed.
// #4453 milestone 11: re-sealed after merging milestone 10.
// #4453 milestone 11 tester: re-sealed.
// #4453 final pass: three #4453 migrations renamed to sort after 20280725004452; re-sealed.
// #4453 final pass merge of main (#4460-#4465): main's 20280721004456 and 20280725004452 listed ahead of the #4453 migrations; re-sealed.
// #4452 follow-up B21/B22/B25: registered the flow-validator migration in the #1857, #1931 and #2117 lanes and its pg17 suite (with sidecar) in the #1931 and #2117 inventories, and skipped it on the filtered #1931 template replay by exact filename; re-sealed.
// #4456: listed migration 20280721004456 (unsend and delete for me) after 20280720004452 in the #1857, #1931 and #2117 lanes, and registered its pg17 suites and sidecars in the #1931 and #2117 inventories; re-sealed.
// #4456 merge of main after #4461: kept 20280721004456 (unsend and delete for me) ahead of 20280725004452 (flow validator) in the #1857, #1931 and #2117 lanes; re-sealed.
// #4420 merge of main after #4462: kept the #4420 migrations and #4420 filtered-replay skips alongside 20280720004452, 20280721004456 and 20280725004452 in the #1857, #1931 and #2117 lanes; re-sealed.
// #4420 Stay pay link brand theme: listed migration 20280731104420 after 20280725004452 in the #1857, #1931 and #2117 lanes (plpgsql body, no filtered-replay skip needed; both filtered replays verified) and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4238 pre-PR merge of origin/main b855affc45 (#4420 merged): took main's rows and #1931 filtered-replay skips, renumbered the #4238 migrations to 20280801004238 / 20280802004238 / 20280803004238 (after main's 20280731104420) in the #1857, #1931 and #2117 lanes and the #1931 skip list; re-sealed.
// #3645 bundle 2A: registered the per-stop paid-price migration in the #1857, #1931 and #2117 lanes and its pg17 suite, live-patch declarations and structural suite (with sidecars) in the #1931 and #2117 inventories, and skipped it on the filtered #1931 temp replay and the #2117 phase-1 chain (its precondition needs source migrations those lanes skip).
// #4459 merge of main after #4466: listed migration 20280805004459 (brand Guest chat, renamed from 20280730004459) after 20280803004238 and kept its pg17 suites and sidecars; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3281 bundle 3: registered the Ari experience parity pg17 tester suite (with sidecar) in the #1931 and #2117 inventories.
// #4453 final rework: the booking-reads migration skipped on the filtered #1931 and #2117 template replays (#2492 closure); re-sealed.
// #4453 final rework 2: the design_keys migration skipped on the filtered #1931 template replay (column inside a CHECK); re-sealed.
// #4453 merge of main after #4481: renumbered the eleven #4453 migrations to 20280807004453..20280807104453 so they sort after #4473's 20280806004473 (production head), listed after main's rows in the #1857, #1931 and #2117 lanes, and kept main's plus the #4453 filtered-replay skips; re-sealed.
// #4389 implementor (764896f3c0): listed migration 20280808004389 and registered its implementor pg17 suite (with sidecar); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4389 tester: registered the setup-polish tester adversarial pg17 suite (with sidecar); MANIFEST.json phase3eContractSha256 matches.
// #4389 setup polish: skipped 20280808004389 in the #1931 pre-landing template replay (needs brand_readiness_catalog from the skipped 20280307003355); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4389 merge of main after #4453: kept main's #4453 rows and skip lines beside the #4389 rows; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4238 merge of main after #4453 and #4389: kept main's rows, listed the two #4238 migrations after them; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3645 payout gaps: listed migration 20280809003645 in the #1857, #1931 and #2117 replay inventories and its pg17 suite, hunk guard and sidecars in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3645 payout gaps PR checks: skipped 20280809003645 by exact filename in the #1931 and #2117 filtered template replays (the #2492 closure gate: it re-emits payout readers over occurrence_key / provider_fee_minor, which only skipped migrations create); re-sealed.
// #3645 merge of main after #4389: kept main's #4453 and #4389 rows and skip lines, listed 20280809003645 after them and kept its #1931 and #2117 skip lines; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3645 merge of main after #4238: kept main's two #4238 rows after 20280809003645; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3645 bundle 2C: registered the paid/free choice migration in the #1857, #1931 and #2117 lanes and its pg17 suite and declared patches (with sidecar) in the #1931 and #2117 inventories, and skipped it on the filtered #1931 temp replay and the #2117 phase-1 chain (its precondition needs 20280801003645, which those lanes skip).
// #4453 Website workspace (team requests): listed migrations 20281119004453 and 20281119014453 in the #1857, #1931 and #2117 replay inventories and their two implementor pg17 suites and sidecars in the #1931 and #2117 inventories; re-sealed.
// #4226 tester suites: registered the people journey tester and retest pg17 suites (with sidecars) in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4508: registered the bring-a-friend RSVP migrations and their pg17 suites in the #1857, #1931 and #2117 inventories.
// #4508: skipped 20281119014508 by exact filename on the filtered #1931 template replay (#2492 closure: it reads claim_links, which only the skipped #4063 migration creates); re-sealed.
// #4508 tester retest: registered issue_4508_one_place.tester.retest.pg17.test.sql in the #1931 and #2117 inventories; re-sealed.
// #4508 merge of main after #4226: kept main's #4226 row and skip line beside the #4508 rows; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4453 merge of main after #4226: kept main's 20281118024226 row before the two #4453 rows (filename order) and both sides' pg17 suites; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4490 P1-1 implementor: listed migrations 20281203004490 (venue spaces + features) and 20281203054490 (#2099 pin owner) after 20280808004389 in the #1857, #1931 and #2117 lanes, registered the P1 features pg17 suite (with sidecar) in the #1931 and #2117 inventories, skipped the pin owner on the filtered #1931 template replay, and added both migrations to the #2099 provider path scope; MANIFEST.json phase3eContractSha256 matches.
// #4490 P1-2 implementor: listed migration 20281203014490 (hours: windows, special days) between 20281203004490 and the #2099 pin owner in the #1857, #1931 and #2117 lanes, registered the P1 hours pg17 suite (with sidecar) in the #1931 and #2117 inventories, and added the migration to the #2099 provider path scope; MANIFEST.json phase3eContractSha256 matches.
// #4490 P1-3 implementor: listed migration 20281203024490 (events.venue_id/space_id/space_use + issue_4490_set_event_venue) before the #2099 pin owner in the #1857, #1931 and #2117 lanes, registered the P1 event-venue pg17 suite (with sidecar) in the #1931 and #2117 inventories, and added the migration to the #2099 provider path scope; MANIFEST.json phase3eContractSha256 matches.
// #4490 P1-4 implementor: listed migration 20281203034490 (experience creator fixes) before the #2099 pin owner in the #1857, #1931 and #2117 lanes, registered its pg17 suite (with sidecar) in the #1931 and #2117 inventories, and skipped it by exact filename on the filtered #1931 and #2117 template replays; MANIFEST.json phase3eContractSha256 matches.
// #4490 P1-5 implementor: listed migration 20281203044490 (pg_public_venue_page, Host preview, admin read) before the #2099 pin owner in the #1857, #1931 and #2117 lanes and registered its pg17 suite (with sidecar) in the #1931 and #2117 inventories; MANIFEST.json phase3eContractSha256 matches.
// #4490 P1 venue grants implementor: listed migration 20281203064490 (issue_4188_set_member_venue_grants widened to venue.* capabilities and every non-stay venue type) and registered its pg17 suite (with sidecar); MANIFEST.json phase3eContractSha256 matches.
// #4490 P2-1 implementor: listed migration 20281203074490 (venue offer engine: offer kinds on stay_offerings, pools, price options, booking settings, Stays isolation guards) and registered its pg17 suite (with sidecar); MANIFEST.json phase3eContractSha256 matches.
// #4490 P2-2/P2-3 implementor: listed migrations 20281203084490 (venue offer checkout and cancel), 20281203094490 (check-in) and the #2099 pin owner 20281203104490 (skipped by exact filename on the filtered #1931 replay, like the P1 pin owner), registered their pg17 suites (with sidecars) and added them to the #2099 provider path scope; MANIFEST.json phase3eContractSha256 matches.
// #4490 P2 implementor: skipped the P2 venue offer migrations (and, on the #2117 lane, the P2 pin owner) by exact filename on the filtered #1931 and #2117 template replays (issue-2492 C-1 closure); MANIFEST.json phase3eContractSha256 matches.
// #4490 P2-7 implementor: listed migration 20281203114490 (admin_list_venue_offers, Admin venue offer list) and registered its pg17 suite (with sidecar); MANIFEST.json phase3eContractSha256 matches.
// issue #4490 P3 booking access: migration 20281203124490 and its pg17 suite registered; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 P3 collect online: migration 20281203134490 and its pg17 suite registered; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 P3-1 packages and deposits: migration 20281203144490 and its pg17 suite registered; MANIFEST.json phase3eContractSha256 matches.
// #4490 P4-1 private hire registered; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 P5-1 tables, floor plan, waitlist, by the hour; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 P4 follow-up: hours you set, hire changes, damage deposit; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 P3 follow-up money fixes; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 P5 test pins follow the new guest writer; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 P5 follow-ups: hour pricing contract, flexible too-soon, calendar party; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 P6-1: memberships migration + pg17 suite registered; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 fix round 1: past-midnight service windows; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 fix round 1: features at create, presets, restore, member payments, hours flag, collected today; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 fix round 2: copy an offer as a draft, runs until, schedule saves keep selling; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 fix round 3: an event takes its space, combinations, calendar part in use; MANIFEST.json phase3eContractSha256 matches.
// #4490 merge of main (#3645, #4238, #4226, #4453 rows): kept main's rows and skip lines beside the #4490 rows in filename order; re-sealed.
// issue #4490 gap list 07-A: party type optional at a venue; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 gap list 07-D: menu ordering mode; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 gap list 07-E: Today money; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 gap list 07-L: venue cover for an event; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 07 round 1 tester suites (N130); MANIFEST.json phase3eContractSha256 matches.
// issue #4490 N147: finalize refuses a foreign payment reference; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 explorer W1: handoff and app-only pass; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 round 3: coworking requests, yearly plans, member door codes, multi-day passes and their pg17 proofs registered; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 rounds 2 and 3: remaining venue gap migrations and pg17 proofs registered; MANIFEST.json phase3eContractSha256 matches.
// toward #4490 guest list registration; MANIFEST.json phase3eContractSha256 matches.
// toward #4490 guest list filtered-lane registration; MANIFEST.json phase3eContractSha256 matches.
// toward #4490 guest list filtered-lane registration; MANIFEST.json phase3eContractSha256 matches.
// toward #4490 Stay venue features and filtered-lane registration; MANIFEST.json phase3eContractSha256 matches.
// toward #4490 Stay venue features expectedFiles registration; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 explorer W2: purchases sweep, reads and visit reminders; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 W2 fix 1: guest list pin owner 20281203424490 registered; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 explorer W3: registered migration 20281203434490 (deck card facts) and its pg17 suite with sidecar, exact-filename skip lines in the #1931 baseline and #2117 phase-1 lanes; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 W3 fix 1: registered migration 20281203444490 (one grant decision per venue function) and its pg17 suite with sidecar, exact-filename skip lines in the #1931 baseline and #2117 phase-1 lanes; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 explorer W5: hosted deck wrappers migration + suite registered; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 explorer W6a: Discover venues migration + suite registered; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 explorer W6b: deck venue-type chips migration + suite registered; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 06-W4 fix 1: 20281203484490 (plan charges, one live payment page) + its pg17 suite registered; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 06-W4 fix 2: 20281203494490 (why everything is due now) + its pg17 suite registered; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O1: Till core migration and suite registered; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O1: #2099 repin over the Till lanes registered; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O1 part 2: Till receipts and the held-round sweep / card refund migrations + suites registered; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O1 fix 1: one-bill migration 20281203554490 + its pg17 suite registered; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O1 fix 2: money-and-door migration 20281203544490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O2: till-pay migration 20281203564490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O2 fix 1: o2-fix1 migration 20281203574490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O3 part A: stations migration 20281203584490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O3 part A: #2099 repin 20281203594490 (pin owner) registered, the 1931 baseline skips it by exact filename, the #2099 path scope lists 600490 and 602490; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O3 part A: the #2117 phase-1 lane skips the #2099 repin 20281203594490 by exact filename; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O3 part A2: floor-alerts migration 20281203604490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O3 fix 1: migration 20281203614490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O3 fix 5: migration 20281203624490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O4: split 20281203634490 + tables/hour 20281203644490 and their pg17 suites registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O4 fix 1: migration 20281203654490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O4 fix 2: migration 20281203664490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O4 fix 3: migration 20281203674490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O5 part A: PIN migration 20281203684490 + #2099 repin 20281203694490 (pin owner) + the PIN pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes, the #2099 path scope lists both; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O5 part B: daily close migration 20281203704490 + #2099 repin 20281203714490 (pin owner) + the close pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes, the #2099 path scope lists both; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 ops O5 part C: stock migration 20281203724490 + the stock pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; MANIFEST.json phase3eContractSha256 re-sealed.
// issue #4490 ops O5 fix 1: migration 20281203734490 (O5-T3 sold-out lines; O5-T1 a day decided once; O5-T4 the no-screen void restock) + #2099 repin 20281203744490 (pin owner) + the fix 1 pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes, the #2099 path scope lists both; MANIFEST.json phase3eContractSha256 re-sealed.
// issue #4490 ops O5 fix 3: migration 20281203754490 (step-up approvals bound and single use; money-returning swaps; stale close requests; sold-out key reuse; payment replay after a refund) + the fix 3 pg17 suite and the O5 tester adversarial suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; no #2099 repin (no new venue_id column); MANIFEST.json phase3eContractSha256 re-sealed.
// #3645 bundle 2e-1 (merge of main): registered the payout claim snapshots migration in the #1857, #1931 and #2117 lanes and its pg17 suite (with sidecar) in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4508 merge of main after #3645 2e-1 and #4453: kept both sides' rows in filename order and both sides' pg17 suites; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4420 merge of main after #4453: kept main's two #4453 rows before the three #4420 rows (filename order); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4420 merge of main after #3645 bundle 2e-1: kept main's 20281119003645 row before the three #4420 rows (filename order); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4420 1931 replay: skipped 20281120014420_issue_4420_brand_guest_activity.sql by exact filename on the filtered #1931 temp replay (it calls issue_4459_is_brand_team, defined only by the skipped 20280805004459; #2492 closure); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4508 merge of main after #4420: kept both sides' rows and both #1931 skip lines (filename order); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4514 merge of main after #4420: kept the three #4420 rows before the 20281120034514 row (filename order) and #4420's 20281120014420 skip;
// #4514 brand forms: removed the exact-filename skip of 20281120034514 from the #1931 filtered template replay (the #2492 gate now credits applied CREATE TABLE columns); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4514 CI fix: #1995's full mingla-business type-check (step 28) runs tsc with its own 6144 MB heap (node --max-old-space-size=6144 node_modules/typescript/bin/tsc), as #1403's delta script does: the runner strips NODE_OPTIONS and the graph outgrew 4 GB; re-sealed.
// #4508 merge of main after #4514: kept the #4508 and #4514 migration and pg17 rows in filename order, plus both filtered-replay decisions; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4541 RSVP brand forms: registered 20281121004541 and its pg17 proof (with sidecar) in the replay inventories; skipped it by exact filename on the filtered #1931 template replay (it reads event_rsvp_guests columns only the skipped 20281119014508 creates); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4420 tickets on the Work board: listed migration 20281121034420 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4420 rework: registered the tester's tickets-on-Work-board pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4541 forms fixes and Blast push: registered 20281122004541 and 20281122014541 in the #1857, #1931 and #2117 inventories and their two pg17 suites (with sidecars) in the #1931 and #2117 inventories; skipped both by exact filename on the filtered #1931 and #2117 template replays; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4541 merge of main after #4420 tickets on the Work board: kept main's 20281121034420 row and its pg17 suites before the two #4541 rows (filename order) and both #4541 filtered-replay skips; re-sealed.
// #4548 guest pack: registered 20281122024548 and the implementor happy, implementor adversarial and tester adversarial pg17 proofs (with sidecars) in the replay inventories after #4541's rows; skipped it by exact filename on the filtered #1931 template replay (it reads event_rsvp_guests.claimed_at and issue_4459_rsvp_server_approvals, which only the skipped 20281119014508 and 20280805004459 create); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4549 Host push repair: listed migration 20281124004549 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4549 tester: registered the tester adversarial host push device health pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4549 merge of main after #4541 forms fixes and Blast push: kept main's #4541 rows and skips and the #4549 migration and both #4549 pg17 suites (filename order); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4549 tester retest: registered the tester report-bounds pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4549 merge of main after #4548 guest pack: kept main's #4548 rows and filtered-replay skip, re-added the #4549 migration and its three pg17 suites (with sidecars) in filename order; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4571 W1 people and goals: listed migration 20281130014571 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4571 W2 links and call outcomes: listed migration 20281130024571 after 20281130014571 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4571 W3 host and creator card: listed migration 20281130034571 after 20281130024571 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4571 W4 demo bookings and the stage rule: listed migration 20281130044571 after 20281130034571 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4571 W5 Calendar week: listed migration 20281130054571 after 20281130044571 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4571 W6a, W6b, W6c and rework: listed migrations 20281130064571 to 20281130094571 in the #1857, #1931 and #2117 lanes and registered their pg17 suites and sidecars in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4571 W7: listed migration 20281130104571 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories, plus the W7 Admin suite; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4571 leftovers: also listed migration 20281130124571 and its pg17 suite and sidecar. #4571 final gate: listed migration 20281130114571 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories, plus the final-gate Admin render suite; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4573 form request safeupdate: registered 20281127004573 in the #1857, #1931 and #2117 inventories after 20281124004549 and its pg17 suite (with sidecar) in the #1931 and #2117 inventories; skipped it by exact filename on the filtered #1931 and #2117 template replays; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4574 Sites backup budget: listed migration 20281128004574 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4574 tester adversarial: registered the tester budget-boundary pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4574 merge of main after #4573 form request safeupdate: kept main's 20281127004573 rows, its pg17 suite and its filtered-replay skips before the #4574 migration and its two pg17 suites (filename order); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4572 one PR: merged the events and website halves (both lanes' rows kept, filename order); re-sealed.
// #4572 tester: registered issue_4572_one_pr.tester.adversarial.pg17 (and its sidecar) in the #1931 and #2117 inventories; re-sealed.
// #3969 step 2 profile access: listed migration 20281201003969 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3969 step 2 ordering: renamed the migration to 20281201003969 (after the #4571 versions already applied in production), same lane position; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4572 rework after QA: merged main after #3969 step 2 (kept main's 20281201003969 rows after the #4572 migrations, filename order) and skipped 20281129004572 by exact filename on the #1931 and #2117 filtered replays; re-sealed.
// #4571 merge of main after #4573 and #4574: renumbered the twelve #4571 migrations to 20281130014571 to 20281130124571 (same order), listed after 20281128004574 in the #1857, #1931 and #2117 lanes; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4571 pre-#1931 replay fix: skipped 20281130044571 (W4) and the seven later #4571 migrations after W5 (20281130064571 to 20281130124571) by exact filename in the #1931 SC-47 filtered replay; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3969 step 2 profile access: listed migration 20281201003969 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3969 step 2 ordering: renamed the migration to 20281201003969 (after the #4571 versions already applied in production), same lane position; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4571 merge of main after #3969 step 2: kept main's 20281201003969 rows after the twelve #4571 migrations in the #1857, #1931 and #2117 lanes, and the pre-#1931 #4571 skips; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4580 release sync timeouts: registered migrations 20281202004580 and 20281202014580 in the #1857, #1931 and #2117 inventories after 20281201003969 and their two pg17 suites (with sidecars) in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4580 tester adversarial suite: registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4572 merge of main after #4584: kept both sides' rows (filename order); re-sealed.
// #4579 Mingla admin brand access: registered 20281202024579 after 20281201003969 in the #1857, #1931 and #2117 inventories and its implementor and tester adversarial pg17 suites (with sidecars) in the #1931 and #2117 inventories; skipped it by exact filename on the filtered #1931 and #2117 template replays; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4579 merge of main after #4571, #4572 and #3969 step 2: re-applied only the #4579 rows and skips onto main's manifest; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4579 renumber: renamed the migration to 20281202024579 (above production's 20281202014580, #4580), same lane position; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4580 merge of main after #4590: kept both sides' rows (filename order) and main's #4571/#4572 skips; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 merge of origin/main 886723868d: kept both sides\' rows and skips; MANIFEST.json phase3eContractSha256 re-sealed.
// issue #4490 renumber: #4490 migrations now 20281203004490..20281203754490 (same order, after main); MANIFEST.json phase3eContractSha256 re-sealed.
// issue #4490 08-O5 fix 4: the fix 3 tester adversarial suite registered in the #1931 and #2117 inventories; MANIFEST.json phase3eContractSha256 re-sealed.
// issue #4490 retest P1/P3: the two fix 4 tester adversarial suites registered in the #1931 and #2117 inventories; MANIFEST.json phase3eContractSha256 re-sealed.
// issue #4490 merge of origin/main 68a54f2f30 (#4580, #4592): kept both sides' rows (filename order; main's two #4580 migrations before the #4490 block); re-sealed.
// issue #4490 08-O5 fix 4: migration 20281203764490 (one refund rule: the sold-out refund, the money-returning swap and canRefund ask issue_4490_can_manage_money; late payments name who took them) + the fix 4 pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; no #2099 repin (no new venue_id column); MANIFEST.json phase3eContractSha256 re-sealed.
// #4579 merge of main after #4580 (#4591) and #4592: kept both sides' rows (filename order: 20281202004580, 20281202014580, then 20281202024579; #4579 suites before #4580 suites); re-sealed.
// #4522 slice 12 integration: kept #4508/#4514's rows and filtered-replay
// decisions, restored #3281/#4522 rows and proofs, then re-sealed;
// MANIFEST.json phase3eContractSha256 matches.
// #4522 slice 13 switch on: registered 20281121014522_issue_4522_switch_on.sql and its pg17 proof (with sidecar) in the replay inventories; exact-filename skips for 20281120104522 and 20281121014522 on the filtered #1931 replay and for all #4522 migrations on the filtered #2117 replay (their md5 drift guards need bodies those lanes skip); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3281 S4 free parents and add-on refunds: registered 20281121023281_issue_3281_add_on_free_parent_refunds.sql and its pg17 proof (with sidecar) in the replay inventories; exact-filename skips for 20281121023281 on the filtered #1931 and #2117 replays
// #4522 merge of main after #4541: kept the #4541 migration, pg17 rows and #1931 skip beside the #3281/#4522 rows and skips; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3281 S5 add-on plan choice: registered 20281121033281_issue_3281_add_on_plan_choice.sql and its pg17 proof (with sidecar) in the replay inventories; exact-filename skips for 20281121033281 on the filtered #1931 and #2117 replays
// #3281 S3 add-on authoring: registered 20281121043281_issue_3281_add_on_authoring.sql and its pg17 proof (with sidecar) in the replay inventories; exact-filename skips for 20281121043281 on the filtered #1931 and #2117 replays (it needs the S1 links those replays skip); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3281 S2+S6 readers and RSVP add-ons: registered 20281121053281_issue_3281_add_on_readers_and_rsvp.sql and its pg17 proof (with sidecar) in the replay inventories; exact-filename skips for 20281121053281 on the filtered #1931 and #2117 replays (it needs the S1 links those replays skip); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4522 merge of main after #4420 polish pass: kept the #4420 migration and pg17 rows beside the #3281/#4522 rows and skips; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3281 gap E RSVP add-on picks stay: registered 20281122023281_issue_3281_rsvp_add_on_picks_stay.sql and its pg17 proof (with sidecar) in the replay inventories; exact-filename skips for 20281122023281 on the filtered #1931 and #2117 replays; re-sealed.
// #3281 S6 checkpoint 16 my RSVP add-ons: registered 20281122033281_issue_3281_my_rsvp_add_ons.sql and its pg17 proof (with sidecar) in the replay inventories; exact-filename skips for 20281122033281 on the filtered #1931 and #2117 replays; resealed.
// #4522 checkpoint 22 renumbering: moved the branch's 14 migrations (20281120043281..20281122033281) to 20281123013281..20281123143281 above main's 20281121004541 and 20281121034420, same relative order; expectedFiles re-sorted in the #1857, #1931 and #2117 lanes and the filtered #1931/#2117 exact-filename skips renamed; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4522 rework after tester FAIL (F1-F10): registered the three #4522 tester adversarial pg17 suites (flex_inflight_race, flex_alloc_rollover, discount_plan, with sidecars) in the #1931 and #2117 replay inventories and the #4523 calendar suite's same-day range test; no migration added; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4522 second rework after retest FAIL (N1-N10): registered three #4522 implementor pg17 suites (safeupdate_lifecycle, overpayment_return, custom_discount_exact, with sidecars) in the #1931 and #2117 replay inventories; no migration added; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4522 merge of main after #4541 Explorer forms: kept main's 20281122004541 and 20281122014541 rows, their two pg17 suites and their exact-filename skips on the filtered #1931 and #2117 replays beside the #3281/#4522 rows and skips; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4522 merge of main after #4548 guest pack: kept main's 20281122024548 row, its three pg17 suites and its exact-filename #1931 skip beside the #3281/#4522 rows and skips; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4522 third rework after retest FAIL (T3-1..T3-10): registered the #4522 implementor pg17 suite overpayment_refund_once (with sidecar) in the #1931 and #2117 replay inventories; no migration added; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4522 merge of main after #4549 Host push repair and #3645 provider minimums: kept main's 20281124004549 row and its three pg17 suites (with sidecars) beside the #3281/#4522 rows and skips (filename order); #3645 adds no MANIFEST rows (its Deno suites register by sidecar); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4522 renumbering after #4549: moved the branch's 14 migrations (20281123013281..20281123143281) to 20281125013281..20281125143281 above main's 20281124004549, same relative order and slugs; expectedFiles re-sorted in the #1857, #1931 and #2117 lanes (main's rows first) and the filtered #1931/#2117 exact-filename skips renamed; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4522 merge of main after #4573 form request safeupdate and #4574 Sites backup budget: kept main's 20281127004573 and 20281128004574 rows, their pg17 suites and filtered-replay skips beside the #3281/#4522 rows and skips; moved the branch's 14 migrations (20281125013281..20281125143281) to 20281129013281..20281129143281 above main's 20281128004574, same relative order and slugs; expectedFiles re-sorted; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4522 merge of main after #4571 Work cards, #3969 account access and #4575 Grid cover: kept main's twelve #4571 migrations (20281130014571 to 20281130124571), 20281201003969, their pg17 suites and the pre-#1931 #4571 skips beside the #3281/#4522 rows and skips; moved the branch's 14 migrations (20281129013281..20281129143281) to 20281202013281..20281202143281 above main's 20281201003969, same relative order and slugs; expectedFiles re-sorted; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4522 merge of main after #4572 Sites feed poster and event types (6093e949c4): kept main's five #4572 migrations (20281129004572..20281129704572), their pg17 suites and filtered-replay skips beside the #3281/#4522 rows and skips; the branch's 14 migrations stay at 20281202013281..20281202143281 above them; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// toward #4522: migrations renumbered 2028120203…16 above #4579
// #4522 merge of main after #4591 release sync and #4592 venue order (68a54f2f30): kept main's 20281202004580 and 20281202014580 rows before the branch's 14 migrations (20281202033281..20281202163281 stay above them); re-sealed.
// #4522 pass 10 rework (P10-1..P10-3): registered the #4522 implementor pg17 suite p10_late_sign_below_min (with sidecar) in the #1931 and #2117 replay inventories; no migration added; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4522 merge of main after #4579 (#4593, d3527e3b93): kept main's 20281202024579 rows, its two pg17 suites and its filtered-replay skips beside the #3281/#4522 rows and skips; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 merge of origin/main d3527e3b93 (#4579): kept both sides' rows (main's 20281202024579 and its two #4579 pg17 suites before the #4490 block, filename order; the #4579 exact-filename skips in the #1931 baseline and #2117 phase-1 lanes); re-sealed.
// issue #4490 after #4579: migration 20281203774490 (Till staff names follow #4579's public-name rule) + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; no #2099 repin (no new venue_id column); MANIFEST.json phase3eContractSha256 re-sealed.
// issue #4490 08-O5 fix 5: migration 20281203784490 (a cheaper sold-out swap follows the one refund rule; canSwap / canSwapEven) + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; no #2099 repin (no new venue_id column); MANIFEST.json phase3eContractSha256 re-sealed.
// issue #4490 merge of origin/main 97a75873e2 (#4594 trip partial payments and add-ons, #4595): kept both sides' rows (main's fourteen 20281202033281..20281202163281 migrations before the #4490 block, filename order) and both sides' exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4571 Hosts board speed (merge of main after #4594, #4595 and #4597): listed migration 20281202174571 after main's 20281202163281 in the #1857, #1931 and #2117 lanes, registered its pg17 suite and sidecar in the #1931 and #2117 inventories, and added an EXACT filtered-replay skip beside the other #4571 skips; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 merge of origin/main 60e3e235d2 (#4598 Hosts board speed): kept both sides' rows (main's 20281202174571 before the #4490 block, filename order) and both sides' exact-filename skips in the #2117 phase-1 lane; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4596 merge of origin/main 9289878e2a (#4490): kept main's 79 #4490 migration rows before 20281205004596, plus both #4596 pg17 suites and sidecars; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #1493: registered the accepted-brand-member Venue Overview pg17 proof and sidecar in both filtered replay inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4618: registered migration 20281205034618 in the #1857, #1931 and #2117 replay inventories and its implementor pg17 suite with sidecar in the #1931 and #2117 inventories; MANIFEST.json phase3eContractSha256 matches.
// issue #4618 tester: registered the tester adversarial pg17 suite with sidecar in the #1931 and #2117 inventories; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 demo venue cleanup: registered migration 20281205044490 in the #1857, #1931 and #2117 replay inventories and its implementor pg17 suite with sidecar in the #1931 and #2117 inventories; MANIFEST.json phase3eContractSha256 matches.
// issue #4572 venue offer Sites feed: registered 20281205054572 in the three preserved replay inventories and exact-skipped it from the #1931/#2117 historical replays whose filtered chains omit its #4572/#4490 prerequisites; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4624 offering discounts: registered migration 20281206004624 in the #1857, #1931 and #2117 replay inventories, its implementor pg17 suite with sidecar in the #1931 and #2117 inventories, and an EXACT filtered-replay skip in the #1931 template replay (which skips the #3872 discount schema); MANIFEST.json phase3eContractSha256 matches.
// issue #4624 tester: re-sealed after the tester adversarial pg17 suite and its sidecar joined the #1931 and #2117 inventories beside the implementor suite; MANIFEST.json phase3eContractSha256 matches.
// issue #4624 ticket-capped codes: registered migration 20281206014624 in the #1857, #1931 and #2117 replay inventories, its implementor pg17 suite with sidecar in the #1931 and #2117 inventories, and an EXACT filtered-replay skip in the #1931 template replay (which skips the #3872 discount schema); MANIFEST.json phase3eContractSha256 matches.
// issue #4624 tester: re-sealed after the ticket-limit tester adversarial pg17 suite and its sidecar joined the #1931 and #2117 inventories beside the implementor suite; MANIFEST.json phase3eContractSha256 matches.
// issue #4640 Host demo conversion: registered the migration in all three replay inventories, its pg17 proof in the two proof inventories, and exact skips on the two historical filtered replays; MANIFEST.json phase3eContractSha256 matches.
// issue #4599 Ari answer truth: registered the unconfirmed-gap migration in all three replay inventories, its pg17 proof in the two proof inventories, and the exact pre-#1931 filtered-replay skip; MANIFEST.json phase3eContractSha256 matches.
// issue #4624 used-up codes end: registered migration 20281207014624 in the #1857, #1931 and #2117 replay inventories, its implementor pg17 suite with sidecar in the #1931 and #2117 inventories, and an EXACT filtered-replay skip in the #1931 template replay (which skips the #3872 discount schema); MANIFEST.json phase3eContractSha256 matches.
// issue #4624 tester (used-up codes end): re-sealed after the tester adversarial pg17 suite and its sidecar joined the #1931 and #2117 inventories beside the implementor suite; MANIFEST.json phase3eContractSha256 matches.
// issue #4624 follow-ups x #4599 merge: both replay skips kept (20281205064599 and 20281207014624); re-sealed.
// issue #4636 website CMS: registered the migration in all three replay inventories, its two pg17 proofs (implementor happy + adversarial) in the two proof inventories, and exact skips on the two historical filtered replays; MANIFEST.json phase3eContractSha256 matches.
// issue #4636 tester: re-sealed after registering the redirects tester adversarial pg17 suite and sidecar in the two proof inventories.
// issue #4636 fix 1: re-sealed after the fix-1 implementor pg17 suite and its sidecar joined the two proof inventories beside the other #4636 suites; MANIFEST.json phase3eContractSha256 matches.
// issue #4636 fix 3: merged origin/main a5729e315b (#4624 used-up codes end rows kept beside the #4636 rows); re-sealed.
// issue #4630 brand chat: re-sealed after registering migration 20281206024630, its implementor pg17 suite with sidecar and the #1931 template-replay EXACT skip; MANIFEST.json phase3eContractSha256 matches.
// issue #4630 tester: re-sealed after the tester adversarial pg17 suite and its sidecar joined the #1931 and #2117 inventories; MANIFEST.json phase3eContractSha256 matches.
// issue #4630 x main merge: merged origin/main (#4599, #4624, #4636 and #4640 rows kept beside the #4630 rows); MANIFEST.json phase3eContractSha256 matches.
// issue #3645 Paystack refund stop: registered migration 20281207003645 in the #1857, #1931 and #2117 replay inventories and its implementor pg17 suite with sidecar and its re-emit hunk declaration in the #1931 and #2117 inventories; no filtered-replay skip (it touches only #1221 source-refund functions, which those replays apply); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #3645 Paystack refund stop x main merge: merged origin/main 6b1dc559ac (#4624 used-up codes and #4636 site CMS rows kept beside the #3645 rows); re-sealed.
// issue #4630 x main merge: merged origin/main ea3cc5397e (#3645 refund-stop rows and #4636 preview rows kept beside the #4630 rows); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #3645 honest payout states: registered migration 20281208013645 in the #1857, #1931 and #2117 replay inventories and its implementor pg17 suite, re-emit hunk guard and sidecars in the #1931 and #2117 inventories (the #2492 closure needs no filtered-replay skip); MANIFEST.json phase3eContractSha256 matches.
// issue #3645 honest payout states merge of main after #4636: kept main's 20281208004636 rows ahead of 20281208013645 in the three replay inventories; re-sealed.
// issue #3645 independent adversarial gate: registered its pg17 tester suite and sidecar in the #1931 and #2117 inventories; MANIFEST.json phase3eContractSha256 matches.
// issue #3645 honest payout states x #4630 merge: kept both migrations, both proof sets and filename order after merging origin/main 85aa1cc07b; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #3645 D1 tab unsent bill reopen: registered migration 20281209003645 in the #1857, #1931 and #2117 replay inventories and its implementor and two-session concurrency pg17 suites with sidecars in the #1931 and #2117 inventories; no filtered-replay skip (it creates plpgsql functions over the #1790/#1792 tab tables those replays apply, and its one-time repair finds no settling tab there, so no #4490 Till object is reached); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #3645 D1 tab bill x main merge: merged origin/main 649feab532 (#4651 rows kept beside the #3645 D1 rows); re-sealed.
// issue #3645 honest payout states x D1 tab bill merge: kept both migrations, all proof sets and filename order after merging origin/main fe2bdbaf21; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4637 fresh-main reconciliation: registered all seven Ari migrations in the three preserved replay inventories and all Ari pg17 proofs in the two proof inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// initiative #4490 tab reopen owned attempt: registered migration 20281210004490 in the #1857, #1931 and #2117 replay inventories (it drops and recreates plpgsql functions over the #1790/#1792 tab tables those replays apply; no filtered-replay skip); its proof is in the existing #3645 D1 implementor and concurrency suites; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4640 embedded scheduler x current main 5beefa9c9e: kept the #4490 owned-attempt migration and proof inventory beside the #4640 migration and proof rows, preserved filename order, and re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4640 Host Website booking: registered migration 20281211004640 in the #1857, #1931 and #2117 replay inventories; the existing embedded-scheduler pg17 suite proves the widened booking contract; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4637 x current main 1e8afbfad5: kept all Ari and #4640 replay/proof registrations in filename order; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4637 x current main e3be416657: kept all Ari, #4640 and #4490 replay/proof registrations in filename order; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4637 filtered pre-#1931 replay: exact-skipped all seven Ari migrations whose later training, rollout and conversation prerequisites that historical lane omits; author helper now preserves reviewed setup/profile/routing metadata while resealing; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 bill to phone goes to the provider once: registered migration 20281212004490 in the #1857, #1931 and #2117 replay inventories (it replaces issue_3645_tab_send_bill and adds issue_4490_bind_venue_bill_paystack over the #1790/#1792 tab tables those replays apply; no filtered-replay skip); its proof is in the existing #3645 D1 implementor and concurrency suites and the #4490 grants suite; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// initiative #4490 tab close generation (#4661), rebased onto main e3be416657 after #4669: the migration is renamed 20281211004490 -> 20281213004490 so it sorts after 20281211004640 and 20281212004490 (no shared function with either); registered in the #1857, #1931 and #2117 replay inventories in filename order; its proof is in the existing #3645 D1 implementor and concurrency suites; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4637 merge of current main 73f103f5e3: kept the seven Ari replay skips and all #4490/#4640 rows in filename order; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4656 composer fit: re-sealed after registering the issue_4656_composer_fit render test in the #873 guest-status roster suite; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 no cash over phone money: registered migration 20281214004490 in the #1857, #1931 and #2117 replay inventories (it patches pg_venue_order_finalize_payment, pg_venue_order_mint_refund and biz_venue_tab_close in place and adds issue_4490_mark_card_bill_cancelled over the #1790/#1792 tab tables those replays apply; no filtered-replay skip); its proof is in the existing #3645 D1 implementor and concurrency suites and the #4490 grants suite; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 venue refund reference: registered migration 20281215004490 in the #1857, #1931 and #2117 replay inventories after 20281214004490; the #1931 and #2117 filtered replays skip both (EXACT filenames), as they skip the ops_stock and ops_o5 migrations whose function bodies they patch; covered by the unfiltered full-chain lanes and the #3645 D1 implementor suite; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3969 step 3 profile access: listed migration 20281216003969 (renamed from 20281214003969 to sort after 20281215004490) after 20281215004490 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4238 unfinished forms CI fix: #1931 and #2117 filtered replays skip 20281217004238 and 20281218004238 by EXACT filename; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4571 automatic-card routes save: listed migration 20281220004571 (renamed from 20281217004571 to sort after 20281219004238) after 20281219004238 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4238 social answer: 20281221004238 added to the #1857, #1931 and #2117 expectedFiles; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4677 rework: re-sealed after registering the tester adversarial pg17 suite and sidecar beside the implementor suite; MANIFEST.json phase3eContractSha256 matches.
// #4677 merge of origin/main 7b78417604: kept every main registration and renumbered the #4677 migrations to 20281223004677 and 20281223014677 (after the queued 20281222004691) in the #1857, #1931 and #2117 lanes; re-sealed.
// #4677 merge of origin/main 015b26d869: kept main's #4238 video hero replay change; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4677 merge of origin/main ca3f606e15: listed main's 20281221004238 before the #4677 migrations; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4677 merge of origin/main 49ce074b35: kept main's #4691 rooms module (20281222004691) before the #4677 migrations and its pg17 suite beside ours; re-sealed.
// #4677 Work board cost fix: listed migration 20281225004677 after 20281223014677 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4718 stay constraint names (on top of main 50d8c2270c): re-sealed after registering the pg17 suite issue_4718_stay_constraint_names.implementor and its sidecar in the #1931 and #2117 inventories; MANIFEST.json phase3eContractSha256 matches.
// #4691 room lifecycle (on top of main 911289d2a8): re-sealed after listing migration 20281227004691 and its pg17 suite; MANIFEST.json phase3eContractSha256 matches.
// #4720 host demo polish (on top of main 48d76d15c0): listed migration 20281228004720 after 20281227004691 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4656 picture texts: renumbered its migration to 20281230004656 (above main's 20281228004720) and listed it after 20281228004720 in the #1857, #1931 and #2117 lanes, with its pg17 suite in the #1931 and #2117 inventories; merged origin/main df0715cebc; re-sealed.
// #3281 S8: listed migration 20281228003281 after 20281225004677 in the #1857, #1931 and #2117 lanes, skipped it in the #1931 and #2117 filtered replays, and registered its pg17 suite and sidecar; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3281 switch-on: listed migration 20281228013281 after 20281228003281 in the #1857, #1931 and #2117 lanes, skipped it in the #1931 and #2117 filtered replays, and registered its pg17 suite and sidecar; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3281 experience writer: listed migration 20281228023281 after 20281228013281 in the #1857, #1931 and #2117 lanes, skipped it in the #1931 and #2117 filtered replays, and registered its pg17 suite and sidecar; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3281 merge of origin/main 7edaddb560: kept main's #4691 room lifecycle (20281227004691) and #4720 (20281228004720) registrations beside the #3281 migrations in filename order; re-sealed.
// #3281 merge of origin/main f4de544e78: kept main's #4656 (20281230004656) registration after the #3281 migrations in filename order; re-sealed.
// #4691 room service on approval (on top of main a8b461ffa3): re-sealed after listing migration 20281231004691, skipping it in the filtered #1931/#2117 replays and registering its pg17 suite; MANIFEST.json phase3eContractSha256 matches.
// #4691 room service on approval, tester adversarial suite: re-sealed after registering issue_4691_room_service_on_approval.tester.adversarial and its sidecar; MANIFEST.json phase3eContractSha256 matches.
// #4691 room service on approval: merged origin/main d352326f20 (#3281 add-ons) — kept the #3281 skips and registrations before 20281231004691 in filename order; re-sealed.
// #4599 Ari multi-model continuation cost: re-sealed after listing migration 20281231014599, skipping it in the filtered pre-#1931 replay and registering its pg17 suite; MANIFEST.json phase3eContractSha256 matches.
// #3281 add-ons all options: merged origin/main a5076304c2 (#4599) — listed 20290101033281 after 20281231014599 in filename order; re-sealed.
// #3281 add-ons all options: skipped 20290101033281 in the filtered pre-#1931 replays (it reads #1931-family objects); re-sealed.
// #3729 multi-table pick: listed 20290101093729 after 20290101033281 (sorted), skipped it in the filtered pre-#1931 replays and registered its pg17 suite and sidecar; re-sealed.
// #4737 brand custom links check: re-sealed after listing migration 20290101054737 and registering its pg17 suite; MANIFEST.json phase3eContractSha256 matches.
// #4737 rework: skipped 20290101054737 in the filtered #1931/#2117 replays (it patches ari_update_brand_context, whose #1023 body those lanes skip); re-sealed.
// #4737 migration renamed 20290101054737 -> 20290101104737 (strictly after #3729 20290101093729) in every lane and replay skip; re-sealed.
// #4736 bank country change: merged origin/main 12d6f4aef7 (#4737); moved the migration to 20290101114736 (strictly after #4737 20290101104737) and listed it after #4737 in the #1857, #1931 and #2117 lanes; registered its pg17 suite and sidecar in the #1931 and #2117 inventories (no filtered-replay skip: plpgsql only, nothing resolved at create time); re-sealed.
// #3729: merged origin/main (#4736, #4737); ordered 20290101093729 before 20290101104737; re-sealed.
// #4734 support hand-off and send keys: merged origin/main 1ecd39c3ff (#3729); moved the migration to 20290101124734 (strictly after #4736 20290101114736) and listed it after #4736 in every lane; kept its two pg17 suites and sidecars in the #1931 and #2117 inventories; re-sealed.
// #4607 venue sites: listed 20290101134607 after #4734 20290101124734 in every lane that lists every migration (1857, 1931, 2117) and its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4743 demo cap and pick-up (merged origin/main with #4607): listed 20290101134743 after #4607 20290101134607 in the #1857, #1931 and #2117 lanes; added its two pg17 suites and sidecars to the #1931 and #2117 inventories; skipped it by exact filename in both filtered replays (it re-creates #4640 functions those replays skip); re-sealed.
// #3281 3d/3e stop address choice and meeting point: listed 20290102003281 and 20290102013281 after #4743 20290101134743 in the #1857, #1931 and #2117 lanes; added their two pg17 suites and sidecars to the #1931 and #2117 inventories; skipped both by exact filename in both filtered replays (md5-guarded patches of bodies those replays skip); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3281 3d/3e tester: added the two tester adversarial pg17 suites and sidecars to the #1931 and #2117 inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3281 3e meeting point email: listed 20290102023281 after 20290102013281 in the #1857, #1931 and #2117 lanes; skipped it by exact filename in both filtered replays; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4794 retire team drafts Phase 1: re-sealed after registering 20290104014794 and its two pg17 suites; MANIFEST.json phase3eContractSha256 matches (Seth approved 6 Dec).
// #4794 drop team drafts Phase 2: re-sealed after registering 20290105004794 and its pg17 suite; MANIFEST.json phase3eContractSha256 matches (Seth approved 6 Dec).
// #4810 call panel person_id: re-sealed after registering 20290106004810 and its pg17 suite; MANIFEST.json phase3eContractSha256 matches.
// #3281 When-save single owner: re-sealed after registering 20290107003281 and its two pg17 suites; MANIFEST.json phase3eContractSha256 matches.
// #4814 shared card: re-sealed after registering 20290108004814 in the #1857, #1931 and #2117 lanes and its SQL suite and sidecar in the #1931 and #2117 inventories (on top of origin/main 31b827fe03); MANIFEST.json phase3eContractSha256 matches.
// #4820: re-sealed after registering 20290108004820, 20290108014820, 20290108024820 and 20290108034820 (skipped in both filtered replays) and the five #4820 pg17 suites; MANIFEST.json phase3eContractSha256 matches.
// #4557 / #4828 visibility and guest adding: re-sealed after registering 20290109004828 in the #1857, #1931 and #2117 lanes and its pg17 suite and sidecar in the #1931 and #2117 inventories; MANIFEST.json phase3eContractSha256 matches.
// #4830 Buy X, get Y: re-sealed after registering the seven 20290110*4830 migrations in the #1857, #1931 and #2117 lanes, the ten #4830 pg17 suites and sidecars in the #1931 and #2117 inventories, and skipping the #4830 migrations by exact filename in the filtered #1931 (all seven) and #2117 (S2-S2f) replays; MANIFEST.json phase3eContractSha256 matches.
// #4599 Ari routing pilot: re-sealed after listing migration 20290111004599, skipping it in the filtered pre-#1931 replay and registering its pg17 suite; MANIFEST.json phase3eContractSha256 matches.
// #3281 item 7 roster booked start: re-sealed after listing migration 20290111013281, skipping it in the filtered pre-#1931 replay and registering its pg17 suite; MANIFEST.json phase3eContractSha256 matches.
// #3281 roster cursor zone: re-sealed after listing migration 20290111023281 after 20290111013281 and skipping it in the filtered pre-#1931 replay; MANIFEST.json phase3eContractSha256 matches.
// #3281 all-brand roster: re-sealed after listing migrations 20290111033281 and 20290111043281 after 20290111023281, skipping both in the filtered pre-#1931 replay and registering the roster parity pg17 suite; MANIFEST.json phase3eContractSha256 matches.
// #3281 all-brand roster: re-sealed after skipping 20290111043281 in the #2117 filtered replay; MANIFEST.json phase3eContractSha256 matches.
// #3281 rework: re-sealed after renaming the GA migration to 20290112003281 (applied last, after 20290111043281) and registering the tester's roster parity adversarial suite; MANIFEST.json phase3eContractSha256 matches.
// #3281 retest P2-1: re-sealed after renumbering the roster migrations to 20290113003281 (parity) and 20290113013281 (GA), after production's 20290112014844; MANIFEST.json phase3eContractSha256 matches.
// #4599 Ari shadow slots: re-sealed after listing migration 20290113024599 after 20290111023281 in the #1857, #1931 and #2117 lanes and its pg17 suite in the #1931 and #2117 lanes; MANIFEST.json phase3eContractSha256 matches.
// #3281 merge of origin/main 90c1f396a3 (#4846): re-sealed with 20290113003281, 20290113013281 and 20290113024599 in version order in each lane; MANIFEST.json phase3eContractSha256 matches.
// #4844 gig due time zone: re-sealed after listing migration 20290112014844 after 20290111023281, skipping it in the filtered pre-#1931 replay and registering its pg17 suite and sidecar; MANIFEST.json phase3eContractSha256 matches.
// #4842 creator bank first currency: re-sealed after listing migrations 20290111054842 and 20290111064842 after 20290111023281 (before 20290112014844), skipping both in the filtered pre-#1931 replay and registering the implementor and tester pg17 suites and sidecars; MANIFEST.json phase3eContractSha256 matches.
// #4842 + #4844 merge of origin/main 90c1f396a3 (#4599 20290113024599): lane order 20290111023281, 20290111054842, 20290111064842, 20290112014844, 20290113024599; #4599 kept unskipped in the filtered replay as main has it; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4842 + #4844 merge of origin/main 88852ff8a2 (#4848, #3281 20290113003281 and 20290113013281): lane order 20290111023281, 20290111054842, 20290111064842, 20290112014844, 20290113003281, 20290113013281, 20290113024599; both sides' filtered-replay skips kept; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 outreach CRM: re-sealed after registering the 21 #4847 migrations (20290114014847..20290114214847) and their pg17 suites and sidecars in the #1857, #1931 and #2117 inventories; MANIFEST.json phase3eContractSha256 matches.
// #4847 P8: M22, M23 and M24 (20290115014847, 20290115024847, 20290115034847) and the review brand-evidence suite registered in the #1857, #1931 and #2117 inventories; all 23 #4847 migrations skipped in the filtered pre-#1931 and pre-#2117 replays (they read forms, form_sessions and booking_reminder_jobs, which those replays never create); re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 P9: M24 and M25 (20290115034847, 20290115044847) and the P9 stage-proof suite registered in the #1857, #1931 and #2117 inventories; all 25 #4847 migrations skipped in the filtered pre-#1931 and pre-#2117 replays (they read forms, form_sessions and booking_reminder_jobs, which those replays never create); re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 card email (Gmail, From picker): M26 (20290115054847) and the email-senders suite registered in the #1857, #1931 and #2117 inventories; M26 skipped in the filtered pre-#1931 and pre-#2117 replays; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 M27: M27 (20290115064847) and the card-links suite registered; M27 skipped in the filtered replays; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 M28: M28 (20290115074847) and the demo-tasks suite registered; M28 skipped in the filtered replays; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 M29 (a host card is a person): M29 (20290115084847) and the person-cards suite registered; M29 skipped in the filtered replays; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 B1 (the host library): M30 and M31 and the host-library suite registered; M30 and M31 skipped in the filtered replays; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 B3 (upload links, share links, Used on, Drive import): M34 to M37 and the upload-links suite registered; M34 to M37 skipped in the filtered replays; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 M38 (email threads and signatures): M38 and the email-threads suite registered; M38 skipped in the filtered replays; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 M39 (email HTML): M39 and the email-html suite registered; M39 skipped in the filtered replays; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 M40 (setup email words): M40 and the setup-email-words suite registered; M40 skipped in the filtered replays; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 M41 and M42 (the next-action engine; the call schedule and escalation): M41 (20290115204847) and M42 (20290115214847) registered in the #1857, #1931 and #2117 inventories and the next-action-engine and call-schedule-escalation suites in the #1931 and #2117 ones; M41 and M42 skipped in the filtered pre-#1931 and pre-#2117 replays; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 M43 (round emails and booking moves): M43 (20290115224847) registered in the #1857, #1931 and #2117 inventories and the round-emails-booking-moves suite in the #1931 and #2117 ones; M43 skipped in the filtered pre-#1931 and pre-#2117 replays; re-sealed.
// #4847 M44 (card tokens): M44 (20290115234847) registered in the #1857, #1931 and #2117 inventories and the card-tokens suite in the #1931 and #2117 ones; M44 skipped in the filtered pre-#1931 and pre-#2117 replays; re-sealed.
// #4844 gig today in listing zone: re-sealed after listing migration 20290114014844 after 20290113024599, skipping it in the filtered pre-#1931 replay and registering its pg17 suite and sidecar; MANIFEST.json phase3eContractSha256 matches.
// #4842 rates follow bank: re-sealed after listing migration 20290115004842 after 20290114014844, skipping it in the filtered pre-#1931 replay and registering its pg17 suite and sidecar; MANIFEST.json phase3eContractSha256 matches.
// #4764 Feature Guide visibility words: listed migration 20290116034764 after 20290115004842 in the #1857, #1931 and #2117 lanes (a data-only UPDATE, so no lane skips it) and registered its pg17 suite and sidecar; re-sealed.
// #4764 contacts to guest list: listed migrations 20290116044764, 20290116054764, 20290116064764 and 20290116074764 (renamed from 20290116004764-20290116034764 so they sort after the Feature Guide words migration 20290116034764) after 20290115004842 in the #1857, #1931 and #2117 lanes, skipped all four in the filtered pre-#1931 replay (044764 patches #1931-era bodies by exact anchors; the rest build on it), and registered their four pg17 suites and sidecars; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4764 pre-#2117 replay: skipped 20290116044764-074764 by exact filename; re-sealed.
// #4847 merge with main (13 Dec): both sides' inventories kept (the #4847 M1–M44 and the #4844/#4842/#4764 entries); re-sealed.
// #4888 brand sales stats: listed migration 20290117014888 after 20290116094847 in the #1857, #1931 and #2117 lanes, skipped it in the filtered pre-#1931 and pre-#2117 replays (its function body reads tickets.admits_count, which only the skipped #3281 R2 migration adds), and registered its pg17 suite and sidecar; re-sealed.
// #4847 M47: merged origin/main 4f59de2849 (#4888 20290117014888 kept after M47 in the #1857, #1931 and #2117 lanes and both skip lists); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3281 cancelled nights server: 20290119003281 registered in the #1857, #1931 and #2117 inventories and its pg17 suite in the #1931 and #2117 ones; skipped in the filtered pre-#1931 and pre-#2117 replays (its drift guard pins issue_3281_when_snapshot_from_dates, issue_3426_offering_schedule and business_cancel_event_date, whose migrations those replays skip); re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4894 Guest chat staff hidden: listed migration 20290119004894 after 20290118104847 in the #1857, #1931 and #2117 lanes, skipped it in the filtered pre-#1931 and pre-#2117 replays (it re-emits #4459 and #4579 readers, which both skip), and registered its pg17 suite and sidecar; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4894 tester adversarial suite registered in the #1931 and #2117 inventories; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4569 WhatsApp codes: migration 20290120004569 registered in the #1857, #1931 and #2117 inventories; re-sealed.
// #4880 venue Revenue card: migration 20290121004880 registered after #4569's in the #1857, #1931 and #2117 inventories, skipped in the filtered pre-#1931 and pre-#2117 replays, and its pg17 suite and sidecar registered; re-sealed.
// #4912 Explorer activation: migration 20290122004912 registered after #4880's in the #1857, #1931 and #2117 inventories, skipped in the filtered replay that skips #4226 (it alters person_journey, which #4226 creates), and its pg17 suite and sidecar registered; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 call jobs: migration 20290123004847 (M49) registered after #4912's in the #1857, #1931 and #2117 inventories; re-sealed.
// #4847 M50 PressOne contacts: migration 20290123014847 and its pg17 suite registered after #4912 in the #1857, #1931 and #2117 inventories; re-sealed.
// #4847 M50 PressOne contacts: migration 20290123014847 and its pg17 suite registered after #4912 in the #1857, #1931 and #2117 inventories; re-sealed.
// #4928 S1 unfinished checkouts: migration 20290201004928 and its pg17 suite registered after #4847 M50 / #4912 in the #1857, #1931 and #2117 inventories; skipped on the #1931 lane (references brand_discounts); re-sealed.
// #4928 S1 rework: the tester's pg17 suite (issue_4928_unfinished_checkouts.tester.pg17.test.sql) registered beside the implementor suite in the #1857 and #2117 inventories; re-sealed.
// #4928 S2 reminders: the S2 pg17 suite (issue_4928_unfinished_reminders.implementor.pg17.test.sql) registered beside the S1 suites in the #1931 and #2117 inventories; re-sealed.
// #4928 S3 host: the host pg17 suite (issue_4928_unfinished_host.implementor.pg17.test.sql) registered beside the S1 and S2 suites in the #1931 and #2117 inventories; re-sealed.
// #4931 brand guest media and host notifications: migrations 20290125004931 and 20290130004931 registered in the #1857, #1931 and #2117 inventories, 20290125004931 skipped by exact filename in the filtered pre-#1931 replay (it calls issue_4459_is_brand_guest_team, which only a skipped migration defines), and both pg17 suites and sidecars registered in #1931 and #2117; re-sealed.
// #4928 S4: the Message pg17 suite (issue_4928_unfinished_message.implementor.pg17.test.sql) registered beside the S1-S3 suites in the #1931 and #2117 inventories; re-sealed.
// #4928 S5: the early checkout start pg17 suite (issue_4928_unfinished_ad_start.implementor.pg17.test.sql) registered beside the S1-S4 suites in the #1931 and #2117 inventories; re-sealed.
// #4928 S6: the Admin pg17 suite (issue_4928_unfinished_admin.implementor.pg17.test.sql) registered beside the S1-S5 suites in the #1931 and #2117 inventories; re-sealed.
// #4931 guest roster speed: 20290131004931 registered in the #1857, #1931 and #2117 inventories and skipped by exact filename in both filtered pre-#1931 replays.
// #4928: migration renamed 20290131004928 → 20290201004928 to sort after #4931's 20290131004931 (latest applied in production); re-sealed.
// #4943 read architecture: migrations 20290211004943..20290217004943 registered in the #1857, #1931 and #2117 inventories and their five pg17 suites and sidecars in #1931 and #2117; the Discover snapshot migrations (freshness, trips_experiences, venues, stays, city_snapshots on the pre-#1931 lane; venues, stays, city_snapshots on the pre-#2117 lane) skipped by exact filename in the filtered replays (they need brand_discounts, venue_membership_*, discover_v2_radius_km, issue_4174_explorer_brand_visible); re-sealed.
// #4943 interim chain: 20290212 (four-argument serving_discover, dropped by 20290217) skipped in the pre-#1931 replay, and 20290212 to 20290214 in the pre-#2117 replay, so no lane ends with the interim anon-executable function; re-sealed.
// #4569 Nigerian sign-in texts on Termii: migration 20290218004569 (otp_own_codes, otp_termii_sms_settings; needs only auth.users) registered in the #1857, #1931 and #2117 replay inventories, and its pg17 suite and sidecar in #1931 and #2117; re-sealed.
// #4943 brand reach queue: migration 20290218004943 registered in the #1857, #1931 and #2117 inventories and its pg17 suite and sidecar in #1931 and #2117; re-sealed.
// #4847 M51 Flows foundation: migration 20290218104847 and its pg17 suite registered after M50 in the #1857, #1931 and #2117 inventories, skipped in the filtered pre-#1931 and pre-#2117 replays like M50; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 M52 Flows server rules: migration 20290219104847 and its pg17 suite registered after M51 in the #1857, #1931 and #2117 inventories, skipped in the filtered pre-#1931 and pre-#2117 replays like M51; re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 M53 Flows admin reads: migration 20290220104847 and its pg17 suite registered after M52 in the #1857, #1931 and #2117 inventories, skipped in the filtered replays like M52; re-sealed.
// #4847 M54 Flows follow-ons (S4b): migration 20290221104847 and its pg17 suite registered after M53 in the #1857, #1931 and #2117 inventories, skipped in the filtered replays like M53; re-sealed.
// #4847 M55 Flows S8 demo outcomes and touches: migration 20290222104847 and its pg17 suite registered after M54 (before M56, M57) in the #1857, #1931 and #2117 inventories, skipped in the filtered replays like M54; re-sealed.
// #4847 Flows renumber: after merging origin/main 9fa233ecff (#4931 20290125004931 and 20290130004931 kept before the Flows rows), M51..M59 renamed from 20290124104847..20290201104847 to 20290218104847..20290226104847 (same order, after every migration on main); re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 whole-branch tester: registered the tester adversarial pg17 suite and its sidecar after the M52 server-rules suite in the #1931 and #2117 inventories; re-sealed.
// #4847 merge of origin/main ba0068a9d9 (#4944 #4928, #4941 #4931 20290131004931): main rows kept before the Flows rows (20290131004931, 20290201004928, then M51..M59 20290218104847..20290226104847); re-sealed.
// #4847 merge of origin/main 8c86e577e3 (#4949 #4943 20290211004943..20290217104943, #4946, #4947, #4948): main's suites, inventory rows and filtered-replay skips kept beside the Flows rows; re-sealed.
// #4847 Flows renumber 2: M51..M59 renamed to 20290218104847..20290226104847 (same order and slugs) to sort after #4943's 20290217104943 (latest applied in production); re-sealed.
// #4847 merge of origin/main 11cf4f8ea3 (#4953 #4569 20290218004569, #4955 #4943 20290218004943): main's rows kept before the Flows rows, which stay last (20290218104847..20290226104847); re-sealed.
// #4928 polish: migration 20290227014928 (Admin Unsubscribed uses the host rule) registered after 20290217104943 in the #1857, #1931 and #2117 inventories, skipped by the pre-#1931 replay with 20290201004928, and its pg17 suite and sidecar added to the two #1931 inventories.
// #4928 lifetime revenue: migration 20290227024928 (Host lifetime revenue counts every sale as it happens) registered after 20290227014928 in the #1857, #1931 and #2117 inventories, skipped by the pre-#1931 replay with 20290227014928, and its pg17 suite and sidecar added to the two #1931 inventories; re-sealed.
// #4928 waiting sales and recent metrics: migrations 20290227034928 (Payments counts sales not yet filed) and 20290227044928 (Recent tiles carry Hub metrics) registered after 20290227024928 in the #1857, #1931 and #2117 inventories, skipped by the pre-#1931 replay with 20290227024928, and their pg17 suites and sidecars added to the two #1931 inventories; re-sealed.
// #4928 renumber: after Flows #4957 (M51..M59 20290218104847..20290226104847, applied in production) the four #4928 migrations moved from 20290218014928..20290218044928 to 20290227014928..20290227044928 and now follow M59 in the #1857, #1931 and #2117 inventories; same pre-#1931 replay skips; re-sealed.
// #4928 payout screen guard: issue_4928_payout_screen_reemit_hunks (structural test, sidecar, hunks) registered before the 20290227034928 pg17 suite in the #1931 and #2117 inventories; #3645 honest-states latest-definition check now skips only those guarded #4928 re-emits; re-sealed.
// #4943 checkout lock modes: migration 20290228004943 registered in the #1857, #1931 and #2117 inventories (skipped by exact filename in the #1931 and #2117 filtered replays) and its two pg17 suites, their sidecars and the pre-#4943 body fixture in #1931 and #2117; re-sealed.
// #4943 brand reach refresh fairness: migration 20290228014943 registered after 20290228004943 in the #1857, #1931 and #2117 inventories (replays standalone, no skip) and its pg17 suite and sidecar in the #1931 and #2117 ones
// #4962 rework: the tester's adversarial suite and the switch-off equivalence and contact-ownership suite (issue_4962_circle_default_on.tester.adversarial, issue_4962_circle_reach_rework.implementor) and their sidecars registered after the #4962 implementor suite in the two #1931 inventories; re-sealed.
// #4962 CI: migration 20290301004962 skipped by exact filename in the #1931 and #2117 filtered replays (its attendee reader needs tickets.holder_user_id, guest_comp_entries and venue_guest_list_entries from migrations those lanes skip); re-sealed.
// #4959 CI: migration 20290302004959 registered in the three full-replay inventories and skipped by exact filename in the #1931 and #2117 filtered replays (admin_audience_upcoming reads tickets.holder_user_id, holder_email and attendee_email from migrations those lanes skip), and the same for its PT409 follow-up 20290304004959; re-sealed.
// #4928 paystack settlement window: migration 20290303004928 (Paystack payouts waiting on the morning settlement read On its way) registered after 20290228014943 in the #1857, #1931 and #2117 inventories (replays standalone, no skip: it CREATE OR REPLACEs the 6-argument payout_screen_host_state that 20281208013645, applied in both filtered replays, defines) and its pg17 suite and sidecar in the #1931 and #2117 ones; re-sealed.
// #4962 followers reach: migration 20290304004962 registered in the #1857, #1931 and #2117 inventories (skipped by exact filename in the #1931 and #2117 filtered replays) and its implementor and tester pg17 suites and sidecars in #1931 and #2117; re-sealed after merging #4928's 20290303004928.
// #4943 step A: fifteen migrations 20290305004943..20290305504943 registered in the three full-replay inventories with their pg17 suites and sidecars; the deck box prefilter, stored CRM business line, paged CRM board, Gmail push single flight and thumbnail gate skipped by exact filename in the #1931 and #2117 filtered replays (each reads objects from migrations those lanes skip); re-sealed after merging origin/main 426eeb275b (#4928 20290303004928 and #4962 20290304004962 kept before the #4943 step A rows).
// #4959 Admin texts: migration 20290307004959 registered after 20290304004962 in the #1857, #1931 and #2117 inventories and skipped by exact filename in the #1931 and #2117 filtered replays (it alters admin_email_log and re-creates the #3720 claim and the #4419 list read); its pg17 suite and sidecar in the #1931 and #2117 ones; re-sealed.
// #4959 merge of origin/main (#4943): both registrations kept (the #4943 step A migrations and suites, then 20290307004959 and its suite); re-sealed.
// #4943 step B (2026-12-19): migration 20290308004943_issue_4943_thumb_reclaim_isolates_killer (renamed from 20290306004943 to sort after 20290307004959) registered after 20290307004959 in the three full-replay inventories (no filtered-lane skip: it only replaces the plpgsql tg_kick_pending_thumb_backfill); its K1-K4 cases live in the registered issue_4943_thumb_gate pg17 suite, and the pipeline host-thumbs deno suite has its own sidecar.
// #4847 M60 card links (2026-12-20): migration 20290308104847_issue_4847_m60_card_links_graded registered after 20290308004943 in the #1857, #1931 and #2117 inventories with its card_links pg17 suites and sidecars in the #1931 and #2117 ones, and skipped by exact filename in the #1931 and #2117 filtered replays (it reads creator_profiles, forms, flows and CRM tables those lanes skip); re-sealed.
// #4943 step B slice B1 (2026-12-20): migrations 20290309204943_issue_4943_cron_registry_and_response_health and 20290309214943_issue_4943_adopt_unowned_cron_jobs registered after 20290308004943 in the three full-replay inventories (no filtered-lane skip: they create their own tables and functions, re-create the #1647 purge function and guard on pg_cron/pg_net/Vault); the issue_4943_b1_cron_registry pg17 suite, the registry contract deno suite and their sidecars in the #1931 and #2117 ones; re-sealed.
// #4943 B1 rework 1: the tester adversarial suite issue_4943_b1_cron_response_health.tester_adversarial and its sidecar registered after the B1 contract suite in the #1931 and #2117 inventories; re-sealed.
// #4943 B1 follow-up: 20290309224943 registered after 20290309214943; re-sealed.
// #4912 bundle B (city and event report): migration 20290310004912 (renamed from 20290309004912 to sort after #4943's cron registry, 20290309224943) registered after 20290309224943 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar before the #4912 activation suite and the launch-city parity Deno suite and sidecar after it in the #1931 and #2117 lists; no filtered-replay skip (every function is plpgsql, nothing is bound at CREATE); re-sealed.
// #4569 sign-in code send caps: 20290309234569 registered after 20290309224943 and its pg17 suite after the #4569 own-codes suite; re-sealed.
// #4969 GIF and chat files: migrations and pg17 suite registered in the full-replay inventories; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4912 bundle C (new explorer nudge): migration 20290311004912_issue_4912_explorer_save_nudge registered after 20290310004912 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar after the #4912 activation suite in the #1931 and #2117 lists; no filtered-replay skip (its functions are plpgsql, and its tables reference only auth.users and seeding_cities); re-sealed.
// #3281 bundle 4 (guest-list export follow-ups): migration 20290312003281_issue_3281_roster_export_followups registered after 20290311004912 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it drift-guards bodies they skip); its pg17 suite registered in both suite lists; re-sealed.
// paid-checkout-py-charge (#4988): migration 20290313100000_paid_checkout_py_charge_identity registered after 20290311004912 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar in the #1931 and #2117 lists
// #4847 tidy-up fix: migration 20290311104847_issue_4847_ops_reconcile_host_app_cards registered in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar in #1931 and #2117.
// #4847 People one screen + #4959 list upload: migrations 20290312004959 and 20290312104847 registered in the #1857, #1931 and #2117 inventories, their pg17 suites and sidecars in #1931 and #2117; both skipped by EXACT filename in the #1931 and #2117 filtered replays.
// #4995 + #4572 (PR #4996): migrations 20290314000100, 20290314000200 and 20290314000300 registered in the #1857, #1931 and #2117 inventories, their pg17 suites and sidecars in #1931 and #2117; 20290314000100 and 20290314000200 skipped by EXACT filename in the #1931 and #2117 filtered replays (they read claim_links, the #2489 gate, the #4508 reader and public_search_source_facts, which those lanes skip).
// #4962 deliverability: migrations 20290315004962/014962/024962/034962 registered after 20290304004959 in the #1857, #1931 and #2117 inventories (replay standalone in both filtered replays, no skip: every SQL-language body reads only columns those chains carry) and the two pg17 suites and their sidecars in the #1931 and #2117 ones; re-sealed.
// #4962 rework: the inbox-safe render test joins suite issue-873 expectedFiles and the tester pacing-grant race pg17 suite and sidecar join the #1931 and #2117 inventories; re-sealed.
// #4962 CI: migration 20290315014962 skipped by exact filename in the #1931 filtered replay (section 12b re-emits #4928 functions whose tables that lane skips); re-sealed.
// #4962 merge of main after #4970: phase3e contract re-locked over the merged MANIFEST.
// #4972 reach parity: 20290315014962 also skipped by exact filename in the #2117 filtered replay (section 13 re-emits issue_4273_decided_people, whose callees that lane skips); phase3e contract re-locked.
// #4962 merge of origin/main 34801abf2b (#4943 step A 20290305004943..20290305504943, #4959 Admin texts 20290307004959): main's rows, suites and filtered-replay skips kept; the four deliverability migrations renumbered 20290306004962..20290306034962 -> 20290315004962..20290315034962 to sort after production's 20290307004959 and listed after it in the #1857, #1931 and #2117 inventories, the 20290315014962 skips sitting after main's 20290307004959 skip in the #1931 and #2117 filtered replays; the inbox-safe render test joins suite issue-873 originPaths (#2882 SC-8); re-sealed.
// #4972 merge of origin/main (#4943 B1 cron registry, #4912, #4569, #4969, #3281, #4988, #4847, #4959, #4995/#4572 through 20290314000300): main's rows, suites and filtered-replay skips kept; the four deliverability migrations renumbered 20290308004962..20290308034962 -> 20290315004962..20290315034962 to sort after 20290314000300, inventories re-sorted, the 20290315014962 skips placed last in the #1931 and #2117 filtered replays; the #4972 combined-audience speed equivalence and timing pg17 suites and sidecars join the #1931 and #2117 inventories; re-sealed.
// #4972 renumbered again so #4943 B13 (20290315104943) can apply first: 20290315004962..034962 -> 20290315114962..144962 in the #1857, #1931 and #2117 inventories and the 20290315124962 filtered-replay skips; re-sealed.
// #4943 step B slice B2: migration 20290310064943_issue_4943_b2_reach_skip_unchanged registered after 20290309224943 in the three full-replay inventories, and its pg17 suite issue_4943_b2_reach_skip_unchanged.implementor plus sidecar in the #1931 and #2117 inventories; re-sealed.
// #4943 B2 rework: migration renumbered to 20290310064943 (after 20290310034943 and 20290310054969); the tester suite issue_4943_b2_reach_skip_unchanged.tester.adversarial and its sidecar registered beside the implementor suite; re-sealed.
// #4943 step B slice B6 (shadow): migration 20290314144943_issue_4943_b6_reach_shadow registered after 20290310064943 in the three full-replay inventories, and its pg17 suite issue_4943_b6_reach_shadow.implementor plus sidecar after the B2 suites in the #1931 and #2117 inventories; re-sealed.
// #4943 step B slice B5: migration 20290311034943_issue_4943_b5_public_search_dirty registered after 20290310054969 in the three full-replay inventories (no filtered-lane skip: it depends only on the #2986/#3197 search tables and functions, admin_config, pg_cron and the B1 registry), and its pg17 suite issue_4943_b5_public_search_dirty.implementor plus sidecar after the B1 suites in the #1931 and #2117 inventories; re-sealed.
// #4943 step B slice B5 tester: the adversarial pg17 suite issue_4943_b5_public_search_dirty.tester.adversarial plus sidecar registered after the B5 implementor suite in the #1931 and #2117 inventories; re-sealed.
// #4943 B8 due guards: migration 20290314104943_issue_4943_b8_due_guards registered in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar in #1931 and #2117; re-sealed.
// #4943 B9 (WhatsApp ringing push): migration 20290311114943_issue_4943_b9_wa_ringing_push (renumbered from 20290311044943 to sort after the production ledger head 20290311104847) registered after 20290311004912 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar after the #4943 B1 cron suites in the #1931 and #2117 lists; no filtered-replay skip (plpgsql only; the realtime.messages policy is guarded); re-sealed.
// #4943 B12 (Realtime publication trim): migration 20290313124943_issue_4943_b12_publication_trim (numbered after the production ledger head 20290313100000) registered after 20290313100000 in the #1857, #1931 and #2117 inventories, its pg17 publication-pin suite and sidecar before the #4943 B1 cron suites (sorted order) in the #1931 and #2117 lists; no filtered-replay skip (one guarded DO block, no CREATE-time binding); re-sealed.
// #4943 B7a (ops jobs woken by a change): migration 20290314114943_issue_4943_b7a_wake_ops registered after 20290313100000 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar after the B1 suites in the #1931 and #2117 lists; skipped by EXACT filename in both filtered replays (its crm_record_links trigger needs a table they never create); re-sealed.
// #4943 B7b (place pipeline jobs woken by a change): migration 20290314124943_issue_4943_b7b_wake_places registered after 20290314114943 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar after the B7a suite in the #1931 and #2117 lists; skipped by EXACT filename in both filtered replays (it extends the B7a objects those replays never create); re-sealed.
// #4943 B7c (sends woken by a change): migration 20290314134943_issue_4943_b7c_wake_sends registered after 20290314124943 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar after the B7b suite in the #1931 and #2117 lists; skipped by EXACT filename in both filtered replays (it extends the B7a/B7b tables they skip); re-sealed.
// #4943 B13 group 1 (notifications broadcast): migration 20290315104943_issue_4943_b13_notifications_broadcast registered after 20290314000300 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar before the #4943 B1 cron suites (byte order) in the #1931 and #2117 lists; no filtered-replay skip (plpgsql only; the realtime.messages policy is guarded); re-sealed.
// #4943 B13 group 2 (chat broadcast): migration 20290315154943_issue_4943_b13_chat_broadcast registered after 20290315104943 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar before the B13 notifications suite (byte order) in the #1931 and #2117 lists; skipped by EXACT filename in the #1931 filtered replay (its trigger names conversation_participants.history_visible_from from #4261 plan places, which that lane skips); re-sealed.
// #4943 B13 group 3 (orders broadcast): migration 20290315164943_issue_4943_b13_orders_broadcast registered after 20290315154943 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar after the B13 notifications suite (byte order) in the #1931 and #2117 lists; no filtered-replay skip (both the #1931 baseline and the #2117 phase-1 replays apply it cleanly: plpgsql triggers, SQL helpers on events and biz_is_brand_member_for_read, the realtime.messages policy guarded); re-sealed.
// #4943 step B combined (4943-step-b-all): merged drop-pgjwt, B2+B6, B3 + dead features, B4, B5, B8, B9, B12, B7a-c and B13 notifications/chat/orders onto origin/main d8da601657; every side's rows, suites and filtered-replay skips kept (lists sorted; the B7a-c and B13 chat skips sit beside main's #4962 skips); re-sealed once at the end; MANIFEST.json phase3eContractSha256 matches.
// #4943 step B combined, #2492 closure: 20290311034943 (B5) and 20290311114943 (B9) skipped by EXACT filename in the #1931 and #2117 filtered replays (B5 reads public_search_documents, address_visibility and path; B9 triggers on whatsapp_ringing; each lane skips the migrations that create them); re-sealed.
// #4943 B13 group 4 (door broadcast): migration 20290315174943_issue_4943_b13_door_broadcast registered after 20290315164943 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar after the B13 chat suite (byte order) in the #1931 and #2117 lists; skipped by EXACT filename in the #1931 filtered replay (its trigger is on door_pay_codes from #4271, which that lane never creates); the #2117 phase-1 replay applies it cleanly; re-sealed.
// #4943 step B combined: merged 4943-b13-door-broadcast 2fecd7e0ef (20290315174943, skipped by EXACT filename in the #1931 filtered replay beside the B13 chat skip); re-sealed.
// #4943 step B pending-venue repin: migration 20290315184943_issue_4943_venue_dependency_repin (#2099 pin owner; re-pins over the five backup and archive place_pool_id tables 20290311014943 dropped) registered after 20290315174943 in the #1857, #1931 and #2117 inventories, skipped by EXACT filename in the #1931 baseline and #2117 phase-1 filtered replays like every earlier repin, the #2099 path scope lists it and 20290311014943; re-sealed.
// #4943 step B B4 serving guard: 20290311024943 skipped by EXACT filename in the #1931 baseline and #2117 phase-1 filtered replays (its precheck needs cron job city_pipeline_tick, which only the #4276 conductor both lanes skip schedules); re-sealed.
// #4943 step B M1 grants: 20290311014943 skipped by EXACT filename in the #1931 baseline filtered replay (it skips both #4435 migrations, so M1 would create two definer functions fresh with anon EXECUTE production never has); re-sealed.
// #4943 step B B5 bounded take: migration 20290315194943_issue_4943_b5_reconcile_bounded_take (CREATE OR REPLACE of the B5 minute reconcile, its queue DELETE bounded by queued_at <= clock_timestamp() for the #4573 SC-4 gate) registered after 20290315184943 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar after the B5 suites (byte order) in the #1931 and #2117 lists; skipped by EXACT filename in the #1931 baseline and #2117 phase-1 filtered replays beside the B5 skip (both lanes skip 20290311034943); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4572 pending-venue rename (wizard venues): migration 20290315204572_issue_4572_pending_venue_rename_wizard (new #2099 pin owner; same dependency seal, rewrites the three #2099 function bodies) registered after 20290315194943 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar in the #1931 and #2117 lists; skipped by EXACT filename in the #1931 baseline and #2117 phase-1 filtered replays like every earlier repin; the #2099 path scope lists it; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4572 follow-up (NULL place): migration 20290315214572_issue_4572_rename_availability_pool_null (new #2099 pin owner; same seal) registered after 20290315204572 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar in the #1931 and #2117 lists; skipped by EXACT filename in the #1931 baseline and #2117 phase-1 filtered replays like every earlier repin; the #2099 path scope lists it; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3281 bundle 5 (door sales closed when every date is cancelled): migration 20290316003281_issue_3281_door_open_dates registered after 20290315144962 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it drift-guards issue_4830_door_price, which S2c defines and both skip); its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #3281 bundle 5 merge of origin/main 97b5fd95a (#5001, #5007, #5010: #4943 step B through 20290315194943): main's rows, suites and filtered-replay skips kept; 20290316003281_issue_3281_door_open_dates listed after 20290315194943 in the #1857, #1931 and #2117 inventories, its EXACT-filename skips kept beside main's in the #1931 baseline and #2117 phase-1 filtered replays, its pg17 suite and sidecar kept in both suite lists; re-sealed.
// #3281 bundle 5 merge of origin/main a82bfb5dc (#5009: #4572 pending-venue rename 20290315204572 and 20290315214572): main's rows and suites kept, this branch's 20290316003281 row after them; re-sealed.
// #4931 cancelled-event guest notices: migration 20290317004931_issue_4931_cancelled_event_guest_notices registered after 20290316003281 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (they skip the #3281 migrations it reads and drift-guards); its pg17 suite, structural test, hunks file and sidecars registered in both suite lists; re-sealed.
// #4931 push sender and moments: migrations 20290317104931, 124931, 134931, 144931 and 154931 registered after 20290317004931 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays; five pg17 suites added to both suite lists.
// #3281 bundle 6 (card from price): migration 20290318003281_issue_3281_card_from_price registered after 20290317154931 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it md5-guards four public readers that 20270707003426 and 20280719004420 define, and both replays skip those); its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #4931 no quiet hours: migration 20290318004931_issue_4931_no_quiet_hours registered after 20290317154931 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it edits the push sender and moments functions they skip); one pg17 suite added to both suite lists.
// #4931 no quiet hours merge of origin/main 6643947857 (#5021: #3281 card from price 20290318003281): main's row, suite and filtered-replay skips kept, this branch's 20290318004931 row after them; re-sealed.
// #3281 bundle 7a (partial refund admission, per stop keeps ticket): migrations 20290319003281_issue_3281_partial_refund_admission and 20290319013281_issue_3281_per_stop_keeps_ticket registered after 20290318004931 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (each md5-guards and rewrites live function bodies that migrations skipped there define); their two pg17 suites and sidecars registered in both suite lists; re-sealed.
// #3281 bundle 7c (refund-all preflight): migration 20290320003281_issue_3281_refund_all_preflight registered after 20290319013281 in the #1857, #1931 and #2117 inventories; it adds one plpgsql function and guards no existing body, so neither filtered replay skips it; its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #4995 approved details everywhere (PR #5029): migration 20290319104995_issue_4995_approved_details_everywhere registered after 20290319013281 and before 20290320003281 in the #1857, #1931 and #2117 inventories; it replaces two plpgsql bodies outright, guards no existing body and registers its gate carriers only where that table exists, so neither filtered replay skips it; its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #5023 City report: migration 20290320004023_issue_5023_city_report registered after 20290319013281 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it reads the private-event, address-privacy, card-price and brand-visibility functions they skip); its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #4995 plus-one link address: migration 20290320104995_issue_4995_plus_one_link_address registered after 20290320004023 in the #1857, #1931 and #2117 inventories; it replaces one plpgsql body outright, guards no existing body and registers its gate carrier only where that table exists, so neither filtered replay skips it; its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #3281 bundle 7c-2 (refund settles right tickets): migration 20290321003281_issue_3281_refund_settles_right_tickets registered after 20290320104995 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it md5-guards and rewrites refund function bodies that migrations skipped there define); its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #3281 bundle 7d (event cards from price): migration 20290322003281_issue_3281_event_cards_from_price registered after 20290321003281 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it md5-guards and rewrites price readers that migrations skipped there define); its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #4995 published event keeps no draft copy: migration 20290321104995_issue_4995_published_event_drops_draft_copy registered after 20290321003281 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it replaces the #2489 and #4420 theme functions they skip); its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #5023 City report repeats: migration 20290322005023_issue_5023_city_report_repeats registered after 20290322003281 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it builds on the City report tables of 20290320004023, which they skip); its checks are in the existing City report suite; re-sealed.
// #5040 end friendship: migration 20290323005040_issue_5040_end_friendship registered after 20290322005023 in the #1857, #1931 and #2117 inventories, not skipped by either filtered replay (every function it replaces is in the baseline); one pg17 suite added to both suite inventories; re-sealed.
// #3281 bundle 7f (door payments close on cancel): migration 20290323003281_issue_3281_door_payments_close_on_cancel registered after 20290322005023 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it md5-guards and replaces a #4271 door body that migrations skipped there define); its two pg17 suites and sidecars registered in both suite lists; re-sealed.
// #5023 City report page reading: migration 20290324005023_issue_5023_city_report_page_reading registered after 20290323005040 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it replaces a City report function of 20290320004023, which they skip); its checks are in the existing City report suite; re-sealed.
// #4995 signed-in event address rule: migration 20290323104995_issue_4995_signed_in_event_address_rule registered after 20290323005040 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it calls the #2489 address test they skip); its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #3281 bundle 7f-2 (door code lock order): migration 20290324003281_issue_3281_door_code_lock_order registered after 20290323104995 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it md5-guards and patches biz_update_live_trip, and adds a trigger on event_dates.status, a column that migrations skipped there add); its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #5023 City report proof: migration 20290326005023_issue_5023_city_report_proof registered after 20290324005023 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it builds on the City report tables of 20290320004023, which they skip); its checks are in the existing City report suite; re-sealed.
// #4931 notifications: migrations 20290325004931_issue_4931_notification_inbox, 20290325014931_issue_4931_push_alerts, 20290325024931_issue_4931_database_alert_words, 20290325034931_issue_4931_alert_times, 20290325044931_issue_4931_pushes, 20290325054931_issue_4931_push_page, 20290325064931_issue_4931_news_lane, 20290325074931_issue_4931_push_drafts, 20290325084931_issue_4931_custom_alert_rules, 20290325094931_issue_4931_custom_alert_runner, 20290325104931_issue_4931_custom_alerts_switch_shown, 20290325114931_issue_4931_more_alert_words, 20290325124931_issue_4931_custom_alert_sets, 20290325134931_issue_4931_push_tapped, 20290325144931_issue_4931_alerts_that_wait, 20290325154931_issue_4931_payment_alert_words, 20290325164931_issue_4931_host_still_open, 20290325174931_issue_4931_dispute_support_ticket, 20290325184931_issue_4931_paystack_real_dispute_deadline registered after 20290324005023 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (they rewrite push functions those replays skip); pg17 suites issue_4931_alert_settings, issue_4931_alerts_that_wait, issue_4931_custom_alert_rules, issue_4931_custom_alert_runner, issue_4931_database_alert_words, issue_4931_dispute_tickets, issue_4931_friend_again, issue_4931_host_still_open, issue_4931_more_alert_words, issue_4931_news_lane, issue_4931_notification_inbox, issue_4931_payment_alert_words, issue_4931_paystack_dispute_deadline, issue_4931_push_drafts, issue_4931_pushes added to both suite lists.
// #5022 (discount money): migrations 20290401000000-20290401090000 registered after 20290321003281 in the #1857, #1931 and #2117 inventories; those that rewrite or read objects a filtered replay skips are skipped there by EXACT filename; their pg17 suites and sidecars registered in both suite lists; re-sealed.
// #5022 loyalty: migrations 20290402000000 through 20290402006000 registered after 20290321003281 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays; 4 pg17 suites and their shared fixture added to both suite lists. Migration 20290402007000 (the Feature Guide entry) registered after them; it only adds one row to the #3720 guide tables, which both filtered replays build, so neither skips it; its pg17 suite and sidecar added to both suite lists; re-sealed.
// #5023 City report faults: migration 20290403005023_issue_5023_city_report_faults registered after 20290402007000 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it builds on the City report tables of 20290320004023, which those replays skip).
// #5023 City report leftovers: migration 20290405005023_issue_5023_city_report_leftovers registered after 20290403005023 in the same three inventories and skipped by EXACT filename in both filtered replays, for the same reason.
// #5022 loyalty: the two-session suite (issue_5022_loyalty_races) added to both suite lists.
// #5022 loyalty: the last-days suite (issue_5022_loyalty_last_days) added to both suite lists.
// #4764 cancelled RSVP: migration 20290406004764_issue_4764_cancelled_rsvp_reads_cancelled registered after 20290405005023 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays; its pg17 suite and sidecar added to both suite lists.
// #4931 guest list count and inbox faults: migrations 20290407004931_issue_4931_roster_all_count and 20290407014931_issue_4931_inbox_two_faults registered in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (they patch functions of 20290113003281, 20290317104931 and 20290325164931, which those replays skip); their pg17 suites and sidecars registered in both suite lists; re-sealed.
// #4931 old RSVP alerts: migration 20290407024931_issue_4931_old_rsvp_alerts registered in the #1857, #1931 and #2117 inventories (it changes rows only and finds none in a replay, so no replay skips it); its pg17 suite and sidecar registered in the two suite lists; re-sealed.
// #4508 web plus-ones: migration 20290410004508_issue_4508_web_plus_ones registered after 20290407024931 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it alters a table of 20281119014508, which they skip); its pg17 suite and sidecar added to both suite lists; re-sealed.
// #4508 plus-ones wait: migration 20290410014508_issue_4508_plus_ones_wait_until_in registered after 20290410004508 in the #1857, #1931 and #2117 inventories (it only replaces a function of 20270204001447, which every replay builds, so no replay skips it); its pg17 suite and sidecar added to both suite lists; re-sealed.
// #5073 creators push audience: migration 20290411005073_issue_5073_push_creators_audience registered after 20290410014508 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it patches functions of 20290325044931 and 20290325074931, which they skip); its pg17 suite and sidecar added to both suite lists; re-sealed.
// #5022 Till checks: migration 20290412000000_issue_5022_till_close_empty registered after 20290411005073 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it re-creates functions on Till tables those replays skip); 2 pg17 suites added to both suite lists.
// #5022 Till refunds: migrations 20290413000000 through 20290413008000 registered after 20290412000000 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (they re-create functions on Till and refund objects those replays skip); 12 pg17 suites and their shared fixture added to both suite lists.
// #4764 phone contacts get Blasts: migration 20290414004764_issue_4764_phone_contacts_get_blasts registered after 20290413008000 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it edits functions the #4764 and #4962 migrations those replays skip had changed).
// #5022 loyalty messages are sent: migration 20290415000000_issue_5022_loyalty_messages_sent registered after 20290414004764 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it rewrites functions the loyalty and #4931 migrations those replays skip had made); its suite (issue_5022_loyalty_messages) added to both suite lists.
// #4943 step B slice B6 (switch): migration 20290415004943_issue_4943_b6_reach_change_driven registered after 20290415000000 in the #1857, #1931 and #2117 inventories (no filtered-lane skip: it re-creates one brand reach function whose tables and shadow helpers those replays already apply), and its pg17 suite issue_4943_b6_reach_change_driven.implementor plus sidecar before the B6 shadow suite in the #1931 and #2117 inventories; re-sealed.
// #4943 step B slice B6 (switch): pg17 suite issue_4943_b6_reach_change_driven.tester.adversarial plus sidecar added after the implementor suite in the #1931 and #2117 inventories; re-sealed.
const LOCKED_PHASE3E_CONTRACT_SHA256 = "996b58350241b8addb89a674ec865b42bb15b0679b85206f923918f28cd94b51";
export function phase3eContractRows(manifest) {
  const capabilities = manifest.commandCapabilities?.commands || [];
  const origins = manifest.legacyOrigins || [];
  return (manifest.suites || []).filter((suite) => suite.migrationWave === POSTGRES_WAVE).map((suite) => ({
    id: suite.id, origin: suite.origin, class: suite.class, lifecycle: suite.lifecycle, ownerIssue: suite.ownerIssue,
    runtime: suite.runtime, setupProfile: suite.setupProfile, timeoutSeconds: suite.timeoutSeconds,
    databaseName: suite.databaseName, isolation: suite.isolation,
    originPaths: suite.originPaths, expectedFiles: suite.expectedFiles, envNames: suite.envNames,
    templateReplay: suite.templateReplay || null,
    additionalDatabases: suite.additionalDatabases || null,
    portDatabaseAliases: suite.portDatabaseAliases || null,
    steps: (suite.steps || []).map((step) => ({ name: step.name, originJob: step.originJob, cwd: step.cwd,
      run: step.run, env: step.env || null, commandId: step.commandId })),
    capabilities: capabilities.filter((capability) => capability.suiteId === suite.id),
    workflowSha256: origins.find((item) => `.github/workflows/${item.stem}.${item.extension}` === suite.origin)?.workflowMetadata?.sourceSha256 ?? null,
  }));
}
export function phase3eContractDigest(manifest) {
  return crypto.createHash("sha256").update(JSON.stringify(phase3eContractRows(manifest))).digest("hex");
}
const PINNED_CHECKOUT = "actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683";
const PINNED_SETUP_NODE = "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020";
const PINNED_UPLOAD_ARTIFACT = "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02";
const PHASE3_WAVE_LIFECYCLES = new Set(["shadow-active", "batched-historical"]);
const PHASE3A_WAVE = "phase3a-node-wave";
const PHASE3B_WAVE = "phase3b-postgres-wave";
// [#2438 SC-13] The two reviewed Phase 3B lifecycles. The wave is atomic in one
// of them; there is no third form and a mixed wave is red.
const PHASE3B_SHADOW_LIFECYCLE = "shadow-active";
const PHASE3B_TERMINAL_LIFECYCLE = "batched-historical";
const PHASE3B_ATOMIC_LIFECYCLES = new Set([PHASE3B_SHADOW_LIFECYCLE, PHASE3B_TERMINAL_LIFECYCLE]);
const PHASE3C_WAVE = "phase3c-deno-wave";
// [#2439 SC-11.1] Phase 3C is one atomic wave in exactly one of the two reviewed
// lifecycles. A mixed wave (16 terminal + 1 shadow) is red by construction.
const PHASE3C_ATOMIC_LIFECYCLES = new Set([PHASE3B_SHADOW_LIFECYCLE, PHASE3B_TERMINAL_LIFECYCLE]);
const PHASE3C_SUITE_COUNT = 17;

/**
 * [#2439] THE lane derivation. Read this before adding another wave.
 *
 * A suite runs in the PRIMARY lane of its matrix job unless it has been migrated
 * into a reviewed secondary/tertiary execution class hosted inside that job. The
 * registry already records exactly that, and records it for no other reason:
 * `executionClass` is present on a migrated suite and ABSENT on a primary one.
 * Measured on this tree — Phase 1: 23 suites, 0 with executionClass; Phase 3A:
 * 32 suites, 0; Phase 3B: 12 suites, all 12; Phase 3C: 17 suites, all 17.
 *
 * Every lane decision in this repository must go through these two predicates.
 * Identifying a lane by WAVE NAME has now broken three times as soon as a second
 * wave appeared — the runner's leaf branch (SPEC item 11), two #2438 mutants that
 * selected positionally, and the reconciler's primary vector, which is what took
 * six batch hosts red on PR #2546. Adding `phase3cIds` beside `phase3bIds` would
 * have been the fourth. A name-free predicate cannot be broken by Phase 3D.
 *
 * @param {object} suite a registry suite record
 * @returns {boolean} true when the suite belongs to a migrated wave's own lane
 */
export function isMigratedSuite(suite) {
  return typeof suite?.executionClass === "string" && suite.executionClass.length > 0;
}

/** @returns {boolean} true when the suite is executed by the primary batch lane. */
export function isPrimarySuite(suite) {
  return !isMigratedSuite(suite);
}

/**
 * [PR #2546] THE canonical suite command fingerprint. There used to be two
 * implementations of this — one in run-suite-batch.mjs keyed on the leaf lane and
 * one in select-phase3b-suites.mjs keyed on the literal Phase 3B wave name — and
 * for a Phase 3C suite they produced DIFFERENT digests. The runner writes the
 * fingerprint and the reconciler checks it, so a divergence here is a
 * `primary-identity-mismatch` waiting for the next wave. One definition, imported
 * by both, makes the divergence unrepresentable.
 *
 * A migrated suite's fingerprint covers its env, its leaves and its bounded retry,
 * because all three are executable semantics the runner honours.
 */
export function suiteCommandFingerprint(suite) {
  const rows = isMigratedSuite(suite)
    ? suite.steps.map((step) => ({ commandId: step.commandId, cwd: step.cwd, invocation: step.invocation,
      env: step.env || null, children: step.children || null, ...(step.retry ? { retry: step.retry } : {}) }))
    : suite.steps.map((step) => ({ commandId: step.commandId, cwd: step.cwd, invocation: step.invocation }));
  return crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

const PHASE3C_OUTER_COUNT = 46;
const PHASE3C_LEAF_COUNT = 54;
const PHASE3C_INSTALL_COUNT = 3;
const PHASE3C_FILE_EXISTS_PREDICATES = 11;
// [#2439 SC-6.1] The exact authorised literal environment maps, byte for byte,
// on exactly the two #1326 steps that carry them. This is an allowlist that
// cannot be extended at runtime: it is a frozen module constant, and SC-6.3's
// guard proves a mutation attempt does not take effect.
const PHASE3C_AUTHORISED_ENV = Object.freeze([
  Object.freeze({
    SUPABASE_URL: "https://example-test.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key-not-real",
  }),
  Object.freeze({
    SUPABASE_URL: "https://example-test.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key-not-real",
    PAYSTACK_MODE: "test",
    PAYSTACK_SECRET_KEY_TEST: "sk_test_issue1326_confirm_secret",
  }),
]);
// Historical additions retained for callers that identify provider ownership.
// Active validation compares registrations with the current discovered references.
export const PROVIDERS_ADDED_SINCE_SEAL = Object.freeze([
  Object.freeze({
    // [#2899] Sites recovery is a new live workflow provider after the frozen
    // #2148 seal. Subtract only its exact independently discovered consumer;
    // omission or widening remains a hard failure without moving c0813….
    //
    // [#3606] Three MORE files join this existing record. The recovery freshness
    // watchdog and its two regression suites live under `scripts/sites/`, which
    // this workflow already claims, so discovery derives them as its consumers
    // the moment they exist — the drift fires on the FILES landing, not on the
    // workflow edit. Discovery sorts plain lexicographically, so the watchdog
    // script sorts after the `__tests__` directory. The subtraction is by exact
    // content, so this list and MANIFEST.json's entry move together or both fail
    // closed. This adds reference files to an EXISTING record; no provider is
    // added and the provider count does not move.
    issue: 2899,
    workflow: "sites-backup-restore.yml",
    // [#3628] The deactivation-gate regression suite reads the workflow's own
    // YAML to pin the `if:` condition that took the live gogi pilot down for 15
    // hours, so it names the workflow and discovery derives it as a consumer on
    // the same terms as the #3606 pair above. Sorts before the watchdog script,
    // after the `__tests__` entries, by the same plain lexicographic rule.
    //
    // [#2830] The housekeeping regression suite parses the same workflow to pin
    // that the retention sweep is its own job and that nothing follows the
    // evidence commit, so it names the workflow and discovery derives it as a
    // consumer too. `issue_2830_…` sorts before `issue_2893_…`. Its sibling
    // response-contract suite does not name the workflow and is not listed.
    //
    // [#2830 tester] The tester's adversarial suite reads the same workflow to
    // evaluate the whole job-graph cross-product and to run the two new jobs'
    // inline scripts against hostile input, so it is a consumer on the same
    // terms. `….test.mjs` sorts before `….tester.adversarial.test.mjs`.
    referenceFiles: Object.freeze([
      "scripts/sites/__tests__/issue_2830_housekeeping_never_deactivates.test.mjs",
      "scripts/sites/__tests__/issue_2830_housekeeping_never_deactivates.tester.adversarial.test.mjs",
      "scripts/sites/__tests__/issue_2893_sites_ops.implementor.test.mjs",
      "scripts/sites/__tests__/issue_3606_recovery_freshness.implementor.test.mjs",
      "scripts/sites/__tests__/issue_3606_recovery_freshness.tester.adversarial.test.mjs",
      "scripts/sites/__tests__/issue_3628_deactivation_gate.test.mjs",
      "scripts/sites/check-recovery-freshness.mjs",
    ]),
  }),
  Object.freeze({
    issue: 2591,
    workflow: "postgres-contract-suites.yml",
    // Discovery derives a provider record from the source files that name a
    // workflow. These are the workflow-content tests the #2591 tester re-pointed
    // at the consolidated lane under [TEST-MOD-APPROVED #2591].
    //
    // A fourth file was here at shadow: `.github/scripts/parity/parse-origin-log.mjs`,
    // which read the consolidated workflow to recover the command-id join key
    // (U-5). It derived its expectations from the nine origin workflows' YAML, so
    // the cutover removed its subject; it is retired in the same commit rather
    // than left to report `no such workflow` for every lane forever. The
    // subtraction is by exact content, so dropping the file here is not optional
    // bookkeeping — leaving it listed fails this closed.
    //
    // [#2594] A FOURTH file joins, and it lands at index 0 because discovery
    // sorts plain lexicographically. issue-1397-fx-refresh-eol-cron.mjs asserted
    // that the #1397 migration and its SQL suite are wired into the class-A
    // workflow; #2594 moved both into this lane, so the gate now names BOTH
    // workflows — it keeps the class-A filename (dropping it would remove the
    // file from that workflow's frozen record and red the seal) and adds this
    // one. Naming this workflow is exactly what makes it a reference file here.
    // The subtraction is by exact content, so this list and MANIFEST.json's
    // workflowProviders entry move together or both fail closed.
    //
    // This adds a referenceFile to an EXISTING record. The provider count stays
    // 91 + 1 = 92; no provider is added.
    referenceFiles: Object.freeze([
      ".github/scripts/strict-grep/issue-1397-fx-refresh-eol-cron.mjs",
      ".github/scripts/strict-grep/issue-1772-brand-person-maintenance.happy.mjs",
      ".github/scripts/strict-grep/issue-1772-brand-person-maintenance.happy.self-test.mjs",
      "supabase/functions/payout-release-sweep/__tests__/issue_1172_stripe_payout_rework.test.ts",
      "supabase/functions/payout-release-sweep/__tests__/issue_1840_ng_float_alerts.test.ts",
      "supabase/functions/payout-release-sweep/__tests__/issue_1840_ng_float_alerts_adversarial.test.ts",
    ]),
  }),
]);
// [#2774] Reviewed reference-file additions to providers that ALREADY belong to
// the frozen 73-provider authority. Unlike PROVIDERS_ADDED_SINCE_SEAL, these
// declarations remove only the named new references while reconstructing the
// historical record; live discovery and MANIFEST.json retain the full record.
export const PROVIDER_REFERENCE_FILES_ADDED_SINCE_SEAL = Object.freeze([
  Object.freeze({
    issue: 1777,
    workflow: "issue-1774-people-page-tests.yml",
    referenceFiles: Object.freeze([
      ".github/scripts/strict-grep/issue-1777-brand-circle-reach.mjs",
    ]),
  }),
  Object.freeze({
    issue: 2241,
    workflow: "supabase-secret-budget.yml",
    referenceFiles: Object.freeze([
      ".github/scripts/strict-grep/issue-2241-secret-readiness.mjs",
    ]),
  }),
  Object.freeze({
    issue: 2774,
    workflow: "issue-1486-dormant-render-suites.yml",
    referenceFiles: Object.freeze([
      ".github/scripts/strict-grep/issue-2774-public-hero-accessibility.mjs",
      // #3827's dedicated render config names this retained workflow as its
      // CI provider. One workflow has one additive declaration, so the later
      // consumer joins #2774's existing exact reference-file delta here.
      "mingla-business/jest.issue3827.web.render.cjs",
    ]),
  }),
  Object.freeze({
    issue: 2855,
    workflow: "issue-2099-pending-venue-identity-correction-tests.yml",
    referenceFiles: Object.freeze([
      "supabase/migrations/__tests__/issue_2855_pending_venue_schema_pin.implementor.test.ts",
      "supabase/migrations/__tests__/issue_2855_pending_venue_schema_pin.tester_adversarial.test.sql",
    ]),
  }),
  Object.freeze({
    // [#2986] Both files consume the frozen #2117 provider deliberately: the
    // runtime security suite proves the #2986 migration remains ordered after
    // #2117, while the allowlist-delta gate pins that workflow's narrow
    // intended-public reader exception. This is an exact reference-file delta
    // on an existing sealed provider, never a new provider or a moved seal.
    issue: 2986,
    workflow: "issue-2117-offering-visibility-gate-tests.yml",
    referenceFiles: Object.freeze([
      "mingla-business/server/__tests__/publicSearchMigration.issue2986.security.test.ts",
      "scripts/ci/issue_2986_allowlist_delta_gate.mjs",
    ]),
  }),
  Object.freeze({
    // [#2948] `issue2948-deploy-invocation-shape.test.mjs` names BOTH workflows
    // on purpose and is a real consumer of each: it asserts that
    // deploy-functions.yml invokes the deploy wrapper with explicit
    // `--function` + `--merged-commit` selection (the exact shape whose absence
    // stopped every edge deploy on 2026-09-01), and it excludes
    // production-supabase-authority.yml's `bash -n <wrapper>` from that scan,
    // because a syntax check is not an invocation. Naming the workflow is what
    // makes it a reference file here. Both providers already belong to the
    // frozen 73, so this is a reference-file delta, not a new provider.
    issue: 2948,
    workflow: "deploy-functions.yml",
    referenceFiles: Object.freeze([
      "scripts/ci/issue2948-deploy-invocation-shape.test.mjs",
      // #4084's supersession suite also consumes this retained provider to pin
      // the guarded input, permissions and post-deploy attestation wiring.
      "supabase/functions/_shared/__tests__/issue_4084_edge_deploy_supersession.implementor.happy.test.ts",
    ]),
  }),
  Object.freeze({
    issue: 2948,
    workflow: "production-supabase-authority.yml",
    referenceFiles: Object.freeze([
      "scripts/ci/issue2948-deploy-invocation-shape.test.mjs",
    ]),
  }),
  Object.freeze({
    // [#2979 A12] The independent tester consumes the production-shaped Expo
    // single-output shell produced inside this existing provider. This is a
    // reviewed reference-file delta, not a new workflow or provider.
    issue: 2979,
    workflow: "issue-922-business-web-actionable.yml",
    referenceFiles: Object.freeze([
      "mingla-business/scripts/ci/issue-2979-attendance-export-pipeline.tester.test.mjs",
    ]),
  }),
  Object.freeze({
    // [#3060] The new closure guard consumes the existing #871 database-special
    // provider so the exact migration and both PG17 proofs cannot be unwired.
    // This is one reviewed reference-file delta on an already sealed provider.
    issue: 3060,
    workflow: "issue-871-attendance-entitlement-tests.yml",
    referenceFiles: Object.freeze([
      ".github/scripts/strict-grep/issue-3060-attendance-noncustomer-closure.mjs",
    ]),
  }),
  Object.freeze({
    issue: 1772,
    workflow: "supabase-migrations-and-stripe-deno.yml",
    referenceFiles: Object.freeze([
      ".github/scripts/strict-grep/issue-1772-brand-person-maintenance.happy.mjs",
      ".github/scripts/strict-grep/issue-1772-brand-person-maintenance.happy.self-test.mjs",
      ".github/scripts/strict-grep/issue-1977-ari-rsvp-lifecycle.mjs",
      // [#2986] This suite names the existing migration provider to prove the
      // public-search migration is collected there as well as in #2117's
      // ordered replay. Keep the older #1772 references and add only this one.
      "mingla-business/server/__tests__/publicSearchMigration.issue2986.security.test.ts",
      "scripts/secrets/issue_1772_brand_person_erasure_secret.test.mjs",
      // [#3564] Both hook suites inspect this retained provider to prove the
      // PostgreSQL contracts are registered. Normalize only these exact
      // reviewed references; provider authority and count remain unchanged.
      "mingla-business/src/hooks/__tests__/useMenus.issue3564.implementor.test.ts",
      "mingla-business/src/hooks/__tests__/useMenus.issue3564.tester.adversarial.test.ts",
    ]),
  }),
  Object.freeze({
    // [#2829 W7c] The Sites design goldens were rendered on arm64, so their
    // comparison runs in this retained provider's own arm64 job; the test pins
    // that job's runner and that no x64 job runs the comparison. One reviewed
    // reference-file delta on an already sealed provider, not a new provider.
    issue: 2829,
    workflow: "web-build-check.yml",
    referenceFiles: Object.freeze([
      "scripts/sites/__tests__/issue_2829_goldens_arm64_job.test.mjs",
    ]),
  }),
]);
const PROVIDER_REFERENCE_FILES_ADDED_SINCE_SEAL_NAMES = new Set(
  PROVIDER_REFERENCE_FILES_ADDED_SINCE_SEAL.map((item) => item.workflow),
);

export function normalizeProviderReferenceFilesForSeal(
  discovered,
  declarations = PROVIDER_REFERENCE_FILES_ADDED_SINCE_SEAL,
  { allowedMissingWorkflows = new Set() } = {},
) {
  if (!Array.isArray(discovered) || !Array.isArray(declarations)) {
    throw new TypeError("provider reference seal normalization requires arrays");
  }
  if (!(allowedMissingWorkflows instanceof Set)) {
    throw new TypeError("allowed missing provider workflows must be a Set");
  }
  const byWorkflow = new Map();
  for (const [index, item] of discovered.entries()) {
    const indices = byWorkflow.get(item?.workflow) || [];
    indices.push(index);
    byWorkflow.set(item?.workflow, indices);
  }
  const declaredWorkflows = new Set();
  const normalized = discovered.map((item) => ({
    ...item,
    referenceFiles: [...(item.referenceFiles || [])],
  }));
  for (const declaration of declarations) {
    if (!declaration || !Number.isInteger(declaration.issue)
      || typeof declaration.workflow !== "string" || declaration.workflow.length === 0
      || !Array.isArray(declaration.referenceFiles) || declaration.referenceFiles.length === 0) {
      throw new Error("provider reference delta declaration is malformed");
    }
    if (declaredWorkflows.has(declaration.workflow)) {
      throw new Error(`duplicate provider reference delta declaration: ${declaration.workflow}`);
    }
    declaredWorkflows.add(declaration.workflow);
    const additions = new Set(declaration.referenceFiles);
    if (additions.size !== declaration.referenceFiles.length
      || declaration.referenceFiles.some((item) => typeof item !== "string" || item.length === 0)) {
      throw new Error(`duplicate or empty provider reference delta: ${declaration.workflow}`);
    }
    const indices = byWorkflow.get(declaration.workflow) || [];
    if (indices.length === 0 && allowedMissingWorkflows.has(declaration.workflow)) {
      continue;
    }
    if (indices.length !== 1) {
      throw new Error(`provider reference delta workflow must appear exactly once: ${declaration.workflow}`);
    }
    const record = normalized[indices[0]];
    const current = record.referenceFiles;
    if (new Set(current).size !== current.length) {
      throw new Error(`provider reference inventory contains duplicates: ${declaration.workflow}`);
    }
    for (const referenceFile of additions) {
      if (!current.includes(referenceFile)) {
        throw new Error(`provider reference delta is missing: ${declaration.workflow} -> ${referenceFile}`);
      }
    }
    const historical = current.filter((referenceFile) => !additions.has(referenceFile));
    if (historical.length === 0) {
      throw new Error(`provider reference delta would empty historical record: ${declaration.workflow}`);
    }
    record.referenceFiles = historical;
  }
  return normalized;
}
const PROVIDERS_ADDED_SINCE_SEAL_NAMES = new Set(
  PROVIDERS_ADDED_SINCE_SEAL.map((item) => item.workflow),
);
const PHASE3B_PROVIDER_NAMES = new Set([
  "issue-1022-theme-control-tests.yml",
  "issue-1902-public-event-lifecycle-tests.yml",
  "issue-2013-ari-tenant-containment.yml",
  "issue-885-scanner-invite-loader-tests.yml",
  "issue-948-w1-enablers-tests.yml",
  "orch-0976-draft-promotion-tests.yml",
]);
const CI_BATCH_EVIDENCE_PREFIX = ".github/scripts/ci-batch/__tests__/fixtures/";
const WAVE_SHADOW_TESTER_ROLE = /^\.github\/scripts\/strict-grep\/issue-[1-9][0-9]*-ci-[a-z0-9]+(?:-[a-z0-9]+)*-wave-shadow\.tester\.test\.mjs$/;
export const SHADOW_PARITY_MARKER = "# #2437 SHADOW-PARITY-TRIGGER — remove before cutover";
const SHADOW_PARITY_TOKEN = "#2437 SHADOW-PARITY-TRIGGER";
const SHADOW_PARITY_WRAPPER_STEMS = Object.freeze([
  "issue-1009-campaign-builder-retry-tests",
  "issue-1322-admin-sentry-tests",
  "issue-1481-explorer-deck-tests",
  "issue-1509-boot-budget-tests",
  "issue-1516-coach-mark-tests",
  "issue-1576-deck-promoted-card",
  "issue-1579-deck-tap-expand",
  "issue-1593-deck-layer-geometry",
  "issue-1605-expanded-card",
  "issue-1609-card-identity",
  "issue-1615-public-share-surfaces",
  "issue-1636-likes-load-tests",
  "issue-1638-tab-switch-quickwins-tests",
  "issue-1638-tab-switch-scheduling-tests",
  "issue-1639-profile-cards-tests",
  "issue-1642-been-here-offline-bound",
  "issue-1661-completed-write-unparks-invalidation",
  "issue-1687-been-here-rating-prompt",
  "issue-1860-rls-coverage-tests",
  "issue-1880-expanded-share-handoff",
  "issue-1960-share-art-isolation",
  "issue-1962-unlisted-share-previews",
  "issue-1968-public-web-canonical-sharing",
  "issue-2004-share-click-canonical-destination",
  "issue-2058-bundle-baseline-handoff-tests",
  "issue-2084-credential-output-safety",
  "issue-2207-manifest-merge-awareness",
  "issue-2300-orch-artifact-reap",
  "issue-2393-tester-assertion-credential",
  "issue-994-ota-env-resolution",
  "orch-1386-tester-adversarial",
]);
export const SHADOW_PARITY_WRAPPER_NAMES = Object.freeze(SHADOW_PARITY_WRAPPER_STEMS.map((stem) => `${stem}.yml`));
const SHADOW_PARITY_WRAPPER_SET = new Set(SHADOW_PARITY_WRAPPER_NAMES);
export const PHASE3B_SHADOW_MARKER = "# #2438 SHADOW-PARITY-TRIGGER — remove before cutover";
const PHASE3B_SHADOW_TOKEN = "#2438 SHADOW-PARITY-TRIGGER";
export const PHASE3B_WRAPPER_NAMES = Object.freeze([
  "issue-1022-theme-control-tests.yml", "issue-1461-venue-current-brand-race-tests.yml",
  "issue-1467-venue-submit-idempotency-tests.yml", "issue-1485-web-missing-chunk-404-tests.yml",
  "issue-1685-venue-draft-multi-tests.yml", "issue-1902-public-event-lifecycle-tests.yml",
  "issue-2013-ari-tenant-containment.yml", "issue-679-brand-follow-tests.yml",
  "issue-885-scanner-invite-loader-tests.yml", "issue-948-w1-enablers-tests.yml",
  "issue-948-w3-screens-copy-tests.yml", "orch-0976-draft-promotion-tests.yml",
]);
const PHASE3B_WRAPPER_SET = new Set(PHASE3B_WRAPPER_NAMES);
export const PHASE3C_SHADOW_MARKER = "# #2439 SHADOW-PARITY-TRIGGER — remove before cutover";
const PHASE3C_SHADOW_TOKEN = "#2439 SHADOW-PARITY-TRIGGER";
// [#2439 SC-1] The exact seventeen Deno wrapper identities. No pattern-expanded
// neighbour is admissible: membership is this literal list and nothing else.
export const PHASE3C_WRAPPER_NAMES = Object.freeze([
  "issue-1170-stripe-money-path-tests.yml", "issue-1176-paystack-recipient-tests.yml",
  "issue-1178-ng-split-removal-tests.yml", "issue-1237-parse-falsy-amount-tests.yml",
  "issue-1326-ng-reservation-finalize-tests.yml", "issue-1427-admin-stay-support-tests.yml",
  "issue-1430-refund-replay-tests.yml", "issue-1437-secret-bundle-compatibility-tests.yml",
  "issue-1465-permitted-staff-authoring-pipeline-tests.yml", "issue-1637-discover-single-fetch-tests.yml",
  "issue-1950-app-readiness-tests.yml", "issue-1999-ari-provider-schema-tests.yml",
  "issue-2019-ari-delegated-auth.yml", "issue-2230-consumer-multiday-tests.yml",
  "issue-2245-declared-app-links-resolve.yml", "issue-2321-account-deletion-tests.yml",
  "orch-1371-1372-tester-adversarial.yml",
]);
const PHASE3C_WRAPPER_SET = new Set(PHASE3C_WRAPPER_NAMES);

// [#1902 / #2438 Host package authorities] Single sealed sha256 map. The
// #2438 implementor suite imports this and still independently hashes disk —
// one re-bank moves both checks. Dual-restated hex pins were the tax on every
// Host lockfile advisory floor (#3642); collapsed on #3713.
// [TEST-MOD-APPROVED #3762] Re-banked after intentional Host advisory floors
// (undici / markdown-it / dompurify / sharp) + lockfile churn. Single sealed map.
// [TEST-MOD-APPROVED #3682] Re-banked after Wave 2.8b test:issue-1780 script edit.
// [TEST-MOD-APPROVED #3720] Re-banked after adding the reviewed local
// help-content package and its lockfile link for the in-app Guides catalogue.
// [TEST-MOD-APPROVED #3040] Re-banked after adding the reviewed local
// `@mingla/video-upload` package (pure JS web TUS lane) and its lockfile link.
// [TEST-MOD-APPROVED #3872] Re-banked after the mandated final R1 dependency
// updates in the touched Explorer and Host package trees, including the Host
// OneSignal pin and Expo 54 override that keep its broad peer range on the
// approved framework line.
// [TEST-MOD-APPROVED #3988] Re-banked after declaring the Host localization
// dependencies used by the Brand group gallery/viewer, adding the app's scoped
// Discover regression command, and completing the mandated dependency refresh
// for both touched package trees.
// [TEST-MOD-APPROVED #4063] Re-banked after adding the Explorer purchase-flow
// regression command and declaring Expo's existing keep-awake runtime directly.
// [TEST-MOD-APPROVED #4063] Re-banked after adding the focused Wave 5 ticket
// transfer surface regression command; dependencies and lockfiles are unchanged.
// [TEST-MOD-APPROVED #3540] Re-banked after the required Explorer dependency
// refresh advanced three in-range transitive/runtime packages in the lockfile.
// [TEST-MOD-APPROVED #3872] Re-banked after the required final Creator/Local
// Host dependency refresh advanced two in-range transitive packages.
// [TEST-MOD-APPROVED #4271] Re-banked after Host declared the exact-pinned
// Stripe Terminal SDK (@stripe/stripe-terminal-react-native) for Tap to Pay at
// the door, and its lockfile entries. app-mobile is unchanged.
// [TEST-MOD-APPROVED #4271] Re-banked after Host declared expo-brightness, so the
// door pay code screen can reach full brightness. app-mobile is unchanged.
// [TEST-MOD-APPROVED #3643] Re-banked both lockfiles after the transitive
// node-forge 1.4.0 -> 1.4.2 security patch; package.json files are unchanged.
// [TEST-MOD-APPROVED #1023] Re-banked after Host declared lottie-web 5.12.2 (exact pin),
// the web player for the theme entrance motion, and its lockfile entries.
// [TEST-MOD-APPROVED #4490] Re-banked after Host declared expo-audio ~1.1.1 and
// expo-screen-orientation ~9.0.9 (Seth approved on the branch, spec 08 §14) and
// expo-asset ~12.0.14 (the copy expo already ships, so expo-audio's peer does not
// pull a newer SDK's native module). app-mobile is unchanged.
// app-mobile is unchanged.
// #1023: re-banked after merging origin/main (#3643 node-forge lock patch kept beside the #1023 lottie-web pin).
// [TEST-MOD-APPROVED #3643] Re-banked all four after the advisory-floor overrides
// (glob@^13, minimatch@^9/^10, uuid, markdown-it floor; app-mobile
// image-size + the Metro image-size patch) and in-range JS updates. No framework majors.
// [TEST-MOD-APPROVED #4523] Re-banked after both apps declared the reviewed
// first-party @mingla/calendar file dependency and its lockfile link.
// [TEST-MOD-APPROVED #4514] Re-banked after Host declared @mingla/form-rendering
// (file:../packages/form-rendering, the one question model) and its three
// lockfile link entries. app-mobile is unchanged.
// [TEST-MOD-APPROVED #4389] Re-banked both package.json files after each
// build-production-* script was prefixed with the store build guard
// (scripts/release/store-build-guard.cjs). Dependencies and lockfiles unchanged.
// [TEST-MOD-APPROVED #4541] Re-banked app-mobile after the Explorer app declared
// @mingla/form-rendering (file:../packages/form-rendering, the one question
// model) and its two lockfile link entries. No other package version moved.
// [TEST-MOD-APPROVED #4564] Re-banked mingla-business/package.json after react-native-onesignal
// left expo.autolinking.android.exclude (Host Android push). Dependencies and
// lockfiles unchanged.
// [TEST-MOD-APPROVED #4522] Re-banked after merging main: the integrated
// authority carries @mingla/calendar and @mingla/form-rendering in both apps
// plus the #4389 store build guard prefixes.
// [TEST-MOD-APPROVED #4522] Re-banked mingla-business/package.json again after merging
// main with #4564 (the OneSignal autolinking exclude left); other files unchanged.
// [TEST-MOD-APPROVED #4490] Re-banked mingla-business/package.json and package-lock.json after
// merging origin/main 886723868d: #4490 expo-asset/expo-audio/expo-screen-orientation kept beside
// main's @mingla/form-rendering, store-build guard and onesignal autolinking change.
// [TEST-MOD-APPROVED #4490] Re-banked after merging origin/main 97a75873e2 (#4594): main's @mingla/calendar authority beside the #4490 expo-asset/expo-audio/expo-screen-orientation packages.
// [TEST-MOD-APPROVED #4656] Re-banked app-mobile/package.json and package-lock.json: Explorer
// now declares react-native-get-random-values (already linked in every live binary) and the
// pure-JS @formatjs/intl-segmenter, and boots from index.js. mingla-business files unchanged.
// [TEST-MOD-APPROVED #3643] Re-banked both package-lock.json files after the transitive
// node-forge 1.4.2 -> 1.4.4 security patch; package.json files are unchanged.
// [TEST-MOD-APPROVED #3643] Re-banked all four after the patch floors that replace closed
// Dependabot PRs #4758-#4761: glob@^13 override ^14.0.2 -> ^14.0.7 in both package.json files;
// lockfiles take glob 14.0.8, ws 6.2.7, cross-spawn 7.1.2, tar 7.5.24, terser 5.51.4. No majors.
export const PACKAGE_AUTHORITY_DIGESTS = Object.freeze({
  "app-mobile/package.json": "2887db6c936bfeb288bc7295722e9f2bd8ffdd0021530c6ddc0592a9ed21bf5b",
  "app-mobile/package-lock.json": "4afba778cadbc72198d82bce3bea78bbbadc0ac04aec3ab3841fff611b6137cd",
// [TEST-MOD-APPROVED #4814] Re-banked the two mingla-business files only: "qrcode": "^1.5.4" becomes a direct
// dependency (already in the lockfile at 1.5.4 via react-native-qrcode-svg; one lock line). app-mobile unchanged.
// [TEST-MOD-APPROVED #4764] Re-banked the two mingla-business files only: Host declares expo-contacts ~15.0.11
// (the Expo SDK 54 version, phone contacts to guest list; the lock adds that one package). npm re-sorted four
// existing dependency keys alphabetically; no other version moved. app-mobile unchanged.
// [TEST-MOD-APPROVED #5022] Re-banked all four files after both apps declared the reviewed local
// `@mingla/loyalty-contract` package (types only), each with its lockfile link. No other entry moved.
  "mingla-business/package.json": "cb402144345b13c5c63723d6109ac559d9754ccbd126872fd993f7e389074b99",
  "mingla-business/package-lock.json": "30abd7acbbd09a43cbf30dbaf13750e784ac24b4e849df7ba2bd49c8a1c4a8ba",
});
// [#2439 SC-11.5] The seven Phase 3C records that hold a provider record and
// transition retained-live-provider -> batched-provider at cutover. The other
// ten hold none and must not gain one.
const PHASE3C_PROVIDER_NAMES = new Set([
  "issue-1430-refund-replay-tests.yml",
  "issue-1437-secret-bundle-compatibility-tests.yml",
  "issue-1950-app-readiness-tests.yml",
  "issue-1999-ari-provider-schema-tests.yml",
  "issue-2019-ari-delegated-auth.yml",
  "issue-2230-consumer-multiday-tests.yml",
  "issue-2321-account-deletion-tests.yml",
]);
const REVIEWED_TEXT_ENCODING = "concat-v1";
const STALE_CONFIG_ROOT = ["app.config", "ts"].join(".");
const REVIEWED_SPLIT_PATHS = Object.freeze([
  `app-mobile/${STALE_CONFIG_ROOT}`,
  `mingla-business/${STALE_CONFIG_ROOT}`,
]);
// [#2882] `originPaths` stopped being provenance the moment a pull request began
// ROUTING on it. Three assertions turn the field from a comment into a contract.
//
// The two exemptions below are ENUMERATED, never pattern-matched, so the list
// cannot quietly grow:
//
//   1. `.github/workflows/` provenance. A suite folded into the batch keeps the
//      path of the wrapper that was deleted by design; ci-batch.yml's own header
//      records that intent. 80 such patterns match no tracked file and must not.
//   2. STALE_PROVENANCE_ALLOWLIST — the four sealed #994 split-text entries.
//      `validateManifestTextRepresentations` requires EXACTLY six object-typed
//      representations and hard-codes their extension, so they cannot be
//      repaired without breaking their own seal. Both suites already carry the
//      live `app.config.js` sibling, so nothing is unwatched behind them.
const STALE_PROVENANCE_ALLOWLIST = Object.freeze([
  Object.freeze({ suite: "issue-994-ota-env-resolution-app-mobile", pattern: REVIEWED_SPLIT_PATHS[0], issue: "#994" }),
  Object.freeze({ suite: "issue-994-ota-env-resolution-app-mobile", pattern: REVIEWED_SPLIT_PATHS[1], issue: "#994" }),
  Object.freeze({ suite: "issue-994-ota-env-resolution-mingla-business", pattern: REVIEWED_SPLIT_PATHS[0], issue: "#994" }),
  Object.freeze({ suite: "issue-994-ota-env-resolution-mingla-business", pattern: REVIEWED_SPLIT_PATHS[1], issue: "#994" }),
  // #4334 — the shared address field was renamed to AddressInput.tsx. This origin
  // path sits in the byte-locked Phase 2 suite registry (PHASE2_SUITES_SHA256), so
  // it cannot be rewritten; the suite still watches the business location
  // components and its own keyboard-cap tests, which import the renamed file.
  Object.freeze({ suite: "issue-1027-keyboard-and-datetime-tests", pattern: "packages/location-input/src/MapboxAddressInput.tsx", issue: "#4334" }),
]);
const WORKFLOW_PROVENANCE_PREFIX = ".github/workflows/";

function fail(errors, message) {
  errors.push(message);
}

function strings(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function reviewedText(parts) {
  return { encoding: REVIEWED_TEXT_ENCODING, parts };
}

function decodeReviewedText(value) {
  if (typeof value === "string") return value;
  if (value?.encoding === REVIEWED_TEXT_ENCODING && strings(value.parts)) return value.parts.join("");
  return value;
}

export function decodeManifestTextRepresentations(rawManifest) {
  const manifest = structuredClone(rawManifest);
  for (const suite of manifest.suites || []) {
    if (["issue-994-ota-env-resolution-app-mobile", "issue-994-ota-env-resolution-mingla-business"].includes(suite.id)) {
      suite.originPaths = (suite.originPaths || []).map(decodeReviewedText);
    }
  }
  const origin = (manifest.legacyOrigins || []).find((item) => item.stem === "issue-994-ota-env-resolution" && item.extension === "yml");
  if (origin?.workflowMetadata?.pathScope) origin.workflowMetadata.pathScope = origin.workflowMetadata.pathScope.map(decodeReviewedText);
  return manifest;
}

// [#4420] Every heap-raised command must be a real mingla-business jest step in
// the registry, listed once, so the raise can never drift onto another command.
export function validateHeapRaisedCommands(manifest) {
  const errors = [];
  const steps = new Map();
  for (const suite of manifest.suites || []) for (const step of suite.steps || []) steps.set(step.commandId, step);
  if (new Set(HEAP_RAISED_COMMAND_IDS).size !== HEAP_RAISED_COMMAND_IDS.length) errors.push("heap-raised command ids must be unique");
  if (JSON.stringify(HEAP_RAISED_ENV) !== JSON.stringify({ NODE_OPTIONS: "--max-old-space-size=4096" })) errors.push("heap-raised env must be exactly the reviewed NODE_OPTIONS literal");
  for (const id of HEAP_RAISED_COMMAND_IDS) {
    const step = steps.get(id);
    if (!step) { errors.push(`${id}: heap-raised command is not in the registry`); continue; }
    if (!isHeapRaisedStep(step)) {
      errors.push(`${id}: heap-raised command must be a plain mingla-business jest step`);
    }
  }
  return errors;
}

export function validateManifestTextRepresentations(rawManifest) {
  const errors = [];
  const expected = new Set(REVIEWED_SPLIT_PATHS);
  const encoded = (value) => value?.encoding === REVIEWED_TEXT_ENCODING && strings(value.parts) ? value.parts.join("") : null;
  const expectedEncoding = (value) => reviewedText([value.slice(0, -3), ".ts"]);
  const locations = [];
  for (const suite of rawManifest.suites || []) {
    for (const [index, value] of (suite.originPaths || []).entries()) {
      if (value && typeof value === "object") locations.push({ location: `suite:${suite.id}:originPaths:${index}`, value });
    }
  }
  for (const origin of rawManifest.legacyOrigins || []) {
    for (const [index, value] of (origin.workflowMetadata?.pathScope || []).entries()) {
      if (value && typeof value === "object") locations.push({ location: `origin:${origin.stem}.${origin.extension}:pathScope:${index}`, value });
    }
  }
  if (locations.length !== 6) fail(errors, `registry must contain exactly six reviewed split-text path representations, got ${locations.length}`);
  for (const { location, value } of locations) {
    const decoded = encoded(value);
    if (!expected.has(decoded) || JSON.stringify(value) !== JSON.stringify(expectedEncoding(decoded))) {
      fail(errors, `${location}: malformed or unreviewed split-text representation`);
    }
    const allowedSuite = /^suite:issue-994-ota-env-resolution-(?:app-mobile|mingla-business):originPaths:/.test(location);
    const allowedOrigin = /^origin:issue-994-ota-env-resolution\.yml:pathScope:/.test(location);
    if (!allowedSuite && !allowedOrigin) fail(errors, `${location}: split-text representation is outside the exact #994 provenance fields`);
  }
  const decoded = decodeManifestTextRepresentations(rawManifest);
  for (const suiteId of ["issue-994-ota-env-resolution-app-mobile", "issue-994-ota-env-resolution-mingla-business"]) {
    const paths = decoded.suites?.find((suite) => suite.id === suiteId)?.originPaths || [];
    for (const required of expected) if (!paths.includes(required)) fail(errors, `${suiteId}: decoded #994 originPaths lost reviewed provenance`);
  }
  const originPaths = decoded.legacyOrigins?.find((item) => item.stem === "issue-994-ota-env-resolution" && item.extension === "yml")?.workflowMetadata?.pathScope || [];
  for (const required of expected) if (!originPaths.includes(required)) fail(errors, `issue-994 workflow metadata lost decoded path provenance`);
  return errors;
}

/**
 * [#2882 F1/F2] The two shape assertions, taken on the RAW registry.
 *
 * They run over EVERY suite, not just the class a given job executes, so a
 * broken entry cannot hide inside a class this run did not touch.
 *
 * F1 is the load-bearing one. A pull request now runs the suites its diff
 * invalidates, so a suite whose `originPaths` is absent or empty routes to
 * nothing and would never run again — and it would report nothing while doing
 * it, which is this repository's recorded failure mode rather than a new one.
 * That must be red, not quiet.
 *
 * F2 refuses to guess at an entry it does not recognise. Silently SKIPPING a
 * non-string entry under-selects, which is the same failure wearing a different
 * hat; coercing one (`String(entry)` → `[object Object]`) invents a pattern that
 * matches nothing. Both are fail-open. Throwing is the only fail-closed reading.
 */
export function decodeEntry(entry, where) {
  if (typeof entry === "string") return entry;
  if (Boolean(entry) && typeof entry === "object" && !Array.isArray(entry)
      && entry.encoding === REVIEWED_TEXT_ENCODING && strings(entry.parts) && entry.parts.length > 0) {
    return entry.parts.join("");
  }
  throw new Error(`${where} is neither a path nor a reviewed concat-v1 representation`);
}

/**
 * [#2882 F1/F2] The ONE reader of a suite's routing patterns.
 *
 * `decodeManifestTextRepresentations` also decodes concat-v1, but only for the
 * two hard-coded `issue-994-*` suite ids. A concat-v1 entry added anywhere else
 * would reach a matcher as an unhandled object, so routing decodes
 * independently and refuses anything it does not recognise.
 */
export function suiteOriginPatterns(suite) {
  const entries = suite.originPaths;
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error(`originPaths is empty for ${suite.id}: a suite that routes to nothing would never run`);
  }
  return entries.map((entry, index) => decodeEntry(entry, `${suite.id}: originPaths[${index}]`));
}

export function validateOriginPathShapes(rawManifest) {
  const errors = [];
  for (const suite of rawManifest.suites || []) {
    if (!Array.isArray(suite.originPaths) || suite.originPaths.length === 0) {
      fail(errors, `originPaths is empty for ${suite.id}: a suite that routes to nothing would never run`);
      continue;
    }
    // Per ENTRY, not per suite: the runner may stop at the first malformed entry,
    // but a validator that named one of four defects would send an operator back
    // round the loop three more times.
    for (const [index, entry] of suite.originPaths.entries()) {
      try {
        decodeEntry(entry, `${suite.id}: originPaths[${index}]`);
      } catch (error) {
        fail(errors, error.message);
      }
    }
  }
  return errors;
}

/**
 * [#2882 §6d] Pattern liveness — the repair the router exposes rather than
 * creates.
 *
 * `expectedFiles` has been checked for existence since #2435; `originPaths`
 * never was, because it was provenance nobody read. Routing reads it, so a
 * pattern that matches no tracked file is now a suite that silently stops being
 * selected for the change it exists to catch. Six such patterns were live on
 * `main` when this landed, including a brace glob (`{api,server}`) that Actions
 * does not support either, leaving 38 real files unwatched.
 *
 * Every pattern must also PARSE. An unparseable pattern would throw inside the
 * router at selection time, in a job that has already started, rather than here.
 */
export function validateOriginPathLiveness(decodedManifest, tracked) {
  const errors = [];
  const exempt = new Set(STALE_PROVENANCE_ALLOWLIST.map((item) => `${item.suite}\0${item.pattern}`));
  // Every candidate obeys the repository-relative safety grammar, checked ONCE
  // here instead of once per (pattern, file) pair. `pathMatches` validates its
  // candidate on every call, which is correct for matching one path and is what
  // made the naive sweep 6.7M validations deep; the guarantee is identical,
  // the work is linear in the tree rather than in tree x registry.
  for (const file of tracked) parseOriginPattern(file);
  const trackedSet = new Set(tracked);
  // Bucket by first path segment so a `prefix/**` or `prefix*` pattern scans its
  // own subtree instead of the whole tree. Literals never scan at all.
  const bySegment = new Map();
  for (const file of tracked) {
    const segment = file.slice(0, file.indexOf("/") + 1 || file.length);
    let bucket = bySegment.get(segment);
    if (!bucket) bySegment.set(segment, bucket = []);
    bucket.push(file);
  }
  const candidatesFor = (pattern) => {
    const cut = pattern.indexOf("/");
    if (cut < 0) return tracked;                       // a bare filename can live anywhere
    return bySegment.get(pattern.slice(0, cut + 1)) || [];
  };
  for (const suite of decodedManifest.suites || []) {
    for (const pattern of suite.originPaths || []) {
      if (typeof pattern !== "string") continue; // F2 already named this one
      if (pattern.startsWith(WORKFLOW_PROVENANCE_PREFIX)) continue;
      if (exempt.has(`${suite.id}\0${pattern}`)) continue;
      let parsed = null;
      let matches = null;
      try {
        parsed = parseOriginPattern(pattern);
        matches = compileOriginPattern(pattern);
      } catch (error) {
        fail(errors, `${suite.id}: originPaths pattern does not parse: ${pattern} (${error.message})`);
        continue;
      }
      // Liveness asks EXISTENCE, not a count, so stop at the first hit. A
      // literal answers from the index without touching the tree at all.
      const live = parsed.mode === "literal-v1"
        ? trackedSet.has(parsed.value)
        : candidatesFor(pattern).some(matches);
      if (!live) fail(errors, `${suite.id}: originPaths pattern matches no tracked file: ${pattern}`);
    }
  }
  return errors;
}

export function canonicalizeShadowWrapperSource(workflowName, source) {
  const marker = SHADOW_PARITY_WRAPPER_SET.has(workflowName) ? SHADOW_PARITY_MARKER
    : PHASE3B_WRAPPER_SET.has(workflowName) ? PHASE3B_SHADOW_MARKER
      : PHASE3C_WRAPPER_SET.has(workflowName) ? PHASE3C_SHADOW_MARKER : null;
  if (!marker) return source;
  const lines = source.split("\n");
  const index = lines.indexOf(marker);
  if (index !== -1) lines.splice(index, 1);
  return lines.join("\n");
}

export function validateShadowParityMarkers(manifest, workflowSources) {
  const errors = [];
  const shadowNames = new Set((manifest.legacyOrigins || [])
    .filter((origin) => origin.disposition === "shadow-active" && origin.migrationWave === PHASE3A_WAVE)
    .map((origin) => `${origin.stem}.${origin.extension}`));

  for (const name of shadowNames) {
    if (!SHADOW_PARITY_WRAPPER_SET.has(name)) fail(errors, `${name}: shadow parity marker path is outside the exact #2437 allowlist`);
  }
  for (const name of SHADOW_PARITY_WRAPPER_NAMES) {
    const source = workflowSources[name];
    const lifecycle = (manifest.legacyOrigins || []).find((origin) => `${origin.stem}.${origin.extension}` === name)?.disposition;
    if (!shadowNames.has(name)) {
      if (source?.includes(SHADOW_PARITY_TOKEN)) fail(errors, `${name}: shadow parity marker is forbidden outside shadow-active lifecycle`);
      if (lifecycle === "batched-historical" && typeof source === "string") fail(errors, `${name}: terminal wrapper must be absent`);
      continue;
    }
    if (typeof source !== "string") {
      fail(errors, `${name}: shadow-active wrapper and exact parity marker are required`);
      continue;
    }
    const exactLines = source.split("\n").filter((line) => line === SHADOW_PARITY_MARKER).length;
    const tokenCount = source.split(SHADOW_PARITY_TOKEN).length - 1;
    if (exactLines !== 1 || tokenCount !== 1) {
      fail(errors, `${name}: requires exactly one exact #2437 shadow parity marker line`);
    }
  }
  for (const [name, source] of Object.entries(workflowSources)) {
    if (!SHADOW_PARITY_WRAPPER_SET.has(name) && source.includes(SHADOW_PARITY_TOKEN)) {
      fail(errors, `${name}: stray #2437 shadow parity marker on an unapproved workflow`);
    }
  }
  return errors;
}

export function validatePhase3bMarkers(manifest, workflowSources) {
  const errors = [];
  const records = (manifest.legacyOrigins || []).filter((origin) => origin.migrationWave === PHASE3B_WAVE);
  const names = records.map((origin) => `${origin.stem}.${origin.extension}`);
  if (names.length !== 12 || new Set(names).size !== 12 || names.some((name) => !PHASE3B_WRAPPER_SET.has(name))) {
    fail(errors, "Phase 3B must own the exact 12 reviewed wrapper identities");
  }
  const lifecycles = new Set(records.map((origin) => origin.disposition));
  if (lifecycles.size !== 1 || !["shadow-active", "batched-historical"].includes([...lifecycles][0])) fail(errors, "Phase 3B lifecycle must be atomic");
  for (const name of PHASE3B_WRAPPER_NAMES) {
    const source = workflowSources[name]; const shadow = lifecycles.has("shadow-active");
    if (shadow && typeof source !== "string") { fail(errors, `${name}: shadow wrapper missing`); continue; }
    if (!shadow && typeof source === "string") { fail(errors, `${name}: terminal wrapper must be absent`); continue; }
    if (!shadow) continue;
    const exact = source.split("\n").filter((line) => line === PHASE3B_SHADOW_MARKER).length;
    const tokens = source.split(PHASE3B_SHADOW_TOKEN).length - 1;
    if (exact !== 1 || tokens !== 1 || !source.startsWith(`${PHASE3B_SHADOW_MARKER}\n`)) fail(errors, `${name}: requires one exact top-level #2438 marker`);
  }
  for (const [name, source] of Object.entries(workflowSources)) if (!PHASE3B_WRAPPER_SET.has(name) && source.includes(PHASE3B_SHADOW_TOKEN)) fail(errors, `${name}: stray #2438 marker`);
  return errors;
}

// [#2439 SC-12.1] Phase 3C marker contract. The wave owns exactly seventeen
// wrapper identities, holds one atomic lifecycle across all of them, and each
// shadow wrapper carries exactly one exact top-level marker line. A missing,
// duplicated, altered or stray marker is red, and so is a marker on any
// workflow outside the seventeen.
export function validatePhase3cMarkers(manifest, workflowSources) {
  const errors = [];
  const records = (manifest.legacyOrigins || []).filter((origin) => origin.migrationWave === PHASE3C_WAVE);
  const names = records.map((origin) => `${origin.stem}.${origin.extension}`);
  if (names.length !== PHASE3C_SUITE_COUNT || new Set(names).size !== PHASE3C_SUITE_COUNT
      || names.some((name) => !PHASE3C_WRAPPER_SET.has(name))) {
    fail(errors, `Phase 3C must own the exact ${PHASE3C_SUITE_COUNT} reviewed wrapper identities`);
  }
  const lifecycles = new Set(records.map((origin) => origin.disposition));
  if (lifecycles.size !== 1 || ![...PHASE3C_ATOMIC_LIFECYCLES].includes([...lifecycles][0])) fail(errors, "Phase 3C lifecycle must be atomic");
  for (const name of PHASE3C_WRAPPER_NAMES) {
    const source = workflowSources[name]; const shadow = lifecycles.has("shadow-active");
    if (shadow && typeof source !== "string") { fail(errors, `${name}: shadow wrapper missing`); continue; }
    if (!shadow && typeof source === "string") { fail(errors, `${name}: terminal wrapper must be absent`); continue; }
    if (!shadow) continue;
    const exact = source.split("\n").filter((line) => line === PHASE3C_SHADOW_MARKER).length;
    const tokens = source.split(PHASE3C_SHADOW_TOKEN).length - 1;
    if (exact !== 1 || tokens !== 1 || !source.startsWith(`${PHASE3C_SHADOW_MARKER}\n`)) fail(errors, `${name}: requires one exact top-level #2439 marker`);
  }
  for (const [name, source] of Object.entries(workflowSources)) if (!PHASE3C_WRAPPER_SET.has(name) && source.includes(PHASE3C_SHADOW_TOKEN)) fail(errors, `${name}: stray #2439 marker`);
  return errors;
}

// [#2438 A7-SC3] Explicitly entered, explicitly exited tracked-file scope.
//
// Ambient, process-lifetime or module-global memoisation of trackedFiles() (or
// of discoverWorkflowProviders()), and any cache keyed only on `root`, are
// FORBIDDEN BY NAME. A blind memo is proven to manufacture a false green:
// honest discovery moves 73 -> 74 with a different digest the moment a new
// eligible source naming a real workflow is committed, while a blind memo keeps
// reporting 73 / aac3d8cf... and the reviewed byte-invariance proof silently
// stops being performed. A caller may opt into caching only where the working
// tree and the Git index are provably immutable for the whole duration of the
// scope. Outside a scope the uncached path runs and every call spawns
// `git ls-files -z`; no callsite that mutates the tree or the index inside the
// measured window may enter a scope.
const trackedFilesScopeStack = [];
let trackedFilesCallTotal = 0;
let trackedFilesProcessInvocationTotal = 0;

// [#2438 A7-SC4] Monotonic counters. Counts only — a wall-clock, high-resolution
// timer or elapsed-millisecond threshold inside a gate is forbidden: it flakes on
// shared runners and this repository already carries one nondeterministic
// required gate (#2178). The cost contract is counts; elapsed time is verified
// out of band from Actions timestamps.
export function trackedFilesProcessInvocations() {
  return trackedFilesProcessInvocationTotal;
}

export function trackedFilesCalls() {
  return trackedFilesCallTotal;
}

export function withTrackedFilesScope(root, fn) {
  const scope = { root: path.resolve(root), cache: new Map(), observations: new Map() };
  trackedFilesScopeStack.push(scope);
  try {
    return fn();
  } finally {
    const exited = trackedFilesScopeStack.pop();
    if (exited !== scope) throw new Error("tracked-files scope was not exited in order");
  }
}

function trackedFilesScopeFor(key) {
  for (let index = trackedFilesScopeStack.length - 1; index >= 0; index -= 1) {
    if (trackedFilesScopeStack[index].root === key) return trackedFilesScopeStack[index];
  }
  return null;
}

// [#4261] One read of the tree per scope, for what validation only observes. A
// scope already promises the tree and index do not move while it is open, so a
// repeated walk or read can only return what the first one returned. A validation
// that pays for these per suite costs 10 s, and the gates that validate per attack
// repeat that dozens of times. Outside a scope this computes every time. Only
// tree observations belong here: a verdict over a manifest is never cached, or a
// mutated manifest would inherit the verdict of the one before it. Callers must
// treat the returned value as read-only.
function observeOnce(root, kind, key, compute) {
  const scope = trackedFilesScopeFor(path.resolve(root));
  if (!scope) return compute();
  const slot = `${kind}\0${key}`;
  if (!scope.observations.has(slot)) scope.observations.set(slot, compute());
  return scope.observations.get(slot);
}

// [#2439 SC-15.4] Exported so the post-cutover retired-reference inventory can
// reuse the SAME A7-SC3 scope and the SAME cached listing. The alternative — the
// gate spawning its own `git ls-files` — would do work the accounting record
// cannot see, which is precisely the dishonest-accounting class this tranche
// exists to close. Read-only; the scope still owns the cache and the count.
export function trackedFiles(root) {
  trackedFilesCallTotal += 1;
  const key = path.resolve(root);
  const scope = trackedFilesScopeFor(key);
  const cached = scope?.cache.get(key);
  // Hand back a fresh array on every call so an entered scope is observationally
  // identical to the uncached path apart from the process spawn it removes.
  if (cached) return cached.slice();
  trackedFilesProcessInvocationTotal += 1;
  let listed;
  try {
    // The list of tracked paths has passed Node's default 1 MiB output limit.
    listed = execFileSync("git", ["ls-files", "-z"], { cwd: root, maxBuffer: 64 * 1024 * 1024 })
      .toString("utf8")
      .split("\0")
      .filter(Boolean);
  } catch (error) {
    if (error?.code === "ENOBUFS") throw new Error("registry validation: git ls-files output exceeded maxBuffer");
    throw new Error("registry validation requires a git worktree");
  }
  if (!scope) return listed;
  scope.cache.set(key, listed);
  return listed.slice();
}

const requireFromValidator = createRequire(import.meta.url);

export function globToRegExp(glob) {
  let source = "";
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index];
    if (character === "*") {
      if (glob[index + 1] === "*") {
        index += 1;
        if (glob[index + 1] === "/") {
          index += 1;
          source += "(?:.*/)?";
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
    } else if (character === "?") {
      source += "[^/]";
    } else if (character === "[") {
      const end = glob.indexOf("]", index + 1);
      if (end === -1) source += "\\[";
      else {
        const contents = glob.slice(index + 1, end);
        source += `[${contents.startsWith("!") ? `^${contents.slice(1)}` : contents}]`;
        index = end;
      }
    } else if (character === "{") {
      const end = glob.indexOf("}", index + 1);
      if (end === -1) source += "\\{";
      else {
        source += `(?:${glob.slice(index + 1, end).split(",").map((part) => globToRegExp(part).source.slice(1, -1)).join("|")})`;
        index = end;
      }
    } else {
      source += character.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`);
}

function configPathsFromCommand(command) {
  const configs = [];
  const expression = /(?:^|\s)--config(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s]+))/g;
  for (const match of command.matchAll(expression)) configs.push(match[1] || match[2] || match[3]);
  return configs;
}

function filesSelectedByJestConfig(configRelative, cwd, root, commandTestMatch = []) {
  return observeOnce(root, "jest-selection", JSON.stringify([configRelative, cwd, commandTestMatch]),
    () => selectFilesByJestConfig(configRelative, cwd, root, commandTestMatch));
}

function selectFilesByJestConfig(configRelative, cwd, root, commandTestMatch) {
  const configAbsolute = path.resolve(root, cwd, configRelative);
  const repositoryRelative = path.relative(root, configAbsolute);
  if (repositoryRelative.startsWith("..") || path.isAbsolute(repositoryRelative) || !fs.statSync(configAbsolute).isFile()) {
    throw new Error(`Jest config is outside the repository or missing: ${configRelative}`);
  }

  delete requireFromValidator.cache?.[configAbsolute];
  const loaded = requireFromValidator(configAbsolute);
  const config = loaded?.default ?? loaded;
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error(`Jest config must synchronously export an object: ${repositoryRelative}`);
  }

  const configDirectory = path.dirname(configAbsolute);
  const rootDir = config.rootDir
    ? path.resolve(configDirectory, String(config.rootDir).replaceAll("<rootDir>", configDirectory))
    : configDirectory;
  const rootRelative = path.relative(root, rootDir);
  if (rootRelative.startsWith("..") || path.isAbsolute(rootRelative)) {
    throw new Error(`Jest rootDir is outside the repository: ${repositoryRelative}`);
  }

  const testMatch = commandTestMatch.length ? commandTestMatch : Array.isArray(config.testMatch) ? config.testMatch : [];
  const testRegex = Array.isArray(config.testRegex)
    ? config.testRegex
    : typeof config.testRegex === "string" ? [config.testRegex] : [];
  if (testMatch.length === 0 && testRegex.length === 0) {
    throw new Error(`Jest config has no deterministic testMatch or testRegex: ${repositoryRelative}`);
  }
  const matchers = testMatch.map((pattern) => {
    const expanded = String(pattern).replaceAll("<rootDir>", rootDir).replaceAll(path.sep, "/");
    return globToRegExp(expanded);
  });
  const regexes = testRegex.map((pattern) => new RegExp(pattern));
  const ignores = (Array.isArray(config.testPathIgnorePatterns) ? config.testPathIgnorePatterns : [])
    .map((pattern) => new RegExp(String(pattern).replaceAll("<rootDir>", rootDir)));
  const configuredRoots = (Array.isArray(config.roots) && config.roots.length ? config.roots : [rootDir])
    .map((configuredRoot) => path.resolve(rootDir, String(configuredRoot).replaceAll("<rootDir>", rootDir)));

  const rootPrefixes = configuredRoots.map((configuredRoot) => `${configuredRoot}${path.sep}`);

  return trackedPathForms(root).filter(({ absolute, normalized }) => {
    if (!configuredRoots.some((configuredRoot, index) => absolute === configuredRoot || absolute.startsWith(rootPrefixes[index]))) return false;
    if (ignores.some((ignore) => ignore.test(normalized))) return false;
    return matchers.some((matcher) => matcher.test(normalized)) || regexes.some((regex) => regex.test(normalized));
  }).map(({ relative }) => relative);
}

// [#5022] The absolute and slash-normalized form of every tracked path. Each Jest
// config used to resolve all of them again: 29 configs over about 25,000 paths in
// one validation. They follow from the root and the listing alone, so one scope
// derives them once. Outside a scope every call derives them again.
function trackedPathForms(root) {
  return observeOnce(root, "tracked-path-forms", "", () => trackedFiles(root).map((relative) => {
    const absolute = path.resolve(root, relative);
    return { relative, absolute, normalized: absolute.replaceAll(path.sep, "/") };
  }));
}

export function discoverLiveOrigins(root = DEFAULT_ROOT) {
  return fs
    .readdirSync(path.join(root, ".github/workflows"), { withFileTypes: true })
    .filter((entry) => entry.isFile() && LIVE_ORIGIN.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

const RUBY_WORKFLOW_INSPECTOR = String.raw`
require "yaml"
require "json"
require "digest"

payload = JSON.parse(STDIN.read)
names = payload.fetch("names")
sources = payload.fetch("sources")
result = {}

names.each do |name|
  source = sources.fetch(name)
  document = YAML.safe_load(source, aliases: true) || {}
  on_value = document["on"] || document[true] || {}
  events = case on_value
           when Hash then on_value.keys.map(&:to_s)
           when Array then on_value.map(&:to_s)
           when String then [on_value]
           else []
           end
  path_scope = []
  if on_value.is_a?(Hash)
    on_value.each_value do |config|
      next unless config.is_a?(Hash)
      path_scope.concat(Array(config["paths"]).map(&:to_s))
      path_scope.concat(Array(config["paths-ignore"]).map(&:to_s))
    end
  end

  jobs = document["jobs"].is_a?(Hash) ? document["jobs"] : {}
  steps = jobs.values.flat_map { |job| job.is_a?(Hash) ? Array(job["steps"]) : [] }
  steps.select! { |step| step.is_a?(Hash) }
  actions = steps.map { |step| step["uses"]&.to_s }.compact.uniq.sort
  runners = jobs.values.map { |job| job.is_a?(Hash) ? job["runs-on"] : nil }.compact
                .flat_map { |runner| Array(runner).map(&:to_s) }.uniq.sort
  runtimes = steps.map do |step|
    action = step["uses"]&.to_s
    with = step["with"].is_a?(Hash) ? step["with"] : {}
    case action
    when %r{^actions/setup-node@}
      "node:#{with.fetch("node-version", "unspecified")}"
    when %r{^actions/setup-python@}
      "python:#{with.fetch("python-version", "unspecified")}"
    when %r{^denoland/setup-deno@}
      "deno:#{with.fetch("deno-version", "unspecified")}"
    end
  end.compact.uniq.sort
  permissions = document["permissions"]
  permission_rows = case permissions
                    when Hash then permissions.map { |key, value| "#{key}: #{value}" }.sort
                    when nil then []
                    else [permissions.to_s]
                    end
  environments = jobs.values.map do |job|
    next unless job.is_a?(Hash)
    value = job["environment"]
    value.is_a?(Hash) ? value["name"]&.to_s : value&.to_s
  end.compact.uniq.sort
  concurrency = document["concurrency"].is_a?(Hash) ? document["concurrency"] : {}

  result[name] = {
    "sourceSha256" => Digest::SHA256.hexdigest(source),
    "triggers" => events.uniq.sort,
    "pathScope" => path_scope.uniq.sort,
    "jobKeys" => jobs.keys.map(&:to_s).uniq.sort,
    "jobTimeouts" => jobs.keys.map(&:to_s).uniq.sort.to_h { |key| [key, jobs[key].is_a?(Hash) ? jobs[key]["timeout-minutes"] : nil] },
    "runners" => runners,
    "runtimeVersions" => runtimes,
    "setupActions" => actions,
    "concurrency" => {
      "group" => concurrency["group"]&.to_s,
      "cancelOnPullRequest" => concurrency["cancel-in-progress"] == "$" + "{{ github.event_name == 'pull_request' }}"
    },
    "trustBoundary" => {
      "permissions" => permission_rows,
      "environments" => environments,
      "usesRepositorySecrets" => source.include?("secrets."),
      "usesOidc" => source.match?(/id-token:\s*write/),
      "pullRequestTarget" => events.include?("pull_request_target")
    }
  }
end

STDOUT.write(JSON.generate(result))
`;

const workflowInspectionCache = new Map();

export function inspectWorkflows(root = DEFAULT_ROOT, workflowNames = discoverLiveOrigins(root)) {
  const names = [...new Set(workflowNames)].sort();
  return observeOnce(root, "workflow-inspection", names.join("\0"), () => inspectNamedWorkflows(root, names));
}

function inspectNamedWorkflows(root, names) {
  const sources = Object.fromEntries(names.map((name) => {
    const source = fs.readFileSync(path.join(root, ".github/workflows", name), "utf8");
    return [name, canonicalizeShadowWrapperSource(name, source)];
  }));
  const sourceDigest = crypto.createHash("sha256").update(JSON.stringify(sources)).digest("hex");
  const key = `${path.resolve(root)}\0${names.join("\0")}\0${sourceDigest}`;
  if (!workflowInspectionCache.has(key)) {
    const output = execFileSync("ruby", ["-e", RUBY_WORKFLOW_INSPECTOR], {
      input: JSON.stringify({ names, sources }),
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    const parsed = JSON.parse(output);
    for (const metadata of Object.values(parsed)) {
      Object.defineProperty(metadata, "phase3bConcurrency", { value: metadata.concurrency, enumerable: false });
      delete metadata.concurrency;
    }
    workflowInspectionCache.set(key, parsed);
  }
  return workflowInspectionCache.get(key);
}

export function inspectWorkflow(root, workflowName) {
  return inspectWorkflows(root, discoverLiveOrigins(root))[workflowName];
}

const RUBY_BATCH_INSPECTOR = String.raw`
require "yaml"
require "json"
document = YAML.safe_load(STDIN.read, aliases: true) || {}
jobs = document["jobs"].is_a?(Hash) ? document["jobs"] : {}
batch = jobs["batch"].is_a?(Hash) ? jobs["batch"] : {}
steps = Array(batch["steps"]).select { |step| step.is_a?(Hash) }
setup_node = steps.find { |step| step["uses"].to_s.start_with?("actions/setup-node@") } || {}
checkout = steps.find { |step| step["uses"].to_s.start_with?("actions/checkout@") } || {}
record_setup = steps.find { |step| step["name"].to_s == "Execute and record one typed shard setup" } || {}
run_suites = steps.find { |step| step["name"].to_s.start_with?("Run the ") } || {}
strategy = batch["strategy"].is_a?(Hash) ? batch["strategy"] : {}
matrix = strategy["matrix"].is_a?(Hash) ? strategy["matrix"] : {}
dispatch = jobs["dispatch"].is_a?(Hash) ? jobs["dispatch"] : {}
dispatch_steps = Array(dispatch["steps"]).select { |step| step.is_a?(Hash) }
dispatch_setup_node = dispatch_steps.find { |step| step["uses"].to_s.start_with?("actions/setup-node@") } || {}
dispatch_checkout = dispatch_steps.find { |step| step["uses"].to_s.start_with?("actions/checkout@") } || {}
dispatch_record_setup = dispatch_steps.find { |step| step["name"].to_s == "Execute and record one typed shard setup" } || {}
dispatch_run_suites = dispatch_steps.find { |step| step["name"].to_s.start_with?("Run the ") } || {}
dispatch_upload = dispatch_steps.find { |step| step["uses"].to_s.start_with?("actions/upload-artifact@") } || {}
output = {
  "jobKeys" => jobs.keys.map(&:to_s).sort,
  "runner" => batch["runs-on"]&.to_s,
  "timeoutMinutes" => batch["timeout-minutes"]&.to_s,
  "matrix" => Array(matrix["include"]).map do |entry|
    next {} unless entry.is_a?(Hash)
    { "class" => entry["class"]&.to_s, "node" => entry["node"]&.to_s,
      "cache" => entry["cache"]&.to_s, "cacheLock" => entry["cache-lock"]&.to_s,
      "hostTimeoutMinutes" => entry["hostTimeoutMinutes"], "secondaryClass" => entry["secondaryClass"]&.to_s,
      "secondaryNode" => entry["secondaryNode"]&.to_s, "secondaryDeno" => entry["secondaryDeno"]&.to_s,
      "tertiaryClass" => entry["tertiaryClass"]&.to_s, "tertiaryNode" => entry["tertiaryNode"]&.to_s,
      "tertiaryDeno" => entry["tertiaryDeno"]&.to_s, "tertiaryOrder" => entry["tertiaryOrder"]&.to_s,
      "primaryDeno" => entry["primaryDeno"]&.to_s,
      "primarySupabase" => entry["primarySupabase"]&.to_s }
  end,
  "setupNode" => {
    "action" => setup_node["uses"]&.to_s,
    "nodeVersion" => setup_node.dig("with", "node-version")&.to_s,
    "count" => steps.count { |step| step["uses"].to_s.start_with?("actions/setup-node@") && step["name"].to_s.empty? }
  },
  "checkout" => {
    "action" => checkout["uses"]&.to_s,
    "fetchDepth" => checkout.dig("with", "fetch-depth"),
    "persistCredentials" => checkout.dig("with", "persist-credentials")
  },
  "recordSetupStep" => {
    "run" => record_setup["run"]&.to_s,
    "count" => steps.count { |step| step["name"].to_s == "Execute and record one typed shard setup" }
  },
  "runSuitesStep" => {
    "run" => run_suites["run"]&.to_s,
    "count" => steps.count { |step| step["name"].to_s.start_with?("Run the ") }
  },
  "runSteps" => steps.map { |step| { "run" => step["run"]&.to_s, "if" => step["if"]&.to_s } }.select { |step| step["run"] },
  "steps" => steps.map { |step| { "name" => step["name"]&.to_s, "id" => step["id"]&.to_s,
    "uses" => step["uses"]&.to_s, "run" => step["run"]&.to_s, "if" => step["if"]&.to_s,
    "timeoutMinutes" => step["timeout-minutes"], "continueOnError" => step["continue-on-error"] } },
  "jobIf" => batch["if"]&.to_s,
  "dispatch" => {
    "runner" => dispatch["runs-on"]&.to_s,
    "timeoutMinutes" => dispatch["timeout-minutes"],
    "jobIf" => dispatch["if"]&.to_s,
    "hasStrategy" => dispatch.key?("strategy"),
    "setupNode" => {
      "action" => dispatch_setup_node["uses"]&.to_s,
      "nodeVersion" => dispatch_setup_node.dig("with", "node-version")&.to_s,
      "count" => dispatch_steps.count { |step| step["uses"].to_s.start_with?("actions/setup-node@") }
    },
    "checkout" => {
      "action" => dispatch_checkout["uses"]&.to_s,
      "fetchDepth" => dispatch_checkout.dig("with", "fetch-depth"),
      "persistCredentials" => dispatch_checkout.dig("with", "persist-credentials")
    },
    "recordSetupStep" => {
      "run" => dispatch_record_setup["run"]&.to_s,
      "count" => dispatch_steps.count { |step| step["name"].to_s == "Execute and record one typed shard setup" }
    },
    "runSuitesStep" => {
      "run" => dispatch_run_suites["run"]&.to_s,
      "count" => dispatch_steps.count { |step| step["name"].to_s.start_with?("Run the ") }
    },
    "runSteps" => dispatch_steps.map { |step| { "run" => step["run"]&.to_s, "if" => step["if"]&.to_s } }.select { |step| step["run"] },
    "upload" => {
      "action" => dispatch_upload["uses"]&.to_s,
      "if" => dispatch_upload["if"]&.to_s,
      "name" => dispatch_upload.dig("with", "name")&.to_s,
      "path" => dispatch_upload.dig("with", "path")&.to_s,
      "ifNoFilesFound" => dispatch_upload.dig("with", "if-no-files-found")&.to_s,
      "count" => dispatch_steps.count { |step| step["uses"].to_s.start_with?("actions/upload-artifact@") }
    }
  },
  "workflowDispatch" => document.dig("on", "workflow_dispatch") || document.dig(true, "workflow_dispatch")
}
STDOUT.write(JSON.generate(output))
`;

// [#4261] The inspector's output depends only on the text it is given, so the same
// text never needs a second Ruby process. Each caller still parses its own copy.
const batchInspectionCache = new Map();

export function inspectBatchWorkflow(source) {
  if (!batchInspectionCache.has(source)) {
    batchInspectionCache.set(source, execFileSync("ruby", ["-e", RUBY_BATCH_INSPECTOR], {
      input: source,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    }));
  }
  return JSON.parse(batchInspectionCache.get(source));
}

export function validatePhase2Contract(manifestOrOptions, matrixSource) {
  const optionShape = manifestOrOptions?.manifest && typeof manifestOrOptions.manifest === "object";
  const manifest = optionShape ? manifestOrOptions.manifest : manifestOrOptions;
  const contractRoot = optionShape ? manifestOrOptions.root || DEFAULT_ROOT : DEFAULT_ROOT;
  const workflowText = (optionShape ? manifestOrOptions.workflowText : matrixSource)
    ?? fs.readFileSync(path.join(contractRoot, ".github/workflows/ci-batch.yml"), "utf8");
  const errors = [];
  const requiredRunnerContract = {
    workspaceIsolation: "detached-git-worktree",
    processGroup: "detached",
    timeoutGraceSeconds: 2,
    resultsFile: "suite-results.json",
    setupEvidencePrefix: "ci-batch-setup-",
    processOwnership: "linux-subreaper-before-fork",
    dependencyIsolation: "independent-tree-no-escaping-links-with-shard-snapshot",
    childEnvironment: "minimal-allowlist-no-job-secrets",
  };
  if (JSON.stringify(manifest.runnerContract) !== JSON.stringify(requiredRunnerContract)) {
    fail(errors, "runnerContract must equal the exact Phase 2 isolation, process-group, timeout, result, and setup-evidence contract");
  }
  for (const message of validateHeapRaisedCommands(manifest)) fail(errors, message);
  for (const suite of manifest.suites || []) {
    const maximumTimeoutSeconds = suite.migrationWave === POSTGRES_WAVE ? 2400 : 1500;
    if ("timeoutMinutes" in suite || !Number.isInteger(suite.timeoutSeconds) || suite.timeoutSeconds < 1 || suite.timeoutSeconds > maximumTimeoutSeconds) {
      fail(errors, `${suite.id}: timeoutSeconds must be an integer from 1 through ${maximumTimeoutSeconds} and timeoutMinutes is forbidden`);
    }
    if (suite.isolation !== "clean-worktree") fail(errors, `${suite.id}: isolation must be exactly clean-worktree`);
    const exactPhase3bEnv = suite.id === "issue-1902-public-event-lifecycle-tests"
      && JSON.stringify((suite.steps || []).map((step) => step.env || null).filter(Boolean)) === JSON.stringify([{ NODE_PATH: "./node_modules" }]);
    // [#2439 SC-6] Exactly four keys, two maps, literals only, on exactly the two
    // #1326 steps that carry them. Everything else about the env boundary is
    // unchanged: no interpolation, no command substitution, no process-env
    // forwarding, no secrets.* reference, and no other suite may carry env at all.
    const exactPhase3cEnv = suite.id === "issue-1326-ng-reservation-finalize-tests"
      && JSON.stringify((suite.steps || []).map((step) => step.env || null).filter(Boolean)) === JSON.stringify(PHASE3C_AUTHORISED_ENV);
    // [#3643] Phase 3D: a folded suite's step env must equal, step for step, the
    // exact reviewed literal for that command — and a suite whose origin set no
    // env may carry none.
    const declaredPhase3dEnv = Object.entries(PHASE3D_AUTHORISED_ENV)
      .filter(([commandId]) => commandId.startsWith(`assert:${suite.id}:`));
    const exactPhase3dEnv = PHASE3D_SUITE_IDS.has(suite.id) && suite.migrationWave === PHASE3D_WAVE && declaredPhase3dEnv.length > 0
      && JSON.stringify((suite.steps || []).filter((step) => step.env).map((step) => [step.commandId, step.env]))
        === JSON.stringify(declaredPhase3dEnv);
    if (JSON.stringify(suite.envNames) !== "[]" && !exactPhase3cEnv && suite.migrationWave !== POSTGRES_WAVE) {
      fail(errors, `${suite.id}: assertion children may not receive repository or job environment capabilities`);
    }
    if ((suite.steps || []).some((step) => step.env && Object.keys(step.env).length) && !exactPhase3bEnv && !exactPhase3cEnv && !exactPhase3dEnv) {
      fail(errors, `${suite.id}: assertion children may not receive repository or job environment capabilities`);
    }
    for (const step of suite.steps || []) {
      for (const [key, value] of Object.entries(step.env || {})) {
        if (typeof value !== "string" || /\$\{\{|\$\(|`|secrets\./.test(value) || /\$\{\{|secrets\./.test(key)) {
          fail(errors, `${suite.id}: environment value for ${key} must be an inert literal`);
        }
      }
    }
    for (const generated of suite.generatedPaths || []) {
      if (!generated || path.isAbsolute(generated) || path.normalize(generated).startsWith("..")) {
        fail(errors, `${suite.id}: generated path must remain repository-relative: ${generated}`);
      }
    }
    for (const [index, step] of (suite.steps || []).entries()) {
      if (!PHASE3_WAVE_LIFECYCLES.has(suite.lifecycle) && forbiddenEmbeddedSetup(step)) fail(errors, `${suite.id}: step ${index} embeds forbidden setup/bootstrap work`);
    }
  }
  try {
    const topology = inspectBatchWorkflow(workflowText);
    if (topology.runner !== "ubuntu-latest") fail(errors, "ci-batch process containment requires the locked ubuntu-latest runner");
    if (topology.recordSetupStep?.run !== 'node .github/scripts/ci-batch/run-suite-batch.mjs --setup "${{ matrix.class }}"') {
      fail(errors, "ci-batch must record exactly one typed setup execution for the selected class");
    }
    const installCommandCount = (topology.runSteps || []).filter((step) => forbiddenEmbeddedSetup({ cmd: "bash", args: ["-lc", step.run] })).length;
    if (topology.setupNode?.count !== 1 || installCommandCount !== 0 || topology.recordSetupStep?.count !== 1 || topology.runSuitesStep?.count !== 1) {
      fail(errors, "ci-batch must contain one runtime setup, no free-form install route, one typed setup executor, and one suite runner step");
    }
    if (topology.runSuitesStep?.run !== 'node .github/scripts/ci-batch/run-suite-batch.mjs --run "${{ matrix.class }}"') {
      fail(errors, "ci-batch must invoke the Phase 2 runner with the selected class");
    }
    if (topology.checkout?.action !== PINNED_CHECKOUT || topology.checkout?.fetchDepth !== 0 || topology.checkout?.persistCredentials !== false
        || topology.setupNode?.action !== PINNED_SETUP_NODE || topology.setupNode?.nodeVersion !== "${{ matrix.node }}") {
      fail(errors, "ci-batch must preserve the exact pinned checkout/setup-node, fetch-depth 0, persist-credentials false trust contract");
    }
    const dispatch = topology.dispatch || {};
    const unsupportedPreMatrixContext = [topology.jobIf, dispatch.jobIf].some((condition) => /\b(?:matrix|strategy|steps|runner|job)\b/.test(condition || ""));
    if (unsupportedPreMatrixContext || topology.jobIf !== "github.event_name != 'workflow_dispatch'") {
      fail(errors, "ci-batch job-level if must use only supported pre-matrix event contexts");
    }
    const dispatchInstallCommandCount = (dispatch.runSteps || []).filter((step) => forbiddenEmbeddedSetup({ cmd: "bash", args: ["-lc", step.run] })).length;
    const expectedDispatchUpload = {
      action: "actions/upload-artifact@v4",
      if: "always()",
      name: "suite-results-node20-19-noinstall",
      path: "suite-results.json",
      ifNoFilesFound: "error",
      count: 1,
    };
    if (JSON.stringify(topology.jobKeys) !== JSON.stringify(["batch", "dispatch"])
        || dispatch.runner !== "ubuntu-latest" || dispatch.timeoutMinutes !== 25 || dispatch.hasStrategy
        || dispatch.jobIf !== "github.event_name == 'workflow_dispatch' && inputs.suite == 'issue-2300-orch-artifact-reap'"
        || dispatch.setupNode?.action !== PINNED_SETUP_NODE || dispatch.setupNode?.nodeVersion !== "20.19.4" || dispatch.setupNode?.count !== 1
        || dispatch.checkout?.action !== PINNED_CHECKOUT || dispatch.checkout?.fetchDepth !== 0 || dispatch.checkout?.persistCredentials !== false
        || dispatch.recordSetupStep?.run !== 'node .github/scripts/ci-batch/run-suite-batch.mjs --setup "node20-19-noinstall"' || dispatch.recordSetupStep?.count !== 1
        || dispatch.runSuitesStep?.run !== 'node .github/scripts/ci-batch/run-suite-batch.mjs --run "node20-19-noinstall"' || dispatch.runSuitesStep?.count !== 1
        || dispatchInstallCommandCount !== 0 || JSON.stringify(dispatch.upload) !== JSON.stringify(expectedDispatchUpload)
        || JSON.stringify(topology.workflowDispatch) !== JSON.stringify({ inputs: { suite: { description: "Bounded operational suite", required: true, type: "choice", options: ["issue-2300-orch-artifact-reap"] } } })) {
      fail(errors, "ci-batch workflow_dispatch must use the exact isolated #2300-only route and pinned trust contract");
    }
  } catch (error) {
    fail(errors, `ci-batch.yml is not valid inspectable YAML: ${error.message}`);
  }
  return errors;
}

function sameStrings(actual, expected) {
  return strings(actual) && JSON.stringify([...actual].sort()) === JSON.stringify([...expected].sort());
}

function profileInstallList(profile) {
  if (profile?.install) return [profile.install];
  return Array.isArray(profile?.installs) ? profile.installs : [];
}

function canonicalInstallCwd(cwd) {
  return typeof cwd === "string" && cwd && cwd.trim() === cwd && !cwd.startsWith("/") && !/^[A-Za-z]:/.test(cwd) && !cwd.includes("\\") && !cwd.includes("\0") && !cwd.endsWith("/")
    && !cwd.split("/").some((part) => !part || part === "." || part === "..") && path.posix.normalize(cwd) === cwd;
}

export function canonicalInstallIdentity(profileName, profile, installIndex) {
  const installs = profileInstallList(profile); const install = installs[installIndex];
  const rootTuple = profileName === "root-node20-yaml-no-save" && installIndex === 0 && installs.length === 1 && install?.cwd === "."
    && install.invocation?.kind === "argv" && install.invocation.command === "npm"
    && JSON.stringify(install.invocation.argv) === JSON.stringify(["install", "--no-save", "yaml"])
    && JSON.stringify(profile.classes) === JSON.stringify(["root-node20-yaml-no-save"]);
  if (rootTuple) return "<repo-root>";
  if (!canonicalInstallCwd(install?.cwd) || install?.cwd === "<repo-root>") throw new Error(`noncanonical install cwd: ${JSON.stringify(install?.cwd)}`);
  return install.cwd;
}

// #2436 Phase 2: setup belongs to the class profile and executes once per shard.
// Suite commands are assertions only. Keep this deliberately broad and fail closed:
// a newly embedded package/bootstrap/migration operation is a cost and isolation
// regression even when it is hidden in a compound shell command.
export function forbiddenEmbeddedSetup(command) {
  const source = typeof command === "string"
    ? command
    : Array.isArray(command?.args)
      ? command.args[command.args.length - 1] || ""
      : command?.run || command?.invocation?.argv?.at(-1) || "";
  return shellCommands(String(source)).some(({ executable, argv }) => setupExecutable(executable, argv));
}

function shellTokens(source) {
  const normalized = source.replace(/\\\r?\n/g, " ");
  const tokens = [];
  let word = "";
  let quote = null;
  let escaped = false;
  const push = () => { if (word) { tokens.push({ type: "word", value: word }); word = ""; } };
  for (let index = 0; index < normalized.length; index += 1) {
    const character = normalized[index];
    if (escaped) { word += character; escaped = false; continue; }
    if (quote === "'") { if (character === "'") quote = null; else word += character; continue; }
    if (quote === '"') {
      if (character === '"') quote = null;
      else if (character === "\\") escaped = true;
      else word += character;
      continue;
    }
    if (character === "\\") { escaped = true; continue; }
    if (character === "'" || character === '"') { quote = character; continue; }
    if (character === "#" && !word) {
      while (index < normalized.length && normalized[index] !== "\n") index += 1;
      push(); tokens.push({ type: "op", value: ";" }); continue;
    }
    if (/\s/.test(character)) { push(); if (character === "\n") tokens.push({ type: "op", value: ";" }); continue; }
    if (";&|(){}".includes(character)) {
      push();
      const pair = normalized.slice(index, index + 2);
      if (["&&", "||", ";;"].includes(pair)) { tokens.push({ type: "op", value: pair }); index += 1; }
      else tokens.push({ type: "op", value: character });
      continue;
    }
    word += character;
  }
  push();
  return tokens;
}

function shellCommands(source) {
  const tokens = shellTokens(source);
  const commands = [];
  let words = [];
  const flush = () => {
    if (!words.length) return;
    let index = 0;
    while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=.*/.test(words[index])) index += 1;
    while (["command", "builtin", "exec", "sudo", "env", "nice", "nohup", "time"].includes(words[index])) {
      const wrapper = words[index++];
      const optionTakesValue = wrapper === "sudo"
        ? new Set(["-u", "--user", "-g", "--group", "-h", "--host", "-p", "--prompt", "-C", "--chdir", "-R", "--chroot", "-T", "--command-timeout"])
        : wrapper === "env" ? new Set(["-u", "--unset", "-C", "--chdir"])
          : wrapper === "nice" ? new Set(["-n", "--adjustment"]) : new Set();
      while (index < words.length && words[index].startsWith("-")) {
        const option = words[index++];
        if (optionTakesValue.has(option) && index < words.length) index += 1;
      }
      if (wrapper === "env") while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=.*/.test(words[index])) index += 1;
    }
    if (words[index] === "corepack") index += 1;
    const executable = words[index];
    const argv = words.slice(index + 1);
    if (executable) commands.push({ executable: path.basename(executable).toLowerCase(), argv });
    words = [];
  };
  const reserved = new Set(["if", "then", "elif", "else", "fi", "while", "until", "do", "done", "case", "esac", "for", "select", "in", "time", "!"]);
  for (const token of tokens) {
    if (token.type === "op") { flush(); continue; }
    if (!words.length && reserved.has(token.value)) continue;
    words.push(token.value);
  }
  flush();
  return commands;
}

function setupExecutable(executable, argv) {
  const args = argv.map((value) => value.toLowerCase());
  const firstAction = args.find((value) => !value.startsWith("-") && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(value));
  if (["npm", "pnpm", "yarn"].includes(executable) && ["ci", "install", "i", "add"].includes(firstAction)) return true;
  if (["apt", "apt-get", "brew"].includes(executable) && ["update", "install"].includes(firstAction)) return true;
  if (["docker", "podman"].includes(executable) && args.some((value) => ["up", "run", "start"].includes(value))) return true;
  if (executable === "supabase" && (args.join(" ").includes("db reset") || args.join(" ").includes("migration up"))) return true;
  if (["setup-node", "setup-deno", "setup-python"].includes(executable) || /setup-(?:node|deno|python)@/.test(executable)) return true;
  if (["bash", "sh", "zsh"].includes(executable)) {
    const commandIndex = args.findIndex((value) => value === "-c" || value === "-lc");
    if (commandIndex >= 0 && argv[commandIndex + 1]) return forbiddenEmbeddedSetup(argv[commandIndex + 1]);
    return true; // stdin-sourced shell text is not statically inspectable.
  }
  // Dynamic evaluation/source can synthesize an uninspectable setup command.
  if (["eval", "source", ".", "alias"].includes(executable) || executable.includes("$") || executable.includes("`")) return true;
  if (executable === "xargs" && argv.some((value) => ["npm", "pnpm", "yarn", "apt", "apt-get", "brew", "docker", "podman", "supabase"].includes(value.toLowerCase()))) return true;
  if (executable === "find" && args.some((value, index) => ["-exec", "-execdir"].includes(value) && setupExecutable(path.basename(args[index + 1] || ""), args.slice(index + 2)))) return true;
  if (/(?:^|[-_])migrat(?:e|ion)(?:$|[-_])/.test(executable) && args.some((value) => ["up", "apply", "run"].includes(value))) return true;
  // The 46 original commands plus #2399's 5 migrated assertions need only
  // these executable families.
  // Unknown shell executables are not assumed harmless: aliases, copied package
  // managers, bespoke bootstrap wrappers, and future setup tools would otherwise
  // recreate the same bypass under a new name. Adding a family is a reviewed
  // grammar change, not an accidental green.
  // [#2897] python3 joins the family list as a reviewed grammar change, not an
  // accidental green. It is an interpreter exactly as `node` is - it grants no
  // bootstrap reach `node` does not already have - and the repo already runs
  // python3 gates elsewhere (scripts/docs/**, scripts/ci/**). The agent-guard
  // self-test is the first such gate to live in the batch.
  return !new Set(["node", "npx", "python3", "grep", "echo", "printf", "true", "false", "exit", "test", "["]).has(executable);
}

// Every regular file under a suite cwd, skipping node_modules and dot entries, for
// the Jest name-pattern tokens below.
function filesUnderSuiteCwd(root, cwd) {
  return observeOnce(root, "cwd-files", cwd, () => {
    const files = [];
    const pending = [path.join(root, cwd)];
    while (pending.length) {
      const directory = pending.pop();
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) pending.push(absolute);
        else if (entry.isFile()) files.push({ absolute, lowerName: entry.name.toLowerCase() });
      }
    }
    return files;
  });
}

const slashCount = (value) => value.split("/").length - 1;

// [#5022] Which tracked paths a glob could possibly match, read off the glob text.
// Every distinct glob used to be tested against every tracked path: about 14
// million regular-expression runs in one validation, nearly all of them for
// commands' `*word*` tokens that can only name a file at the repository root.
//   - globToRegExp() anchors the pattern, so the text before the first special
//     character must open every match.
//   - `*` and `?` never cross a slash, so without `**`, `[` or `{` a match has
//     exactly the glob's own number of slashes. Those three CAN cross or vary
//     slashes, so a glob holding any of them is narrowed by its prefix only.
// This only skips paths the matcher must refuse. The same matcher still decides
// every path that is left.
export function globCandidateBounds(glob) {
  return {
    prefix: glob.slice(0, glob.search(/[*?[{]|$/)),
    slashes: /\*\*|[[{]/.test(glob) ? null : slashCount(glob),
  };
}

export function trackedFilesMatchingGlob(root, repositoryFiles, glob) {
  return observeOnce(root, "tracked-glob", glob, () => {
    const matcher = globToRegExp(glob);
    const { prefix, slashes } = globCandidateBounds(glob);
    const index = observeOnce(root, "tracked-by-slashes", "", () => {
      const all = [...repositoryFiles].map((tracked) => ({ tracked, normalized: tracked.replaceAll(path.sep, "/") }));
      const bySlashes = new Map();
      for (const entry of all) {
        const count = slashCount(entry.normalized);
        if (!bySlashes.has(count)) bySlashes.set(count, []);
        bySlashes.get(count).push(entry);
      }
      return { all, bySlashes };
    });
    return (slashes === null ? index.all : index.bySlashes.get(slashes) ?? [])
      .filter(({ normalized }) => normalized.startsWith(prefix) && matcher.test(normalized))
      .map(({ tracked }) => tracked);
  });
}

export function discoverExpectedFilesForSuite(suite, root = DEFAULT_ROOT) {
  const found = new Set();
  const repositoryFiles = observeOnce(root, "tracked-set", "", () => new Set(trackedFiles(root)));
  for (const step of suite.steps || []) {
    // Compound shell blocks are executed through their typed leaves. Derive
    // provenance from those real leaf cwd/invocations, never from the inert
    // outer narration that merely preserves the historical YAML bytes.
    const units = step.children?.length ? step.children : [step];
    for (const unit of units) {
    const cwd = unit.cwd || step.cwd || suite.cwd || ".";
    // [#2439 SC-5.1 / SC-5.2] A typed required-file or source-contract leaf
    // carries no shell at all: its named targets ARE its file selection, and
    // they must enter the inventory or the tokenizer would report a leaf that
    // asserts on files the registry never claims exist.
    for (const declared of [...(unit.predicate?.paths || []), ...(unit.predicate?.path ? [unit.predicate.path] : [])]) {
      const relative = path.normalize(path.join(cwd, declared)).replaceAll(path.sep, "/");
      if (repositoryFiles.has(relative) && fs.statSync(path.join(root, relative), { throwIfNoEntry: false })?.isFile()) found.add(relative);
    }
    const command = unit.invocation?.argv?.[1] ?? unit.run ?? step.invocation?.argv?.[1] ?? step.run ?? "";
    const commandTestMatch = [...command.matchAll(/(?:^|\s)--testMatch(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s]+))/g)]
      .map((match) => match[1] || match[2] || match[3]);
    // #3643 Phase 3E preserves several SQL suites as a `find -name <glob>`
    // followed by `psql -f "$test_file"`. The file variable is intentionally
    // opaque to the generic token scanner, so resolve the declarative find
    // selection itself. This remains a tracked-file inventory, not a shell
    // execution or a guess about variable contents.
    for (const match of command.matchAll(/\bfind\s+([A-Za-z0-9_.\/-]+)[^\n]*?(?:\\\n[^\n]*)*?\s-name\s+(?:'([^']+)'|"([^"]+)"|([^\s\\]+))/g)) {
      const directory = path.normalize(path.join(cwd, match[1])).replaceAll(path.sep, "/");
      const pattern = match[2] || match[3] || match[4];
      for (const tracked of trackedFilesMatchingGlob(root, repositoryFiles, `${directory}/${pattern}`)) found.add(tracked);
    }
    for (const config of configPathsFromCommand(command)) {
      for (const selected of filesSelectedByJestConfig(config, cwd, root, commandTestMatch)) found.add(selected);
    }
    const tokens = command.match(PHASE3_WAVE_LIFECYCLES.has(suite.lifecycle)
      ? /[A-Za-z0-9_@.()\/\[\]+*\-]+/g
      : /[A-Za-z0-9_@.()\/[\]+-]+/g) || [];
    for (let token of tokens) {
      token = token.replace(/[),;:]+$/, "");
      if (!token) continue;
      if (token.includes("*")) {
        // Phase 1 intentionally ignored wildcard tokens. Preserve that reviewed
        // baseline byte-for-byte; Phase 3 shadow variants opt into deterministic
        // wildcard expansion so newly migrated files cannot disappear.
        if (!PHASE3_WAVE_LIFECYCLES.has(suite.lifecycle)) continue;
        const relativePattern = path.normalize(path.join(cwd, token)).replaceAll(path.sep, "/");
        for (const tracked of trackedFilesMatchingGlob(root, repositoryFiles, relativePattern)) found.add(tracked);
        continue;
      }
      for (const relative of [path.normalize(path.join(cwd, token)), path.normalize(token)]) {
        // node_modules is setup output, never source ownership. Installed-lane
        // assertions may inspect patched dependency bytes, but their presence
        // must not make the static expectedFiles inventory environment-dependent.
        if (relative.split(path.sep).includes("node_modules")) continue;
        try {
          if (repositoryFiles.has(relative) && fs.statSync(path.join(root, relative)).isFile()) found.add(relative);
        } catch {
          // A command token is often a flag, package, shell variable, or output.
        }
      }
      // Jest also accepts a path/name pattern instead of an explicit filename.
      // Resolve that pattern against the real suite cwd so the registry cannot
      // silently omit a file that the preserved command actually selects.
      if (/^(?:issue|orch|meta)[_-]\d+/i.test(token) && !token.includes("/")) {
        const needle = token.toLowerCase();
        for (const { absolute, lowerName } of filesUnderSuiteCwd(root, cwd)) {
          if (lowerName.includes(needle)) found.add(path.relative(root, absolute));
        }
      }
    }
    }
  }
  return [...found].sort();
}

export function isNonAuthoritativeProviderEvidence(relative) {
  return relative.startsWith(CI_BATCH_EVIDENCE_PREFIX) || WAVE_SHADOW_TESTER_ROLE.test(relative);
}

/**
 * [#2438 A7-SC4] Reviewed, typed work-accounting record for one
 * discoverWorkflowProviders() call. Counts only — never timings.
 *
 * @typedef {object} ProviderDiscoveryAccounting
 * @property {number} trackedListInvocations trackedFiles() calls this discovery made. Exactly 1.
 * @property {number} eligible               tracked paths surviving the exclusion list.
 * @property {number} filesRead              eligible paths read without throwing.
 * @property {number} skippedUnreadable      eligible paths whose read threw. Reviewed fact: 0 today,
 *                                           because `git ls-files -s` shows only modes 100644/100755 —
 *                                           no symlinks (120000) and no gitlinks (160000) — so nothing
 *                                           in the tree can currently make readFileSync throw.
 * @property {number} filesPatternScanned    sources the workflow-filename pattern was evaluated against.
 */

/** @type {Readonly<ProviderDiscoveryAccounting> | null} */
let lastProviderDiscoveryAccountingRecord = null;

/** @returns {Readonly<ProviderDiscoveryAccounting> | null} */
export function providerDiscoveryAccounting() {
  return lastProviderDiscoveryAccountingRecord;
}

export function discoverWorkflowProviders(root = DEFAULT_ROOT) {
  const accounting = { trackedListInvocations: 0, eligible: 0, filesRead: 0, skippedUnreadable: 0, filesPatternScanned: 0 };
  const callsBefore = trackedFilesCallTotal;
  const workflowNames = new Set(
    fs
      .readdirSync(path.join(root, ".github/workflows"), { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.ya?ml$/.test(entry.name))
      .map((entry) => entry.name),
  );
  const references = new Map();
  for (const relative of trackedFiles(root)) {
    if (
      relative.startsWith(".github/workflows/") ||
      relative.startsWith("docs/") ||
      relative.endsWith(".md") ||
      relative === ".github/ci-batch/MANIFEST.json" ||
      // [#2524] Same disposition as the registry one line above, for the same
      // reason. .github/ci-capability-workflows.json is #2431's pre-approval
      // contract: it must name a capability workflow by its exact
      // .github/workflows/<name>.yml path, or the topology gate cannot match a
      // commit token against it. That literal is a POLICY DECLARATION about the
      // workflow, not a consumer of the checks it provides, so counting it as an
      // external provider reference would invent a record for every workflow the
      // exception mechanism is ever used for -- breaking the frozen provider seal
      // on the FIRST use, and permanently. Excluding it preserves the seal rather
      // than moving it: with the registry empty this file holds no .yml literal at
      // all, so discovery is byte-identical either way today.
      relative === ".github/ci-capability-workflows.json" ||
      relative === ".github/scripts/ci-batch/__tests__/issue-2438-postgres-wave-shadow-parity.implementor.test.mjs" ||
      relative === ".github/scripts/ci-batch/__tests__/select-phase3b-suites.test.mjs" ||
      isNonAuthoritativeProviderEvidence(relative)
    ) continue;
    accounting.eligible += 1;
    const absolute = path.join(root, relative);
    let bytes;
    try {
      bytes = fs.readFileSync(absolute);
    } catch {
      accounting.skippedUnreadable += 1;
      continue;
    }
    accounting.filesRead += 1;
    // [#2438 A7-SC2] Correctness-preserving pre-filter. /[A-Za-z0-9_.-]+\.ya?ml/
    // is composed only of literal characters after the class, so a match's final
    // code units are exactly `.yml` or `.yaml`, both pure ASCII; String.includes
    // over the same string cannot miss what the regex would find. Skipping the
    // pattern for a source that can hold neither literal is therefore provably
    // output-preserving, and it removes the catastrophic backtracking the greedy
    // dot-bearing class suffers on the multi-megabyte SVG payloads in the corpus.
    // Both literals are load-bearing: `.yaml` is forward defence for a future
    // `.yaml` workflow and has no falsifiable guard today (there are 165 `.yml`
    // and 0 `.yaml` files in .github/workflows), so no mutant asserts it RED.
    // [#5022] The filter looks at the bytes, and only a file that passes is decoded.
    // UTF-8 never changes, drops or invents an ASCII byte, so the bytes hold a
    // literal exactly when the text does. Decoding every file, images included, was
    // about 0.9 s of each 1.3 s discovery.
    if (!bytes.includes(".yml") && !bytes.includes(".yaml")) continue;
    const source = bytes.toString("utf8");
    accounting.filesPatternScanned += 1;
    const mentioned = new Set(source.match(/[A-Za-z0-9_.-]+\.ya?ml/g) || []);
    for (const name of mentioned) {
      // This file carries the reviewed wave identity lists as literals. Its own
      // source naming a wrapper is an identity declaration, not evidence that the
      // wrapper provides a suite, so it is exempted for the wave sets only.
      //
      // [#2591] PROVIDERS_ADDED_SINCE_SEAL is the same shape of literal and gets
      // the same exemption, for the same reason and no wider. Without it the
      // declaration MANUFACTURES the drift it exists to detect: naming
      // postgres-contract-suites.yml in the declaration made this file a fourth
      // discovered referenceFile for it, so the byte-equality subtraction failed
      // against a list the declaration itself had changed. MEASURED, not
      // theorised — it was the first thing the new guard reported.
      if (relative === ".github/scripts/ci-batch/validate-manifest-v2.mjs"
        && (PHASE3B_WRAPPER_SET.has(name) || PHASE3C_WRAPPER_SET.has(name)
          || PROVIDERS_ADDED_SINCE_SEAL_NAMES.has(name)
          || PROVIDER_REFERENCE_FILES_ADDED_SINCE_SEAL_NAMES.has(name))) continue;
      if (!workflowNames.has(name)) continue;
      if (!references.has(name)) references.set(name, []);
      references.get(name).push(relative);
    }
  }
  accounting.trackedListInvocations = trackedFilesCallTotal - callsBefore;
  lastProviderDiscoveryAccountingRecord = Object.freeze(accounting);
  return [...references]
    .map(([workflow, referenceFiles]) => ({ workflow, referenceFiles: [...new Set(referenceFiles)].sort() }))
    .sort((a, b) => a.workflow.localeCompare(b.workflow));
}

export function validateRegistry(
  rawManifest,
  { root = DEFAULT_ROOT, liveOrigins = null, workflowProviders = null, matrixSource = null } = {},
) {
  const resolvedRoot = path.resolve(root);
  const provenance = trustedRegistryViews(rawManifest);
  const registryViews = provenance ? {
    trusted: true,
    rawBootstrap: provenance.rawBootstrap,
    patchedBootstrap: provenance.patchedBootstrap,
    localSuiteIds: provenance.localSuiteIds,
    localDescriptorClaims: provenance.localDescriptorClaims,
    rawBootstrapSha256: provenance.rawBootstrapSha256,
  } : {
    trusted: false,
    rawBootstrap: rawManifest,
    patchedBootstrap: rawManifest,
    localSuiteIds: [],
    localDescriptorClaims: [],
    rawBootstrapSha256: null,
  };
  const validate = () => validateRegistryInTrackedFilesScope(rawManifest, {
    root: resolvedRoot,
    liveOrigins,
    workflowProviders,
    matrixSource,
    registryViews,
  });
  return trackedFilesScopeFor(resolvedRoot)
    ? validate()
    : withTrackedFilesScope(resolvedRoot, validate);
}

function validateRegistryInTrackedFilesScope(
  rawManifest,
  { root, liveOrigins, workflowProviders, matrixSource, registryViews },
) {
  const errors = [];
  errors.push(...validateManifestTextRepresentations(rawManifest));
  const manifest = decodeManifestTextRepresentations(rawManifest);
  const rawBootstrap = decodeManifestTextRepresentations(registryViews.rawBootstrap);
  const bootstrap = decodeManifestTextRepresentations(registryViews.patchedBootstrap);
  const localSuiteIds = new Set(registryViews.localSuiteIds);
  const descriptorClaims = new Map();
  for (const claim of registryViews.localDescriptorClaims) {
    if (!claim || descriptorClaims.has(claim.suiteId)) {
      fail(errors, `duplicate or malformed trusted descriptor claim: ${claim?.suiteId || "<empty>"}`);
      continue;
    }
    descriptorClaims.set(claim.suiteId, claim.descriptorPath);
  }
  if (registryViews.trusted && registryViews.rawBootstrapSha256 !== BOOTSTRAP_SHA256) {
    fail(errors, "raw bootstrap seal differs from the immutable Phase 3 baseline");
  }
  const bootstrapSuiteIds = new Set((bootstrap.suites || []).map((suite) => suite.id));
  const localSuites = (manifest.suites || []).filter((suite) => localSuiteIds.has(suite.id));
  const localCommandIds = new Set(localSuites.flatMap((suite) => (suite.steps || []).map((step) => step.commandId)));
  if (registryViews.trusted) {
    const stripped = structuredClone(rawManifest);
    stripped.suites = (stripped.suites || []).filter((suite) => !localSuiteIds.has(suite.id));
    stripped.expectedExecutableSuites = bootstrap.expectedExecutableSuites;
    stripped.expectedSuites = bootstrap.expectedSuites;
    stripped.commandCapabilities.commands = (stripped.commandCapabilities?.commands || [])
      .filter((command) => !localCommandIds.has(command.id));
    stripped.commandCapabilities.expectedCommands = bootstrap.commandCapabilities.expectedCommands;
    stripped.commandCapabilities.registrySha256 = bootstrap.commandCapabilities.registrySha256;
    if (JSON.stringify(stripped) !== JSON.stringify(registryViews.patchedBootstrap)) {
      fail(errors, "stripping trusted local suites and capabilities must reproduce the patched bootstrap exactly");
    }
    if (JSON.stringify((manifest.suites || []).slice(0, bootstrap.suites.length)) !== JSON.stringify(bootstrap.suites) ||
        JSON.stringify((manifest.commandCapabilities?.commands || []).slice(0, bootstrap.commandCapabilities.commands.length)) !==
          JSON.stringify(bootstrap.commandCapabilities.commands)) {
      fail(errors, "effective registry must preserve the complete patched-bootstrap suite and command prefixes");
    }
    const orderedLocalIds = [...localSuiteIds].sort((left, right) => left.localeCompare(right));
    if (JSON.stringify(localSuites.map((suite) => suite.id)) !== JSON.stringify(orderedLocalIds) ||
        JSON.stringify([...descriptorClaims.keys()].sort((left, right) => left.localeCompare(right))) !== JSON.stringify(orderedLocalIds)) {
      fail(errors, "trusted local suites must have one descriptor claim and deterministic suite-id order");
    }
  }
  // [#2882 F1/F2/§6d] Routing data is now execution data. These three run before
  // anything else reads `originPaths`, and they run over every suite in the
  // registry rather than the class in hand.
  errors.push(...validateOriginPathShapes(rawManifest));
  errors.push(...validateOriginPathLiveness(manifest, trackedFiles(root)));
  const workflowSources = observeOnce(root, "workflow-sources", "", () => Object.fromEntries(fs
    .readdirSync(path.join(root, ".github/workflows"), { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.ya?ml$/.test(entry.name))
    .map((entry) => [entry.name, fs.readFileSync(path.join(root, ".github/workflows", entry.name), "utf8")])));
  // [#2439 SC-16.7] ONE workflow inspection per validateRegistry call.
  // inspectWorkflow() re-derives its cache key by reading and hashing all 165
  // workflow sources, so calling it once per shadow suite paid that 29 times per
  // validation. Hoisting it is not memoisation - nothing is cached across calls
  // and every observation is identical - it simply stops recomputing one
  // deterministic map inside a loop. This makes the shared path cheaper for
  // Phase 3A, Phase 3B and Phase 3C alike, which is SC-16.7's structural remedy
  // rather than a Phase 3C-only shortcut.
  const inspections = inspectWorkflows(root, liveOrigins ?? discoverLiveOrigins(root));
  const inspect = (name) => inspections[name];
  errors.push(...validateShadowParityMarkers(manifest, workflowSources));
  errors.push(...validatePhase3bMarkers(manifest, workflowSources));
  errors.push(...validatePhase3cMarkers(manifest, workflowSources));
  if (manifest.schemaVersion !== 2) fail(errors, "schemaVersion must be exactly 2");
  if (manifest.generatedAtCommit !== undefined) fail(errors, "generatedAtCommit is forbidden: it makes registry diffs nondeterministic");
  if (bootstrap.expectedExecutableSuites !== EXPECTED_SUITES || bootstrap.expectedSuites !== EXPECTED_SUITES || bootstrap.shadowExpectedVariants !== 44) {
    fail(errors, `wave lock requires exactly ${EXPECTED_SUITES} executable suites: ${SEALED_SUITES} sealed (32 Phase 3A, 12 Phase 3B, 17 Phase 3C) plus ${SUITES_ADDED_SINCE_SEAL.length} declared since and ${SUITES_FOLDED_SINCE_SEAL.length} folded in Phase 3D`);
  }
  const expectedEffectiveSuites = EXPECTED_SUITES + localSuiteIds.size;
  if (manifest.expectedExecutableSuites !== expectedEffectiveSuites || manifest.expectedSuites !== expectedEffectiveSuites) {
    fail(errors, `effective registry must declare exactly ${EXPECTED_SUITES} bootstrap suites plus ${localSuiteIds.size} loader-owned local suite(s)`);
  }
  if (!Array.isArray(manifest.classes) || manifest.classes.length === 0 || new Set(manifest.classes).size !== manifest.classes.length) {
    fail(errors, "classes must be a non-empty unique array");
  }
  if (!manifest.setupProfiles || typeof manifest.setupProfiles !== "object" || Array.isArray(manifest.setupProfiles)) {
    fail(errors, "setupProfiles must be an object");
  } else {
    // [#3643] The two Phase 3D host profiles are declared by exact content in
    // PHASE3D_HOSTS and SUBTRACTED before the frozen digest is taken, the same
    // way PROVIDERS_ADDED_SINCE_SEAL is: the sealed profiles still hash to the one
    // frozen value, an undeclared profile still breaks it, and a declared one that
    // drifts from its declaration is red by name.
    const sealedProfiles = { ...manifest.setupProfiles };
    for (const host of [...PHASE3D_HOSTS, ...PHASE3E_HOSTS]) {
      if (JSON.stringify(sealedProfiles[host.class]) !== JSON.stringify(host.profile)) {
        fail(errors, `post-seal setup profile ${host.class} is missing or differs from its declared host contract`);
      }
      delete sealedProfiles[host.class];
    }
    if (crypto.createHash("sha256").update(JSON.stringify(sealedProfiles)).digest("hex") !== LOCKED_SETUP_PROFILES_SHA256) {
      fail(errors, "setupProfiles differ from the exact reviewed Phase 2 + #2437 + #2439 shadow setup contract");
    }
  }
  if (!Array.isArray(bootstrap.suites) || bootstrap.suites.length !== EXPECTED_SUITES) fail(errors, `bootstrap suites must contain exactly ${EXPECTED_SUITES} entries`);
  if (!Array.isArray(manifest.suites) || manifest.suites.length !== expectedEffectiveSuites) fail(errors, `effective suites must contain exactly ${expectedEffectiveSuites} entries`);
  for (const declared of SUITES_ADDED_SINCE_SEAL) {
    const found = (bootstrap.suites || []).filter((suite) => suite.id === declared.suite);
    if (found.length !== 1 || found[0].steps?.length !== declared.steps) {
      fail(errors, `declared post-seal suite ${declared.suite} (#${declared.issue}) is missing or does not carry its declared ${declared.steps} step(s)`);
    }
  }
  for (const declared of SUITES_FOLDED_SINCE_SEAL) {
    const found = (bootstrap.suites || []).filter((suite) => suite.id === declared.suite);
    if (found.length !== 1 || found[0].steps?.length !== declared.steps || found[0].class !== declared.class
        || found[0].migrationWave !== PHASE3D_WAVE || found[0].ownerIssue !== `#${declared.issue}`) {
      fail(errors, `declared Phase 3D suite ${declared.suite} (#${declared.issue}) is missing or does not carry its declared class ${declared.class} and ${declared.steps} step(s)`);
    }
  }
  for (const declared of SUITES_FOLDED_IN_POSTGRES_WAVE) {
    const found = (bootstrap.suites || []).filter((suite) => suite.id === declared.suite);
    if (found.length !== 1 || found[0].steps?.length !== declared.steps || found[0].class !== declared.class
        || found[0].migrationWave !== POSTGRES_WAVE || found[0].ownerIssue !== `#${declared.issue}`) {
      fail(errors, `declared Phase 3E suite ${declared.suite} (#${declared.issue}) is missing or does not carry its declared class ${declared.class} and ${declared.steps} step(s)`);
    }
  }

  const resolvedMatrixSource = matrixSource ?? fs.readFileSync(path.join(root, ".github/workflows/ci-batch.yml"), "utf8");
  errors.push(...validatePhase2Contract(manifest, resolvedMatrixSource));
  let batchTopology = { matrix: [], setupNode: {}, checkout: {}, recordSetupStep: {}, runSuitesStep: {} };
  try {
    batchTopology = inspectBatchWorkflow(resolvedMatrixSource);
  } catch (error) {
    fail(errors, `ci-batch.yml is not valid inspectable YAML: ${error.message}`);
  }
  // [#2438 / #2439] Every matrix row's exact host ceiling and its secondary
  // (Phase 3B) and tertiary (Phase 3C) migrated-class routes. A drifted route,
  // a silently-raised ceiling, or a class hosted where the registry does not put
  // it is red. Phase 3C adds NO new matrix row: the fourteen primary jobs are
  // unchanged and the six new classes ride inside six of them.
  const expectedPhase3bRows = {
    "node20-noinstall": [50, "phase3b-tenant-node20-deno146", "20", "1.46.x", "", "", "", ""],
    "business-node20-1": [45, "", "", "", "phase3c-deno146-node20", "20", "1.46.x", "node-first"],
    "business-node20-2": [40, "", "", "", "phase3c-deno2x-node20", "20", "v2.x", "node-first"],
    "business-node20-3": [45, "", "", "", "phase3c-deno2714-admin-node20", "20", "v2.7.14", "node-first"],
    "business-node20-4": [45, "", "", "", "phase3c-deno2x-admin-node20", "20", "v2.x", "deno-first"],
    "admin-node20-install": [55, "phase3b-lifecycle-node20-deno2", "20", "v2.x", "", "", "", ""],
    "node22-noinstall": [55, "phase3b-theme-node20", "20", "", "", "", "", ""],
    "app-node22-install": [50, "", "", "", "phase3c-deno2x-app-node22", "22", "v2.x", "node-first"],
    "business-node22-ignore-scripts": [60, "phase3b-brand-follow-node20-deno146", "20", "1.46.x", "", "", "", ""],
    "cross-root-node22-ignore-scripts": [62, "phase3b-draft-node20-renderer", "20", "", "phase3c-deno2714-node20", "20", "v2.7.14", "node-first"],
    "root-node20-yaml-no-save": [55, "phase3b-scanner-node20-renderer", "20", "", "", "", "", ""],
    "node20-19-noinstall": [55, "phase3b-screens-node20-deno2-renderer", "20", "v2.x", "", "", "", ""],
    "ota-app-node20-19-install": [105, "phase3b-business-node22", "22", "", "", "", "", ""],
    "ota-business-node20-19-install": [55, "phase3b-enablers-node20-deno2", "20", "v2.x", "", "", "", ""],
    // [#3643] Phase 3D's two rows are the only matrix rows it adds. They host
    // primary suites only: no secondary and no tertiary lane.
    ...Object.fromEntries([...PHASE3D_HOSTS, ...PHASE3E_HOSTS].map((host) => [host.class, [host.hostTimeoutMinutes, "", "", "", "", "", "", ""]])),
  };
  if (batchTopology.timeoutMinutes !== "${{ matrix.hostTimeoutMinutes }}") fail(errors, "batch timeout must be sourced from the exact integer matrix ceiling");
  for (const route of batchTopology.matrix || []) {
    const expected = expectedPhase3bRows[route.class];
    if (!expected || JSON.stringify([route.hostTimeoutMinutes, route.secondaryClass, route.secondaryNode, route.secondaryDeno,
      route.tertiaryClass, route.tertiaryNode, route.tertiaryDeno, route.tertiaryOrder]) !== JSON.stringify(expected)) {
      fail(errors, `${route.class}: Phase 3B/3C host timeout, secondary or tertiary route drifted`);
    }
    // [#3643] Exactly the Phase 3D rows select a primary Deno runtime, and each
    // selects exactly the version its declared profile runs. Every other row
    // leaves the field unset, so no sealed host gains a Deno install.
    const primaryDenoHost = [...PHASE3D_HOSTS, ...PHASE3E_HOSTS].find((host) => host.class === route.class);
    const primaryNode = primaryDenoHost?.profile.runtime?.name === "node"
      ? primaryDenoHost.profile.runtime.version : primaryDenoHost?.profile.runtime?.nodeVersion;
    if ((route.primaryDeno || "") !== (primaryDenoHost?.primaryDeno || "")
        || (route.primarySupabase || "") !== (primaryDenoHost?.primarySupabase || "")
        || (primaryDenoHost && (route.node !== primaryNode || route.cache !== "" || route.cacheLock !== ""))) {
      fail(errors, `${route.class}: Phase 3D primary Deno route drifted`);
    }
  }
  const named = Object.fromEntries((batchTopology.steps || []).filter((step) => step.name).map((step) => [step.name, step]));
  const rawSelect = named["Select Phase 3B suites from complete local Git history"];
  const decision = named["Normalize Phase 3B decision fail-safe"];
  const selectionUpload = named["Upload Phase 3B selection evidence"];
  const reconcile = named["Reconcile Phase 3B host and surface deferred selector errors"];
  if (rawSelect?.id !== "phase3b-select" || rawSelect?.timeoutMinutes !== 2 || rawSelect?.continueOnError !== true
      || decision?.id !== "phase3b-decision" || decision?.if !== "always()" || decision?.timeoutMinutes !== 1 || decision?.continueOnError !== true
      || selectionUpload?.if !== "always()" || selectionUpload?.uses !== PINNED_UPLOAD_ARTIFACT
      || reconcile?.if !== "always()" || reconcile?.timeoutMinutes !== 2) fail(errors, "Phase 3B selector/normalizer/reconciliation protocol drifted");
  if (!resolvedMatrixSource.includes("name: phase3b-selection-${{ matrix.class }}")
      || !resolvedMatrixSource.includes("path: ${{ runner.temp }}/phase3b-decision-${{ matrix.class }}.json")
      || !resolvedMatrixSource.includes("if-no-files-found: error")) fail(errors, "Phase 3B selection artifact identity/path/fail-closed contract drifted");
  const deno1 = named["Select immutable Deno 1.46 runtime"];
  const deno2 = named["Select immutable Deno v2 runtime"];
  if (deno1?.uses !== "denoland/setup-deno@11b63cf76cfcafb4e43f97b6cad24d8e8438f62d"
      || deno2?.uses !== "denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed") fail(errors, "Phase 3B Deno actions must remain immutable");
  // [#2439 SC-7.1 / SC-7.3] One and only one correct action/selector per Phase 3C
  // Deno class, every action SHA immutable, and the run route pinned by name.
  const phase3cDeno = {
    "Select immutable Phase 3C Deno 1.46 runtime": ["denoland/setup-deno@11b63cf76cfcafb4e43f97b6cad24d8e8438f62d", "1.46.x"],
    "Select immutable Phase 3C Deno v2 runtime": ["denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed", "v2.x"],
    "Select immutable Phase 3C Deno v2.7.14 runtime": ["denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed", "v2.7.14"],
  };
  for (const [stepName, [action, selector]] of Object.entries(phase3cDeno)) {
    const step = named[stepName];
    // The step inventory carries name/uses/if; the exact `with: deno-version`
    // pair lives only in the source, so both are checked. A selector that
    // drifted without its action would otherwise pass here.
    const exactBlock = `      - name: ${stepName}\n        if: always() && matrix.tertiaryDeno == '${selector}'\n        uses: ${action}\n        with:\n          deno-version: ${selector}\n`;
    if (step?.uses !== action || step?.if !== `always() && matrix.tertiaryDeno == '${selector}'`
        || !resolvedMatrixSource.includes(exactBlock)) {
      fail(errors, `Phase 3C Deno runtime selector drifted: ${stepName}`);
    }
  }
  // [#3643] Phase 3D: one immutable Deno selector per primary Deno version, each
  // keyed on the matrix field only the two Phase 3D rows set, each skipped by the
  // same explicit-`false` routing gate as the primary setup, and both placed
  // after the primary setup-node and before the typed shard setup.
  const phase3dDeno = {
    "Select immutable primary Deno 1.46 runtime": ["denoland/setup-deno@11b63cf76cfcafb4e43f97b6cad24d8e8438f62d", "1.46.x"],
    "Select immutable primary Deno v2 runtime": ["denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed", "v2.x"],
    "Select immutable primary Deno v2.7.14 runtime": ["denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed", "v2.7.14"],
    "Select immutable primary Deno v2.9.5 runtime": ["denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed", "v2.9.5"],
  };
  const phase3dStepNames = (batchTopology.steps || []).map((step) => step.name || step.uses || "");
  const primarySetupIndex = (batchTopology.steps || []).findIndex((step) => step.uses === PINNED_SETUP_NODE && !step.name);
  const shardSetupIndex = phase3dStepNames.indexOf("Execute and record one typed shard setup");
  for (const host of [...PHASE3D_HOSTS, ...PHASE3E_HOSTS]) {
    if (!host.primaryDeno) continue;
    if (!Object.values(phase3dDeno).some(([action, selector]) => selector === host.primaryDeno && action === host.profile.runtime.deno.action)) {
      fail(errors, `${host.class}: Phase 3D host has no reviewed primary Deno selector for ${host.primaryDeno}`);
    }
  }
  for (const [stepName, [action, selector]] of Object.entries(phase3dDeno)) {
    const step = named[stepName];
    const condition = `always() && matrix.primaryDeno == '${selector}' && steps.route.outputs.runPrimarySetup != 'false'`;
    const exactBlock = `      - name: ${stepName}\n        if: ${condition}\n        uses: ${action}\n        with:\n          deno-version: ${selector}\n`;
    const index = phase3dStepNames.indexOf(stepName);
    if (step?.uses !== action || step?.if !== condition || !resolvedMatrixSource.includes(exactBlock)
        || index < 0 || index < primarySetupIndex || index > shardSetupIndex) {
      fail(errors, `Phase 3D primary Deno runtime selector drifted: ${stepName}`);
    }
  }
  const primarySupabase = named["Select pinned primary Supabase CLI 2.98.2"];
  const supabaseCondition = "always() && matrix.primarySupabase == '2.98.2' && steps.route.outputs.runPrimarySetup != 'false'";
  if (primarySupabase?.uses !== "supabase/setup-cli@v1" || primarySupabase?.if !== supabaseCondition
      || !resolvedMatrixSource.includes("          version: 2.98.2")) {
    fail(errors, "Phase 3E Supabase CLI selector drifted from the reviewed 2.98.2 origin runtime");
  }
  // [#2439 SC-7.2] Setup ORDER is part of the profile. Exactly two mutually
  // exclusive setup-node steps exist, one before the Deno selectors and one
  // after, and a host takes exactly one of them.
  const phase3cNodeFirst = named["Select tertiary Node runtime before Deno"];
  const phase3cDenoFirst = named["Select tertiary Node runtime after Deno"];
  const phase3cSetup = named["Execute one typed Phase 3C setup"];
  const phase3cRun = named["Run assigned Phase 3C suites with exact attribution"];
  const phase3cUpload = named["Upload Phase 3C suite results"];
  if (phase3cNodeFirst?.uses !== PINNED_SETUP_NODE
      || phase3cNodeFirst?.if !== "always() && matrix.tertiaryClass != '' && matrix.tertiaryOrder == 'node-first'"
      || phase3cDenoFirst?.uses !== PINNED_SETUP_NODE
      || phase3cDenoFirst?.if !== "always() && matrix.tertiaryClass != '' && matrix.tertiaryOrder == 'deno-first'"
      || phase3cSetup?.run !== 'node .github/scripts/ci-batch/run-suite-batch.mjs --setup "${{ matrix.tertiaryClass }}"'
      || phase3cSetup?.timeoutMinutes !== 5
      || phase3cRun?.run !== 'node .github/scripts/ci-batch/run-suite-batch.mjs --run-phase3c-host "${{ matrix.class }}"'
      || phase3cUpload?.if !== "always() && matrix.tertiaryClass != ''") {
    fail(errors, "Phase 3C tertiary setup/run/upload protocol drifted");
  }
  // The node-first step must precede every Deno selector and the deno-first step
  // must follow them, or the matrix field would name an order the file does not
  // actually implement.
  const stepNames = (batchTopology.steps || []).map((step) => step.name);
  const firstDeno = stepNames.findIndex((name) => name?.startsWith("Select immutable Phase 3C Deno"));
  const lastDeno = stepNames.reduce((last, name, index) => (name?.startsWith("Select immutable Phase 3C Deno") ? index : last), -1);
  const beforeIndex = stepNames.indexOf("Select tertiary Node runtime before Deno");
  const afterIndex = stepNames.indexOf("Select tertiary Node runtime after Deno");
  if (firstDeno < 0 || beforeIndex < 0 || afterIndex < 0 || beforeIndex > firstDeno || afterIndex < lastDeno) {
    fail(errors, "Phase 3C tertiary setup ORDER does not match the reviewed per-class profile");
  }
  if (!resolvedMatrixSource.includes("name: suite-results-phase3c-${{ matrix.class }}")
      || !resolvedMatrixSource.includes("path: suite-results-phase3c.json")) fail(errors, "Phase 3C result artifact identity/path contract drifted");
  const matrixRoutes = new Map();
  for (const route of batchTopology.matrix || []) {
    if (!route.class || matrixRoutes.has(route.class)) fail(errors, `duplicate or empty ci-batch matrix class: ${route.class || "<empty>"}`);
    else matrixRoutes.set(route.class, route);
  }
  if (batchTopology.setupNode?.action !== PINNED_SETUP_NODE || batchTopology.setupNode?.nodeVersion !== "${{ matrix.node }}") {
    fail(errors, "ci-batch setup-node route must use the reviewed pinned action with node-version from matrix.node");
  }

  const profileOwners = new Map();
  const profileEntries = Object.entries(manifest.setupProfiles || {});
  for (const [name, profile] of profileEntries) {
    if (!profile || typeof profile !== "object" || Array.isArray(profile)) {
      fail(errors, `setup profile ${name} must be an object`);
      continue;
    }
    const expectedKeys = "installs" in profile
      ? ["phase3b-lifecycle-node20-deno2", "phase3c-deno2x-app-node22", "postgres17-deno2-node22-noinstall"].includes(name)
        ? ["runtime", "installs", "toolExposures", "classes"] : ["runtime", "installs", "classes"]
      : ["runtime", "install", "classes"];
    if (!sameStrings(Object.keys(profile), expectedKeys)) fail(errors, `setup profile ${name} has a malformed or unknown field`);
    const nodeRuntime = profile.runtime?.name === "node" && ["20", "22", "20.19.4"].includes(profile.runtime?.version)
      && sameStrings(Object.keys(profile.runtime || {}), ["name", "version"]);
    // [#2439 SC-7.3] The action SHA is immutable in every row. The runtime
    // selector may float exactly where the audited origin floated (v2.x) and no
    // further; v2.7.14 is an exact selector and must NOT fold into the v2.x row.
    const denoRuntime = profile.runtime?.name === "node+deno" && ["20", "22"].includes(profile.runtime?.nodeVersion)
      && [["1.46.x", "denoland/setup-deno@11b63cf76cfcafb4e43f97b6cad24d8e8438f62d"],
        ["v2.x", "denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed"],
        ["v2.7.14", "denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed"],
        ["v2.9.5", "denoland/setup-deno@22d081ff2d3a40755e97629de92e3bcbfa7cf2ed"]]
        .some(([version, action]) => profile.runtime?.deno?.version === version && profile.runtime?.deno?.action === action);
    if (!nodeRuntime && !denoRuntime) {
      fail(errors, `setup profile ${name} must use an approved exact Node runtime schema`);
    }
    const profileClasses = strings(profile.classes) ? profile.classes : [];
    if (profileClasses.length === 0 || new Set(profileClasses).size !== profileClasses.length) {
      fail(errors, `setup profile ${name} must own a non-empty unique class list`);
    }
    for (const klass of profileClasses) {
      if (!profileOwners.has(klass)) profileOwners.set(klass, []);
      profileOwners.get(klass).push(name);
    }
    const installs = profileInstallList(profile);
    if (profile.install !== null || "installs" in profile) {
      // [#2439 SC-8.2] Three of the six Phase 3C classes install nothing: their
      // suites rely on the host's ambient Node for .mjs gates and on the typed
      // Deno runtime for everything else. An empty ordered array is the honest
      // representation; only a Phase 3C profile may use it.
      const mayBeEmpty = name.startsWith("phase3c-");
      if ("installs" in profile && (!Array.isArray(profile.installs) || (profile.installs.length === 0 && !mayBeEmpty))) fail(errors, `setup profile ${name} installs must be a non-empty ordered array`);
      for (const [installIndex, install] of installs.entries()) {
      const phase3bInstall = typeof install?.id === "string" && /^setup:phase3[bc]-/.test(install.id);
      if (!install || typeof install !== "object" || !sameStrings(Object.keys(install), phase3bInstall ? ["id", "cwd", "invocation"] : ["cwd", "invocation"])) {
        fail(errors, `setup profile ${name} install must use the exact typed schema`);
      }
      try { canonicalInstallIdentity(name, profile, installIndex); }
      catch { fail(errors, `setup profile ${name} install cwd is noncanonical: ${install?.cwd}`); }
      if (!fs.existsSync(path.join(root, install.cwd))) {
        fail(errors, `setup profile ${name} install cwd does not exist: ${install?.cwd}`);
      }
      const invocation = install?.invocation;
      const approvedArgv = [["ci"], ["ci", "--ignore-scripts"], ["install", "--no-save", "yaml"],
        ["install", "--no-save", "--package-lock=false", "react-test-renderer@19.1.0"],
        ["install", "--no-save", "react-test-renderer@19.1.0"]];
      if (invocation?.kind !== "argv" || invocation.command !== "npm" || !sameStrings(Object.keys(invocation || {}), ["kind", "command", "argv"])
          || !approvedArgv.some((argv) => JSON.stringify(argv) === JSON.stringify(invocation.argv))) {
        fail(errors, `setup profile ${name} install is not one of the exact approved typed npm invocations`);
      }
      }
    }
  }
  for (const klass of manifest.executionClasses || []) {
    const owners = profileOwners.get(klass) || [];
    if (owners.length !== 1) fail(errors, `class ${klass} must have exactly one setup profile owner, got ${owners.length}`);
  }
  for (const klass of profileOwners.keys()) {
    if (!manifest.executionClasses?.includes(klass)) fail(errors, `setup profile owns stale or unknown class ${klass}`);
  }
  for (const [klass, route] of matrixRoutes) {
    const ownerName = profileOwners.get(klass)?.[0];
    const profile = manifest.setupProfiles?.[ownerName];
    if (!profile) continue;
    // [#3643] A Phase 3D primary profile is node+deno, so its Node version lives
    // in `nodeVersion`; every sealed primary profile is plain node.
    const profileNode = PHASE3D_HOST_CLASSES.has(klass)
      ? profile.runtime?.nodeVersion
      : PHASE3E_HOST_CLASSES.has(klass) && profile.runtime?.name === "node+deno"
        ? profile.runtime.nodeVersion : profile.runtime?.version;
    if (route.node !== profileNode) fail(errors, `class ${klass}: matrix runtime ${route.node} disagrees with setup profile runtime ${profileNode}`);
    // [#3643] Phase 3E setup installs run in the PostgreSQL host's reviewed
    // setup lane, but those hosts deliberately keep the matrix cache fields
    // empty: their primary Deno route is a separate sealed topology contract.
    const expectsCache = !PHASE3E_HOST_CLASSES.has(klass)
      && profileInstallList(profile).some((install) => install.invocation.argv[0] === "ci")
      && profileInstallList(profile).length === 1;
    if ((expectsCache ? "npm" : "") !== route.cache) fail(errors, `class ${klass}: matrix cache route disagrees with exact setup profile`);
  }

  const suiteIds = new Set();
  const suiteOrigins = new Map();
  const selectedProfiles = new Set();
  const suitesById = new Map();
  const capabilityRegistry = manifest.commandCapabilities;
  const capabilityCommands = capabilityRegistry?.commands || [];
  const bootstrapCapabilityRegistry = bootstrap.commandCapabilities;
  const bootstrapCapabilityCommands = bootstrapCapabilityRegistry?.commands || [];
  const rawBootstrapCapabilityCommands = rawBootstrap.commandCapabilities?.commands || [];
  const capabilityRegistryDigest = crypto.createHash("sha256").update(JSON.stringify(capabilityCommands)).digest("hex");
  const bootstrapCapabilityRegistryDigest = crypto.createHash("sha256").update(JSON.stringify(bootstrapCapabilityCommands)).digest("hex");
  const preservedPhase2Digest = crypto.createHash("sha256").update(JSON.stringify(rawBootstrapCapabilityCommands.slice(0, 51))).digest("hex");
  // [#3643] The Phase 3D commands are appended after every sealed command and
  // are SUBTRACTED before the frozen digest is taken; they are bound instead by
  // the Phase 3D seal below. The sealed prefix therefore still hashes to the one
  // frozen value, and a Phase 3D command anywhere but the tail is red here.
  const sealedCapabilityCount = EXPECTED_CAPABILITIES - FOLDED_STEPS - PHASE3E_STEPS;
  const sealedCapabilityCommands = bootstrapCapabilityCommands.slice(0, sealedCapabilityCount);
  const phase3dCapabilityCommands = bootstrapCapabilityCommands.slice(sealedCapabilityCount, sealedCapabilityCount + FOLDED_STEPS);
  const phase3eCapabilityCommands = bootstrapCapabilityCommands.slice(sealedCapabilityCount + FOLDED_STEPS);
  const sealedCapabilityDigest = crypto.createHash("sha256").update(JSON.stringify(sealedCapabilityCommands)).digest("hex");
  if (bootstrapCapabilityRegistry?.schemaVersion !== 1 || bootstrapCapabilityRegistry?.expectedCommands !== EXPECTED_CAPABILITIES
      || bootstrapCapabilityCommands.length !== EXPECTED_CAPABILITIES || sealedCapabilityDigest !== LOCKED_SHADOW_CAPABILITY_SHA256
      || sealedCapabilityCommands.some((capability) => PHASE3D_SUITE_IDS.has(capability.suiteId))
      || phase3dCapabilityCommands.some((capability) => !PHASE3D_SUITE_IDS.has(capability.suiteId))
      || phase3eCapabilityCommands.some((capability) => !PHASE3E_SUITE_IDS.has(capability.suiteId))
      || bootstrapCapabilityRegistryDigest !== bootstrapCapabilityRegistry?.registrySha256) {
    fail(errors, `the ${EXPECTED_CAPABILITIES} assertion command capabilities must equal the locked Phase 1 + Phase 3A + Phase 3B + Phase 3C registry plus the declared post-seal additions, followed by ${FOLDED_STEPS} Phase 3D and ${PHASE3E_STEPS} Phase 3E commands`);
  }
  const expectedEffectiveCommands = EXPECTED_CAPABILITIES + localSuites.reduce((sum, suite) => sum + (suite.steps?.length || 0), 0);
  if (capabilityRegistry?.schemaVersion !== 1 || capabilityRegistry?.expectedCommands !== expectedEffectiveCommands ||
      capabilityCommands.length !== expectedEffectiveCommands || capabilityRegistryDigest !== capabilityRegistry?.registrySha256) {
    fail(errors, `effective command registry must contain exactly ${EXPECTED_CAPABILITIES} bootstrap commands plus the ${expectedEffectiveCommands - EXPECTED_CAPABILITIES} loader-derived local command(s)`);
  }
  if (preservedPhase2Digest !== LOCKED_ASSERTION_CAPABILITY_SHA256) fail(errors, "the current-main 51 Phase 2 assertion capabilities changed");
  const capabilitiesById = new Map();
  const capabilityAuthorities = new Set();
  for (const capability of capabilityCommands) {
    if (!capability.id || capabilitiesById.has(capability.id)) fail(errors, `duplicate or empty command capability: ${capability.id || "<empty>"}`);
    else capabilitiesById.set(capability.id, capability);
    const authority = `${capability.suiteId}\0${capability.stepIndex}`;
    if (capabilityAuthorities.has(authority)) fail(errors, `duplicate command payload authority: ${capability.suiteId}:${capability.stepIndex}`);
    capabilityAuthorities.add(authority);
  }
  const claimedCapabilities = new Set();
  for (const suite of manifest.suites || []) {
    if (!suite.id || suiteIds.has(suite.id)) fail(errors, `duplicate or empty suite id: ${suite.id || "<empty>"}`);
    suiteIds.add(suite.id);
    suitesById.set(suite.id, suite);
    if (!["batched-active", "shadow-active", "batched-historical"].includes(suite.lifecycle)) fail(errors, `${suite.id}: lifecycle must be batched-active, shadow-active, or batched-historical`);
    if (!manifest.executionClasses?.includes(suite.class)) fail(errors, `${suite.id}: unknown class ${suite.class}`);
    if (!suite.setupProfile || !manifest.setupProfiles?.[suite.setupProfile]) fail(errors, `${suite.id}: unknown setupProfile ${suite.setupProfile}`);
    else selectedProfiles.add(suite.setupProfile);
    const ownedClass = isMigratedSuite(suite) ? suite.executionClass : suite.class;
    if (manifest.setupProfiles?.[suite.setupProfile]?.classes?.includes(ownedClass) !== true) {
      fail(errors, `${suite.id}: setupProfile ${suite.setupProfile} does not route execution class ${ownedClass}`);
    }
    const isLocalSuite = localSuiteIds.has(suite.id);
    const trustedDescriptor = descriptorClaims.get(suite.id);
    if (isLocalSuite) {
      if (!trustedDescriptor || suite.localDescriptor !== trustedDescriptor || suite.origin !== trustedDescriptor || bootstrapSuiteIds.has(suite.id)) {
        fail(errors, `${suite.id}: local suite provenance does not equal its sole loader-owned descriptor claim`);
      }
      if (!fs.existsSync(path.join(root, trustedDescriptor || ""))) {
        fail(errors, `${suite.id}: trusted local descriptor is missing from disk: ${trustedDescriptor || "<empty>"}`);
      }
    } else {
      if (suite.localDescriptor !== undefined || descriptorClaims.has(suite.id)) {
        fail(errors, `${suite.id}: bootstrap suite must have zero local descriptor claims`);
      }
      if (!suiteOrigins.has(suite.origin)) suiteOrigins.set(suite.origin, []);
      suiteOrigins.get(suite.origin).push(suite);
    }
    const originIsLive = fs.existsSync(path.join(root, suite.origin || ""));
    if (!isLocalSuite && suite.lifecycle === "batched-active" && originIsLive) fail(errors, `${suite.id}: origin is live and batched (duplicate provider): ${suite.origin}`);
    if (suite.lifecycle === "shadow-active" && !originIsLive) fail(errors, `${suite.id}: shadow origin must remain live: ${suite.origin}`);
    if (suite.lifecycle === "batched-historical" && originIsLive) fail(errors, `${suite.id}: terminal origin wrapper must be absent: ${suite.origin}`);
    if (isLocalSuite && (suite.lifecycle !== "batched-active" || isMigratedSuite(suite) || suite.hostClass !== undefined ||
        suite.migrationWave !== undefined || suite.originVariant !== undefined || suite.shadowContract !== undefined ||
        suite.triggerContract !== undefined)) {
      fail(errors, `${suite.id}: local suite must remain a primary batched-active suite without wave, host, shadow or trigger fields`);
    }
    // The lane predicate is only safe if a migrated record is complete: an
    // executionClass without a wave or a host would route into a lane nothing
    // reconciles. Fail closed rather than let a half-migrated record through.
    if (isMigratedSuite(suite) && (!suite.migrationWave || !suite.hostClass)) {
      fail(errors, `${suite.id}: a migrated suite must declare migrationWave and hostClass`);
    }
    if (!isMigratedSuite(suite) && suite.hostClass) {
      fail(errors, `${suite.id}: a primary suite must not declare a hostClass`);
    }
    const phase3b = suite.migrationWave === PHASE3B_WAVE;
    const phase3c = suite.migrationWave === PHASE3C_WAVE;
    // Phase 3B and Phase 3C share one reviewed typed-capability boundary:
    // reviewed-shell-v1 invocations, env/compound-bearing payload digests, a
    // full runtime object, and leaf-aware expected-file derivation.
    const phase3 = phase3b || phase3c;
    // [#3643] A Phase 3D suite is a PRIMARY raw-shell suite like Phase 3A, but its
    // runtime is the node+deno object of the Phase 3D host it runs on.
    const phase3d = suite.migrationWave === PHASE3D_WAVE;
    const phase3e = suite.migrationWave === POSTGRES_WAVE;
    if (phase3d !== PHASE3D_SUITE_IDS.has(suite.id)) fail(errors, `${suite.id}: Phase 3D membership must equal SUITES_FOLDED_SINCE_SEAL exactly`);
    if (phase3e !== PHASE3E_SUITE_IDS.has(suite.id)) fail(errors, `${suite.id}: Phase 3E membership must equal SUITES_FOLDED_IN_POSTGRES_WAVE exactly`);
    if (!phase3 && !phase3d && !phase3e && (suite.runtime?.name !== "node" || !["20", "22", "20.19.4"].includes(suite.runtime?.version))) fail(errors, `${suite.id}: runtime must use an approved exact Node version`);
    const profileRuntime = manifest.setupProfiles?.[suite.setupProfile]?.runtime;
    const matrixRuntime = matrixRoutes.get(suite.class)?.node;
    const phase3dRoute = matrixRoutes.get(suite.class);
    const phase3eNode = suite.runtime?.name === "node" ? suite.runtime?.version : suite.runtime?.nodeVersion;
    const phase3eDeno = suite.runtime?.name === "node+deno" ? suite.runtime?.deno?.version : "";
    if ((!phase3 && !phase3d && !phase3e && (suite.runtime?.name !== profileRuntime?.name || suite.runtime?.version !== profileRuntime?.version || suite.runtime?.version !== matrixRuntime))
        || (phase3 && (JSON.stringify(suite.runtime) !== JSON.stringify(profileRuntime) || suite.class !== suite.hostClass || !matrixRoutes.has(suite.hostClass)))
        || (phase3d && (JSON.stringify(suite.runtime) !== JSON.stringify(profileRuntime) || !PHASE3D_HOST_CLASSES.has(suite.class)
          || isMigratedSuite(suite) || phase3dRoute?.node !== suite.runtime?.nodeVersion || phase3dRoute?.primaryDeno !== suite.runtime?.deno?.version))
        || (phase3e && (JSON.stringify(suite.runtime) !== JSON.stringify(profileRuntime) || !PHASE3E_HOST_CLASSES.has(suite.class)
          || isMigratedSuite(suite) || phase3dRoute?.node !== phase3eNode || (phase3dRoute?.primaryDeno || "") !== phase3eDeno
          || suite.databaseName !== postgresDatabaseName(suite.id)))) {
      fail(errors, `${suite.id}: suite, setup profile, and matrix runtime must agree exactly`);
    }
    if (!phase3d && PHASE3D_HOST_CLASSES.has(suite.class)) fail(errors, `${suite.id}: only Phase 3D suites may run on a Phase 3D host`);
    if (!phase3e && PHASE3E_HOST_CLASSES.has(suite.class)) fail(errors, `${suite.id}: only Phase 3E suites may run on a Phase 3E host`);
    if (!suite.ownerIssue || !/^#\d+$/.test(suite.ownerIssue)) fail(errors, `${suite.id}: ownerIssue must be an issue token`);
    if (!suite.cwd || !fs.existsSync(path.join(root, suite.cwd))) fail(errors, `${suite.id}: cwd does not exist: ${suite.cwd}`);
    if (!suite.requiredContext?.trim()) fail(errors, `${suite.id}: requiredContext classification is missing`);
    if (!phase3 && !suite.exceptionRationale?.includes("Raw shell")) fail(errors, `${suite.id}: suite raw-shell exception is missing`);
    if (!suite.timingSeconds || !("p50" in suite.timingSeconds) || !("p95" in suite.timingSeconds)) fail(errors, `${suite.id}: p50/p95 timing classification is missing`);
    for (const key of ["envNames", "expectedFiles", "originPaths", "externalReferenceFiles", "generatedPaths"]) {
      if (!strings(suite[key])) fail(errors, `${suite.id}: ${key} must be a string array`);
    }
    if (suite.expectedFiles?.length === 0) fail(errors, `${suite.id}: expectedFiles cannot be empty`);
    for (const expected of suite.expectedFiles || []) {
      if (!fs.existsSync(path.join(root, expected))) fail(errors, `${suite.id}: expected file is missing: ${expected}`);
    }
    if (!Array.isArray(suite.steps) || suite.steps.length === 0) fail(errors, `${suite.id}: missing execution steps`);
    for (const [index, step] of (suite.steps || []).entries()) {
      if (!step.run?.trim()) fail(errors, `${suite.id}: step ${index} has an empty compatibility command`);
      const invocation = step.invocation;
      const expectedKind = phase3 ? "reviewed-shell-v1" : "raw-shell";
      if (invocation?.kind !== expectedKind || invocation.command !== "bash" || !strings(invocation.argv) || invocation.argv.length !== 2 || invocation.argv[0] !== "-c" || invocation.argv[1] !== step.run) {
        fail(errors, `${suite.id}: step ${index} typed invocation must be bash [-c, exact legacy command]`);
      }
      if (!phase3 && !step.exceptionRationale?.includes("legacy workflow")) fail(errors, `${suite.id}: step ${index} raw-shell exception is not explicit`);
      const expectedCommandId = `assert:${suite.id}:${String(index + 1).padStart(2, "0")}`;
      const capability = capabilitiesById.get(step.commandId);
      if (step.commandId !== expectedCommandId || !capability) {
        fail(errors, `${suite.id}: step ${index} has no stable assertion command capability`);
      } else {
        claimedCapabilities.add(capability.id);
        // [#3643] Phase 3D binds its reviewed env literal into the capability
        // digest the same way Phase 3B/3C do, so the registry cannot carry one
        // env while the capability authorised another.
        const payload = phase3 || phase3d || phase3e ? { cwd: step.cwd || ".", executable: invocation.command, argv: invocation.argv, env: step.env || null, compound: Boolean(step.children) }
          : { cwd: step.cwd || ".", executable: invocation.command, argv: invocation.argv };
        const payloadSha256 = crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
        if (capability.suiteId !== suite.id || capability.stepIndex !== index || capability.cwd !== payload.cwd
            || capability.executable !== payload.executable || JSON.stringify(capability.argv) !== JSON.stringify(payload.argv)
            || ((phase3d || phase3e) && (JSON.stringify(capability.env) !== JSON.stringify(payload.env) || capability.compound !== false || step.children !== undefined))
            || capability.payloadSha256 !== payloadSha256) {
          fail(errors, `${suite.id}: step ${index} differs from its immutable executable/argv capability`);
        }
      }
    }
    const expectedFileCarrier = phase3e && suite.templateReplay
      ? { ...suite, steps: [{ run: suite.templateReplay.run, cwd: suite.templateReplay.cwd }, ...suite.steps] }
      : suite;
    const derivedExpectedFiles = discoverExpectedFilesForSuite(expectedFileCarrier, root);
    const registeredExpectedFiles = phase3
      ? [...new Set([...(suite.expectedFiles || []), ...(suite.conditionalExpectedFiles || []).filter((file) => fs.existsSync(path.join(root, file)))])].sort()
      : suite.expectedFiles;
    if (JSON.stringify(registeredExpectedFiles) !== JSON.stringify(derivedExpectedFiles)) {
      fail(errors, `${suite.id}: expectedFiles must exactly equal files selected by the preserved typed command`);
    }
    if (isLocalSuite) {
      let patterns = [];
      try { patterns = suiteOriginPatterns(suite).map((pattern) => compileOriginPattern(pattern)); }
      catch (error) { fail(errors, `${suite.id}: local routing is malformed: ${error.message}`); }
      for (const ownedPath of [trustedDescriptor, ...(suite.expectedFiles || []), ...(suite.externalReferenceFiles || [])]) {
        if (!patterns.some((matches) => matches(ownedPath))) {
          fail(errors, `${suite.id}: local owned path is not covered by changed-path routing: ${ownedPath}`);
        }
      }
    }
  }
  const waveSuites = (manifest.suites || []).filter((suite) => suite.migrationWave === PHASE3A_WAVE);
  const waveLifecycle = new Set(waveSuites.map((suite) => suite.lifecycle));
  if (waveSuites.length !== 32 || waveLifecycle.size !== 1) {
    fail(errors, `Phase 3 wave must contain exactly 32 variants in one atomic lifecycle, got ${waveSuites.length} across ${waveLifecycle.size} lifecycle(s)`);
  }
  for (const [origin, owners] of suiteOrigins) {
    const expected = path.basename(origin) === "issue-994-ota-env-resolution.yml" ? 2 : 1;
    if (owners.length !== expected) fail(errors, `${origin}: expected exactly ${expected} executable variant(s), got ${owners.length}`);
    const waveOwners = owners.filter((suite) => suite.migrationWave === PHASE3A_WAVE);
    if (waveOwners.length) {
      const variants = waveOwners.map((suite) => suite.originVariant).sort();
      const expectedVariants = expected === 2 ? ["app-mobile", "mingla-business"] : ["default"];
      if (JSON.stringify(variants) !== JSON.stringify(expectedVariants)) fail(errors, `${origin}: originVariant mapping drifted`);
    }
    for (const suite of waveOwners) {
      const metadata = suite.lifecycle === "shadow-active" ? inspect(path.basename(origin)) : null;
      if (!suite.shadowContract || (metadata && suite.shadowContract.workflowSha256 !== metadata.sourceSha256)
          || suite.shadowContract.variant !== suite.originVariant) fail(errors, `${suite.id}: immutable wave contract no longer matches its reviewed variant`);
    }
  }
  const calculatedShadowDigest = crypto.createHash("sha256").update(JSON.stringify(waveSuites.map((suite) => ({
    id: suite.id, origin: suite.origin, originVariant: suite.originVariant, shadowContract: suite.shadowContract,
  })))).digest("hex");
  if (manifest.shadowContractSha256 !== LOCKED_SHADOW_CONTRACT_SHA256 || calculatedShadowDigest !== LOCKED_SHADOW_CONTRACT_SHA256) {
    fail(errors, "the exact 32-variant shadow command/setup/options/trigger contract drifted");
  }
  const phase3bSuites = (manifest.suites || []).filter((suite) => suite.migrationWave === PHASE3B_WAVE);
  const phase3bLifecycles = new Set(phase3bSuites.map((suite) => suite.lifecycle));
  // [#2438 SC-13] Phase 3B is atomic in EITHER reviewed lifecycle. A mixed wave
  // stays red, and no third form is accepted.
  const phase3bLifecycle = phase3bLifecycles.size === 1 ? [...phase3bLifecycles][0] : null;
  const phase3bTerminal = phase3bLifecycle === PHASE3B_TERMINAL_LIFECYCLE;
  if (phase3bSuites.length !== 12 || !PHASE3B_ATOMIC_LIFECYCLES.has(phase3bLifecycle)) {
    fail(errors, `Phase 3B must contain exactly 12 suites in one atomic ${[...PHASE3B_ATOMIC_LIFECYCLES].join(" or ")} lifecycle`);
  }
  if (phase3bSuites.reduce((sum, suite) => sum + suite.steps.length, 0) !== 36) fail(errors, "Phase 3B must own exactly 36 outer assertions");
  for (const suite of phase3bSuites) {
    // [#2438 SC-13/SC-17] Follow the reviewed Phase 3A pattern above: never read a
    // wrapper the lifecycle says is gone, and never dereference a missing one.
    // At shadow the wrapper must be LIVE and match the frozen shadowContract; at
    // terminal it must be ABSENT (a restored wrapper is the error) and the
    // trigger/concurrency/source digests are validated from the frozen registry
    // shadowContract, which the locked Phase 3B contract digest below seals.
    const wrapperName = path.basename(suite.origin);
    const wrapperPresent = fs.existsSync(path.join(root, ".github/workflows", wrapperName));
    const triggerPaths = [...new Set([...(suite.triggerContract?.push?.paths || []), ...(suite.triggerContract?.pullRequest?.paths || [])])].sort();
    const triggerEvents = [suite.triggerContract?.push && "push", suite.triggerContract?.pullRequest && "pull_request"].filter(Boolean).sort();
    const triggerDigest = crypto.createHash("sha256").update(JSON.stringify(suite.triggerContract)).digest("hex");
    if (phase3bTerminal) {
      if (wrapperPresent) {
        fail(errors, `${suite.id}: terminal wrapper ${wrapperName} must be absent`);
        continue;
      }
      if (triggerPaths.length === 0 || triggerEvents.length === 0
          || suite.triggerContract?.concurrency == null
          || suite.shadowContract?.triggerSha256 !== triggerDigest
          || !/^[0-9a-f]{64}$/.test(String(suite.shadowContract?.workflowSha256))) {
        fail(errors, `${suite.id}: exact trigger/concurrency/wrapper terminal contract drifted`);
      }
      continue;
    }
    if (!wrapperPresent) {
      fail(errors, `${suite.id}: shadow wrapper ${wrapperName} must remain live until cutover`);
      continue;
    }
    const metadata = inspect(wrapperName);
    if (!metadata) {
      fail(errors, `${suite.id}: shadow wrapper ${wrapperName} could not be inspected`);
      continue;
    }
    if (JSON.stringify(triggerPaths) !== JSON.stringify(metadata.pathScope)
        || JSON.stringify(triggerEvents) !== JSON.stringify(metadata.triggers)
        || JSON.stringify(suite.triggerContract?.concurrency) !== JSON.stringify(metadata.phase3bConcurrency)
        || suite.shadowContract?.triggerSha256 !== triggerDigest
        || suite.shadowContract?.workflowSha256 !== metadata.sourceSha256) {
      fail(errors, `${suite.id}: exact trigger/concurrency/wrapper shadow contract drifted`);
    }
  }
  const phase3bContractDigest = crypto.createHash("sha256").update(JSON.stringify(phase3bSuites.map((suite) => ({
    id: suite.id, origin: suite.origin, hostClass: suite.hostClass, executionClass: suite.executionClass,
    runtime: suite.runtime, setupProfile: suite.setupProfile, timeoutSeconds: suite.timeoutSeconds,
    triggerContract: suite.triggerContract, shadowContract: suite.shadowContract,
  })))).digest("hex");
  if (manifest.phase3bContractSha256 !== LOCKED_PHASE3B_CONTRACT_SHA256 || phase3bContractDigest !== LOCKED_PHASE3B_CONTRACT_SHA256) {
    fail(errors, "Phase 3B exact host/runtime/setup/timeout/trigger shadow contract drifted");
  }
  if (crypto.createHash("sha256").update(JSON.stringify(rawBootstrapCapabilityCommands.slice(51, 158))).digest("hex") !== "3cdccc5cb491f7a642ffa2a49f450d6f7ed5b37450d1f18a1fe219d5c629e709") {
    fail(errors, "Phase 3A 107-command capability digest changed");
  }

  // ==========================================================================
  // [#2439] Phase 3C - the seventeen Deno origins.
  //
  // Every number below is COUNTED from the merged tree and compared against the
  // reviewed contract; none is copied from a sibling wave. The wave-scoped
  // selectors are deliberate (SC-17.1): selecting by lifecycle value rather than
  // by wave is what let three #2438 governance tests auto-pass at shadow and go
  // wrong the moment another wave reached terminal.
  // ==========================================================================
  const phase3cSuites = (manifest.suites || []).filter((suite) => suite.migrationWave === PHASE3C_WAVE);
  const phase3cLifecycles = new Set(phase3cSuites.map((suite) => suite.lifecycle));
  const phase3cLifecycle = phase3cLifecycles.size === 1 ? [...phase3cLifecycles][0] : null;
  const phase3cTerminal = phase3cLifecycle === PHASE3B_TERMINAL_LIFECYCLE;
  if (phase3cSuites.length !== PHASE3C_SUITE_COUNT || !PHASE3C_ATOMIC_LIFECYCLES.has(phase3cLifecycle)) {
    fail(errors, `Phase 3C must contain exactly ${PHASE3C_SUITE_COUNT} suites in one atomic ${[...PHASE3C_ATOMIC_LIFECYCLES].join(" or ")} lifecycle`);
  }
  const phase3cOuterCount = phase3cSuites.reduce((sum, suite) => sum + suite.steps.length, 0);
  if (phase3cOuterCount !== PHASE3C_OUTER_COUNT) fail(errors, `Phase 3C must own exactly ${PHASE3C_OUTER_COUNT} outer assertions, counted ${phase3cOuterCount}`);
  for (const suite of phase3cSuites) {
    if (!PHASE3C_WRAPPER_SET.has(path.basename(suite.origin || ""))) fail(errors, `${suite.id}: origin is outside the exact Phase 3C candidate list`);
    if (manifest.phase3cHostMap?.[suite.id] !== suite.hostClass) fail(errors, `${suite.id}: Phase 3C host map disagrees with the suite host class`);
    const wrapperName = path.basename(suite.origin);
    const wrapperPresent = fs.existsSync(path.join(root, ".github/workflows", wrapperName));
    const triggerDigest = crypto.createHash("sha256").update(JSON.stringify(suite.triggerContract)).digest("hex");
    if (phase3cTerminal) {
      if (wrapperPresent) { fail(errors, `${suite.id}: terminal wrapper ${wrapperName} must be absent`); continue; }
      if (suite.shadowContract?.triggerSha256 !== triggerDigest || !/^[0-9a-f]{64}$/.test(String(suite.shadowContract?.workflowSha256))) {
        fail(errors, `${suite.id}: exact trigger/wrapper terminal contract drifted`);
      }
      continue;
    }
    if (!wrapperPresent) { fail(errors, `${suite.id}: shadow wrapper ${wrapperName} must remain live until cutover`); continue; }
    const metadata = inspect(wrapperName);
    if (!metadata) { fail(errors, `${suite.id}: shadow wrapper ${wrapperName} could not be inspected`); continue; }
    // [#2439 SC-9] Provenance is preserved exactly as audited: the union of the
    // push and pull_request path lists must equal the wrapper's own path scope,
    // the declared events must match, and the marker-stripped source digest must
    // equal the frozen shadow contract.
    const triggerPaths = [...new Set([...(suite.triggerContract?.push?.paths || []), ...(suite.triggerContract?.pullRequest?.paths || [])])].sort();
    const triggerEvents = [suite.triggerContract?.push && "push", suite.triggerContract?.pullRequest && "pull_request",
      suite.triggerContract?.workflowDispatch && "workflow_dispatch"].filter(Boolean).sort();
    if (JSON.stringify(triggerPaths) !== JSON.stringify(metadata.pathScope)
        || JSON.stringify(triggerEvents) !== JSON.stringify(metadata.triggers)
        || JSON.stringify(suite.triggerContract?.concurrency) !== JSON.stringify(metadata.phase3bConcurrency)
        || JSON.stringify(suite.triggerContract?.permissions) !== JSON.stringify(metadata.trustBoundary?.permissions)
        || suite.shadowContract?.triggerSha256 !== triggerDigest
        || suite.shadowContract?.workflowSha256 !== metadata.sourceSha256) {
      fail(errors, `${suite.id}: exact trigger/concurrency/permission/wrapper shadow contract drifted`);
    }
  }
  // [#2439 SC-21] The seal is RECONSTRUCTED at terminal, never re-pinned.
  //
  // `lifecycle` is inside this digest on purpose: at shadow it binds the wave's
  // lifecycle into the same seal that binds host, runtime, setup, timeout and
  // trigger, so none of them can move independently. Cutover flips all
  // seventeen at once, which necessarily moves the raw digest — and pinning a
  // SECOND literal for the terminal value would be a constant nobody can
  // re-derive, exactly the fragility the provider-authority block below already
  // rejects. So terminal normalises the wave-uniform lifecycle back to the
  // shadow value and checks the ONE frozen seal, on both sides of cutover.
  //
  // This loses nothing: a partial flip cannot reach here at all. The atomicity
  // check above requires all seventeen to hold ONE lifecycle before
  // `phase3cLifecycle` is even defined, so the value substituted below is the
  // wave's single agreed lifecycle and never a mixture.
  const phase3cSealedLifecycle = phase3cTerminal ? PHASE3B_SHADOW_LIFECYCLE : phase3cLifecycle;
  const phase3cContractDigest = crypto.createHash("sha256").update(JSON.stringify(phase3cSuites.map((suite) => ({
    id: suite.id, origin: suite.origin, lifecycle: phase3cSealedLifecycle, executionClass: suite.executionClass,
    hostClass: suite.hostClass, timeoutSeconds: suite.timeoutSeconds, shadowContract: suite.shadowContract,
  })))).digest("hex");
  if (manifest.phase3cContractSha256 !== LOCKED_PHASE3C_CONTRACT_SHA256 || phase3cContractDigest !== LOCKED_PHASE3C_CONTRACT_SHA256) {
    fail(errors, "Phase 3C exact host/runtime/setup/timeout/trigger shadow contract drifted");
  }

  // ---- Phase 3C leaf registry: 54 leaves, three typed predicate kinds -------
  const phase3cLeafRegistry = manifest.phase3cLeafCapabilities;
  const phase3cLeaves = phase3cLeafRegistry?.leaves || [];
  const phase3cSuiteIds = new Set(phase3cSuites.map((suite) => suite.id));
  const declaredLeaves = phase3cSuites.flatMap((suite) => suite.steps.flatMap((step) => step.children || []));
  const requiredFilePredicates = phase3cLeaves.reduce((sum, leaf) => sum + (leaf.predicate?.kind === "file-exists" ? (leaf.predicate.paths || []).length : 0), 0);
  if (phase3cLeafRegistry?.schemaVersion !== 1 || phase3cLeafRegistry?.expectedLeaves !== PHASE3C_LEAF_COUNT
      || phase3cLeaves.length !== PHASE3C_LEAF_COUNT || declaredLeaves.length !== PHASE3C_LEAF_COUNT
      || requiredFilePredicates !== PHASE3C_FILE_EXISTS_PREDICATES
      || phase3cLeafRegistry?.currentRequiredFilePredicates !== PHASE3C_FILE_EXISTS_PREDICATES
      || crypto.createHash("sha256").update(JSON.stringify(phase3cLeaves)).digest("hex") !== phase3cLeafRegistry?.registrySha256) {
    fail(errors, `Phase 3C leaf registry must equal ${PHASE3C_LEAF_COUNT} leaves carrying ${PHASE3C_FILE_EXISTS_PREDICATES} required-file predicates, got ${phase3cLeaves.length}/${requiredFilePredicates}`);
  }
  const phase3cLeafIds = new Set();
  for (const leaf of phase3cLeaves) {
    if (!leaf.id || phase3cLeafIds.has(leaf.id)) fail(errors, `duplicate or empty Phase 3C leaf capability: ${leaf.id || "<empty>"}`);
    phase3cLeafIds.add(leaf.id);
    if (!capabilitiesById.has(leaf.outerCommandId) || !phase3cSuiteIds.has(leaf.suiteId)) fail(errors, `${leaf.id}: leaf ownership is stale`);
    const kind = leaf.predicate?.kind;
    if (!["always", "file-exists", "source-contract"].includes(kind)) fail(errors, `${leaf.id}: unsupported leaf predicate`);
    if (kind === "always" && (leaf.executable !== "bash" || !strings(leaf.argv) || leaf.argv.length !== 2 || leaf.argv[0] !== "-c")) {
      fail(errors, `${leaf.id}: command leaf must be bash [-c, exact command]`);
    }
    // A typed predicate leaf carries NO shell at all. That is the whole point:
    // the runner evaluates it and names the exact failing target, where the
    // origin's own `test -f` / `grep -q` would have to be re-parsed to do so.
    if (kind !== "always" && (leaf.executable !== null || leaf.argv !== null)) fail(errors, `${leaf.id}: typed predicate leaf must carry no shell invocation`);
    if (kind === "file-exists") {
      const owner = phase3cSuites.find((suite) => suite.id === leaf.suiteId);
      if (!strings(leaf.predicate.paths) || leaf.predicate.paths.length === 0) fail(errors, `${leaf.id}: required-file predicate must name at least one target`);
      for (const target of leaf.predicate.paths || []) {
        if (!owner?.expectedFiles?.includes(target)) fail(errors, `${leaf.id}: required file is not registered in expectedFiles: ${target}`);
      }
    }
    if (kind === "source-contract") {
      const owner = phase3cSuites.find((suite) => suite.id === leaf.suiteId);
      if (!["must-contain", "must-not-contain"].includes(leaf.predicate.sense)
          || typeof leaf.predicate.needle !== "string" || !leaf.predicate.needle
          || typeof leaf.predicate.path !== "string" || !owner?.expectedFiles?.includes(leaf.predicate.path)) {
        fail(errors, `${leaf.id}: source-contract predicate must name a registered target, a literal needle and an explicit sense`);
      }
    }
    const payload = { cwd: leaf.cwd, executable: leaf.executable, argv: leaf.argv, env: leaf.env, predicate: leaf.predicate };
    if (crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex") !== leaf.payloadSha256) fail(errors, `${leaf.id}: immutable leaf payload drifted`);
  }
  if (JSON.stringify(declaredLeaves.map((leaf) => leaf.id)) !== JSON.stringify(phase3cLeaves.map((leaf) => leaf.id))) {
    fail(errors, "Phase 3C leaf registry order must equal the registry's own declared leaf order");
  }
  // The suite-side child and the capability entry are TWO copies of one fact.
  // Comparing only ids leaves the suite side free to drift - a predicate path
  // could be deleted from the suite while the sealed registry kept reporting
  // eleven. Bind the whole payload in both directions.
  const phase3cLeavesById = new Map(phase3cLeaves.map((leaf) => [leaf.id, leaf]));
  for (const suite of phase3cSuites) {
    suite.steps.forEach((step, outerIndex) => {
      (step.children || []).forEach((child, leafIndex) => {
        const registered = phase3cLeavesById.get(child.id);
        if (!registered) { fail(errors, `${child.id}: declared leaf has no capability entry`); return; }
        const declaredPayload = { cwd: child.cwd || ".", executable: child.invocation?.command ?? null,
          argv: child.invocation?.argv ?? null, env: child.env || null, predicate: child.predicate };
        const registeredPayload = { cwd: registered.cwd, executable: registered.executable,
          argv: registered.argv, env: registered.env, predicate: registered.predicate };
        if (JSON.stringify(declaredPayload) !== JSON.stringify(registeredPayload)
            || registered.outerCommandId !== step.commandId || registered.suiteId !== suite.id
            || registered.outerIndex !== outerIndex || registered.leafIndex !== leafIndex) {
          fail(errors, `${child.id}: declared leaf differs from its immutable leaf capability`);
        }
      });
    });
  }
  // [#2439 SC-5.2] Exactly three source-contract predicates, all on #1465, and
  // the third is the INVERTED one. Its sense is pinned by name: an inverted
  // sense would assert the opposite of its purpose while staying green.
  const sourceContracts = phase3cLeaves.filter((leaf) => leaf.predicate?.kind === "source-contract");
  const expectedSourceContracts = [
    ["issue-1465-permitted-staff-authoring-pipeline-tests", "biz_brand_effective_rank", "must-contain"],
    ["issue-1465-permitted-staff-authoring-pipeline-tests", "RANK_EVENT_MANAGER = 40", "must-contain"],
    ["issue-1465-permitted-staff-authoring-pipeline-tests", "brand.account_id !== userId", "must-not-contain"],
  ];
  if (JSON.stringify(sourceContracts.map((leaf) => [leaf.suiteId, leaf.predicate.needle, leaf.predicate.sense])) !== JSON.stringify(expectedSourceContracts)
      || phase3cLeafRegistry?.currentSourceContractPredicates !== expectedSourceContracts.length) {
    fail(errors, "Phase 3C source-contract predicates must be the exact three reviewed #1465 assertions with their audited senses");
  }
  // [#2439 SC-4] The bounded retry is a typed field on exactly the two #1326
  // steps that carried the shell loop, and nowhere else. Collapsing it to one
  // attempt is a weakening; a retry on any other step is an invention.
  const retryOwners = phase3cSuites.flatMap((suite) => suite.steps
    .filter((step) => step.retry !== undefined)
    .map((step) => [step.commandId, step.retry?.attempts, step.retry?.backoffSeconds]));
  if (JSON.stringify(retryOwners) !== JSON.stringify([
    ["assert:issue-1326-ng-reservation-finalize-tests:01", 3, 10],
    ["assert:issue-1326-ng-reservation-finalize-tests:02", 3, 10],
  ])) fail(errors, "Phase 3C bounded retry must be the exact two reviewed #1326 steps at 3 attempts / 10s backoff");
  for (const [, attempts, backoff] of retryOwners) {
    if (!Number.isInteger(attempts) || attempts !== 3 || !Number.isInteger(backoff) || backoff !== 10) {
      fail(errors, "Phase 3C retry schema rejects any attempts value other than 3 and any non-integer backoff");
    }
  }
  // [#2439 SC-6.1] Typed env has exactly the two reviewed #1326 owners.
  const phase3cEnvOwners = phase3cSuites.flatMap((suite) => suite.steps.filter((step) => step.env).map((step) => `${step.commandId}:${JSON.stringify(step.env)}`));
  if (JSON.stringify(phase3cEnvOwners) !== JSON.stringify(PHASE3C_AUTHORISED_ENV.map((env, index) =>
    `assert:issue-1326-ng-reservation-finalize-tests:0${index + 1}:${JSON.stringify(env)}`))) {
    fail(errors, "Phase 3C typed env must have the sole exact #1326 owners with the audited inert literals");
  }
  // [#2439 SC-8.2] Six new execution classes, each with exactly one setup
  // profile, and exactly three installs across the whole wave.
  const phase3cClasses = [...new Set(phase3cSuites.map((suite) => suite.executionClass))].sort();
  if (phase3cClasses.length > 7 || phase3cClasses.some((klass) => !klass.startsWith("phase3c-"))) {
    fail(errors, `Phase 3C may introduce at most 7 reviewed execution classes, got ${phase3cClasses.length}`);
  }
  // [PR #2546 follow-up] TWO quantities, derived from two different sources.
  // Conflating them is what let a broken suite hide behind a green-looking count:
  //   originInstallSteps       - `npm ci` steps in the seventeen ORIGIN workflows.
  //   profileInstallExecutions - dependency trees the reviewed setup profiles
  //                              materialise, which is larger whenever a suite
  //                              needs a tool its own package tree lacks.
  // #1902 has the same shape: one origin install step, two profile installs plus
  // a typed jest exposure, because app-mobile declares no jest at all.
  const phase3cProfileInstalls = phase3cClasses.reduce((sum, klass) => sum + profileInstallList(manifest.setupProfiles?.[klass]).length, 0);
  const phase3cOriginInstallSteps = PHASE3C_INSTALL_COUNT;
  if (phase3cProfileInstalls < phase3cOriginInstallSteps) {
    fail(errors, `Phase 3C profiles materialise ${phase3cProfileInstalls} trees, fewer than the ${phase3cOriginInstallSteps} the origins install`);
  }
  // A tool exposure's provider AND consumer must both be installed by the same
  // profile, or the link target cannot exist when the suite runs.
  for (const klass of phase3cClasses) {
    const profile = manifest.setupProfiles?.[klass];
    const installedCwds = new Set(profileInstallList(profile).map((install) => install.cwd));
    for (const exposure of profile?.toolExposures || []) {
      if (!installedCwds.has(exposure.providerCwd) || !installedCwds.has(exposure.consumerCwd)) {
        fail(errors, `${klass}: tool exposure ${exposure.id} needs both ${exposure.providerCwd} and ${exposure.consumerCwd} installed by this profile`);
      }
    }
  }
  // A leaf that invokes `npx <tool>` in a cwd whose package tree cannot resolve
  // that tool MUST have a typed exposure providing it. The absence of this check
  // is what let `npx jest` in app-mobile reach CI and exit 1 while every
  // assertion in the suite passed.
  for (const suite of phase3cSuites) {
    const profile = manifest.setupProfiles?.[suite.executionClass];
    const exposed = new Set((profile?.toolExposures || []).map((exposure) => `${exposure.consumerCwd}::${exposure.executableName}`));
    for (const step of suite.steps) {
      for (const child of step.children || []) {
        const match = (child.invocation?.argv?.[1] || "").match(/^npx\s+([A-Za-z0-9@._-]+)/);
        if (!match) continue;
        const cwd = child.cwd || step.cwd || ".";
        const lockPath = path.join(root, cwd, "package-lock.json");
        const lock = fs.existsSync(lockPath) ? JSON.parse(fs.readFileSync(lockPath, "utf8")) : null;
        if (!lock?.packages?.[`node_modules/${match[1]}`] && !exposed.has(`${cwd}::${match[1]}`)) {
          fail(errors, `${child.id}: npx ${match[1]} cannot resolve in ${cwd} and no typed tool exposure provides it`);
        }
      }
    }
  }
  // [#2439 SC-11.4] The wave header is DERIVED, then compared. A typed header
  // over a differently-shaped wave stays red.
  const phase3cWaveContract = manifest.migrationWaves?.[PHASE3C_WAVE];
  const expectedPhase3cWave = { suiteCount: phase3cSuites.length, outerCommandCount: phase3cOuterCount,
    maximumLeafCount: phase3cLeaves.length, originInstallSteps: phase3cOriginInstallSteps,
    profileInstallExecutions: phase3cProfileInstalls, fileExistsPredicateCount: requiredFilePredicates,
    lifecycle: phase3cTerminal ? PHASE3B_TERMINAL_LIFECYCLE : PHASE3B_SHADOW_LIFECYCLE };
  if (JSON.stringify(phase3cWaveContract) !== JSON.stringify(expectedPhase3cWave)) fail(errors, "Phase 3C wave count contract drifted");
  // [#2439 SC-11.5] Seven provider records transition; the other ten must not
  // gain one. Membership is derived from the registry, never typed here.
  const phase3cProviderRecords = (manifest.workflowProviders || []).filter((item) => PHASE3C_WRAPPER_SET.has(item.workflow));
  if (phase3cProviderRecords.length !== PHASE3C_PROVIDER_NAMES.size
      || phase3cProviderRecords.some((item) => !PHASE3C_PROVIDER_NAMES.has(item.workflow))) {
    fail(errors, `Phase 3C must hold exactly the ${PHASE3C_PROVIDER_NAMES.size} reviewed provider records, got ${phase3cProviderRecords.length}`);
  }
  for (const item of phase3cProviderRecords) {
    const expectedTransition = phase3cTerminal ? "batched-provider" : "retained-live-provider";
    if (item.transition !== expectedTransition) fail(errors, `${item.workflow}: provider transition must be ${expectedTransition} at this lifecycle`);
  }
  // ==========================================================================
  // [#3643] Phase 3D - the twenty folded no-database lanes.
  //
  // Terminal from the start: there was no shadow stage, so there is one
  // accepted lifecycle and the origin wrapper must be ABSENT. Every count is
  // derived from SUITES_FOLDED_SINCE_SEAL and compared with the registry.
  // ==========================================================================
  const phase3dSuites = (manifest.suites || []).filter((suite) => suite.migrationWave === PHASE3D_WAVE);
  if (JSON.stringify(phase3dSuites.map((suite) => suite.id)) !== JSON.stringify(SUITES_FOLDED_SINCE_SEAL.map((item) => item.suite))) {
    fail(errors, `Phase 3D must contain exactly the ${SUITES_FOLDED_SINCE_SEAL.length} declared folded suites, in declaration order`);
  }
  const phase3dOuterCount = phase3dSuites.reduce((sum, suite) => sum + (suite.steps?.length || 0), 0);
  if (phase3dOuterCount !== FOLDED_STEPS) fail(errors, `Phase 3D must own exactly ${FOLDED_STEPS} outer assertions, counted ${phase3dOuterCount}`);
  for (const suite of phase3dSuites) {
    const declared = SUITES_FOLDED_SINCE_SEAL.find((item) => item.suite === suite.id);
    const origin = (manifest.legacyOrigins || []).find((item) => `.github/workflows/${item.stem}.${item.extension}` === suite.origin);
    if (suite.lifecycle !== PHASE3B_TERMINAL_LIFECYCLE || !isPrimarySuite(suite) || suite.setupProfile !== suite.class
        || suite.class !== declared?.class || suite.origin !== `.github/workflows/${suite.id}.yml`
        || fs.existsSync(path.join(root, suite.origin))) {
      fail(errors, `${suite.id}: Phase 3D suite must be a terminal primary suite on its declared host with its origin wrapper absent`);
    }
    if (!origin || origin.disposition !== PHASE3B_TERMINAL_LIFECYCLE || origin.migrationWave !== PHASE3D_WAVE
        || JSON.stringify(origin.replacementSuites) !== JSON.stringify([suite.id]) || !/^[0-9a-f]{64}$/.test(String(origin.workflowMetadata?.sourceSha256))
        || /database-special/.test(origin.rationale || "")) {
      fail(errors, `${suite.id}: Phase 3D legacy origin must be a batched-historical Phase 3D record with a corrected rationale and its final workflow digest`);
    }
    if (suite.steps?.some((step) => step.retry !== undefined || step.children !== undefined)) {
      fail(errors, `${suite.id}: a Phase 3D suite runs exact single commands; no retry or leaf fields`);
    }
  }
  const phase3dEnvOwners = phase3dSuites.flatMap((suite) => (suite.steps || []).filter((step) => step.env).map((step) => [step.commandId, step.env]));
  if (JSON.stringify(phase3dEnvOwners) !== JSON.stringify(Object.entries(PHASE3D_AUTHORISED_ENV))) {
    fail(errors, "Phase 3D typed env must have exactly the reviewed #2198 and #2240 owners with their inert literals");
  }
  const phase3dWaveContract = manifest.migrationWaves?.[PHASE3D_WAVE];
  const expectedPhase3dWave = { suiteCount: SUITES_FOLDED_SINCE_SEAL.length, outerCommandCount: FOLDED_STEPS,
    hostCount: PHASE3D_HOSTS.length, lifecycle: PHASE3B_TERMINAL_LIFECYCLE };
  if (JSON.stringify(phase3dWaveContract) !== JSON.stringify(expectedPhase3dWave)) fail(errors, "Phase 3D wave count contract drifted");
  const phase3dDigest = phase3dContractDigest(manifest);
  if (manifest.phase3dContractSha256 !== LOCKED_PHASE3D_CONTRACT_SHA256 || phase3dDigest !== LOCKED_PHASE3D_CONTRACT_SHA256) {
    fail(errors, `Phase 3D exact host/runtime/routing/command/workflow contract drifted (computed ${phase3dDigest})`);
  }
  const phase3dProviderRecords = (manifest.workflowProviders || []).filter((item) => PHASE3D_PROVIDER_NAMES.has(item.workflow));
  if (phase3dProviderRecords.length !== PHASE3D_PROVIDER_NAMES.size
      || phase3dProviderRecords.some((item) => item.transition !== "batched-provider")) {
    fail(errors, `Phase 3D must hold exactly the ${PHASE3D_PROVIDER_NAMES.size} reviewed provider records, each batched-provider`);
  }
  // ==========================================================================
  // [#3643] Phase 3E - routed PostgreSQL template-copy suites.
  // ==========================================================================
  const phase3eSuites = (manifest.suites || []).filter((suite) => suite.migrationWave === POSTGRES_WAVE);
  if (JSON.stringify(phase3eSuites.map((suite) => suite.id)) !== JSON.stringify(SUITES_FOLDED_IN_POSTGRES_WAVE.map((item) => item.suite))) {
    fail(errors, `Phase 3E must contain exactly the ${SUITES_FOLDED_IN_POSTGRES_WAVE.length} declared folded suites, in declaration order`);
  }
  const phase3eOuterCount = phase3eSuites.reduce((sum, suite) => sum + (suite.steps?.length || 0), 0);
  if (phase3eOuterCount !== PHASE3E_STEPS) fail(errors, `Phase 3E must own exactly ${PHASE3E_STEPS} outer assertions, counted ${phase3eOuterCount}`);
  const customTemplateIds = new Set([
    "issue-1857-phone-country-authority-tests",
    "issue-1931-private-event-access",
    "issue-2060-ari-reliability",
    "issue-2117-offering-visibility-gate-tests",
  ]);
  for (const suite of phase3eSuites) {
    const declared = SUITES_FOLDED_IN_POSTGRES_WAVE.find((item) => item.suite === suite.id);
    const origin = (manifest.legacyOrigins || []).find((item) => `.github/workflows/${item.stem}.${item.extension}` === suite.origin);
    if (suite.lifecycle !== PHASE3B_TERMINAL_LIFECYCLE || !isPrimarySuite(suite) || suite.setupProfile !== suite.class
        || suite.class !== declared?.class || suite.origin !== `.github/workflows/${suite.id}.yml`
        || fs.existsSync(path.join(root, suite.origin)) || suite.databaseName !== postgresDatabaseName(suite.id)) {
      fail(errors, `${suite.id}: Phase 3E suite must be a terminal primary suite on its declared host, with a deterministic database and absent origin`);
    }
    if (!origin || origin.disposition !== PHASE3B_TERMINAL_LIFECYCLE || origin.migrationWave !== POSTGRES_WAVE
        || JSON.stringify(origin.replacementSuites) !== JSON.stringify([suite.id]) || !/^[0-9a-f]{64}$/.test(String(origin.workflowMetadata?.sourceSha256))) {
      fail(errors, `${suite.id}: Phase 3E legacy origin must retain its final digest and point at exactly one replacement suite`);
    }
    for (const pattern of origin?.routing?.originPaths || []) {
      if (!suite.originPaths.includes(pattern)) {
        fail(errors, `${suite.id}: Phase 3E prior routing path is omitted: ${pattern}`);
      }
    }
    if (suite.steps?.some((step) => step.retry !== undefined || step.children !== undefined || typeof step.originJob !== "string" || !step.originJob)) {
      fail(errors, `${suite.id}: Phase 3E keeps exact single commands with an origin-job owner and no retry or leaf fields`);
    }
    const hasTemplateReplay = suite.templateReplay !== undefined;
    if (hasTemplateReplay !== customTemplateIds.has(suite.id)
        || (hasTemplateReplay && (typeof suite.templateReplay?.run !== "string" || !suite.templateReplay.run
          || typeof suite.templateReplay?.originJob !== "string" || !suite.templateReplay.originJob
          || phase3eSuites.filter((candidate) => candidate.class === suite.class).length !== 1))) {
      fail(errors, `${suite.id}: custom migration replay ownership must equal the reviewed dedicated-host suites`);
    }
    const dualDatabase = suite.id === "issue-1985-ari-task-state";
    const expectedVaultless = postgresAdditionalDatabaseName(suite.id, "vaultless");
    if (dualDatabase !== (suite.additionalDatabases !== undefined)
        || dualDatabase !== (suite.portDatabaseAliases !== undefined)
        || (dualDatabase && (JSON.stringify(suite.additionalDatabases) !== JSON.stringify({ vaultless: expectedVaultless })
          || JSON.stringify(suite.portDatabaseAliases) !== JSON.stringify({ "5433": "vaultless" })))) {
      fail(errors, `${suite.id}: only #1985 may own the reviewed vaultless template copy and 5433 compatibility alias`);
    }
  }
  const phase3eInheritedEnv = phase3eSuites.filter((suite) => suite.envNames?.length)
    .map((suite) => [suite.id, suite.envNames]);
  if (JSON.stringify(phase3eInheritedEnv) !== JSON.stringify([
    ["issue-2117-offering-visibility-gate-tests", ["BASE_SHA"]],
    ["issue-1403-listing-insights-tests", ["ISSUE_1403_BASE_REF"]],
  ])) fail(errors, "Phase 3E inherited PR-base environment must have exactly the reviewed #2117 and #1403 owners");
  const expectedPhase3eWave = { suiteCount: phase3eSuites.length, outerCommandCount: phase3eOuterCount,
    hostCount: PHASE3E_HOSTS.length, migrationReplayCountPerHost: 1, lifecycle: PHASE3B_TERMINAL_LIFECYCLE };
  if (JSON.stringify(manifest.migrationWaves?.[POSTGRES_WAVE]) !== JSON.stringify(expectedPhase3eWave)) {
    fail(errors, "Phase 3E wave count/replay contract drifted");
  }
  const phase3eDigest = phase3eContractDigest(manifest);
  if (manifest.phase3eContractSha256 !== LOCKED_PHASE3E_CONTRACT_SHA256 || phase3eDigest !== LOCKED_PHASE3E_CONTRACT_SHA256) {
    fail(errors, `Phase 3E exact host/runtime/database/routing/command/workflow contract drifted (computed ${phase3eDigest})`);
  }
  const phase3eSuiteProviderCandidates = new Set(phase3eSuites.map((suite) => `${suite.id}.yml`));
  const phase3eProviderRecords = (manifest.workflowProviders || []).filter((item) => phase3eSuiteProviderCandidates.has(item.workflow));
  const phase3eProviderNames = new Set(phase3eProviderRecords.map((item) => item.workflow));
  if (phase3eProviderRecords.some((item) => item.transition !== "batched-provider")) {
    fail(errors, "Phase 3E provider records must transition to batched-provider when their wrappers are removed");
  }
  const leafRegistry = manifest.phase3bLeafCapabilities;
  const leaves = leafRegistry?.leaves || [];
  if (leafRegistry?.schemaVersion !== 1 || leafRegistry?.expectedLeaves !== 40 || leaves.length !== 40
      || leafRegistry?.currentExecutedLeaves !== 40 || leafRegistry?.currentAbsentLeaves !== 0
      || crypto.createHash("sha256").update(JSON.stringify(leaves)).digest("hex") !== leafRegistry?.registrySha256) {
    fail(errors, "Phase 3B leaf registry must equal 40 maximum / current 40 executed + 0 absent");
  }
  const leafIds = new Set();
  for (const leaf of leaves) {
    if (!leaf.id || leafIds.has(leaf.id)) fail(errors, `duplicate or empty leaf capability: ${leaf.id || "<empty>"}`);
    leafIds.add(leaf.id);
    if (!capabilitiesById.has(leaf.outerCommandId) || !phase3bSuites.some((suite) => suite.id === leaf.suiteId)) fail(errors, `${leaf.id}: leaf ownership is stale`);
    if (!["always", "file-exists"].includes(leaf.predicate?.kind)) fail(errors, `${leaf.id}: unsupported leaf predicate`);
    if (leaf.predicate?.kind === "file-exists" && !phase3bSuites.find((suite) => suite.id === leaf.suiteId)?.conditionalExpectedFiles?.includes(leaf.predicate.path)) fail(errors, `${leaf.id}: conditional proof is not registered`);
    const payload = { cwd: leaf.cwd, executable: leaf.executable, argv: leaf.argv, env: leaf.env, predicate: leaf.predicate };
    if (crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex") !== leaf.payloadSha256) fail(errors, `${leaf.id}: immutable leaf payload drifted`);
  }
  const compound = phase3bSuites.flatMap((suite) => suite.steps.filter((step) => step.children));
  if (compound.length !== 2 || compound.map((step) => step.children.length).sort().join(",") !== "2,4") fail(errors, "Phase 3B must retain the exact two compound outers with 2 and 4 leaves");
  const envOwners = phase3bSuites.flatMap((suite) => suite.steps.filter((step) => step.env).map((step) => `${suite.id}:${step.commandId}:${JSON.stringify(step.env)}`));
  if (JSON.stringify(envOwners) !== JSON.stringify(["issue-1902-public-event-lifecycle-tests:assert:issue-1902-public-event-lifecycle-tests:03:{\"NODE_PATH\":\"./node_modules\"}"])) {
    fail(errors, "Phase 3B typed env must have the sole exact #1902 Business Jest owner");
  }
  const lifecycleSetup = manifest.setupProfiles?.["phase3b-lifecycle-node20-deno2"];
  const setupShape = (lifecycleSetup?.installs || []).map((install) => ({ id: install.id, cwd: install.cwd, command: install.invocation?.command, argv: install.invocation?.argv }));
  if (JSON.stringify(setupShape) !== JSON.stringify([
    { id: "setup:phase3b-lifecycle-node20-deno2:01", cwd: "mingla-business", command: "npm", argv: ["ci"] },
    { id: "setup:phase3b-lifecycle-node20-deno2:02", cwd: "app-mobile", command: "npm", argv: ["ci"] },
  ])) fail(errors, "#1902 setup must be one setup with two exact ordered installs");
  const exposure = lifecycleSetup?.toolExposures;
  const exactExposure = [{
    id: "tool:phase3b-lifecycle-node20-deno2:jest-29.7.0", providerCwd: "mingla-business", consumerCwd: "app-mobile",
    packageName: "jest", executableName: "jest", version: "29.7.0",
    providerPackage: "mingla-business/node_modules/jest/package.json", providerExecutable: "mingla-business/node_modules/jest/bin/jest.js",
    consumerPackageLink: "app-mobile/node_modules/jest", consumerPackageLinkTarget: "../../mingla-business/node_modules/jest",
    consumerBinLink: "app-mobile/node_modules/.bin/jest", consumerBinLinkTarget: "../jest/bin/jest.js",
    authorityLock: "mingla-business/package-lock.json", authorityKey: "node_modules/jest",
  }];
  if (JSON.stringify(exposure) !== JSON.stringify(exactExposure)
      || crypto.createHash("sha256").update(JSON.stringify(exposure)).digest("hex") !== "08d4e3d37b2c5a45805b110cfb9e20fc100d05f065a34ce46ef5b56444bee1ef") {
    fail(errors, "#1902 typed Jest 29.7.0 exposure contract drifted");
  }
  // [TEST-MOD-APPROVED #3176] The two applications import the shared
  // search-measurement package through declared file dependencies.
  // [TEST-MOD-APPROVED #1780] Business now also declares the governed,
  // locally runnable issue-1780 test harness. Re-bank only that package
  // authority; setup, lockfile, and tool exposure stay byte-for-byte unchanged.
  // [TEST-MOD-APPROVED #3642] Re-banked after Host advisory floors (sharp /
  // image-size / related overrides + lockfile) and the Metro image-size patch
  // dependency lock churn. app-mobile pins unchanged.
  // [TEST-MOD-APPROVED #3713] Digests live in PACKAGE_AUTHORITY_DIGESTS only;
  // #2438 imports the same sealed map (no second hex restatement).
  for (const [relative, expected] of Object.entries(PACKAGE_AUTHORITY_DIGESTS)) {
    const actual = crypto.createHash("sha256").update(fs.readFileSync(path.join(root, relative))).digest("hex");
    if (actual !== expected) fail(errors, `#1902 package authority drifted: ${relative}`);
  }
  const bootstrapPrimaryVector = Object.fromEntries((bootstrap.classes || []).map((klass) => [klass,
    bootstrap.suites.filter((suite) => suite.class === klass && isPrimarySuite(suite)).length]));
  const expectedPrimaryVector = { "admin-node20-install":2, "app-node22-install":6, "business-node20-1":2, "business-node20-2":3,
    "business-node20-3":5, "business-node20-4":5, "business-node22-ignore-scripts":3, "cross-root-node22-ignore-scripts":1,
    "node20-19-noinstall":1, "node20-noinstall":14 + SUITES_ADDED_SINCE_SEAL.length, "node22-noinstall":10, "ota-app-node20-19-install":1,
    "ota-business-node20-19-install":1, "root-node20-yaml-no-save":1,
    // [#3643] The Phase 3D hosts carry exactly the suites folded onto them.
    ...Object.fromEntries(PHASE3D_HOSTS.map((host) => [host.class,
      SUITES_FOLDED_SINCE_SEAL.filter((item) => item.class === host.class).length])),
    ...Object.fromEntries(PHASE3E_HOSTS.map((host) => [host.class,
      SUITES_FOLDED_IN_POSTGRES_WAVE.filter((item) => item.class === host.class).length])) };
  if (JSON.stringify(Object.entries(bootstrapPrimaryVector).sort()) !== JSON.stringify(Object.entries(expectedPrimaryVector).sort())
      || Object.values(bootstrapPrimaryVector).reduce((sum, count) => sum + count, 0) !== EXPECTED_PRIMARY_HOSTS) fail(errors, `primary lane must retain exactly the frozen ${SEALED_PRIMARY_HOSTS}-suite host vector plus ${SUITES_ADDED_SINCE_SEAL.length} declared addition(s) and ${SUITES_FOLDED_SINCE_SEAL.length} Phase 3D suite(s)`);
  const localPrimaryVector = Object.fromEntries((manifest.classes || []).map((klass) => [klass,
    localSuites.filter((suite) => suite.class === klass && isPrimarySuite(suite)).length]));
  const effectivePrimaryVector = Object.fromEntries((manifest.classes || []).map((klass) => [klass,
    manifest.suites.filter((suite) => suite.class === klass && isPrimarySuite(suite)).length]));
  const derivedEffectivePrimaryVector = Object.fromEntries((manifest.classes || []).map((klass) => [klass,
    (bootstrapPrimaryVector[klass] || 0) + (localPrimaryVector[klass] || 0)]));
  if (JSON.stringify(Object.entries(effectivePrimaryVector).sort()) !== JSON.stringify(Object.entries(derivedEffectivePrimaryVector).sort()) ||
      Object.values(effectivePrimaryVector).reduce((sum, count) => sum + count, 0) !== EXPECTED_PRIMARY_HOSTS + localSuites.length) {
    fail(errors, `effective primary lane must equal the frozen ${EXPECTED_PRIMARY_HOSTS}-suite vector plus exactly ${localSuites.length} loader-derived local primary suite(s)`);
  }
  // Derived, not positional: `slice(158)` meant "the migrated waves" only while
  // Phase 3B was the last block in the array. Select the capabilities owned by
  // migrated suites and the check keeps meaning what it says as waves are added.
  const migratedSuiteIds = new Set((manifest.suites || []).filter(isMigratedSuite).map((suite) => suite.id));
  if (capabilityCommands.filter((capability) => migratedSuiteIds.has(capability.suiteId))
    .some((capability) => capability.argv?.[1]?.trim?.() === "npm ci")) {
    fail(errors, "setup/install leaked into a migrated wave's assertion capabilities");
  }
  // [#3643] Phase 3D adds exactly its declared hosts, each one matrix row and one
  // execution class; the sealed 14 / 29 are otherwise unchanged.
  const postSealHosts = [...PHASE3D_HOSTS, ...PHASE3E_HOSTS];
  if (manifest.executionClasses?.length !== 29 + postSealHosts.length || manifest.classes?.length !== 14 + postSealHosts.length
      || postSealHosts.some((host) => !manifest.classes?.includes(host.class) || !manifest.executionClasses?.includes(host.class))) {
    fail(errors, `topology must remain 14 matrix hosts / 29 execution classes plus the ${postSealHosts.length} declared post-seal host(s)`);
  }
  const waveContract = manifest.migrationWaves?.[PHASE3B_WAVE];
  // [#2438 SC-13] Exactly two accepted forms — the shadow contract and the
  // terminal contract — and the wave header must agree with the suites' own
  // atomic lifecycle, so a terminal wave header over shadow suites stays red.
  const expectedWaveContract = { suiteCount: 12, outerCommandCount: 36, maximumLeafCount: 40, currentExecutedLeaves: 40,
    currentAbsentLeaves: 0, lifecycle: phase3bTerminal ? PHASE3B_TERMINAL_LIFECYCLE : PHASE3B_SHADOW_LIFECYCLE };
  if (JSON.stringify(waveContract) !== JSON.stringify(expectedWaveContract)) {
    fail(errors, "Phase 3B wave count contract drifted");
  }
  for (const capability of capabilityCommands) {
    if (!claimedCapabilities.has(capability.id)) fail(errors, `stale unclaimed command capability: ${capability.id}`);
  }

  for (const [name] of profileEntries) if (!selectedProfiles.has(name)) fail(errors, `stale setup profile is not selected by any suite: ${name}`);

  const matrixClasses = new Set(matrixRoutes.keys());
  for (const klass of manifest.classes || []) {
    if (!matrixClasses.has(klass)) fail(errors, `class ${klass} has no ci-batch matrix route`);
  }
  for (const klass of matrixClasses) {
    if (!manifest.classes?.includes(klass)) fail(errors, `ci-batch matrix class ${klass} is absent from registry`);
  }

  const legacy = manifest.legacyOrigins || [];
  if (!Array.isArray(legacy) || legacy.length !== EXPECTED_ORIGINS) fail(errors, `legacyOrigins must contain exactly the amended ${EXPECTED_ORIGINS} origins`);
  const legacyKeys = new Set();
  const suiteClaims = new Map();
  for (const item of legacy) {
    const key = `${item.stem}.${item.extension}`;
    if (!item.stem || !["yml", "yaml"].includes(item.extension)) fail(errors, `invalid legacy origin identity: ${key}`);
    if (legacyKeys.has(key)) fail(errors, `duplicate legacy origin: ${key}`);
    legacyKeys.add(key);
    if (!ALLOWED_DISPOSITIONS.has(item.disposition)) fail(errors, `${key}: unknown disposition ${item.disposition}`);
    if (!item.ownerIssue || !/^#\d+$/.test(item.ownerIssue)) fail(errors, `${key}: missing ownerIssue`);
    if (!item.rationale?.trim()) fail(errors, `${key}: missing disposition rationale`);
    const replacements = item.disposition === "batched-active" ? [item.replacementSuite] : item.replacementSuites;
    if (["batched-active", "shadow-active", "batched-historical"].includes(item.disposition)) {
      const expectedClaims = key === "issue-994-ota-env-resolution.yml" ? 2 : 1;
      if (!strings(replacements) || replacements.length !== expectedClaims || new Set(replacements).size !== replacements.length) {
        fail(errors, `${key}: expected exactly ${expectedClaims} unique replacement suite claim(s)`);
      }
      for (const replacement of replacements || []) {
        const suite = suitesById.get(replacement);
        if (!suite) fail(errors, `${key}: missing active replacement suite ${replacement}`);
        else {
          suiteClaims.set(suite.id, (suiteClaims.get(suite.id) || 0) + 1);
          if (path.basename(suite.origin || "") !== key) fail(errors, `${key}: replacement suite ${suite.id} owns ${path.basename(suite.origin || "<empty>")}, not this origin`);
          if (suite.ownerIssue !== item.ownerIssue) fail(errors, `${key}: replacement suite ${suite.id} ownerIssue does not match legacy ownerIssue`);
        }
      }
    }
    if (item.disposition === "shadow-active") {
      if (item.providerWorkflow !== `.github/workflows/${key}` || !fs.existsSync(path.join(root, item.providerWorkflow || ""))) {
        fail(errors, `${key}: shadow stage must keep the exact historical workflow live`);
      }
      const expectedMetadata = inspect(key);
      if (JSON.stringify(item.workflowMetadata) !== JSON.stringify(expectedMetadata)) fail(errors, `${key}: shadow runtime/setup/trust/trigger inventory drifted`);
    } else if (item.disposition === "batched-historical") {
      if (item.providerWorkflow !== ".github/workflows/ci-batch.yml" || fs.existsSync(path.join(root, `.github/workflows/${key}`))) {
        fail(errors, `${key}: cutover requires the historical wrapper absent and the batch provider exact`);
      }
    } else if (item.disposition === "consolidated-provider") {
      // [#2591] Both halves are load-bearing and they fail for different reasons.
      // The origin file must be ABSENT — otherwise this disposition is being used
      // to skip the metadata-drift check on a file that is still live. The named
      // provider must EXIST and must not be the origin's own path — otherwise a
      // deleted lane could claim itself as its own provider and the consolidation
      // would be unfalsifiable.
      if (fs.existsSync(path.join(root, `.github/workflows/${key}`))) {
        fail(errors, `${key}: consolidated origin must be absent — its lane moved to ${item.providerWorkflow}`);
      }
      if (!item.providerWorkflow || item.providerWorkflow === `.github/workflows/${key}`) {
        fail(errors, `${key}: consolidated origin must name a provider workflow other than itself`);
      } else if (!fs.existsSync(path.join(root, item.providerWorkflow))) {
        fail(errors, `${key}: consolidated provider workflow is missing: ${item.providerWorkflow}`);
      }
      // The deleted lane's own trigger paths, captured from its YAML at the
      // cutover commit. G-9 in the provider workflow checks that the consolidated
      // trigger union is a SUPERSET of every one of these; the files are gone, so
      // this record is the only surviving subject that check has. An entry that
      // lost it, or emptied it, would make G-9 pass by having nothing to compare —
      // so it is refused here rather than left to read as a green check.
      const recorded = item.consolidatedTriggerPaths;
      for (const event of ["pull_request", "push"]) {
        if (!strings(recorded?.[event]) || recorded[event].length === 0) {
          fail(errors, `${key}: consolidated origin must record its on.${event} trigger paths — without them the provider's superset guard has nothing to check`);
        }
      }
    } else if (item.disposition !== "batched-active") {
      if (item.providerWorkflow !== `.github/workflows/${key}`) fail(errors, `${key}: live origin must name its sole provider workflow`);
      if (!fs.existsSync(path.join(root, item.providerWorkflow || ""))) fail(errors, `${key}: live provider workflow is missing`);
      // [#3643 Wave 4] A live workflow is checked for its PROPERTIES, not its
      // spelling. Triggers, path scope, job keys, runners, runtime versions,
      // setup actions and trust boundary must still equal what the YAML says,
      // so a changed trigger, path filter, job or action is red here. The byte
      // fingerprint is no longer part of a live row: a comment, wording or
      // step-body edit no longer forces a registry re-seal. A live row that still
      // carries a `sourceSha256` is red, so a stale fingerprint cannot mislead.
      const { sourceSha256: _liveBytes, ...expectedMetadata } = inspect(key) || {};
      if (item.workflowMetadata && Object.hasOwn(item.workflowMetadata, "sourceSha256")) {
        fail(errors, `${key}: a live workflow row must not carry a byte fingerprint (sourceSha256); its properties are checked instead`);
      }
      if (JSON.stringify(item.workflowMetadata) !== JSON.stringify(expectedMetadata)) fail(errors, `${key}: runtime/setup/trust/trigger inventory drifted`);
    }
  }
  for (const suite of bootstrap.suites || []) {
    const claims = suiteClaims.get(suite.id) || 0;
    if (claims !== 1) fail(errors, `${suite.id}: executable suite must be claimed by exactly one batched legacy origin, got ${claims}`);
  }
  for (const suite of localSuites) {
    const legacyClaims = suiteClaims.get(suite.id) || 0;
    const descriptorClaim = descriptorClaims.get(suite.id);
    if (legacyClaims !== 0 || !descriptorClaim || suite.origin !== descriptorClaim || suite.localDescriptor !== descriptorClaim) {
      fail(errors, `${suite.id}: local suite must have zero legacy claims and exactly one trusted descriptor claim`);
    }
  }
  const expectedOriginKeys = new Set(liveOrigins ?? discoverLiveOrigins(root));
  for (const suite of bootstrap.suites || []) expectedOriginKeys.add(path.basename(suite.origin));
  // [#2591] A consolidated origin's file is deleted, so discoverLiveOrigins can
  // never see it, exactly as a batched-historical origin is admitted via
  // suite.origin above. Without this the nine trip `stale or invented origin in
  // registry` — the entry is neither stale nor invented, it is re-dispositioned.
  // Only entries the branch above has already validated reach here, so this
  // cannot admit a key whose provider is missing or whose file is still live.
  for (const item of manifest.legacyOrigins || []) {
    if (item.disposition === "consolidated-provider") expectedOriginKeys.add(`${item.stem}.${item.extension}`);
  }
  for (const key of expectedOriginKeys) if (!legacyKeys.has(key)) fail(errors, `origin omitted from registry: ${key}`);
  for (const key of legacyKeys) if (!expectedOriginKeys.has(key)) fail(errors, `stale or invented origin in registry: ${key}`);

  const discoveredProviders = workflowProviders ?? discoverWorkflowProviders(root);
  const registeredProviders = manifest.workflowProviders || [];
  const providerKeys = new Set();
  const registeredByName = new Map();
  for (const item of registeredProviders) {
    if (!item.workflow || providerKeys.has(item.workflow)) fail(errors, `duplicate or empty workflow provider: ${item.workflow || "<empty>"}`);
    providerKeys.add(item.workflow);
    registeredByName.set(item.workflow, item);
    if (!["retained-live-provider", "batched-provider", "consolidated-provider"].includes(item.transition)) fail(errors, `${item.workflow}: unknown provider transition`);
    if (!strings(item.referenceFiles) || item.referenceFiles.length === 0) fail(errors, `${item.workflow}: referenceFiles must be non-empty`);
    for (const ref of item.referenceFiles || []) if (!fs.existsSync(path.join(root, ref))) fail(errors, `${item.workflow}: stale reference file ${ref}`);
    if (item.transition === "retained-live-provider") {
      if (item.providerWorkflow !== `.github/workflows/${item.workflow}` || !fs.existsSync(path.join(root, item.providerWorkflow))) {
        fail(errors, `${item.workflow}: retained provider must remain the exact live historical wrapper`);
      }
    } else if (item.transition === "consolidated-provider") {
      // [#2591] Mirror of the legacyOrigins disposition. The wrapper is deleted,
      // so discovery drops this record; the record survives here because the seal
      // reconstruction below carries it. Same two-sided check: the wrapper must
      // be gone and the provider must be a different, existing workflow.
      if (fs.existsSync(path.join(root, `.github/workflows/${item.workflow}`))) {
        fail(errors, `${item.workflow}: consolidated provider requires the historical wrapper absent`);
      }
      if (!item.providerWorkflow || item.providerWorkflow === `.github/workflows/${item.workflow}`
          || !fs.existsSync(path.join(root, item.providerWorkflow))) {
        fail(errors, `${item.workflow}: consolidated provider must name a different, existing provider workflow`);
      }
    } else {
      if (item.providerWorkflow !== ".github/workflows/ci-batch.yml" || fs.existsSync(path.join(root, `.github/workflows/${item.workflow}`))) {
        fail(errors, `${item.workflow}: batched provider requires exact batch provider and absent historical wrapper`);
      }
    }
  }
  for (const discovered of discoveredProviders) {
    const registered = registeredByName.get(discovered.workflow);
    if (!registered) fail(errors, `externally referenced workflow provider omitted: ${discovered.workflow}`);
    else if (JSON.stringify(registered.referenceFiles) !== JSON.stringify(discovered.referenceFiles)) {
      fail(errors, `${discovered.workflow}: external reference file inventory drifted`);
    }
  }
  for (const name of providerKeys) {
    const registration = registeredByName.get(name);
    if (registration.transition === "retained-live-provider" && !discoveredProviders.some((item) => item.workflow === name)) {
      // A `consolidated-provider` record is deliberately undiscoverable: its
      // wrapper is deleted, and the branch above already proved that. Only
      // `retained-live-provider` claims to be discoverable, so only it is swept.
      fail(errors, `stale external provider registration: ${name}`);
    }
  }

  return errors;
}

export function loadAndValidate(manifestPath = DEFAULT_MANIFEST, options = {}) {
  const { root = DEFAULT_ROOT, discover = manifestPath === DEFAULT_MANIFEST, expectedSha, ...validationOptions } = options;
  if (!discover) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    return { manifest, errors: validateRegistry(manifest, { ...validationOptions, root }) };
  }
  const manifest = loadEffectiveManifest({
    root,
    manifestPath,
    ...(expectedSha ? { expectedSha } : {}),
    discover: true,
  });
  return { manifest, errors: validateRegistry(manifest, { ...validationOptions, root }) };
}

function main() {
  const manifestPath = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_MANIFEST;
  const { manifest, errors } = loadAndValidate(manifestPath);
  if (errors.length) {
    for (const error of errors) console.error(`::error::${error}`);
    console.error(`#2435 registry v2: FAIL (${errors.length} error(s))`);
    process.exit(1);
  }
  // Every figure below is COUNTED from the validated registry, never typed: a
  // printed literal is a number nobody re-derives, which is the class this
  // tranche keeps finding.
  const count = (wave) => manifest.suites.filter((suite) => suite.migrationWave === wave);
  const outers = (suites) => suites.reduce((sum, suite) => sum + suite.steps.length, 0);
  const phase1 = manifest.suites.filter((suite) => !suite.migrationWave);
  const a = count("phase3a-node-wave"); const b = count("phase3b-postgres-wave"); const c = count("phase3c-deno-wave");
  console.log(`Phase 1: ${phase1.length} suites / ${outers(phase1)} outer assertions`);
  console.log(`Phase 3A: ${a.length} suites / ${outers(a)} outer assertions`);
  console.log(`Phase 3B: ${b.length} suites / ${outers(b)} outer assertions / ${manifest.phase3bLeafCapabilities.expectedLeaves} maximum leaves / current ${manifest.phase3bLeafCapabilities.currentExecutedLeaves} executed + ${manifest.phase3bLeafCapabilities.currentAbsentLeaves} absent`);
  console.log(`Phase 3C: ${c.length} suites / ${outers(c)} outer assertions / ${manifest.phase3cLeafCapabilities.expectedLeaves} leaves / ${manifest.migrationWaves["phase3c-deno-wave"].originInstallSteps} origin installs / ${manifest.migrationWaves["phase3c-deno-wave"].profileInstallExecutions} materialised / ${manifest.phase3cLeafCapabilities.currentRequiredFilePredicates} required-file predicates (${manifest.migrationWaves["phase3c-deno-wave"].lifecycle})`);
  const d = count(PHASE3D_WAVE);
  console.log(`Phase 3D: ${d.length} suites / ${outers(d)} outer assertions on ${PHASE3D_HOSTS.length} primary Deno hosts (${manifest.migrationWaves[PHASE3D_WAVE].lifecycle})`);
  console.log(`Terminal: ${manifest.legacyOrigins.length} origins / ${manifest.suites.length} suites / ${outers(manifest.suites)} outer assertions / ${manifest.workflowProviders.length} providers`);
  console.log("#1902 setup: 1 setup execution / 2 ordered install executions");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
