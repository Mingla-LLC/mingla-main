// #4238 Admin › Forms › Design › Hero (Photo or Video) and Results › Video.
//
//   VA-1  the builder keeps design.hero through designOf (the shared contract's videoHeroOf)
//   VA-2  Publish lists "choose the full video" before the server is asked; server hero codes read as words
//   VA-3  file advice matches what publish refuses (10 MB full; 1 MB / 10 s preview); text is made contract-safe
//   VA-4  captions: WebVTT only (an .srt is converted), over-long or binary text refused with a reason
//   VA-5  the editor: Photo / Video switch; Video shows the three library slots, title, button, captions,
//         who sees it, and a preview of the real library files (never /render/image); view-only is disabled
//   VA-6  the Video report rows, the no-video half only in a split test, watch depth and the split verdict
//
// FAILS-ON-REVERT: dropping `hero` from Admin designOf loses the hero on every other Design edit (VA-1);
// removing the video_hero_missing review line lets Publish enable with no video (VA-2).
//
// Run: node --test src/__tests__/issue4238_video_hero_admin.implementor.test.js (from mingla-admin).
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildHarness, readSrc } from "./support/issue4452Harness.js";

const VIDEO = "m:11111111-2222-4333-8444-555555555555";
const LOOP = "m:11111111-2222-4333-8444-666666666666";
const HERO = { kind: "video", video: VIDEO, preview: LOOP, poster: null, duration_s: 40, title: "Mingla for restaurants", captions: null, cta: "Book a free demo", show_to: "all" };

let h;
before(async () => {
  h = await buildHarness(`
import { renderToStaticMarkup as r } from "react-dom/server";
import * as M from "../../lib/formsModel.js";
import * as V from "../../lib/videoHeroAdmin.js";
import { VideoHeroPanel } from "../../components/forms/VideoHeroPanel.jsx";
export { M, V };
export const panel = (p) => r(<VideoHeroPanel setHero={() => {}} canEdit {...p} />);
`, {
    name: "issue4238-video-hero",
    stubs: {
      "context/ToastContext": "export const useToast = () => ({ addToast() {} });",
      "services/videoHeroService": "export const heroCms = { mediaList: () => new Promise(() => {}) }; export const HERO_SUPABASE_URL = 'https://gqnoajqerqhnvulmnyvv.supabase.co'; export const formVideoReport = () => new Promise(() => {});",
      "services/formsService": "export class FormsError extends Error {} export const formsErrorWords = (e) => e?.message || 'x';",
    },
  });
});

const CREATORS = () => ({
  v: 1, audience: "creator",
  fields: [
    { key: "name", type: "name", label: "Your name", required: true, locked: true },
    { key: "email", type: "email", label: "Email", required: true, locked: true },
  ],
  ads: { lead_on: true, goal: "call_booked" },
  routing: { card: { on: false } },
});

describe("#4238 VA-1/VA-2 the model", () => {
  it("VA-1 designOf keeps the hero, and a broken hero reads as a photo hero", () => {
    assert.deepEqual(h.M.designOf({ hero: HERO }).hero, HERO);
    assert.equal(h.M.designOf({}).hero.kind, "photo");
    assert.equal(h.M.designOf({ hero: { kind: "video", autoplay: true } }).hero.kind, "photo");
  });
  it("VA-2 a video hero with no video blocks Publish with a plain line; server codes read as words", () => {
    const def = { ...CREATORS(), design: { hero: { kind: "video" } } };
    const review = h.M.publishReview(def, null, null);
    assert.equal(review.ok, false);
    assert.ok(review.errors.some((e) => e.code === "video_hero_missing" && /choose the full video/.test(e.line)));
    const ok = h.M.publishReview({ ...CREATORS(), design: { hero: HERO } }, null, null);
    assert.ok(!ok.errors.some((e) => e.path.startsWith("design")));
    const lines = h.M.serverCheckLines(JSON.stringify([
      { path: "design.hero.video", code: "video_hero_too_big" },
      { path: "design.hero.preview", code: "video_hero_preview_too_big" },
      { path: "design.hero.poster", code: "video_hero_media" },
    ]), def, null);
    assert.match(lines[0], /over 10 MB/);
    assert.match(lines[1], /1 MB and 10 seconds/);
    assert.match(lines[2], /no longer in the media library/);
  });
});

describe("#4238 VA-3/VA-4 files, text and captions", () => {
  it("VA-3 file advice: warn above the target, block where publish refuses", () => {
    const MB = 1024 * 1024;
    assert.equal(h.V.heroFileAdvice("video", { bytes: 7 * MB, duration_seconds: 40 }).level, "ok");
    assert.equal(h.V.heroFileAdvice("video", { bytes: 9 * MB, duration_seconds: 40 }).level, "warn");
    assert.equal(h.V.heroFileAdvice("video", { bytes: 11 * MB, duration_seconds: 40 }).level, "block");
    assert.equal(h.V.heroFileAdvice("preview", { bytes: 400 * 1024, duration_seconds: 6 }).level, "ok");
    assert.equal(h.V.heroFileAdvice("preview", { bytes: 700 * 1024, duration_seconds: 6 }).level, "warn");
    assert.equal(h.V.heroFileAdvice("preview", { bytes: 400 * 1024, duration_seconds: 12 }).level, "block");
    assert.equal(h.V.cleanHeroText("Mingla <for> restaurants\n", "title"), "Mingla for restaurants");
    assert.equal(h.V.cleanHeroText("x".repeat(40), "cta").length, 24);
    const u = h.V.libraryUrls("https://gqnoajqerqhnvulmnyvv.supabase.co/", VIDEO, "video");
    assert.equal(u.src, "https://gqnoajqerqhnvulmnyvv.supabase.co/storage/v1/object/public/site-video/library/11111111-2222-4333-8444-555555555555.mp4");
    assert.ok(!u.poster.includes("/render/image"));
  });
  it("VA-4 captions: WebVTT, .srt converted, reasons otherwise", () => {
    assert.equal(h.V.captionsProblem(""), null);
    assert.equal(h.V.captionsProblem("WEBVTT\n\n00:00.000 --> 00:01.000\nHi\n"), null);
    assert.match(h.V.captionsProblem("1\n00:00:00,000 --> 00:00:01,000\nHi"), /WebVTT/);
    assert.match(h.V.captionsProblem(`WEBVTT\n${"x".repeat(12001)}`), /too long/);
    assert.match(h.V.captionsProblem("WEBVTT\n\u0001"), /can't be shown/);
    const vtt = h.V.srtToVtt("1\r\n00:00:00,000 --> 00:00:01,500\r\nHi\r\n");
    assert.ok(vtt.startsWith("WEBVTT\n\n"));
    assert.match(vtt, /00:00:00\.000 --> 00:00:01\.500/);
    assert.equal(h.V.captionsProblem(vtt), null);
  });
});

describe("#4238 VA-5 the Design › Hero editor", () => {
  it("Photo: the switch and a hint, no video slots", () => {
    const html = h.panel({ hero: h.M.designOf({}).hero });
    assert.match(html, /data-video-hero-panel/);
    assert.match(html, /Photo/);
    assert.match(html, /Video/);
    assert.doesNotMatch(html, /data-hero-slot/);
  });
  it("Video: the three slots, words, captions, who sees it and a preview of the real files", () => {
    const html = h.panel({ hero: HERO });
    for (const slot of ["video", "preview", "poster"]) assert.match(html, new RegExp(`data-hero-slot="${slot}"`));
    assert.match(html, /Video title/);
    assert.match(html, /Button in the video/);
    assert.match(html, /data-hero-captions/);
    assert.match(html, /Half of visitors \(test\)/);
    assert.match(html, /<video[^>]*src="https:\/\/gqnoajqerqhnvulmnyvv\.supabase\.co\/storage\/v1\/object\/public\/site-video\/library\/11111111-2222-4333-8444-555555555555\.mp4"/);
    assert.match(html, /site-media\/library\/11111111-2222-4333-8444-555555555555_poster\.jpg/, "the clip's own poster frame when no poster photo is set");
    assert.doesNotMatch(html, /render\/image/);
  });
  it("view-only: every control is disabled", () => {
    const html = h.panel({ hero: HERO, canEdit: false });
    const buttons = html.match(/<button[^>]*>/g) || [];
    assert.ok(buttons.length > 0);
    assert.ok(buttons.every((b) => /disabled/.test(b)), "no enabled button for a view-only member");
  });
  it("the Design tab mounts it and Results shows Video for a video hero", () => {
    assert.match(readSrc("components/forms/DesignTab.jsx"), /<VideoHeroPanel hero=\{d\.hero\}/);
    assert.match(readSrc("components/forms/ResultsTab.jsx"), /def\?\.design\?\.hero\?\.kind === "video" \? <VideoReport/);
  });
});

describe("#4238 VA-6 Results › Video", () => {
  const DATA = {
    split: true,
    rows: [
      { key: "saw", people: 40, sent: 10, booked: 4, became_host: 1 },
      { key: "played", people: 20, sent: 8, booked: 4, became_host: 1 },
      { key: "watched_75", people: 10, sent: 6, booked: 3, became_host: 1 },
      { key: "no_video", people: 40, sent: 6, booked: 2, became_host: 0 },
    ],
    video_half: { people: 40, sent: 10, booked: 4, became_host: 1 },
    depth: { played: 20, p25: 16, p50: 12, p75: 10, p100: 6, cta: 3 },
  };
  it("rows with shares of each row's people; the no-video half only in a split test", () => {
    const rows = h.V.videoReportRows(DATA);
    assert.deepEqual(rows.map((r) => r.key), ["saw", "played", "watched_75", "no_video"]);
    assert.deepEqual([rows[1].sentPct, rows[1].bookedPct, rows[1].hostPct], [40, 20, 5]);
    assert.deepEqual(h.V.videoReportRows({ ...DATA, split: false }).map((r) => r.key), ["saw", "played", "watched_75"]);
    assert.deepEqual(h.V.videoReportRows({ rows: [] }).map((r) => r.people), [0, 0, 0], "real zeros, never invented");
  });
  it("depth as shares of those who pressed play, and the split verdict by booked calls", () => {
    const d = h.V.videoDepth(DATA);
    assert.deepEqual(d.map((x) => [x.key, x.value, x.pct]), [["played", 20, 100], ["p25", 16, 80], ["p50", 12, 60], ["p75", 10, 50], ["p100", 6, 30], ["cta", 3, 15]]);
    assert.equal(h.V.splitLine(DATA), "Video half: 4 of 40 booked a call (10%). No-video half: 2 of 40 (5%).");
    assert.match(h.V.splitLine({ ...DATA, video_half: { people: 0, booked: 0 } }), /needs visitors in both halves/);
    assert.equal(h.V.splitLine({ ...DATA, split: false }), null);
  });
});
