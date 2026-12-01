// #4238 — the Forms builder's video hero, the pure parts (tested in node).
// The hero lives at design.hero in the form definition; the shared contract
// (videoHeroOk / videoHeroOf) decides what is valid, and the server checks the
// library items again at publish (forms_video_hero_publish_errors).
import { VIDEO_HERO_LIMITS } from "../../../supabase/functions/_shared/formsContract.ts";

export const FULL_TARGET_BYTES = 8 * 1024 * 1024; // the advice: 720p H.264, about 8 MB for 40 s
export const FULL_MAX_BYTES = 10 * 1024 * 1024; // publish refuses more (video_hero_too_big)
export const PREVIEW_TARGET_BYTES = 500 * 1024;
export const PREVIEW_MAX_BYTES = 1024 * 1024; // publish refuses more (video_hero_preview_too_big)
export const PREVIEW_MAX_SECONDS = 10;

const LIB_ID = /^m:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** The library id of an m:<uuid> ref, or null. */
export function refId(ref) {
  const m = LIB_ID.exec(String(ref || ""));
  return m ? m[1] : null;
}

/** Public file URLs for a library ref: a clip (with its poster frame) or a photo. Never /render/image. */
export function libraryUrls(supabaseUrl, ref, kind) {
  const id = refId(ref);
  if (!id || !supabaseUrl) return null;
  const root = `${String(supabaseUrl).replace(/\/$/, "")}/storage/v1/object/public`;
  return kind === "video"
    ? { src: `${root}/site-video/library/${id}.mp4`, poster: `${root}/site-media/library/${id}_poster.jpg` }
    : { src: null, poster: `${root}/site-media/library/${id}.jpg` };
}

function mb(bytes) {
  return `${(Number(bytes) / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * What to tell the editor about a chosen file: { level: "ok" | "warn" | "block", text }.
 * "block" matches what publish refuses; "warn" is the advice for a fast page.
 */
export function heroFileAdvice(slot, item) {
  if (!item) return null;
  const bytes = Number(item.bytes) || 0;
  const secs = Number(item.duration_seconds) || 0;
  if (slot === "video") {
    if (bytes > FULL_MAX_BYTES) return { level: "block", text: `${mb(bytes)}: over the 10 MB limit. Export at 720p H.264 (about 8 MB for 40 seconds) and upload again.` };
    if (bytes > FULL_TARGET_BYTES) return { level: "warn", text: `${mb(bytes)}: it will play, but under 8 MB starts faster on phone data.` };
    return { level: "ok", text: `${mb(bytes)} · ${Math.round(secs)} s` };
  }
  if (slot === "preview") {
    if (bytes > PREVIEW_MAX_BYTES || secs > PREVIEW_MAX_SECONDS) return { level: "block", text: `${Math.round(bytes / 1024)} KB, ${Math.round(secs)} s: the preview loop must be at most 1 MB and 10 seconds.` };
    if (bytes > PREVIEW_TARGET_BYTES) return { level: "warn", text: `${Math.round(bytes / 1024)} KB: aim for under 500 KB (about 6 seconds, no sound).` };
    return { level: "ok", text: `${Math.round(bytes / 1024)} KB · ${Math.round(secs)} s` };
  }
  return null;
}

/** Hero text as typed, made safe for the contract (no < > or control characters, within its limit). */
export function cleanHeroText(value, field) {
  const max = VIDEO_HERO_LIMITS[field] ?? 48;
  // eslint-disable-next-line no-control-regex
  return [...String(value ?? "").replace(/[<>\u0000-\u001F\u007F]/g, "")].slice(0, max).join("");
}

/** null when the captions can be saved, else the plain reason. */
export function captionsProblem(text) {
  if (text === null || text === undefined || text === "") return null;
  const s = String(text);
  if (!s.startsWith("WEBVTT")) return "Captions must be a WebVTT file: the first line is WEBVTT.";
  if ([...s].length > VIDEO_HERO_LIMITS.captions) return "Captions are too long (12,000 characters at most).";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(s)) return "The captions file has characters that can't be shown. Export it again as WebVTT (UTF-8).";
  return null;
}

/** "Captions .srt" pasted by mistake becomes WebVTT: the header added and commas in times turned to dots. */
export function srtToVtt(text) {
  const s = String(text ?? "").replace(/\r\n?/g, "\n").trim();
  if (!s || s.startsWith("WEBVTT")) return s;
  return `WEBVTT\n\n${s.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2")}\n`;
}

export const VIDEO_REPORT_ROWS = Object.freeze([
  { key: "saw", label: "Saw the video card" },
  { key: "played", label: "…and pressed play" },
  { key: "watched_75", label: "…and watched 75% or more" },
  { key: "no_video", label: "No video (the other half)" },
]);

function pct(n, d) {
  return d > 0 ? Math.round((n / d) * 100) : null;
}

/** The report rows with each count's share of the row's people. */
export function videoReportRows(data) {
  const byKey = new Map((data?.rows || []).map((r) => [r.key, r]));
  return VIDEO_REPORT_ROWS
    .filter((r) => r.key !== "no_video" || data?.split)
    .map((r) => {
      const x = byKey.get(r.key) || { people: 0, sent: 0, booked: 0, became_host: 0 };
      return {
        ...r,
        people: x.people,
        sent: x.sent, sentPct: pct(x.sent, x.people),
        booked: x.booked, bookedPct: pct(x.booked, x.people),
        host: x.became_host, hostPct: pct(x.became_host, x.people),
      };
    });
}

/** How far people watched, as shares of those who pressed play. */
export function videoDepth(data) {
  const d = data?.depth || {};
  const base = Number(d.played) || 0;
  return [
    { key: "played", label: "Pressed play", value: base },
    { key: "p25", label: "Watched 25%", value: Number(d.p25) || 0 },
    { key: "p50", label: "Watched 50%", value: Number(d.p50) || 0 },
    { key: "p75", label: "Watched 75%", value: Number(d.p75) || 0 },
    { key: "p100", label: "Watched it all", value: Number(d.p100) || 0 },
    { key: "cta", label: "Pressed the button in the video", value: Number(d.cta) || 0 },
  ].map((r) => ({ ...r, pct: pct(r.value, base), width: base > 0 ? Math.max(3, Math.round((r.value / base) * 100)) : 0 }));
}

/** The split test verdict line: video half against the no-video half, by booked calls. */
export function splitLine(data) {
  if (!data?.split) return null;
  const v = data.video_half || { people: 0, booked: 0 };
  const n = (data.rows || []).find((r) => r.key === "no_video") || { people: 0, booked: 0 };
  if (!v.people || !n.people) return "The test needs visitors in both halves before it can compare them.";
  const a = pct(v.booked, v.people);
  const b = pct(n.booked, n.people);
  return `Video half: ${v.booked} of ${v.people} booked a call (${a}%). No-video half: ${n.booked} of ${n.people} (${b}%).`;
}
