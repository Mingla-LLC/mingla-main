// #4847 E4 pressone-backfill — the one-off 90-day back-fill, run by an admin from Automations ›
// Health (S29.10). Pulls PressOne's call sessions page by page and runs each through the same
// ingest as the webhook (via='backfill'); recordings then follow E2 and E3. It resumes from
// ops_settings.pressone.backfill_cursor and never spends more than the daily budget (300 of
// PressOne's 500 requests a day). Paging checked against the live API on 16 Dec 2026: sessions by
// nextCursor/hasMore, then recordings by offset. mapPressOne is the one mapping for both paths.
import { keysMissingResponse } from "../_shared/outreachKeys.ts";
import { fetchWithTimeout, json } from "../_shared/outreachHttp.ts";
import { mapPressOne } from "../pressone-events/handler.ts";
import { PRESSONE_API } from "../call-recording-fetch/handler.ts";

export type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message?: string } | null }>;

export interface BackfillSettings {
  account_id?: string | null;
  backfill_cursor?: string | null;
  backfill_days?: number;
  daily_budget?: number;
  backfill_used?: { day: string; n: number } | null;
  backfill_done_at?: string | null;
  sessions_done_at?: string | null;
  recordings_offset?: number;
}

export interface BackfillDeps {
  apiKey: () => string | null;
  userRpc: (authorization: string) => Rpc;
  rpc: Rpc;
  settings: () => Promise<BackfillSettings>;
  fetcher?: typeof fetch;
  now?: () => Date;
  maxPagesPerRun?: number;
}

export async function handleBackfill(
  req: Request,
  deps: BackfillDeps,
): Promise<Response> {
  if (req.method !== "POST") {
    return json(405, { ok: false, code: "method", message: "POST only." });
  }
  const auth = req.headers.get("authorization");
  if (!auth) {
    return json(401, { ok: false, code: "sign_in", message: "Sign in first." });
  }
  const who = await deps.userRpc(auth)("outreach_admin_check", {});
  if (who.error) {
    return json(403, {
      ok: false,
      code: "forbidden",
      message: "Only admins can run the PressOne back-fill.",
    });
  }
  const key = deps.apiKey();
  if (!key) return keysMissingResponse("pressone_api_key");
  const s = await deps.settings();
  if (!s.account_id) {
    return json(503, {
      ok: false,
      code: "no_account",
      message: "Set the PressOne account id in settings first.",
    });
  }
  if (s.backfill_done_at) {
    return json(200, {
      ok: true,
      done: true,
      message: "The back-fill already finished.",
    });
  }

  const now = deps.now?.() ?? new Date();
  const day = now.toISOString().slice(0, 10);
  const used = s.backfill_used?.day === day ? s.backfill_used.n : 0;
  const budget = Math.max(0, (s.daily_budget ?? 300) - used);
  const pages = Math.min(budget, deps.maxPagesPerRun ?? 20);
  if (pages === 0) {
    return json(200, {
      ok: true,
      paused: "budget",
      message: "Today's PressOne budget is used. It carries on tomorrow.",
    });
  }

  const since = new Date(now.getTime() - (s.backfill_days ?? 90) * 86_400_000)
    .toISOString();
  const fetcher = deps.fetcher ?? fetch;
  let cursor = s.backfill_cursor ?? null,
    requests = 0,
    calls = 0,
    finished = false,
    error: string | null = null;
  // Phase 1: call sessions, newest first, by cursor (PressOne: items, hasMore, nextCursor).
  let sessionsDone = Boolean(s.sessions_done_at);
  while (!sessionsDone && requests < pages) {
    const q = new URLSearchParams({
      accountId: s.account_id,
      from: since,
      limit: "100",
    });
    if (cursor) q.set("cursor", cursor);
    requests++;
    const res = await fetchWithTimeout(
      fetcher,
      `${PRESSONE_API}/call-sessions?${q}`,
      { headers: { authorization: `Bearer ${key}` } },
    );
    if (!res.ok) {
      error = `PressOne ${res.status}`;
      break;
    }
    const page = await res.json() as {
      data?: unknown[];
      items?: unknown[];
      hasMore?: boolean;
      nextCursor?: string | null;
      next_cursor?: string | null;
      cursor?: { next?: string | null };
    };
    const rows = page.items ?? page.data ?? [];
    for (const row of rows) {
      const r = (row ?? {}) as Record<string, unknown>;
      const missed = r.isMissedCall === true ||
        /miss|no.?answer/i.test(String(r.status ?? ""));
      const m = mapPressOne({
        event: missed ? "call.missed" : "call.completed",
        data: r,
      });
      if (!m.call?.call_id) continue;
      const out = await deps.rpc("crm_call_ingest", {
        p_provider: "pressone",
        p_call: m.call,
        p_via: "backfill",
      });
      if (!out.error) calls++;
    }
    cursor = page.nextCursor ?? page.next_cursor ?? page.cursor?.next ?? null;
    if (!cursor || page.hasMore === false) {
      sessionsDone = true;
      cursor = null;
    }
  }

  // Phase 2: recordings (PressOne: items by offset; each names its callSessionId). A session does
  // not name its recording, so this pass marks each back-filled call's recording as pending.
  let offset = s.recordings_offset ?? 0, recordings = 0;
  let recordingsDone = false;
  while (sessionsDone && !error && requests < pages) {
    const q = new URLSearchParams({
      accountId: s.account_id,
      limit: "100",
      offset: String(offset),
    });
    requests++;
    const res = await fetchWithTimeout(
      fetcher,
      `${PRESSONE_API}/call-recordings?${q}`,
      { headers: { authorization: `Bearer ${key}` } },
    );
    if (!res.ok) {
      error = `PressOne ${res.status}`;
      break;
    }
    const page = await res.json() as { items?: unknown[]; data?: unknown[] };
    const rows = page.items ?? page.data ?? [];
    for (const row of rows) {
      const m = mapPressOne({ event: "recording.ready", data: row });
      if (!m.recording?.call_id || !m.recording.recording_ref) continue;
      const out = await deps.rpc("crm_call_recording_ready", {
        p_provider: "pressone",
        p_call_id: m.recording.call_id,
        p_recording_ref: m.recording.recording_ref,
      });
      if (!out.error) recordings++;
    }
    offset += rows.length;
    if (rows.length < 100) {
      recordingsDone = true;
      break;
    }
  }
  finished = sessionsDone && recordingsDone;
  await deps.rpc("outreach_setting_patch", {
    p_key: "pressone",
    p_patch: {
      backfill_cursor: cursor,
      backfill_used: { day, n: used + requests },
      recordings_offset: offset,
      ...(sessionsDone && !s.sessions_done_at
        ? { sessions_done_at: now.toISOString() }
        : {}),
      ...(finished ? { backfill_done_at: now.toISOString() } : {}),
    },
  });
  if (error) {
    return json(502, {
      ok: false,
      code: "pressone_error",
      message: `${error}. Saved where it got to; run it again later.`,
      calls,
      recordings,
      requests,
    });
  }
  return json(200, { ok: true, calls, recordings, requests, finished });
}
