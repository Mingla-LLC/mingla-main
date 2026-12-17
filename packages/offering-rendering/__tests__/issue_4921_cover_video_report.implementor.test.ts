// @ts-nocheck — Deno runtime suite (the package tsc sweep has no Deno globals).
//
// issue #4921 — a native cover video that failed after its retry is reported to
// Sentry ONCE per url per session, with the host only (never the full url), and
// never throws. Each app registers its reporter after Sentry.init.
//
// FAILS-ON-REVERT: send the full url -> "host only" fails; drop the once-per-url
// set -> "same url twice" fails; let a reporter throw escape -> "contained" fails;
// drop a layout registration -> the source gate fails.
//
// Run: deno test --allow-read --no-check packages/offering-rendering/__tests__/issue_4921_cover_video_report.implementor.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  coverVideoUrlHost,
  reportCoverVideoFailure,
  resetCoverVideoFailureReportForTests,
  setCoverVideoFailureReporter,
} from "../coverVideoFailureReport.ts";

const read = (rel: string): string => Deno.readTextFileSync(new URL(rel, import.meta.url));
const strip = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const input = (url: string) => ({ url, retryCount: 1, surface: "explorer_event_sheet", platform: "ios" });

Deno.test("happy: only host, mediaType, retryCount, surface and platform are sent", () => {
  resetCoverVideoFailureReportForTests();
  const sent: unknown[] = [];
  setCoverVideoFailureReporter((f) => sent.push(f));
  assertEquals(reportCoverVideoFailure(input("https://vz-9.b-cdn.net/abc/play_720p.mp4")), true);
  assertEquals(sent, [
    { host: "vz-9.b-cdn.net", mediaType: "video", retryCount: 1, surface: "explorer_event_sheet", platform: "ios" },
  ]);
  assert(!JSON.stringify(sent).includes("play_720p"), "no path");
});

Deno.test("adversarial: the same url twice gives one report", () => {
  resetCoverVideoFailureReportForTests();
  let n = 0;
  setCoverVideoFailureReporter(() => void (n += 1));
  assertEquals(reportCoverVideoFailure(input("https://cdn.example/a.mp4")), true);
  assertEquals(reportCoverVideoFailure(input("https://cdn.example/a.mp4")), false);
  assertEquals(reportCoverVideoFailure(input("https://cdn.example/b.mp4")), true);
  assertEquals(n, 2);
});

Deno.test("adversarial: a reporter that throws is contained and not called again for that url", () => {
  resetCoverVideoFailureReportForTests();
  let n = 0;
  setCoverVideoFailureReporter(() => {
    n += 1;
    throw new Error("sentry down");
  });
  assertEquals(reportCoverVideoFailure(input("https://cdn.example/a.mp4")), false);
  assertEquals(reportCoverVideoFailure(input("https://cdn.example/a.mp4")), false);
  assertEquals(n, 1);
});

Deno.test("adversarial: no reporter registered returns false and does not burn the url's report", () => {
  resetCoverVideoFailureReportForTests();
  assertEquals(reportCoverVideoFailure(input("https://cdn.example/a.mp4")), false);
  let n = 0;
  setCoverVideoFailureReporter(() => void (n += 1));
  assertEquals(reportCoverVideoFailure(input("https://cdn.example/a.mp4")), true);
  assertEquals(n, 1);
});

Deno.test("adversarial: a url with a query or credentials sends only the host", () => {
  resetCoverVideoFailureReportForTests();
  const sent: { host: string }[] = [];
  setCoverVideoFailureReporter((f) => sent.push(f));
  reportCoverVideoFailure(input("https://user:secret@cdn.example:8443/p/v.mp4?token=abc123&x=1#frag"));
  assertEquals(sent[0].host, "cdn.example:8443");
  const blob = JSON.stringify(sent);
  for (const leak of ["secret", "user", "token", "abc123", "v.mp4", "frag"]) {
    assert(!blob.includes(leak), `leaked ${leak}`);
  }
  assertEquals(coverVideoUrlHost("not a url"), "unknown");
  assertEquals(coverVideoUrlHost("https://cdn.example?x=1"), "cdn.example");
});

Deno.test("source gate: both _layout files register the reporter after Sentry.init and tag it cover-video", () => {
  const files = [
    ["../../../app-mobile/app/_layout.tsx", "explorer", /Sentry\.init\(\{/],
    ["../../../mingla-business/app/_layout.tsx", "host", /Sentry\.init\(\{/],
  ] as const;
  for (const [rel, app, init] of files) {
    const src = strip(read(rel));
    const initAt = src.search(init);
    const regAt = src.indexOf("setCoverVideoFailureReporter((fields)");
    assert(initAt > 0, `${rel}: Sentry.init`);
    assert(regAt > initAt, `${rel}: reporter registered after Sentry.init`);
    assert(/reportNonFatal\(\s*"cover-video"/.test(src), `${rel}: scope cover-video`);
    assert(src.includes(`app: "${app}"`), `${rel}: app field`);
    assert(src.includes('["cover-video-failed", fields.host]'), `${rel}: fingerprint`);
  }
});
