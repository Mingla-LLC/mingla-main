// #4847 E1 pressone-events — PressOne webhooks (Spec 5/8 E1, S29.1).
// MINGLA-INVARIANT: I-WEBHOOK-SIGNED-OR-REFUSED | issue #4847 | a PressOne delivery with a missing,
//   stale (> 300 s) or wrong signature, or a body changed after signing, is refused with 401 and
//   stored as a refusal only (no payload); a replayed event id does nothing.
//
// The raw body is read ONCE, as bytes, before any JSON parse. Signature:
//   hex(HMAC_SHA256(pressone_webhook_secret, X-Webhook-Timestamp + "." + rawBody)), compared in
//   constant time with X-Webhook-Signature (a "sha256=" prefix is stripped). The header names and
//   format are UNVERIFIED until Seth's webhook.test capture (Spec 8/8 step 4).
//
// Mode (ops_settings.pressone.mode) ships 'capture': a verified delivery is stored and nothing
// else happens. Only after the field mapping below is checked against captured rows is it set to
// 'process'. Never logs a number, a key or a body: ids and hashes only.
import { keysMissingResponse } from "../_shared/outreachKeys.ts";
import {
  concatBytes,
  hmacSha256Hex,
  json,
  safeEqual,
  sha256Hex,
} from "../_shared/outreachHttp.ts";

export type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message?: string } | null }>;

export interface PressOneDeps {
  secret: () => string | null;
  rpc: Rpc;
  mode: () => Promise<"capture" | "process">;
  now?: () => number;
  log?: (line: string) => void;
}

export const MAX_SKEW_SECONDS = 300;
const enc = new TextEncoder();

/** E.164 from what PressOne sends (UNVERIFIED format): +234…, 234…, 0… (Nigeria) or +1…. */
export function toE164(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const s = String(raw).trim();
  const digits = s.replace(/[^0-9]/g, "");
  if (!digits) return null;
  let out: string;
  if (s.startsWith("+")) out = "+" + digits;
  else if (digits.startsWith("234")) out = "+" + digits;
  else if (digits.startsWith("0") && digits.length === 11) {
    out = "+234" + digits.slice(1);
  } else if (digits.length === 10) out = "+1" + digits;
  else out = "+" + digits;
  return /^\+[0-9]{6,16}$/.test(out) ? out : null;
}

function pick(o: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) {
    const parts = k.split(".");
    let cur: unknown = o;
    for (const p of parts) {
      cur = cur && typeof cur === "object"
        ? (cur as Record<string, unknown>)[p]
        : undefined;
    }
    if (cur !== undefined && cur !== null && cur !== "") return cur;
  }
  return undefined;
}

export interface MappedEvent {
  type: string;
  id: string | null;
  call?: Record<string, unknown>;
  recording?: { call_id: string; recording_ref: string };
}

/**
 * The field mapping. ASSUMED from PressOne's dashboard event names (call.completed, call.missed,
 * recording.ready); every field name here is UNVERIFIED and is rewritten from the captured rows
 * before mode is set to 'process'. Unknown shapes map to type 'unknown' and are only stored.
 */
export function mapPressOne(payload: Record<string, unknown>): MappedEvent {
  const type = String(
    pick(payload, "event", "type", "event_type") ?? "unknown",
  );
  const id = (pick(payload, "id", "event_id") as string | undefined) ?? null;
  const d =
    (pick(payload, "data", "payload") as Record<string, unknown> | undefined) ??
      payload;
  if (type === "call.completed" || type === "call.missed") {
    const direction =
      String(pick(d, "direction", "call_direction") ?? "").toLowerCase()
          .startsWith("in")
        ? "inbound"
        : "outbound";
    const number = toE164(
      direction === "inbound"
        ? pick(d, "from", "caller", "caller_number")
        : pick(d, "to", "callee", "destination", "dialed_number"),
    );
    const status = String(pick(d, "status", "disposition") ?? "").toLowerCase();
    const duration = Number(
      pick(d, "duration", "duration_seconds", "billsec") ?? 0,
    );
    const answered = type === "call.completed" &&
      !/miss|no.?answer|busy|fail|cancel/.test(status) && duration > 0;
    return {
      type,
      id,
      call: {
        call_id: String(pick(d, "call_id", "id", "session_id") ?? ""),
        direction,
        number,
        extension: pick(d, "extension", "user.extension", "agent.extension") ??
          null,
        started_at: pick(d, "started_at", "start_time", "created_at") ?? null,
        answered,
        duration_seconds: Number.isFinite(duration)
          ? Math.max(0, Math.round(duration))
          : null,
        recording_ref: pick(d, "recording_id", "recording.id") ?? null,
      },
    };
  }
  if (type === "recording.ready") {
    return {
      type,
      id,
      recording: {
        call_id: String(pick(d, "call_id", "session_id") ?? ""),
        recording_ref: String(pick(d, "recording_id", "id") ?? ""),
      },
    };
  }
  return { type, id };
}

export async function handlePressOne(
  req: Request,
  deps: PressOneDeps,
): Promise<Response> {
  const log = deps.log ?? ((l: string) => console.log(l));
  if (req.method !== "POST") {
    return json(405, { ok: false, code: "method", message: "POST only." });
  }
  const secret = deps.secret();
  if (!secret) return keysMissingResponse("pressone_webhook_secret");

  const raw = new Uint8Array(await req.arrayBuffer()); // read once, as bytes
  const tsHeader = req.headers.get("x-webhook-timestamp") ?? "";
  const sigHeader = (req.headers.get("x-webhook-signature") ?? "").trim()
    .replace(/^sha256=/i, "");
  const nowS = Math.floor((deps.now?.() ?? Date.now()) / 1000);
  let ts = Number(tsHeader);
  if (ts > 1e12) ts = Math.floor(ts / 1000); // milliseconds
  const fresh = tsHeader !== "" && Number.isFinite(ts) &&
    Math.abs(nowS - ts) <= MAX_SKEW_SECONDS;
  let ok = false;
  if (fresh && sigHeader) {
    const want = await hmacSha256Hex(
      secret,
      concatBytes(enc.encode(tsHeader), enc.encode("."), raw),
    );
    ok = safeEqual(want, sigHeader.toLowerCase());
  }
  if (!ok) {
    // Stored as a refusal: no payload, no dedupe key (a later good delivery of the same id still counts).
    await deps.rpc("provider_webhook_record", {
      p_provider: "pressone",
      p_event_type: null,
      p_dedupe_key: null,
      p_signature_ok: false,
      p_payload: null,
    });
    log(
      `[pressone-events] refused: ${
        fresh ? "bad_signature" : "stale_or_missing_timestamp"
      }`,
    );
    return json(401, {
      ok: false,
      code: "bad_signature",
      message: "Signature or timestamp is not valid.",
    });
  }

  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(raw));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return json(400, {
      ok: false,
      code: "bad_json",
      message: "The body is not a JSON object.",
    });
  }
  const mapped = mapPressOne(payload);
  const dedupe = mapped.id ?? ("sha256:" + await sha256Hex(raw));
  const rec = await deps.rpc("provider_webhook_record", {
    p_provider: "pressone",
    p_event_type: mapped.type,
    p_dedupe_key: dedupe,
    p_signature_ok: true,
    p_payload: payload,
  });
  if (rec.error) {
    log(`[pressone-events] store failed: ${rec.error.message ?? "unknown"}`);
    return json(500, {
      ok: false,
      code: "store_failed",
      message: "Could not store the event. PressOne will retry.",
    });
  }
  const stored = rec.data as { id: number | null; duplicate: boolean };
  if (stored.duplicate) return json(200, { ok: true, duplicate: true });
  if ((await deps.mode()) !== "process") {
    return json(200, { ok: true, captured: true });
  }

  let error: string | null = null;
  if (mapped.call && mapped.call.call_id) {
    const r = await deps.rpc("crm_call_ingest", {
      p_provider: "pressone",
      p_call: mapped.call,
      p_via: "webhook",
    });
    if (r.error) error = r.error.message ?? "ingest failed";
  } else if (
    mapped.recording && mapped.recording.call_id &&
    mapped.recording.recording_ref
  ) {
    const r = await deps.rpc("crm_call_recording_ready", {
      p_provider: "pressone",
      p_call_id: mapped.recording.call_id,
      p_recording_ref: mapped.recording.recording_ref,
    });
    if (r.error) error = r.error.message ?? "recording failed";
  }
  await deps.rpc("provider_webhook_done", { p_id: stored.id, p_error: error });
  if (error) {
    log(
      `[pressone-events] process failed for event ${stored.id}: ${
        error.slice(0, 120)
      }`,
    );
    return json(500, {
      ok: false,
      code: "process_failed",
      message:
        "Stored, but processing failed. It is listed in Automations › Health.",
    });
  }
  return json(200, { ok: true, type: mapped.type });
}
