// #4847 E8 whatsapp-send — messages from Admin through the Mingla number (S30.4, S39.5 to S39.7, S40).
// Invariant I-WHATSAPP-24H-WINDOW-SERVER (#4847): nothing goes to Meta until the
//   database's whatsapp_send_check says yes: text and media only inside 24 h of the person's last
//   message, templates outside it, nothing after STOP or on a Do not contact card.
//
// Actions (a signed-in teammate; the database checks the Hosts and creators area as them):
//   send       {thread_id, kind: text|template, body?, template?: {name, language, params[]}}
//              text is signed with the sender's name; Meta's answer (or its reason) is stored.
//   media_url  {message_id} a 5-minute link to a stored photo or file.
//   call       {call_id, step: answer|decline|accept|end, sdp?} answer takes the ring (first wins)
//              and returns Meta's offer; accept sends the browser's answer (pre_accept, then
//              accept); recording starts in the browser only after the announcement (S40.4).
// A Meta auth error (401, or error code 190) marks WhatsApp disconnected for the banner (S31.21).
// Twilio route (ops_settings 'whatsapp'.provider = "twilio"): text and Content templates go through
// Twilio's Messages API from 'whatsapp'.from_e164 with the account's Twilio keys; a template is named
// by its Content SID (HX…), its params fill {{1}}, {{2}}…; calls stay on the Meta route.
import { keysMissingResponse } from "../_shared/outreachKeys.ts";
import { isContentSid, twilioSend, type TwilioCreds, type WhatsAppConfig } from "../_shared/twilioWhatsApp.ts";
import { fetchWithTimeout, json } from "../_shared/outreachHttp.ts";
import { checkRecipients } from "../_shared/sendGuard.ts";

export type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message?: string } | null }>;
export const GRAPH = "https://graph.facebook.com/v21.0";

export interface SendDeps {
  token: () => string | null;
  phoneNumberId: () => Promise<string | null>;
  rpc: Rpc; // service role
  userRpc: (authorization: string) => Rpc; // as the caller
  sign: (
    bucket: string,
    path: string,
    seconds: number,
  ) => Promise<string | null>;
  fetcher?: typeof fetch;
  log?: (line: string) => void;
  /** The env the test send lock reads (MINGLA_SEND_ALLOWLIST); defaults to Deno.env. */
  env?: (name: string) => string | undefined;
  /** The WhatsApp settings row (provider, from_e164); absent means the Meta route. */
  config?: () => Promise<WhatsAppConfig>;
  /** Twilio's account keys, for the Twilio route. */
  twilio?: () => TwilioCreds | null;
  /** Where Twilio posts delivery states (the whatsapp-webhook function). */
  statusCallback?: string | null;
}

const refusal = (m: string) => ({
  code: m.split(":")[0] || "refused",
  message: m.split(":").slice(1).join(":").trim() || m,
});

export async function handleWhatsAppSend(
  req: Request,
  deps: SendDeps,
): Promise<Response> {
  const log = deps.log ?? ((l: string) => console.log(l));
  if (req.method !== "POST") {
    return json(405, { ok: false, code: "method", message: "POST only." });
  }
  const auth = req.headers.get("authorization");
  if (!auth) {
    return json(401, { ok: false, code: "sign_in", message: "Sign in first." });
  }
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { ok: false, code: "bad_json", message: "Send JSON." });
  }
  const as = deps.userRpc(auth);
  const me = await as("outreach_whoami", {});
  if (me.error) {
    return json(403, {
      ok: false,
      ...refusal(me.error.message ?? "forbidden: No access."),
    });
  }
  const who = me.data as { email: string; name: string };

  if (body.action === "media_url") {
    const r = await as("whatsapp_media_access", { p_message: body.message_id });
    if (r.error) {
      return json(404, {
        ok: false,
        ...refusal(r.error.message ?? "no_media: Not found."),
      });
    }
    const { bucket, path } = r.data as { bucket: string; path: string };
    const url = await deps.sign(bucket, path, 300);
    return url ? json(200, { ok: true, url, expires_in: 300 }) : json(502, {
      ok: false,
      code: "sign_failed",
      message: "Could not open the file.",
    });
  }

  // #4847 M48: no line can send while neither route has its keys, so say that before any chat is read.
  if (body.action === "send" && !deps.token() && !(deps.twilio?.() ?? null)) {
    return keysMissingResponse("whatsapp_system_user_token");
  }

  const fetcher = deps.fetcher ?? fetch;
  // A Meta call from one phone number id; a refused token marks that line (or, with no line, all of WhatsApp)
  // disconnected for the banner.
  const graphAt = async (phoneId: string, token: string, path: string, payload: unknown, lineKey: string | null) => {
    const res = await fetchWithTimeout(fetcher, `${GRAPH}/${phoneId}/${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    const out = await res.json().catch(() => ({})) as {
      messages?: { id: string }[];
      error?: { code?: number; message?: string; error_user_msg?: string };
    };
    if (res.status === 401 || out.error?.code === 190) {
      await deps.rpc(
        "whatsapp_set_connection",
        lineKey
          ? { p_ok: false, p_reason: "Meta refused the token.", p_line_key: lineKey }
          : { p_ok: false, p_reason: "Meta refused the token." },
      );
    }
    return { ok: res.ok && !out.error, out, status: res.status };
  };

  if (body.action === "send") {
    const kind = body.kind === "template"
      ? "template"
      : body.kind === "image" || body.kind === "document"
      ? body.kind
      : "text";
    // The thread read runs as the caller: it refuses anyone outside the Hosts and creators area.
    const t = await as("whatsapp_thread", { p_thread: body.thread_id });
    if (t.error) {
      return json(404, {
        ok: false,
        ...refusal(t.error.message ?? "not_found: Chat not found."),
      });
    }
    // #4847 M48: the check knows the chat's line, and whether this sender may send as it.
    const check = await deps.rpc("whatsapp_send_check", {
      p_thread: body.thread_id,
      p_kind: kind,
      p_sender: who.email,
    });
    const c = (check.data ?? {}) as SendCheck;
    if (check.error || !c.ok) {
      return json(409, {
        ok: false,
        code: c.code ?? "refused",
        message: c.message ?? check.error?.message ?? "Not allowed.",
      });
    }
    // #4847 test send lock: nothing goes to Meta for a number off the allowlist.
    const guard = checkRecipients([c.wa_e164], {
      env: deps.env,
      channel: "whatsapp",
      log,
    });
    if (!guard.ok) {
      return json(403, { ok: false, code: guard.code, message: guard.message });
    }
    const cfg = deps.config ? await deps.config() : { provider: "meta" as const, from_e164: null, phone_number_id: null };
    const route = sendRoute(c, cfg);
    let text: string | null = null, tplName: string | null = null;
    const tpl = (body.template ?? {}) as { name?: string; language?: string; params?: string[] };
    const media = (body.media ?? {}) as { link?: string; filename?: string; caption?: string };
    if (kind === "text") {
      const raw = String(body.body ?? "").trim();
      if (raw.length < 1 || raw.length > 4000) {
        return json(400, {
          ok: false,
          code: "bad_text",
          message: "Write a message (up to 4,000 characters).",
        });
      }
      text = `${raw}\n\n${who.name}`;
    } else if (kind === "template") {
      if (!tpl.name || (!tpl.language && route.provider !== "twilio")) {
        return json(400, {
          ok: false,
          code: "bad_template",
          message: "Pick a template.",
        });
      }
      tplName = tpl.name;
      text = (tpl.params ?? []).join(" · ") || null;
    } else {
      if (!media.link || !/^https:\/\//.test(media.link)) {
        return json(400, { ok: false, code: "bad_media", message: "Add the photo or file first." });
      }
      text = media.caption?.slice(0, 1000) || media.filename?.slice(0, 200) || null;
    }
    const record = async (wamid: string | null, sentOk: boolean, error: string | null) =>
      await deps.rpc("whatsapp_record_outbound", {
        p_thread: body.thread_id,
        p_kind: kind,
        p_body: text,
        p_template: tplName,
        p_wamid: wamid,
        p_sender: who.email,
        p_status: sentOk ? "sent" : "failed",
        p_error: error,
      });

    if (route.provider === "twilio") {
      const creds = deps.twilio?.() ?? null;
      if (!creds) {
        return json(503, { ok: false, code: "keys_missing", message: "Twilio isn't set up on the server yet." });
      }
      if (!route.from_e164) {
        return json(503, { ok: false, code: "not_set_up", message: "Set the WhatsApp number to send from in settings first." });
      }
      if (kind === "template" && !isContentSid(tpl.name)) {
        return json(400, { ok: false, code: "bad_template", message: "Pick a Twilio template (its Content SID starts with HX)." });
      }
      const tw = await twilioSend({
        creds,
        from: route.from_e164,
        to: c.wa_e164!,
        body: kind === "text" ? text! : kind === "template" ? undefined : (media.caption ?? ""),
        mediaUrl: kind === "image" || kind === "document" ? media.link : undefined,
        contentSid: kind === "template" ? tpl.name : undefined,
        variables: kind === "template" ? (tpl.params ?? []).map(String) : undefined,
        statusCallback: deps.statusCallback ?? null,
        fetcher: deps.fetcher,
      });
      await record(tw.sid, tw.ok, tw.ok ? null : `${tw.reason}${tw.code ? ` (${tw.code})` : ""}`);
      if (!tw.ok) {
        log(`[whatsapp-send] Twilio refused a send for a thread: ${tw.status}`);
        return json(502, { ok: false, code: "twilio_refused", message: `Not sent: ${tw.reason}` });
      }
      return json(200, { ok: true, wamid: tw.sid, line_key: route.line_key });
    }

    const token = deps.token();
    if (!token) return keysMissingResponse("whatsapp_system_user_token");
    const phoneId = route.phone_number_id ?? await deps.phoneNumberId();
    if (!phoneId) {
      return json(503, {
        ok: false,
        code: "not_set_up",
        message: "Set the WhatsApp phone number id in settings first.",
      });
    }
    const payload = metaMessagePayload(c.wa_e164!, kind === "text"
      ? { kind: "text", text: text! }
      : kind === "template"
      ? { kind: "template", name: tpl.name!, language: tpl.language!, params: tpl.params ?? [] }
      : { kind, link: media.link!, filename: media.filename, caption: media.caption });
    const sent = await graphAt(phoneId, token, "messages", payload, route.line_key);
    const wamid = sent.out.messages?.[0]?.id ?? null;
    const reason = sent.ok
      ? null
      : (sent.out.error?.error_user_msg ?? sent.out.error?.message ??
        `Meta ${sent.status}`);
    await record(wamid, sent.ok, reason ? `${reason}${sent.out.error?.code ? ` (${sent.out.error.code})` : ""}` : null);
    if (!sent.ok) {
      log(`[whatsapp-send] Meta refused a send for a thread: ${sent.status}`);
      return json(502, {
        ok: false,
        code: "meta_refused",
        message: `Not sent: ${reason}`,
      });
    }
    return json(200, { ok: true, wamid, line_key: route.line_key });
  }

  // Calls stay on the Meta route (the Mingla number set in ops_settings).
  const token = deps.token();
  if (!token) return keysMissingResponse("whatsapp_system_user_token");
  const phoneId = await deps.phoneNumberId();
  if (!phoneId) {
    return json(503, {
      ok: false,
      code: "not_set_up",
      message: "Set the WhatsApp phone number id in settings first.",
    });
  }
  const graph = (path: string, payload: unknown) => graphAt(phoneId, token, path, payload, null);
  if (body.action === "call") {
    const step = String(body.step ?? "");
    if (step === "answer" || step === "decline") {
      const r = await as("whatsapp_call_take", {
        p_call_id: body.call_id,
        p_action: step,
      });
      if (r.error) {
        return json(409, {
          ok: false,
          ...refusal(r.error.message ?? "taken: Someone else answered."),
        });
      }
      if (step === "decline") return json(200, { ok: true });
      return json(200, { ok: true, ...(r.data as Record<string, unknown>) });
    }
    if (step === "accept") {
      const sdp = String(body.sdp ?? "");
      if (!sdp.startsWith("v=0")) {
        return json(400, {
          ok: false,
          code: "bad_sdp",
          message: "The browser's answer is missing.",
        });
      }
      for (const action of ["pre_accept", "accept"]) {
        const r = await graph("calls", {
          messaging_product: "whatsapp",
          call_id: body.call_id,
          action,
          session: { sdp_type: "answer", sdp },
        });
        if (!r.ok) {
          return json(502, {
            ok: false,
            code: "meta_refused",
            message: `Could not connect the call (${action}).`,
          });
        }
      }
      return json(200, { ok: true });
    }
    if (step === "end") {
      await graph("calls", {
        messaging_product: "whatsapp",
        call_id: body.call_id,
        action: "terminate",
      });
      return json(200, { ok: true });
    }
    return json(400, {
      ok: false,
      code: "bad_step",
      message: "answer, decline, accept or end.",
    });
  }
  return json(400, {
    ok: false,
    code: "bad_action",
    message: "send, media_url or call.",
  });
}

/** #4847 M48: what whatsapp_send_check says about the chat and its line. */
export interface SendCheck {
  ok?: boolean;
  code?: string;
  message?: string;
  wa_e164?: string;
  line_key?: string;
  provider?: string;
  from_e164?: string | null;
  phone_number_id?: string | null;
}

/** The route for a send: the line's provider and ids from the check; ops_settings fills what the check leaves out. */
export function sendRoute(c: SendCheck, cfg: WhatsAppConfig): {
  provider: "twilio" | "meta";
  from_e164: string | null;
  phone_number_id: string | null;
  line_key: string | null;
} {
  const provider = c.provider === "twilio" || c.provider === "meta" ? c.provider : cfg.provider;
  return {
    provider,
    from_e164: c.from_e164 ?? (provider === cfg.provider ? cfg.from_e164 : null),
    phone_number_id: c.phone_number_id ?? null,
    line_key: c.line_key ?? null,
  };
}

export type MetaMessage =
  | { kind: "text"; text: string }
  | { kind: "template"; name: string; language: string; params: string[] }
  | { kind: "image" | "document"; link: string; filename?: string; caption?: string };

/**
 * #4847 M48: the Cloud API body for POST /{phone_number_id}/messages (text, an approved template with body
 * parameters, or a photo or file by link). `to` is E.164; Meta takes the digits.
 */
export function metaMessagePayload(to: string, m: MetaMessage): Record<string, unknown> {
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to: to.replace(/^\+/, "") };
  if (m.kind === "text") return { ...base, type: "text", text: { body: m.text, preview_url: false } };
  if (m.kind === "template") {
    return {
      ...base,
      type: "template",
      template: {
        name: m.name,
        language: { code: m.language },
        components: m.params.length
          ? [{ type: "body", parameters: m.params.map((p) => ({ type: "text", text: String(p).slice(0, 1000) })) }]
          : [],
      },
    };
  }
  const part: Record<string, unknown> = { link: m.link };
  if (m.caption) part.caption = m.caption.slice(0, 1000);
  if (m.kind === "document" && m.filename) part.filename = m.filename.slice(0, 200);
  return { ...base, type: m.kind, [m.kind]: part };
}
