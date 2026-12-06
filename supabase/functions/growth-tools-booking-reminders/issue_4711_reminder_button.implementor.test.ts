// #4711 — the call reminder's "Join the video call" button must be readable.
// It used to draw #111110 text on BRAND_ORANGE_BUTTON, which #4452 made ink
// (#111110): a black bar with no visible label.
// FAILS-ON-REVERT: restoring the hand-built button fails test 1 (text colour
// equals background) and test 2 (no shared ink pill with white text).
import {
  assert,
  assertEquals,
  assertNotEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { reminderEmail, type ReminderJob } from "./index.ts";
import { renderButton } from "../_shared/email/actionBar.ts";

const JOB: ReminderJob = {
  id: "47110000-0000-4000-8000-000000000010",
  booking_id: "47110000-0000-4000-8000-000000000011",
  kind: "2h",
  name: "Ada Host",
  email: "ada@example.com",
  call_at: "2026-12-02T15:00:00.000Z",
  booker_time_zone: "Africa/Lagos",
  meet_url: "https://meet.google.com/abc-defg-hij",
  venue: "Harmattan Club",
  audience: "host",
};

function styleProp(style: string, prop: string): string | null {
  const match = style.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, "i"));
  return match ? match[1].trim().toLowerCase() : null;
}

function joinAnchor(html: string): { style: string; label: string } {
  const match = html.match(/<a\b[^>]*style="([^"]*)"[^>]*>([^<]*Join the video call[^<]*)<\/a>/);
  assert(match, "the reminder has a Join the video call link");
  return { style: match[1], label: match[2] };
}

Deno.test("#4711 1 — every reminder's Join button has a visible label and text colour unlike its background", () => {
  for (const kind of ["24h", "2h", "15m"] as const) {
    const { style, label } = joinAnchor(reminderEmail({ ...JOB, kind }).html);
    assertEquals(label.trim(), "Join the video call");
    const background = styleProp(style, "background") ?? styleProp(style, "background-color");
    const color = styleProp(style, "color");
    assert(background, `button has a background (${kind})`);
    assert(color, `button has a text colour (${kind})`);
    assertNotEquals(color, background, `text must not match background (${kind})`);
  }
});

Deno.test("#4711 2 — the reminder uses the shared email button, not a hand-built one", () => {
  const html = reminderEmail(JOB).html;
  assert(html.includes(renderButton("Join the video call", JOB.meet_url!)));
});

Deno.test("#4711 3 — no element in the reminder sets a text colour equal to its own background", () => {
  const html = reminderEmail(JOB).html;
  for (const match of html.matchAll(/style="([^"]*)"/g)) {
    const background = styleProp(match[1], "background") ?? styleProp(match[1], "background-color");
    const color = styleProp(match[1], "color");
    if (background && color) assertNotEquals(color, background, match[1]);
  }
});
