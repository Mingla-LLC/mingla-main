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
// #4847 M48 two lines: every event names its line (Twilio's To, Meta's value.metadata.phone_number_id) and
// whatsapp_ingest_message files it on that line's chat; a number on no line is counted as unknown_line (the raw
// event stays stored) and never filed on Mingla US. Coexistence (Mingla Nigeria, the number kept in the WhatsApp
// Business app) adds three webhook fields, shaped as Meta documents them in "Onboard WhatsApp Business app users"
// (https://developers.facebook.com/docs/whatsapp/embedded-signup/custom-flows/onboarding-business-app-users):
//   smb_message_echoes  value.message_echoes[] {from (the business number), to (the contact), id, timestamp, type,
//                       <type>{...}}: a message typed on the phone, stored as an outbound 'phone' message.
//   history             value.history[] {metadata {phase, chunk_order, progress 0-100}, threads[] {id, context {wa_id},
//                       messages[] {from, id, timestamp, type, <type>, history_context {status}}}}; a message is ours
//                       when from is the business number (metadata.display_phone_number). A declined share arrives
//                       as history[].errors[] (code 2593109). Stored as imported 'history' messages.
//   smb_app_state_sync  value.state_sync[] (contacts added or removed on the phone): only the raw event is kept.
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
      else if (isUnknownLine(r.data)) {
        log(`[whatsapp-webhook] event ${stored.id}: sent to a number on no WhatsApp line`);
        errors.push("unknown_line");
      } else {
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

/** #4847 M48: whatsapp_ingest_message refused the event because its number is on no line. */
export const isUnknownLine = (data: unknown): boolean =>
  obj(data).ok === false && obj(data).reason === "unknown_line";

/** One Cloud API message → the ingest shape. */
export function mapMessage(m: Obj, contacts: unknown[]): Obj | null {
  const from = e164(m.from);
  if (!from || typeof m.id !== "string") return null;
  const name =
    obj(obj(arr(contacts).find((c) => obj(c).wa_id === m.from)).profile).name;
  const { kind, body, media } = messageContent(m);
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

/**
 * #4847 M48: one smb_message_echoes item (a message typed in the WhatsApp Business app on the line's phone):
 * {from: the business number, to: the contact, id, timestamp, type, <type>}. Without `to` (a contact known only by
 * a business-scoped user id) there is no chat to file it on: null.
 */
export function mapEcho(e: Obj, phoneNumberId: string | null): Obj | null {
  const contact = e164(e.to);
  if (!contact || typeof e.id !== "string") return null;
  const { kind, body, media } = messageContent(e);
  const ts = Number(e.timestamp);
  return {
    wamid: e.id,
    source: "phone",
    from: e164(e.from) ?? contact,
    contact,
    phone_number_id: phoneNumberId,
    kind,
    body,
    media_ref: media,
    occurred_at: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000).toISOString() : null,
  };
}

/**
 * #4847 M48: the messages of one history item (Meta's one-time history sync), in the ingest shape. The chat is the
 * thread's context.wa_id (else its id); a message is ours when `from` is the business number, or when it names no
 * sender at all (from_user_id is only set on the contact's messages).
 */
export function mapHistory(h: Obj, phoneNumberId: string | null, businessNumber: string | null): Obj[] {
  const out: Obj[] = [];
  for (const th of arr(h.threads)) {
    const thread = obj(th);
    const contact = e164(obj(thread.context).wa_id ?? thread.id);
    if (!contact) continue;
    for (const raw of arr(thread.messages)) {
      const m = obj(raw);
      if (typeof m.id !== "string") continue;
      const from = e164(m.from);
      const ours = (from !== null && from === businessNumber) || (from === null && !m.from_user_id);
      const content = m.type === "media_placeholder"
        ? { kind: "system", body: "A photo or file (not shared in the history)", media: null }
        : messageContent(m);
      const ts = Number(m.timestamp);
      out.push({
        wamid: m.id,
        source: "history",
        direction: ours ? "outbound" : "inbound",
        from: from ?? (ours ? businessNumber : contact),
        contact,
        phone_number_id: phoneNumberId,
        kind: content.kind,
        body: content.body,
        media_ref: content.media,
        occurred_at: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000).toISOString() : null,
      });
    }
  }
  return out;
}

/** The kind, words and media id of a Cloud API message (inbound, echo or history). */
function messageContent(m: Obj): { kind: string; body: string | null; media: string | null } {
  const type = String(m.type ?? "text");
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
  return { kind, body, media };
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
  let messages = 0, statuses = 0, calls = 0, echoes = 0, history = 0, unknownLine = 0;
  for (const entry of arr(payload.entry)) {
    for (const change of arr(obj(entry).changes)) {
      const field = String(obj(change).field ?? "");
      const value = obj(obj(change).value);
      // #4847 M48: the line this event is for.
      const meta = obj(value.metadata);
      const phoneNumberId = typeof meta.phone_number_id === "string" && meta.phone_number_id
        ? meta.phone_number_id
        : null;
      const ingest = async (p: Obj): Promise<Obj | null> => {
        const r = await deps.rpc("whatsapp_ingest_message", { p });
        if (r.error) {
          errors.push(r.error.message ?? "ingest");
          return null;
        }
        if (isUnknownLine(r.data)) {
          unknownLine++;
          return null;
        }
        return obj(r.data);
      };
      if (field === "smb_message_echoes") {
        for (const e of arr(value.message_echoes)) {
          const mapped = mapEcho(obj(e), phoneNumberId);
          if (!mapped) continue;
          const out = await ingest(mapped);
          if (!out) continue;
          echoes++;
          if (mapped.media_ref && deps.saveMedia && typeof out.message_id === "string" && out.duplicate !== true) {
            try {
              const path = await deps.saveMedia(String(mapped.media_ref), out.message_id);
              if (path) await deps.rpc("whatsapp_media_set", { p_message: out.message_id, p_path: path });
            } catch (err) {
              log(`[whatsapp-webhook] media copy failed for message ${out.message_id}: ${String((err as Error).message).slice(0, 80)}`);
            }
          }
        }
      } else if (field === "history") {
        const business = e164(meta.display_phone_number);
        for (const item of arr(value.history)) {
          const h = obj(item);
          if (arr(h.errors).length) {
            // The phone's owner declined to share history (code 2593109): nothing to import.
            log(`[whatsapp-webhook] event ${stored.id}: history not shared (${String(obj(arr(h.errors)[0]).code ?? "")})`);
            continue;
          }
          for (const mapped of mapHistory(h, phoneNumberId, business)) {
            const out = await ingest(mapped);
            if (out && out.duplicate !== true) history++;
          }
          const progress = Number(obj(h.metadata).progress);
          if (Number.isFinite(progress)) {
            const r = await deps.rpc("whatsapp_line_history_progress", {
              p: { phone_number_id: phoneNumberId },
              p_progress: Math.round(progress),
            });
            if (r.error) errors.push(r.error.message ?? "history_progress");
          }
        }
      } else if (field === "smb_app_state_sync") {
        // Contacts added or removed on the phone: the raw event is stored above; nothing else is kept.
        continue;
      } else if (field === "messages") {
        for (const m of arr(value.messages)) {
          const base = mapMessage(obj(m), arr(value.contacts));
          if (!base) continue;
          const mapped: Obj = { ...base, phone_number_id: phoneNumberId };
          const out = await ingest(mapped);
          if (!out) continue;
          messages++;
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
              phone_number_id: phoneNumberId,
              duration: call.duration ?? null,
              at: call.timestamp
                ? new Date(Number(call.timestamp) * 1000).toISOString()
                : null,
            },
          });
          if (r.error) errors.push(r.error.message ?? "call");
          else if (isUnknownLine(r.data)) unknownLine++;
          else calls++;
        }
      }
    }
  }
  const problems = unknownLine ? [...errors, `unknown_line x${unknownLine}`] : errors;
  await deps.rpc("provider_webhook_done", {
    p_id: stored.id,
    p_error: problems.length ? problems.join("; ").slice(0, 400) : null,
  });
  if (errors.length) {
    log(
      `[whatsapp-webhook] event ${stored.id}: ${errors.length} part(s) failed`,
    );
  }
  if (unknownLine) {
    log(`[whatsapp-webhook] event ${stored.id}: ${unknownLine} part(s) for a number on no WhatsApp line`);
  }
  // 200 even when a part failed: the event is stored with its error for Health; a 5xx would make
  // Meta re-send parts that already went in.
  return json(200, { ok: errors.length === 0, messages, statuses, calls, echoes, history, unknown_line: unknownLine });
}
