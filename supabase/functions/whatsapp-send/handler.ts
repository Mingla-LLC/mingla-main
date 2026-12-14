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

  const cfg = deps.config ? await deps.config() : { provider: "meta" as const, from_e164: null, phone_number_id: null };
  const viaTwilio = cfg.provider === "twilio" && body.action === "send";
  const creds = viaTwilio ? (deps.twilio?.() ?? null) : null;
  if (viaTwilio && !creds) {
    return json(503, { ok: false, code: "keys_missing", message: "Twilio isn't set up on the server yet." });
  }
  if (viaTwilio && !cfg.from_e164) {
    return json(503, { ok: false, code: "not_set_up", message: "Set the WhatsApp number to send from in settings first." });
  }
  const token = viaTwilio ? "" : deps.token();
  if (!viaTwilio && !token) return keysMissingResponse("whatsapp_system_user_token");
  const phoneId = viaTwilio ? "" : await deps.phoneNumberId();
  if (!viaTwilio && !phoneId) {
    return json(503, {
      ok: false,
      code: "not_set_up",
      message: "Set the WhatsApp phone number id in settings first.",
    });
  }
  const fetcher = deps.fetcher ?? fetch;
  const graph = async (path: string, payload: unknown) => {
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
      await deps.rpc("whatsapp_set_connection", {
        p_ok: false,
        p_reason: "Meta refused the token.",
      });
    }
    return { ok: res.ok && !out.error, out, status: res.status };
  };

  if (body.action === "send") {
    const kind = body.kind === "template" ? "template" : "text";
    // The thread read runs as the caller: it refuses anyone outside the Hosts and creators area.
    const t = await as("whatsapp_thread", { p_thread: body.thread_id });
    if (t.error) {
      return json(404, {
        ok: false,
        ...refusal(t.error.message ?? "not_found: Chat not found."),
      });
    }
    const check = await deps.rpc("whatsapp_send_check", {
      p_thread: body.thread_id,
      p_kind: kind,
    });
    const c = (check.data ?? {}) as {
      ok?: boolean;
      code?: string;
      message?: string;
      wa_e164?: string;
    };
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
    let payload: Record<string, unknown>,
      text: string | null = null,
      tplName: string | null = null;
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
      payload = {
        messaging_product: "whatsapp",
        to: c.wa_e164!.slice(1),
        type: "text",
        text: { body: text, preview_url: false },
      };
    } else {
      const tpl = (body.template ?? {}) as {
        name?: string;
        language?: string;
        params?: string[];
      };
      if (!tpl.name || (!tpl.language && !viaTwilio)) {
        return json(400, {
          ok: false,
          code: "bad_template",
          message: "Pick a template.",
        });
      }
      tplName = tpl.name;
      text = (tpl.params ?? []).join(" · ") || null;
      payload = {
        messaging_product: "whatsapp",
        to: c.wa_e164!.slice(1),
        type: "template",
        template: {
          name: tpl.name,
          language: { code: tpl.language },
          components: tpl.params?.length
            ? [{
              type: "body",
              parameters: tpl.params.map((p) => ({
                type: "text",
                text: String(p).slice(0, 1000),
              })),
            }]
            : [],
        },
      };
    }
    if (viaTwilio) {
      const tpl = (body.template ?? {}) as { name?: string; params?: string[] };
      if (kind === "template" && !isContentSid(tpl.name)) {
        return json(400, { ok: false, code: "bad_template", message: "Pick a Twilio template (its Content SID starts with HX)." });
      }
      const tw = await twilioSend({
        creds: creds!,
        from: cfg.from_e164!,
        to: c.wa_e164!,
        body: kind === "text" ? text! : undefined,
        contentSid: kind === "template" ? tpl.name : undefined,
        variables: kind === "template" ? (tpl.params ?? []).map(String) : undefined,
        statusCallback: deps.statusCallback ?? null,
        fetcher: deps.fetcher,
      });
      await deps.rpc("whatsapp_record_outbound", {
        p_thread: body.thread_id,
        p_kind: kind,
        p_body: text,
        p_template: tplName,
        p_wamid: tw.sid,
        p_sender: who.email,
        p_status: tw.ok ? "sent" : "failed",
        p_error: tw.ok ? null : `${tw.reason}${tw.code ? ` (${tw.code})` : ""}`,
      });
      if (!tw.ok) {
        log(`[whatsapp-send] Twilio refused a send for a thread: ${tw.status}`);
        return json(502, { ok: false, code: "twilio_refused", message: `Not sent: ${tw.reason}` });
      }
      return json(200, { ok: true, wamid: tw.sid });
    }
    const sent = await graph("messages", payload);
    const wamid = sent.out.messages?.[0]?.id ?? null;
    const reason = sent.ok
      ? null
      : (sent.out.error?.error_user_msg ?? sent.out.error?.message ??
        `Meta ${sent.status}`);
    await deps.rpc("whatsapp_record_outbound", {
      p_thread: body.thread_id,
      p_kind: kind,
      p_body: text,
      p_template: tplName,
      p_wamid: wamid,
      p_sender: who.email,
      p_status: sent.ok ? "sent" : "failed",
      p_error: reason
        ? `${reason}${sent.out.error?.code ? ` (${sent.out.error.code})` : ""}`
        : null,
    });
    if (!sent.ok) {
      log(`[whatsapp-send] Meta refused a send for a thread: ${sent.status}`);
      return json(502, {
        ok: false,
        code: "meta_refused",
        message: `Not sent: ${reason}`,
      });
    }
    return json(200, { ok: true, wamid });
  }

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
