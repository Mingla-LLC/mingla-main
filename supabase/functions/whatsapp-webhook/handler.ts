// #4847 E7 whatsapp-webhook — Meta WhatsApp Cloud API webhooks (Spec 5/8 E7, S39, S40).
// Invariant I-WEBHOOK-SIGNED-OR-REFUSED (#4847): a POST whose X-Hub-Signature-256 is
//   missing or wrong (HMAC_SHA256(whatsapp_app_secret, rawBody), constant time) gets 401 and
//   nothing but the refusal is stored.
//
// GET answers Meta's verify handshake with ops_settings.whatsapp.verify_token (not a credential).
// POST: messages (thread, message, card touch, owner alert), statuses (sent, delivered, read,
// failed with Meta's reason), calls (connect rings Admin, terminate logs; a missed call goes to
// Next up). Photos and files are copied into the private whatsapp-media bucket when the token is
// set. Logs carry ids only: never a number, a key or a message body.
// Twilio route (?provider=twilio, or a form-encoded POST): X-Twilio-Signature is checked with the
// account's auth token against the public URL before anything is stored; an incoming message and a
// delivery state go through the same ingest and status calls as Meta's, and Twilio gets empty TwiML.
import { keysMissingResponse } from "../_shared/outreachKeys.ts";
import {
  formFields,
  mapTwilioInbound,
  mapTwilioStatus,
  type TwilioCreds,
  twimlOk,
  verifyTwilioSignature,
} from "../_shared/twilioWhatsApp.ts";
import {
  hmacSha256Hex,
  json,
  safeEqual,
  sha256Hex,
} from "../_shared/outreachHttp.ts";

export type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message?: string } | null }>;

export interface WhatsAppWebhookDeps {
  appSecret: () => string | null;
  verifyToken: () => Promise<string | null>;
  rpc: Rpc;
  /** Copies a media id into storage; returns the stored path or null. Optional (needs the token). */
  saveMedia?: (mediaId: string, messageId: string) => Promise<string | null>;
  /**
   * #4847 B2: copies a stored object into the host library (a reply on a card with an open setup request lands in
   * To sort). Optional: without it nothing is copied.
   */
  copyObject?: (
    fromBucket: string,
    fromPath: string,
    toBucket: string,
    toPath: string,
  ) => Promise<boolean>;
  log?: (line: string) => void;
  /** Twilio's account keys (the Twilio route checks signatures with the auth token). */
  twilio?: () => TwilioCreds | null;
  /** The public URL Twilio signed (Supabase's internal request URL differs). */
  publicUrl?: (req: Request) => string;
}

/** The Twilio route: signed form posts for incoming messages and delivery states. */
export async function handleTwilioWebhook(req: Request, deps: WhatsAppWebhookDeps): Promise<Response> {
  const log = deps.log ?? ((l: string) => console.log(l));
  const creds = deps.twilio?.() ?? null;
  if (!creds) {
    return json(503, { ok: false, code: "keys_missing", message: "Twilio isn't set up on the server yet." });
  }
  const fields = formFields(await req.text());
  const url = deps.publicUrl ? deps.publicUrl(req) : req.url;
  const ok = await verifyTwilioSignature(creds.token, url, fields, req.headers.get("x-twilio-signature"));
  if (!ok) {
    await deps.rpc("provider_webhook_record", {
      p_provider: "whatsapp",
      p_event_type: null,
      p_dedupe_key: null,
      p_signature_ok: false,
      p_payload: null,
    });
    log("[whatsapp-webhook] refused: bad_twilio_signature");
    return json(401, { ok: false, code: "bad_signature", message: "Signature is not valid." });
  }
  const statusEvent = !!fields.MessageStatus && fields.MessageStatus.toLowerCase() !== "received";
  const sid = fields.MessageSid ?? "";
  const rec = await deps.rpc("provider_webhook_record", {
    p_provider: "whatsapp",
    p_event_type: statusEvent ? "twilio_status" : "twilio_message",
    p_dedupe_key: `twilio:${sid}:${statusEvent ? fields.MessageStatus : "in"}`,
    p_signature_ok: true,
    p_payload: fields,
  });
  if (rec.error) {
    log(`[whatsapp-webhook] store failed: ${rec.error.message ?? "unknown"}`);
    return json(500, { ok: false, code: "store_failed", message: "Could not store the event. Twilio will retry." });
  }
  const stored = rec.data as { id: number | null; duplicate: boolean };
  if (stored.duplicate) return twimlOk();
  const errors: string[] = [];
  if (statusEvent) {
    const st = mapTwilioStatus(fields);
    if (st) {
      const r = await deps.rpc("whatsapp_status_update", { p_wamid: st.sid, p_status: st.status, p_error: st.error });
      if (r.error) errors.push(r.error.message ?? "status");
    }
  } else {
    const mapped = mapTwilioInbound(fields);
    if (mapped) {
      const r = await deps.rpc("whatsapp_ingest_message", { p: mapped });
      if (r.error) errors.push(r.error.message ?? "ingest");
      else {
        const out = obj(r.data);
        if (mapped.media_ref && deps.saveMedia && typeof out.message_id === "string") {
          try {
            const path = await deps.saveMedia(String(mapped.media_ref), out.message_id);
            if (path) {
              await deps.rpc("whatsapp_media_set", { p_message: out.message_id, p_path: path });
              await keepSetupReply(out.message_id, deps);
            }
          } catch (e) {
            log(`[whatsapp-webhook] media copy failed for message ${out.message_id}: ${String((e as Error).message).slice(0, 80)}`);
          }
        }
      }
    }
  }
  await deps.rpc("provider_webhook_done", { p_id: stored.id, p_error: errors.length ? errors.join("; ").slice(0, 400) : null });
  if (errors.length) log(`[whatsapp-webhook] event ${stored.id}: ${errors.length} part(s) failed`);
  return twimlOk();
}

/**
 * #4847 B2: a stored WhatsApp photo or file on a card with an open setup request also goes to that host's library
 * under To sort (setup_reply_whatsapp says where; nothing when there is no open request).
 */
export async function keepSetupReply(
  messageId: string,
  deps: Pick<WhatsAppWebhookDeps, "rpc" | "copyObject">,
): Promise<boolean> {
  if (!deps.copyObject) return false;
  const r = await deps.rpc("setup_reply_whatsapp", { p_message: messageId });
  const f = obj(r.data);
  if (r.error || typeof f.file_id !== "string") return false;
  const ok = await deps.copyObject(
    String(f.from_bucket),
    String(f.from_path),
    String(f.bucket),
    String(f.path),
  );
  if (!ok) return false;
  const done = await deps.rpc("setup_reply_file_done", { p_file: f.file_id });
  return !done.error && done.data === true;
}

type Obj = Record<string, unknown>;
const obj = (
  v: unknown,
): Obj => (v && typeof v === "object" && !Array.isArray(v) ? v as Obj : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const e164 = (raw: unknown): string | null => {
  const d = String(raw ?? "").replace(/[^0-9]/g, "");
  return d.length >= 6 && d.length <= 16 ? "+" + d : null;
};

/** One Cloud API message → the ingest shape. */
export function mapMessage(m: Obj, contacts: unknown[]): Obj | null {
  const from = e164(m.from);
  if (!from || typeof m.id !== "string") return null;
  const type = String(m.type ?? "text");
  const name =
    obj(obj(arr(contacts).find((c) => obj(c).wa_id === m.from)).profile).name;
  let kind = "system", body: string | null = null, media: string | null = null;
  if (type === "text") {
    kind = "text";
    body = String(obj(m.text).body ?? "");
  } else if (
    ["image", "document", "audio", "video", "sticker"].includes(type)
  ) {
    const part = obj(m[type]);
    kind = type === "sticker" ? "image" : type;
    media = typeof part.id === "string" ? part.id : null;
    body = typeof part.caption === "string"
      ? part.caption
      : (typeof part.filename === "string" ? part.filename : null);
  } else if (type === "button") {
    kind = "text";
    body = String(obj(m.button).text ?? "");
  } else if (type === "interactive") {
    const i = obj(m.interactive);
    kind = "text";
    body = String(obj(i.button_reply).title ?? obj(i.list_reply).title ?? "");
  } else body = `(${type} message)`;
  const ts = Number(m.timestamp);
  return {
    wamid: m.id,
    from,
    name: typeof name === "string" ? name : null,
    kind,
    body,
    media_ref: media,
    occurred_at: Number.isFinite(ts) && ts > 0
      ? new Date(ts * 1000).toISOString()
      : null,
  };
}

export async function handleWhatsAppWebhook(
  req: Request,
  deps: WhatsAppWebhookDeps,
): Promise<Response> {
  const log = deps.log ?? ((l: string) => console.log(l));
  const url = new URL(req.url);
  if (req.method === "GET") {
    const want = await deps.verifyToken();
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token") ?? "";
    const challenge = url.searchParams.get("hub.challenge") ?? "";
    if (mode === "subscribe" && want && safeEqual(want, token)) {
      return new Response(challenge, {
        status: 200,
        headers: { "content-type": "text/plain" },
      });
    }
    return json(403, {
      ok: false,
      code: "verify_failed",
      message: "Verify token does not match.",
    });
  }
  if (
    req.method === "POST" &&
    (url.searchParams.get("provider") === "twilio" ||
      (req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded"))
  ) {
    return await handleTwilioWebhook(req, deps);
  }
  if (req.method !== "POST") {
    return json(405, {
      ok: false,
      code: "method",
      message: "GET or POST only.",
    });
  }
  const secret = deps.appSecret();
  if (!secret) return keysMissingResponse("whatsapp_app_secret");

  const raw = new Uint8Array(await req.arrayBuffer());
  const sig = (req.headers.get("x-hub-signature-256") ?? "").trim();
  let ok = false;
  if (sig.toLowerCase().startsWith("sha256=")) {
    ok = safeEqual(
      await hmacSha256Hex(secret, raw),
      sig.slice(7).toLowerCase(),
    );
  }
  if (!ok) {
    await deps.rpc("provider_webhook_record", {
      p_provider: "whatsapp",
      p_event_type: null,
      p_dedupe_key: null,
      p_signature_ok: false,
      p_payload: null,
    });
    log("[whatsapp-webhook] refused: bad_signature");
    return json(401, {
      ok: false,
      code: "bad_signature",
      message: "Signature is not valid.",
    });
  }
  let payload: Obj;
  try {
    payload = obj(JSON.parse(new TextDecoder().decode(raw)));
  } catch {
    return json(400, {
      ok: false,
      code: "bad_json",
      message: "The body is not JSON.",
    });
  }
  const rec = await deps.rpc("provider_webhook_record", {
    p_provider: "whatsapp",
    p_event_type: String(
      obj(arr(obj(arr(payload.entry)[0]).changes)[0]).field ?? "unknown",
    ),
    p_dedupe_key: "sha256:" + await sha256Hex(raw),
    p_signature_ok: true,
    p_payload: payload,
  });
  if (rec.error) {
    log(`[whatsapp-webhook] store failed: ${rec.error.message ?? "unknown"}`);
    return json(500, {
      ok: false,
      code: "store_failed",
      message: "Could not store the event. Meta will retry.",
    });
  }
  const stored = rec.data as { id: number | null; duplicate: boolean };
  if (stored.duplicate) return json(200, { ok: true, duplicate: true });

  const errors: string[] = [];
  let messages = 0, statuses = 0, calls = 0;
  for (const entry of arr(payload.entry)) {
    for (const change of arr(obj(entry).changes)) {
      const field = String(obj(change).field ?? "");
      const value = obj(obj(change).value);
      if (field === "messages") {
        for (const m of arr(value.messages)) {
          const mapped = mapMessage(obj(m), arr(value.contacts));
          if (!mapped) continue;
          const r = await deps.rpc("whatsapp_ingest_message", { p: mapped });
          if (r.error) {
            errors.push(r.error.message ?? "ingest");
            continue;
          }
          messages++;
          const out = obj(r.data);
          if (
            mapped.media_ref && deps.saveMedia &&
            typeof out.message_id === "string"
          ) {
            try {
              const path = await deps.saveMedia(
                String(mapped.media_ref),
                out.message_id,
              );
              if (path) {
                await deps.rpc("whatsapp_media_set", {
                  p_message: out.message_id,
                  p_path: path,
                });
                await keepSetupReply(out.message_id, deps);
              }
            } catch (e) {
              log(
                `[whatsapp-webhook] media copy failed for message ${out.message_id}: ${
                  String((e as Error).message).slice(0, 80)
                }`,
              );
            }
          }
        }
        for (const s of arr(value.statuses)) {
          const st = obj(s);
          const e = obj(arr(st.errors)[0]);
          const reason = e.code
            ? `${String(e.title ?? e.message ?? "Not sent")} (${e.code})`
            : null;
          const r = await deps.rpc("whatsapp_status_update", {
            p_wamid: st.id,
            p_status: st.status,
            p_error: reason,
          });
          if (r.error) errors.push(r.error.message ?? "status");
          else statuses++;
        }
      } else if (field === "calls") {
        for (const c of arr(value.calls)) {
          const call = obj(c);
          const event = String(call.event ?? "");
          if (event !== "connect" && event !== "terminate") continue;
          const r = await deps.rpc("whatsapp_call_event", {
            p: {
              event,
              call_id: call.id,
              from: e164(call.from),
              sdp: obj(call.session).sdp ?? null,
              duration: call.duration ?? null,
              at: call.timestamp
                ? new Date(Number(call.timestamp) * 1000).toISOString()
                : null,
            },
          });
          if (r.error) errors.push(r.error.message ?? "call");
          else calls++;
        }
      }
    }
  }
  await deps.rpc("provider_webhook_done", {
    p_id: stored.id,
    p_error: errors.length ? errors.join("; ").slice(0, 400) : null,
  });
  if (errors.length) {
    log(
      `[whatsapp-webhook] event ${stored.id}: ${errors.length} part(s) failed`,
    );
  }
  // 200 even when a part failed: the event is stored with its error for Health; a 5xx would make
  // Meta re-send parts that already went in.
  return json(200, { ok: errors.length === 0, messages, statuses, calls });
}
