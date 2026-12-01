// #4238 video hero: forms-submit accepts the video funnel events (the same names
// as the form_funnel_events CHECK in 20281220104238_issue_4238_video_hero.sql)
// with the form page's key as the visit id, keeps the arm / split properties,
// and still refuses names it does not know.
//
// FAILS-ON-REVERT: dropping a video_* name from TRACK_EVENTS turns its post into a 400 here.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  handleFormsRequest,
  resetTrackLimiter,
  type SubmitDb,
} from "./submit.ts";

const ORIGIN = "https://usemingla.com";
const FORM = "42380000-0000-4000-8000-000000000001";
const KEY = "42380000-0000-4000-8000-00000000000a";

function db(tracked: Record<string, unknown>[]): SubmitDb {
  const never = () => Promise.reject(new Error("not used"));
  return {
    loadForm: never,
    countAttempts: never,
    recordAttempt: never,
    submitCore: never,
    setLeadEvent: never,
    trackEvent: (p: Record<string, unknown>) => {
      tracked.push(p);
      return Promise.resolve();
    },
  } as unknown as SubmitDb;
}

function post(event: string, props: Record<string, unknown> = {}) {
  return new Request("https://fn/forms-submit", {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      "x-forwarded-for": "198.51.100.9",
    },
    body: JSON.stringify({
      action: "track",
      event,
      form_id: FORM,
      visit_id: KEY,
      placement: "form_page",
      page_url: "https://usemingla.com/apply/host-demo-restaurants",
      props,
    }),
  });
}

Deno.test("#4238 every video event is accepted with the page key as the visit id", async () => {
  resetTrackLimiter();
  const tracked: Record<string, unknown>[] = [];
  const names = [
    "video_assigned",
    "video_preview_seen",
    "video_play",
    "video_progress_25",
    "video_progress_50",
    "video_progress_75",
    "video_progress_100",
    "video_cta_click",
  ];
  for (const name of names) {
    const res = await handleFormsRequest(
      post(
        name,
        name === "video_assigned" ? { arm: "none", split: "half" } : {},
      ),
      { db: db(tracked), env: () => undefined, log: () => {} } as never,
    );
    assertEquals(res.status, 200, name);
  }
  assertEquals(tracked.map((t) => t.event), names);
  assertEquals(
    tracked.every((t) =>
      t.visit_id === KEY && t.placement === "form_page" &&
      t.page_path === "/apply/host-demo-restaurants"
    ),
    true,
  );
  assertEquals(tracked[0].props, { arm: "none", split: "half" });
});

Deno.test("#4238 an unknown video event is still refused", async () => {
  resetTrackLimiter();
  const tracked: Record<string, unknown>[] = [];
  const res = await handleFormsRequest(
    post("video_progress_90"),
    { db: db(tracked), env: () => undefined, log: () => {} } as never,
  );
  assertEquals(res.status, 400);
  assertEquals(tracked.length, 0);
});
