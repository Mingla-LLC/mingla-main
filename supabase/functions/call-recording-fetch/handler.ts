// #4847 E2 call-recording-fetch — PressOne recordings into Mingla's private storage (S29.2, S29.3),
// and Play (a 5-minute signed link for an admin or an owner of the card).
//
// Fetch (the scheduled caller only): for each pending recording, ask PressOne for its download
// link (valid 10 minutes), stream it with a 50 MB cap, and store it at
// call-recordings/<yyyy>/<mm>/<call id>.mp3 (never overwritten). Before anything is stored the
// database must say there is room: no ceiling set, or over it, means nothing is stored and Health
// says why (spend cap). 3 tries, then failed. Never /render/image.
//
// Play (a signed-in person): crm_call_recording_access runs AS THAT PERSON and refuses anyone who
// is not an admin or an owner of the card; only then is the link signed, for 300 seconds.
import { keysMissingResponse } from "../_shared/outreachKeys.ts";
import { fetchWithTimeout, json } from "../_shared/outreachHttp.ts";

export type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message?: string } | null }>;
export const MAX_RECORDING_BYTES = 50 * 1024 * 1024;
export const PRESSONE_API = "https://api.bedrock.pressone.co";

export interface FetchDeps {
  isCron: (authorization: string | null) => Promise<boolean>;
  apiKey: () => string | null;
  accountId: () => Promise<string | null>;
  rpc: Rpc; // service role
  userRpc: (authorization: string) => Rpc; // the caller's own token
  upload: (
    path: string,
    bytes: Uint8Array,
  ) => Promise<{ error: string | null }>;
  sign: (
    bucket: string,
    path: string,
    seconds: number,
  ) => Promise<string | null>;
  fetcher?: typeof fetch;
  now?: () => Date;
  log?: (line: string) => void;
}

export function recordingPath(callId: string, at: Date): string {
  return `${at.getUTCFullYear()}/${
    String(at.getUTCMonth() + 1).padStart(2, "0")
  }/${callId}.mp3`;
}

/** Reads a body up to max bytes; null when it is bigger. */
export async function readCapped(
  res: Response,
  max: number,
): Promise<Uint8Array | null> {
  const len = Number(res.headers.get("content-length") ?? "0");
  if (len > max) return null;
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export async function handleRecordingFetch(
  req: Request,
  deps: FetchDeps,
): Promise<Response> {
  const log = deps.log ?? ((l: string) => console.log(l));
  if (req.method !== "POST") {
    return json(405, { ok: false, code: "method", message: "POST only." });
  }
  const auth = req.headers.get("authorization");
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  if (body.action === "play") {
    if (!auth) {
      return json(401, {
        ok: false,
        code: "sign_in",
        message: "Sign in first.",
      });
    }
    const r = await deps.userRpc(auth)("crm_call_recording_access", {
      p_call: body.call_id,
    });
    if (r.error) {
      const m = r.error.message ?? "";
      const status = m.startsWith("forbidden")
        ? 403
        : m.startsWith("not_found") || m.startsWith("no_recording")
        ? 404
        : 400;
      return json(status, {
        ok: false,
        code: m.split(":")[0] || "refused",
        message: m.split(":").slice(1).join(":").trim() ||
          "You cannot play this call.",
      });
    }
    const { bucket, path } = r.data as { bucket: string; path: string };
    const url = await deps.sign(bucket, path, 300);
    if (!url) {
      return json(502, {
        ok: false,
        code: "sign_failed",
        message: "Could not open the recording. Try again.",
      });
    }
    return json(200, { ok: true, url, expires_in: 300 });
  }

  if (!(await deps.isCron(auth))) {
    return json(401, {
      ok: false,
      code: "unauthorized",
      message: "Scheduled caller only.",
    });
  }
  const key = deps.apiKey();
  if (!key) return keysMissingResponse("pressone_api_key");
  const account = await deps.accountId();
  if (!account) {
    return json(503, {
      ok: false,
      code: "no_account",
      message: "Set the PressOne account id in settings first.",
    });
  }

  const due = await deps.rpc("crm_calls_recordings_due", { p_limit: 10 });
  if (due.error) {
    return json(500, {
      ok: false,
      code: "read_failed",
      message: due.error.message,
    });
  }
  const d = due.data as {
    may_store: boolean;
    why_not: string | null;
    calls: { call_id: string; recording_ref: string; started_at: string }[];
  };
  if (!d.may_store) {
    log(`[call-recording-fetch] nothing stored: ${d.why_not}`);
    return json(200, {
      ok: true,
      stored: 0,
      held: d.calls.length,
      why_not: d.why_not,
    });
  }
  const fetcher = deps.fetcher ?? fetch;
  let stored = 0, failed = 0;
  for (const c of d.calls) {
    try {
      const link = await fetchWithTimeout(
        fetcher,
        `${PRESSONE_API}/call-recordings/${
          encodeURIComponent(c.recording_ref)
        }/download-url?accountId=${encodeURIComponent(account)}`,
        { headers: { authorization: `Bearer ${key}` } },
      );
      if (link.status === 404 || link.status === 410) {
        await deps.rpc("crm_call_recording_set", {
          p_call: c.call_id,
          p_status: "expired",
          p_error: `PressOne ${link.status}`,
        });
        failed++;
        continue;
      }
      if (!link.ok) throw new Error(`download-url ${link.status}`);
      const info = await link.json() as {
        url?: string;
        downloadUrl?: string;
        download_url?: string;
        data?: { url?: string };
      };
      const url = info.downloadUrl ?? info.url ?? info.download_url ??
        info.data?.url;
      if (!url) throw new Error("no download url");
      const file = await fetchWithTimeout(fetcher, url, {}, 60_000);
      if (!file.ok) throw new Error(`download ${file.status}`);
      const bytes = await readCapped(file, MAX_RECORDING_BYTES);
      if (!bytes) {
        await deps.rpc("crm_call_recording_set", {
          p_call: c.call_id,
          p_status: "failed",
          p_error: "Over 50 MB",
        });
        failed++;
        continue;
      }
      const path = recordingPath(c.call_id, new Date(c.started_at));
      const up = await deps.upload(path, bytes);
      if (up.error) throw new Error(`upload: ${up.error}`);
      await deps.rpc("crm_call_recording_set", {
        p_call: c.call_id,
        p_status: "stored",
        p_path: path,
        p_bytes: bytes.length,
      });
      stored++;
    } catch (e) {
      failed++;
      const msg = String((e as Error).message ?? e).slice(0, 200);
      log(`[call-recording-fetch] call ${c.call_id}: ${msg}`);
      await deps.rpc("crm_call_recording_set", {
        p_call: c.call_id,
        p_status: "retry",
        p_error: msg,
      });
    }
  }
  return json(200, { ok: true, stored, failed });
}
