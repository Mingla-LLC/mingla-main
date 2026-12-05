/**
 * #4736 — unit tests for the OTA critical-index floor (I-4736-OTA-CRITICAL-INDEX-FLOOR).
 * Run: node --test scripts/ota/served-critical-index.test.mjs
 *
 * FAILS-ON-REVERT: drop the `local < served.index` refusal and "local 0,
 * served 6" proceeds; treat an unreadable manifest as 0 and the fail-closed
 * cases stop throwing.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ServedIndexUnreadableError,
  decideCriticalIndexFloor,
  fetchServedCriticalIndex,
  servedCriticalIndexFromResponse,
} from "./served-critical-index.mjs";

const served = (index) => ({ kind: "served", index });
const manifestWith = (extra) =>
  JSON.stringify({ id: "u-1", extra: { eas: {}, expoClient: { name: "Mingla Business", extra } } });
const multipart = (body) => ({
  status: 200,
  contentType: 'multipart/mixed; boundary="B"',
  rawBody: `--B\r\nContent-Disposition: form-data; name="manifest"\r\nContent-Type: application/json\r\n\r\n${body}\r\n--B--\r\n`,
});

test("local 6, served 6: proceeds as NON-CRITICAL", () => {
  const d = decideCriticalIndexFloor({ local: 6, served: served(6), runtime: "1.3.1" });
  assert.equal(d.ok, true);
  assert.equal(d.verdict, "non_critical");
});

test("local 7, served 6: proceeds as CRITICAL", () => {
  const d = decideCriticalIndexFloor({ local: 7, served: served(6), runtime: "1.3.1" });
  assert.equal(d.ok, true);
  assert.equal(d.verdict, "critical");
});

test("regression: local 0, served 6 is refused and names both numbers", () => {
  const d = decideCriticalIndexFloor({ local: 0, served: served(6), runtime: "1.3.1" });
  assert.equal(d.ok, false);
  assert.equal(d.verdict, "below_floor");
  assert.match(d.message, /0 is LOWER than the 6/);
});

test("nothing served (404) is refused unless the override names this exact runtime", () => {
  const none = { kind: "none_served" };
  assert.equal(decideCriticalIndexFloor({ local: 0, served: none, runtime: "1.4.0" }).ok, false);
  assert.equal(decideCriticalIndexFloor({ local: 0, served: none, runtime: "1.4.0", firstPublishRuntime: "1.3.1" }).ok, false);
  const d = decideCriticalIndexFloor({ local: 0, served: none, runtime: "1.4.0", firstPublishRuntime: "1.4.0" });
  assert.equal(d.ok, true);
  assert.equal(d.verdict, "first_publish");
});

test("the override never bypasses a served floor", () => {
  const d = decideCriticalIndexFloor({ local: 0, served: served(6), runtime: "1.3.1", firstPublishRuntime: "1.3.1" });
  assert.equal(d.ok, false);
});

test("reads criticalIndex from a multipart served manifest (the real production shape)", () => {
  assert.deepEqual(servedCriticalIndexFromResponse(multipart(manifestWith({ criticalIndex: 6 }))), served(6));
});

test("reads criticalIndex from an application/expo+json body", () => {
  const r = servedCriticalIndexFromResponse({
    status: 200,
    contentType: "application/expo+json",
    rawBody: manifestWith({ criticalIndex: 3 }),
  });
  assert.deepEqual(r, served(3));
});

test("404 means nothing is served for this runtime", () => {
  assert.deepEqual(servedCriticalIndexFromResponse({ status: 404, contentType: "text/plain", rawBody: "" }), { kind: "none_served" });
});

test("fails closed: 5xx, unparseable body, missing or non-integer index", () => {
  const bad = [
    { status: 503, contentType: "text/plain", rawBody: "" },
    { status: 200, contentType: "application/json", rawBody: "<html>" },
    multipart(manifestWith({})),
    multipart(manifestWith({ criticalIndex: "6" })),
    multipart(manifestWith({ criticalIndex: -1 })),
    { status: 200, contentType: "multipart/mixed; boundary=B", rawBody: "--B\r\nContent-Disposition: form-data; name=\"other\"\r\n\r\n{}\r\n--B--" },
  ];
  for (const response of bad) {
    assert.throws(() => servedCriticalIndexFromResponse(response), ServedIndexUnreadableError);
  }
});

test("fails closed when the network call itself fails, and sends the channel headers", async () => {
  await assert.rejects(
    fetchServedCriticalIndex({
      projectId: "p",
      platform: "ios",
      runtime: "1.3.1",
      fetchImpl: async () => {
        throw new Error("ENOTFOUND");
      },
    }),
    ServedIndexUnreadableError,
  );
  let seen;
  const r = await fetchServedCriticalIndex({
    projectId: "proj",
    platform: "android",
    runtime: "1.3.1",
    fetchImpl: async (url, init) => {
      seen = { url, headers: init.headers };
      const m = multipart(manifestWith({ criticalIndex: 6 }));
      return new Response(m.rawBody, { status: 200, headers: { "content-type": m.contentType } });
    },
  });
  assert.deepEqual(r, served(6));
  assert.equal(seen.url, "https://u.expo.dev/proj");
  assert.equal(seen.headers["expo-channel-name"], "production");
  assert.equal(seen.headers["expo-platform"], "android");
  assert.equal(seen.headers["expo-runtime-version"], "1.3.1");
});
