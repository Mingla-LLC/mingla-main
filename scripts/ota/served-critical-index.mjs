#!/usr/bin/env node
/**
 * #4736 — critical-index floor for production OTAs, checked at PUBLISH TIME.
 *
 * MINGLA-INVARIANT: I-4736-OTA-CRITICAL-INDEX-FLOOR | issue #4736 | A production
 * OTA never carries a lower `extra.criticalIndex` than the update the production
 * channel is already serving for the same runtime and platform. The publish
 * script reads the served index before publishing and refuses when the local
 * index is lower; when the served index cannot be read it refuses too (fail
 * closed). The only exception is a first publish on a brand-new runtime with no
 * served update (HTTP 404), and only when MINGLA_OTA_FIRST_PUBLISH_RUNTIME names
 * that exact runtime. Enforced by publish-production-ota.sh (business) through
 * this module; unit-tested by served-critical-index.test.mjs. The served-index
 * read runs only when a person publishes; PR CI runs only the network-free
 * --self-test and the unit tests (no PR gate depends on an external service).
 *
 * Why: running apps compare the index of an offered update with their own. An
 * OTA built from main at index 0 while phones run 6 is offered as NON-critical,
 * and once adopted it drops the phones' running index to 0, so later branch OTAs
 * at 1..6 become critical for some phones and not others.
 *
 * CLI (used by mingla-business/scripts/ota/publish-production-ota.sh):
 *   node scripts/ota/served-critical-index.mjs --project-id <id> --platform <ios|android>
 *        --runtime <runtimeVersion> --local <criticalIndex>
 *   node scripts/ota/served-critical-index.mjs --self-test   (network-free; PR CI)
 * Exit 0 = publish may proceed (prints CRITICAL / NON-CRITICAL / FIRST PUBLISH);
 * exit 1 = refused (lower than served, or the served index could not be read).
 */
import fs from "node:fs";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  FETCH_TIMEOUT_MS,
  extractManifestBody,
  resolveAppExtra,
} from "./verify-published-manifest.mjs";

export const FIRST_PUBLISH_ENV = "MINGLA_OTA_FIRST_PUBLISH_RUNTIME";

/**
 * TEST SEAM (do not repurpose), like the wrapper's MINGLA_EAS_BIN: a JSON file
 * `{ "status": 200, "contentType": "...", "rawBody": "..." }` read INSTEAD of the
 * network so the wrapper tests never call the real update server. It replaces
 * only where the served response comes from; the response is still parsed and
 * compared exactly as a live one, so it cannot skip the floor.
 */
export const SERVED_RESPONSE_FILE_ENV = "MINGLA_OTA_SERVED_RESPONSE_FILE";

/** Thrown whenever the served index cannot be read with certainty. */
export class ServedIndexUnreadableError extends Error {
  constructor(message) {
    super(message);
    this.name = "ServedIndexUnreadableError";
  }
}

const isIndex = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/**
 * Read `criticalIndex` out of a served-manifest HTTP response.
 * @returns {{ kind: "served", index: number } | { kind: "none_served" }}
 * @throws {ServedIndexUnreadableError}
 */
export function servedCriticalIndexFromResponse({ status, contentType, rawBody }) {
  if (status === 404) return { kind: "none_served" };
  if (status !== 200) {
    throw new ServedIndexUnreadableError(`the update server answered HTTP ${status}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(extractManifestBody(contentType, rawBody));
  } catch (error) {
    throw new ServedIndexUnreadableError(`the served manifest could not be parsed (${error.message})`);
  }
  let extra;
  try {
    extra = resolveAppExtra(manifest?.extra).extra;
  } catch (error) {
    throw new ServedIndexUnreadableError(error.message);
  }
  const value = extra.criticalIndex;
  if (!isIndex(value)) {
    throw new ServedIndexUnreadableError(
      `the served manifest's criticalIndex is ${JSON.stringify(value)}, not a non-negative integer`,
    );
  }
  return { kind: "served", index: value };
}

/**
 * The floor decision. Pure.
 * @param {{ local: number, served: { kind: "served", index: number } | { kind: "none_served" },
 *           runtime: string, firstPublishRuntime?: string | undefined }} input
 * @returns {{ ok: boolean, verdict: "critical" | "non_critical" | "below_floor" | "first_publish" | "none_served_refused", message: string }}
 */
export function decideCriticalIndexFloor({ local, served, runtime, firstPublishRuntime }) {
  if (!isIndex(local)) {
    return { ok: false, verdict: "below_floor", message: `local criticalIndex ${JSON.stringify(local)} is not a non-negative integer` };
  }
  if (served.kind === "none_served") {
    if (firstPublishRuntime !== undefined && firstPublishRuntime !== "" && firstPublishRuntime === runtime) {
      return {
        ok: true,
        verdict: "first_publish",
        message: `FIRST PUBLISH on runtime ${runtime}: nothing is served yet; local criticalIndex = ${local} (${FIRST_PUBLISH_ENV}=${runtime}).`,
      };
    }
    return {
      ok: false,
      verdict: "none_served_refused",
      message:
        `no update is served on the production channel for runtime ${runtime}, so the floor cannot be read. ` +
        `If this really is the first publish on a brand-new runtime, re-run with ${FIRST_PUBLISH_ENV}=${runtime}.`,
    };
  }
  if (local < served.index) {
    return {
      ok: false,
      verdict: "below_floor",
      message:
        `local criticalIndex ${local} is LOWER than the ${served.index} production already serves on runtime ${runtime}. ` +
        `Phones would be offered this as non-critical and their running index would drop. ` +
        `Raise update-critical-index.json to at least ${served.index} (higher to make this publish critical).`,
    };
  }
  if (local === served.index) {
    return { ok: true, verdict: "non_critical", message: `NON-CRITICAL publish (local ${local} = served ${served.index}).` };
  }
  return { ok: true, verdict: "critical", message: `CRITICAL publish (local ${local} > served ${served.index}): phones will install and restart.` };
}

/** Fetch the manifest the production channel serves for this runtime/platform. */
export async function fetchServedCriticalIndex({ projectId, platform, runtime, fetchImpl = fetch }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let res;
  try {
    res = await fetchImpl(`https://u.expo.dev/${projectId}`, {
      headers: {
        accept: "multipart/mixed,application/expo+json,application/json",
        "expo-platform": platform,
        "expo-runtime-version": runtime,
        "expo-channel-name": "production",
      },
      signal: controller.signal,
    });
  } catch (error) {
    throw new ServedIndexUnreadableError(`the update server could not be reached (${error.message})`);
  } finally {
    clearTimeout(timer);
  }
  const rawBody = await res.text();
  return servedCriticalIndexFromResponse({
    status: res.status,
    contentType: res.headers.get("content-type"),
    rawBody,
  });
}

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main() {
  const projectId = argValue("--project-id");
  const platform = argValue("--platform");
  const runtime = argValue("--runtime");
  const localRaw = argValue("--local");
  if (!projectId || !runtime || (platform !== "ios" && platform !== "android") || localRaw === undefined) {
    console.error("ABORT [#4736 critical-index floor] usage: --project-id <id> --platform <ios|android> --runtime <v> --local <n>");
    process.exit(1);
  }
  const local = Number(localRaw);
  let served;
  try {
    const fixture = process.env[SERVED_RESPONSE_FILE_ENV];
    served = fixture
      ? servedCriticalIndexFromResponse(JSON.parse(fs.readFileSync(fixture, "utf8")))
      : await fetchServedCriticalIndex({ projectId, platform, runtime });
  } catch (error) {
    console.error(`ABORT [#4736 critical-index floor] could not read the served criticalIndex for ${platform} runtime ${runtime}: ${error.message}`);
    console.error("       Refusing to publish blind. Check the network and re-run.");
    process.exit(1);
  }
  const decision = decideCriticalIndexFloor({
    local,
    served,
    runtime,
    firstPublishRuntime: process.env[FIRST_PUBLISH_ENV],
  });
  if (!decision.ok) {
    console.error(`ABORT [#4736 critical-index floor] ${platform}: ${decision.message}`);
    process.exit(1);
  }
  console.log(`[preflight] OK [#4736 critical-index floor] ${platform}: ${decision.message}`);
}

// Entry-point guard compares REAL paths: on macOS the temp dir is a symlink
// (/var -> /private/var), so a plain comparison silently skipped main() and the
// floor exited 0 without checking anything. The wrapper also refuses unless it
// sees this module's verdict line, so a skipped main() can never read as a pass.
const realHref = (p) => {
  try {
    return pathToFileURL(fs.realpathSync(p)).href;
  } catch {
    return pathToFileURL(p).href;
  }
};
const isEntryPoint =
  process.argv[1] !== undefined &&
  realHref(fileURLToPath(import.meta.url)) === realHref(process.argv[1]);

// --self-test: network-free checks of the floor decision and the response
// reader, so the strict-grep batch runs this module in PR CI (META-1383 P11).
function selfTest() {
  const failures = [];
  const expect = (name, actual, wanted) => {
    if (actual !== wanted) failures.push(`${name}: got ${JSON.stringify(actual)}, want ${JSON.stringify(wanted)}`);
  };
  const served = (index) => ({ kind: "served", index });
  const decide = (input) => decideCriticalIndexFloor({ runtime: "1.0.0", ...input }).verdict;
  expect("lower than served refuses", decide({ local: 0, served: served(6) }), "below_floor");
  expect("equal to served is non-critical", decide({ local: 6, served: served(6) }), "non_critical");
  expect("higher than served is critical", decide({ local: 7, served: served(6) }), "critical");
  expect("a non-integer local refuses", decide({ local: 1.5, served: served(0) }), "below_floor");
  expect("nothing served refuses without the env", decide({ local: 0, served: { kind: "none_served" } }), "none_served_refused");
  expect("nothing served, env names another runtime, refuses",
    decide({ local: 0, served: { kind: "none_served" }, firstPublishRuntime: "2.0.0" }), "none_served_refused");
  expect("nothing served, env names this runtime, first publish",
    decide({ local: 0, served: { kind: "none_served" }, firstPublishRuntime: "1.0.0" }), "first_publish");
  expect("HTTP 404 reads as none served", servedCriticalIndexFromResponse({ status: 404 }).kind, "none_served");
  const throws = (fn) => {
    try { fn(); return false; } catch (error) { return error instanceof ServedIndexUnreadableError; }
  };
  expect("HTTP 500 fails closed", throws(() => servedCriticalIndexFromResponse({ status: 500 })), true);
  expect("an unparseable body fails closed",
    throws(() => servedCriticalIndexFromResponse({ status: 200, contentType: "application/json", rawBody: "{" })), true);
  if (failures.length > 0) {
    console.error("#4736 OTA critical-index floor self-test FAIL:");
    for (const failure of failures) console.error("  - " + failure);
    process.exit(1);
  }
  console.log("#4736 OTA critical-index floor self-test PASS (10 cases)");
}

if (isEntryPoint) {
  if (process.argv.includes("--self-test")) selfTest();
  else await main();
}
