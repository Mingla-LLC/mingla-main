// #4820 — a stubbed fetch for the #4820 suites: Google (token, freeBusy,
// events.list, events.insert), Resend and the service-role REST/RPC calls the
// booking function makes. Not a suite (no *.test.ts): imported by
// issue_4820_*.implementor.test.ts only. Records every call and console.error.

export const SUPABASE = "https://stub-project.supabase.co";
export const DAY = 24 * 60 * 60 * 1000;

export interface Call {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
  headers: Headers;
}

export interface Backend {
  /** The booking_scheduler_profiles row; a number answers that HTTP status. */
  profile?: Record<string, unknown> | number;
  /** freeBusy answer for one request body; default: every item free. */
  freeBusy?: (
    body: { timeMin: string; timeMax: string; items: { id: string }[] },
  ) => Response | Record<string, unknown>;
  /** events.list items for one request URL. */
  events?: (url: URL) => unknown[] | Response;
  insertStatus?: number;
  insertBody?: string;
  dayMinutes?: (
    body: Record<string, unknown>,
  ) => Response | Record<string, number>;
  overlaps?: unknown[] | number;
  reserve?: (body: Record<string, unknown>) => unknown;
  guestRows?: unknown[];
  user?: { id: string } | null;
  canEdit?: boolean;
  handoff?: Record<string, unknown> | null;
}

export function profileRow(
  overrides: Record<string, unknown> = {},
  availability: Record<string, unknown> = {},
) {
  return {
    key: "creator-call",
    name: "Creators call",
    audience: "creator",
    calendar_id: "environment-default",
    time_zone: "UTC",
    notify_to: "seth@usemingla.com",
    duration_minutes: 20,
    enabled: true,
    notify_extra: [],
    max_concurrent_calls: 1,
    booking_scheduler_teammates: [],
    ...overrides,
    availability: {
      weekdays: [1, 2, 3, 4, 5],
      start_minute: 300,
      end_minute: 1200,
      min_notice_minutes: 0,
      lookahead_days: 180,
      max_open_days: 120,
      ...availability,
    },
  };
}

const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });

export async function withBackend<T>(
  backend: Backend,
  run: (calls: Call[], errors: string[]) => Promise<T>,
): Promise<T> {
  const calls: Call[] = [];
  const errors: string[] = [];
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  };
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.href
      : input.url;
    const method = init?.method ?? "GET";
    let body: Record<string, unknown> | null = null;
    try {
      body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    } catch { /* not JSON */ }
    calls.push({ url, method, body, headers: new Headers(init?.headers) });
    const rpc = (name: string) => url === `${SUPABASE}/rest/v1/rpc/${name}`;
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      return Promise.resolve(json({ access_token: "stub" }));
    }
    if (url.startsWith("https://www.googleapis.com/calendar/v3/freeBusy")) {
      const b = body as {
        timeMin: string;
        timeMax: string;
        items: { id: string }[];
      };
      const answer = backend.freeBusy?.(b) ??
        {
          calendars: Object.fromEntries(
            b.items.map((i) => [i.id, { busy: [] }]),
          ),
        };
      return Promise.resolve(
        answer instanceof Response ? answer : json(answer),
      );
    }
    if (
      url.startsWith("https://www.googleapis.com/calendar/v3/calendars/") &&
      method === "GET"
    ) {
      const items = backend.events?.(new URL(url)) ?? [];
      return Promise.resolve(
        items instanceof Response ? items : json({ items }),
      );
    }
    if (
      url.startsWith("https://www.googleapis.com/calendar/v3/calendars/") &&
      method === "POST"
    ) {
      const status = backend.insertStatus ?? 200;
      if (status !== 200) {
        return Promise.resolve(
          new Response(backend.insertBody ?? "{}", { status }),
        );
      }
      return Promise.resolve(
        json({
          id: "evt_4820",
          htmlLink: "https://calendar.example/evt",
          hangoutLink: "https://meet.google.com/abc-defg-hij",
        }),
      );
    }
    if (url.startsWith("https://api.resend.com/")) {
      return Promise.resolve(json({ id: "email-1" }));
    }
    if (url.startsWith(`${SUPABASE}/rest/v1/booking_scheduler_profiles`)) {
      const p = backend.profile ?? profileRow();
      return Promise.resolve(
        typeof p === "number" ? json({ message: "down" }, p) : json([p]),
      );
    }
    if (
      url.startsWith(`${SUPABASE}/rest/v1/book_call_leads`) && method === "GET"
    ) {
      return Promise.resolve(json(backend.guestRows ?? []));
    }
    if (
      url.startsWith(`${SUPABASE}/rest/v1/book_call_leads`) && method === "POST"
    ) {
      return Promise.resolve(new Response(null, { status: 201 }));
    }
    if (url === `${SUPABASE}/auth/v1/user`) {
      return Promise.resolve(
        backend.user ? json(backend.user) : json({ message: "bad jwt" }, 401),
      );
    }
    if (rpc("scheduler_settings_can_edit_uid")) {
      return Promise.resolve(json(backend.canEdit ?? false));
    }
    if (rpc("booking_day_minutes")) {
      const a = backend.dayMinutes?.(body ?? {}) ?? {};
      return Promise.resolve(a instanceof Response ? a : json(a));
    }
    if (rpc("booking_cap_hold")) {
      return Promise.resolve(json({ ok: true, capped: true }));
    }
    if (rpc("booking_overlap_counts")) {
      const o = backend.overlaps ?? [];
      return Promise.resolve(typeof o === "number" ? json({}, o) : json(o));
    }
    if (rpc("booking_reserve_slot")) {
      const cands = (body?.p_candidates as string[] | undefined) ?? [];
      const a = backend.reserve?.(body ?? {}) ??
        {
          ok: true,
          teammate: cands[0] ?? null,
          teammate_name: cands[0] ? "Kemi Lantern" : null,
        };
      return Promise.resolve(json(a));
    }
    if (rpc("booking_handoff_claim")) {
      return Promise.resolve(json(backend.handoff ?? null));
    }
    if (url.startsWith(`${SUPABASE}/`)) return Promise.resolve(json(true));
    return Promise.reject(new Error(`unexpected fetch in test: ${url}`));
  }) as typeof fetch;
  try {
    return await run(calls, errors);
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }
}

export function post(
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Request {
  return new Request("https://edge.example/growth-tools-book", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

/** A weekday at 15:00 UTC, `days` days from now (moved forward off a weekend). */
export function weekdayAt(days: number, hourUtc = 15, minute = 0): string {
  const d = new Date(Date.now() + days * DAY);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  d.setUTCHours(hourUtc, minute, 0, 0);
  return d.toISOString();
}

export function creatorBook(extra: Record<string, unknown> = {}) {
  return {
    action: "book",
    scheduler_key: "creator-call",
    audience: "creator",
    start: weekdayAt(3),
    time_zone: "Africa/Lagos",
    name: "Ada Harmattan",
    email: "ada@harmattan.club",
    phone: "+2348012345678",
    city: "Lagos",
    makes: "video",
    social_platform: "instagram",
    social_handle: "harmattanclub",
    ...extra,
  };
}
