import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.env.set("GOOGLE_CALENDAR_KEYS", "client-id|client-secret|refresh-token");
Deno.env.set("RESEND_API_KEY", "re_test_key");
Deno.env.set("SUPABASE_URL", "https://stub-project.supabase.co");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-role-test-key");
const { handler } = await import("./index.ts");
const { sha256Hex } = await import("./schedulerProfile.ts");

const TOKEN = "secure_issue_4640_handoff_token_1234567890ABCDE";
const SUBMISSION = "46400200-0000-4000-8000-000000000001";
const CLAIM = "46400200-0000-4000-8000-000000000002";
const BOOKING = "46400200-0000-4000-8000-000000000003";
const START = (() => {
  // [TEST-MOD #4238] a weekday at 17:00 UTC (noon in New York): inside every scheduler window,
  // whatever time CI runs ("now + 3 days at this hour" fell outside the #4238 booker window).
  const date = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
  while (date.getUTCDay() === 0 || date.getUTCDay() === 6) {
    date.setUTCDate(date.getUTCDate() + 1);
  }
  date.setUTCHours(17, 0, 0, 0);
  return date.toISOString();
})();

const scheduler = {
  key: "host-demo",
  name: "Host demo",
  audience: "host",
  calendar_id: "environment-default",
  time_zone: "America/New_York",
  notify_to: "seth@usemingla.com",
  duration_minutes: 20,
  availability: {
    weekdays: [1, 2, 3, 4, 5],
    start_minute: 300,
    end_minute: 1200,
    min_notice_minutes: 720,
    lookahead_days: 45,
    max_open_days: 31,
  },
};
const payload = {
  audience: "host",
  name: "Ada Host",
  email: "ada@example.com",
  phone: "+2348012345678",
  icp: "events",
  social_platform: "website",
  social_handle: "https://adahall.example",
  venue: "Ada Hall",
  website: "https://adahall.example",
};

interface StubState {
  claimed: boolean;
  used: boolean;
  expired: boolean;
  slotTaken: boolean;
  eventInserts: number;
  leadInserts: number;
  releases: number;
  emails: number;
  booked: { start: string; meet_url: string } | null;
  eventBodies: Record<string, unknown>[];
  blockFreeBusy?: Promise<void>;
  freeBusyStarted?: () => void;
}

function response(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(Response.json(body, { status }));
}

async function withStub(
  state: StubState,
  run: () => Promise<void>,
): Promise<void> {
  const original = globalThis.fetch;
  globalThis.fetch =
    (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string"
        ? input
        : input instanceof URL
        ? input.href
        : input.url;
      const method = init?.method ??
        (input instanceof Request ? input.method : "GET");
      const rawBody = typeof init?.body === "string" ? init.body : "{}";
      const body = JSON.parse(rawBody || "{}") as Record<string, unknown>;

      if (url.endsWith("/rpc/booking_handoff_claim")) {
        if (state.expired || state.used || state.claimed) return response(null);
        state.claimed = true;
        return response({
          submission_id: SUBMISSION,
          claim_id: CLAIM,
          scheduler,
          payload,
        });
      }
      if (url.endsWith("/rpc/booking_handoff_booked")) {
        return response(state.used ? state.booked : null);
      }
      if (url.endsWith("/rpc/booking_handoff_resolve")) {
        return response(
          state.expired || state.used
            ? null
            : { submission_id: SUBMISSION, scheduler, payload },
        );
      }
      if (url.endsWith("/rpc/booking_handoff_release")) {
        const released = state.claimed && body.p_claim_id === CLAIM &&
          !state.used;
        if (released) {
          state.claimed = false;
          state.releases++;
        }
        return response(released);
      }
      if (url.endsWith("/rpc/booking_handoff_mark_used")) {
        state.used = true;
        state.claimed = false;
        return response(true);
      }
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return response({ access_token: "stub-token" });
      }
      if (url.startsWith("https://www.googleapis.com/calendar/v3/freeBusy")) {
        state.freeBusyStarted?.();
        if (state.blockFreeBusy) await state.blockFreeBusy;
        return response({
          calendars: {
            primary: {
              busy: state.slotTaken
                ? [{
                  start: "2000-01-01T00:00:00Z",
                  end: "2100-01-01T00:00:00Z",
                }]
                : [],
            },
          },
        });
      }
      if (url.includes("/calendar/v3/calendars/")) {
        state.eventInserts++;
        state.eventBodies.push(body);
        return response({
          id: "evt_4640_embedded",
          htmlLink: "https://calendar.example/event",
          hangoutLink: "https://meet.google.com/abc-defg-hij",
        });
      }
      if (url.includes("/rest/v1/form_submissions") && method === "GET") {
        return response({
          id: SUBMISSION,
          email: "ada@example.com",
          lead_label: "host",
          created_at: new Date().toISOString(),
          is_test: false,
        });
      }
      if (
        url.includes("/rest/v1/book_call_leads?on_conflict=") &&
        method === "POST"
      ) {
        state.leadInserts++;
        state.booked = {
          start: String(body.call_at),
          meet_url: String(body.meet_url),
        };
        return Promise.resolve(new Response(null, { status: 201 }));
      }
      if (url.includes("/rest/v1/book_call_leads") && method === "GET") {
        return response({
          id: BOOKING,
          email: "ada@example.com",
          name: "Ada Host",
          venue: "Ada Hall",
        });
      }
      if (url.endsWith("/rpc/inbound_lead_is_test")) return response(false);
      if (url.endsWith("/rpc/booking_lifecycle_start")) {
        return response({ started: true });
      }
      if (url.endsWith("/rpc/forms_booking_stops_runs")) return response(true);
      if (url.startsWith("https://api.resend.com/emails")) {
        state.emails++;
        return response({ id: `email-${state.emails}` });
      }
      if (url.startsWith("https://stub-project.supabase.co/rest/v1/")) {
        return response(method === "GET" ? [] : null);
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
}

function bookRequest(token = TOKEN): Request {
  return new Request("https://fn.example/growth-tools-book", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "book",
      scheduler_key: "host-demo",
      handoff_token: token,
      start: START,
      time_zone: "Africa/Lagos",
    }),
  });
}

function freshState(patch: Partial<StubState> = {}): StubState {
  return {
    claimed: false,
    used: false,
    expired: false,
    slotTaken: false,
    eventInserts: 0,
    leadInserts: 0,
    releases: 0,
    emails: 0,
    booked: null,
    eventBodies: [],
    ...patch,
  };
}

Deno.test("#4640 concurrent confirm and replay create one event, lead and Schedule", async () => {
  let openFreeBusy!: () => void;
  let sawFreeBusy!: () => void;
  const gate = new Promise<void>((resolve) => openFreeBusy = resolve);
  const started = new Promise<void>((resolve) => sawFreeBusy = resolve);
  const state = freshState({
    blockFreeBusy: gate,
    freeBusyStarted: sawFreeBusy,
  });
  await withStub(state, async () => {
    const first = handler(bookRequest());
    await started;
    const concurrent = await handler(bookRequest());
    assertEquals(concurrent.status, 409);
    assertEquals(await concurrent.json(), { error: "booking_in_progress" });
    state.blockFreeBusy = undefined;
    openFreeBusy();
    const confirmed = await first;
    assertEquals(confirmed.status, 200);
    const confirmedBody = await confirmed.json();
    assertEquals(confirmedBody.ok, true);
    assertEquals(
      confirmedBody.lead_event_id,
      null,
      "the form already fired Lead",
    );
    assertEquals(confirmedBody.goal_event_id, `host_call:${BOOKING}`);
    assertEquals(state.eventInserts, 1);
    assertEquals(state.leadInserts, 1);
    assert(
      // #4847 S2: answers never reach the invite text; the website stays on the event's private properties.
      String(state.eventBodies[0].description).startsWith("Mingla call\n") &&
        !String(state.eventBodies[0].description).includes("adahall"),
      "the invite carries no answer",
    );
    assertEquals(
      (state.eventBodies[0].conferenceData as {
        createRequest?: { requestId?: string };
      })
        .createRequest?.requestId,
      `mingla-${await sha256Hex(TOKEN)}`,
    );

    const counts = {
      events: state.eventInserts,
      leads: state.leadInserts,
      emails: state.emails,
    };
    const replay = await handler(bookRequest());
    assertEquals(replay.status, 200);
    assertEquals(await replay.json(), {
      ok: true,
      start: START,
      meet_url: "https://meet.google.com/abc-defg-hij",
      replay: true,
      lead_event_id: null,
      goal_event_id: null,
    });
    assertEquals(
      {
        events: state.eventInserts,
        leads: state.leadInserts,
        emails: state.emails,
      },
      counts,
      "replay fires no calendar, lead, email or conversion side effect",
    );
  });
});

Deno.test("#4640 slot failure releases the handoff and the same token can succeed", async () => {
  const state = freshState({ slotTaken: true });
  await withStub(state, async () => {
    const refused = await handler(bookRequest());
    assertEquals(refused.status, 409);
    assertEquals(await refused.json(), { error: "slot_taken" });
    assertEquals(state.releases, 1);
    assertEquals(state.claimed, false);
    assertEquals(state.eventInserts, 0);

    state.slotTaken = false;
    const retry = await handler(bookRequest());
    assertEquals(retry.status, 200);
    assertEquals((await retry.json()).ok, true);
    assertEquals(state.eventInserts, 1);
  });
});

Deno.test("#4640 an expired bearer returns 410 before Google is touched", async () => {
  const state = freshState({ expired: true });
  await withStub(state, async () => {
    const expired = await handler(bookRequest());
    assertEquals(expired.status, 410);
    assertEquals(await expired.json(), { error: "handoff_expired" });
    assertEquals(state.eventInserts, 0);
    assert(!state.claimed);
  });
});
