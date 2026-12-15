// #4847 B2 setup-request — the setup request from the host card (spec Part 2 L, N; screens 11 to 13, 16).
//
// Actions (POST, a signed-in teammate; the database checks the Hosts and creators area as them):
//   preview  {record_id, pack_id?, off?, on?, channels?, from?}  exactly what would go: the email (house frame, the
//            server's render, blanks marked), the WhatsApp words, the channels and their blocked reasons, the From
//            choices. Nothing is made.
//   send     {record_id, pack_id, off?, on?, channels, from?, send_key}  makes the request (a new 12-character link;
//            the card's older link stops once it is sent), sends by email (Gmail as the chosen From, logged on the
//            card) and/or WhatsApp (the approved template when WhatsApp is live, else "Open in WhatsApp" with the
//            words written in, logged as sent by hand). The send key makes a second click the same send. A blank
//            token refuses the send. The test send lock (MINGLA_SEND_ALLOWLIST) is honoured before anything goes.
//   apply    {record_id, changes:[{field, value, file_id?}]}  Review and apply: a library file chosen for the logo or
//            cover is copied into the brand's public image bucket first; then setup_apply writes the ticked fields
//            (24-hour undo in the database).
//   #4847 M38: preview and send take `signature` (an address the person may send from, or "none"; nothing: the
//            From's own). The server reads it from Gmail (never HTML from the screen), puts it under the words, and
//            keeps the choice on the request so its reminders carry the same one.
//   #4847 M40: preview and send take the person's own words for this one email (the card Email sheet's "Setup
//            request" template, or the Send setup request sheet's composer): `subject`, `headline`, `before` and
//            `after` (rich_text blocks only, 40 blocks and 40,000 characters at most, the setup tokens; a blank or an
//            unknown token stops the send like the pack's own words). The pack version stays the source of the
//            button, the link, the checklist and the reminders (reminders keep the pack's reminder words). Send keeps
//            the overrides on the request (crm_upload_tokens.email_words); the email log keeps exactly what went.
//            Preview also returns the pack's own words (`words`), so the screen can load them and reset to them.
//   sweep    {}  the reminders due now (day 3 and day 7 by default), the day-10 call task and the expiry task. The
//            scheduled caller (outreach-runner) or a teammate (Work › Settings › Setup packs › Run reminders now).
import { checkRecipients } from "../_shared/sendGuard.ts";
import { sentHtml } from "../_shared/email/emailHtml.ts";
import {
  renderSetupEmail,
  type SetupTokenValues,
  setupWhatsAppText,
  type SetupWords,
  type SummaryLine,
  waMeUrl,
} from "../_shared/setupEmail.ts";
import {
  allowedFrom,
  buildMime,
  type GmailApi,
  GmailRefusal,
  mailbox,
  pickFrom,
  pickSignature,
  type SenderChoices,
  signatureFor,
} from "../admin-send-email/gmailSend.ts";

export type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message?: string } | null }>;

export interface SetupDeps {
  rpc: Rpc; // service role
  userRpc: (authorization: string) => Rpc; // as the caller
  gmail: GmailApi;
  /** Sends a Meta-approved template to a number (WhatsApp live only). */
  waTemplate?: (
    e164: string,
    template: string,
    language: string,
    params: string[],
    linkCode: string,
  ) => Promise<{ ok: boolean; reason?: string }>;
  /** Copies a stored object into another bucket (the brand's public image buckets). */
  copyObject: (
    fromBucket: string,
    fromPath: string,
    toBucket: string,
    toPath: string,
  ) => Promise<boolean>;
  publicUrl: (bucket: string, path: string) => string;
  isCron: (authorization: string | null) => Promise<boolean>;
  env?: (name: string) => string | undefined;
  newId: () => string;
  log?: (line: string) => void;
}

type Result = { status: number; json: Record<string, unknown> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function refusal(message: string | undefined, status = 409): Result {
  const m = (message ?? "").match(/^([a-z_]+):\s*([\s\S]*)$/);
  return {
    status: m
      ? (m[1] === "forbidden" ? 403 : m[1] === "not_found" ? 404 : status)
      : 502,
    json: m ? { error: m[1], message: m[2] } : {
      error: "failed",
      message: "Something went wrong on our side. Try again.",
    },
  };
}

interface Prepared {
  record: { id: string; name: string };
  tokens: SetupTokenValues & { email?: string; country?: string };
  to_email: string | null;
  pack: {
    id: string;
    label: string;
    icp: string | null;
    draft_only?: boolean;
    version: number | null;
  };
  version: number;
  items: Array<
    {
      key: string;
      label: string;
      section: string;
      kind: string;
      required: boolean;
      asked: boolean;
      off?: boolean;
      on_mingla: boolean;
    }
  >;
  email: SetupWords;
  whatsapp: {
    request_template: string;
    reminder_template: string;
    language: string;
  };
  channels: {
    email: { ok: boolean; code: string | null; why: string | null };
    whatsapp: {
      ok: boolean;
      manual: boolean;
      code: string | null;
      why: string | null;
      phone: string | null;
      live: boolean;
      template_state: string;
      price_usd: number | null;
    };
  };
  default_channels: string[];
}

const SECTION_WORDS: Record<string, string> = {
  page: "Your page",
  team: "Your team",
};
function offeringWords(icp: string | null): string {
  return icp === "event_organizer"
    ? "Your first event"
    : icp === "community_host"
    ? "Your first gathering"
    : icp === "experience_host"
    ? "Your first experience"
    : icp === "partner_org"
    ? "Working together"
    : "Your first offering";
}

/** The items the sheet's toggles leave asked (optional items on or off), and the email's section lines. */
export function askedItems(p: Prepared, off: string[], on: string[]) {
  return p.items.map((i) => {
    if (i.on_mingla) return { ...i, asked: false };
    if (i.kind === "pointer" || i.required) return { ...i, asked: true };
    const base = i.asked;
    return {
      ...i,
      asked: off.includes(i.key) ? false : on.includes(i.key) ? true : base,
    };
  });
}
export function summaryOf(
  items: ReturnType<typeof askedItems>,
  icp: string | null,
): SummaryLine[] {
  const order = ["page", "offering", "team"];
  return order.map((s) => ({
    label: s === "offering" ? offeringWords(icp) : SECTION_WORDS[s],
    count:
      items.filter((i) => i.section === s && i.asked && i.kind !== "pointer")
        .length,
  })).filter((l) => l.count > 0);
}

function list(v: unknown): string[] {
  return Array.isArray(v)
    ? v.filter((x): x is string =>
      typeof x === "string" && /^[a-z][a-z0-9_]{1,39}$/.test(x)
    )
    : [];
}

const MAX_WORD_BLOCKS = 40;
const MAX_WORDS_HTML = 40_000;

/** #4847 M40: the person's words for this one setup email (each part optional: missing ones stay the pack's). */
export interface SetupOverrides {
  subject?: string;
  headline?: string;
  before?: Array<{ type: "rich_text"; html: string }>;
  after?: Array<{ type: "rich_text"; html: string }>;
}

function wordsOf(
  raw: unknown,
): Array<{ type: "rich_text"; html: string }> | { error: string } {
  if (!Array.isArray(raw)) {
    return { error: "The setup email's words didn't come through. Try again." };
  }
  const out: Array<{ type: "rich_text"; html: string }> = [];
  for (const b of raw) {
    const block = (b && typeof b === "object" ? b : {}) as Record<
      string,
      unknown
    >;
    if (block.type !== "rich_text" || typeof block.html !== "string") {
      return { error: "The setup email can hold text only." };
    }
    out.push({ type: "rich_text", html: block.html });
  }
  return out;
}

const plain = (html: string) =>
  html.replace(/<[^>]*>|&nbsp;/g, "").trim().length;

/**
 * #4847 M40: the overrides as checked: rich text only, within size, a subject and headline of 1 to 200 characters,
 * and some words before or after the link. Null when the body carries none (the pack's own words go).
 */
export function setupOverrides(
  body: Record<string, unknown>,
): { overrides: SetupOverrides | null } | { error: string } {
  const has = (k: string) => body[k] !== undefined && body[k] !== null;
  if (!has("subject") && !has("headline") && !has("before") && !has("after")) {
    return { overrides: null };
  }
  const o: SetupOverrides = {};
  for (const k of ["subject", "headline"] as const) {
    if (!has(k)) continue;
    const v = typeof body[k] === "string" ? (body[k] as string).trim() : "";
    if (v.length < 1 || v.length > 200) {
      return {
        error: k === "subject"
          ? "Add a subject of 1 to 200 characters."
          : "Add a headline of 1 to 200 characters.",
      };
    }
    o[k] = v;
  }
  let blocks = 0;
  let size = 0;
  let words = 0;
  for (const k of ["before", "after"] as const) {
    if (!has(k)) continue;
    const w = wordsOf(body[k]);
    if ("error" in w) return w;
    blocks += w.length;
    for (const b of w) {
      size += b.html.length;
      words += plain(b.html);
    }
    o[k] = w.filter((b) => plain(b.html) > 0);
  }
  if (blocks > MAX_WORD_BLOCKS) {
    return { error: `Keep the email to ${MAX_WORD_BLOCKS} blocks or fewer.` };
  }
  if (size > MAX_WORDS_HTML) {
    return { error: "The email is too long. Shorten it and try again." };
  }
  if ((has("before") || has("after")) && words === 0) {
    return { error: "Write the email first." };
  }
  return { overrides: o };
}

/** The words that go: the pack's, with the person's parts in place. The button (and the link) is always the pack's. */
export function wordsWith(
  base: SetupWords,
  o: SetupOverrides | null,
): SetupWords {
  if (!o) return base;
  return {
    ...base,
    subject: o.subject ?? base.subject,
    headline: o.headline ?? base.headline,
    before: o.before ?? base.before,
    after: o.after ?? base.after,
    button: base.button,
  };
}

async function prepare(
  as: Rpc,
  body: Record<string, unknown>,
): Promise<Prepared | Result> {
  const recordId = typeof body.record_id === "string" ? body.record_id : "";
  if (!UUID.test(recordId)) {
    return {
      status: 400,
      json: { error: "validation", message: "Pick a host card." },
    };
  }
  const packId = typeof body.pack_id === "string" && UUID.test(body.pack_id)
    ? body.pack_id
    : null;
  const r = await as("setup_send_prepare", {
    p_record: recordId,
    p_pack: packId,
  });
  if (r.error) return refusal(r.error.message);
  const prepared = r.data as Prepared;
  // #4847 M44: the person sending signs a setup request ({sender_first_name}, and the old {owner_first_name}), not
  // the card's owner. A teammate with no name on file keeps the card's (the database's) values.
  const me = await senders(as);
  const own = (me?.own?.name ?? "").trim();
  if (prepared?.tokens && own && own !== "A teammate" && !own.includes("@")) {
    const t = prepared.tokens as Record<string, string>;
    t.sender_name = own;
    t.sender_first_name = own.split(/\s+/)[0];
    t.owner_name = t.sender_name;
    t.owner_first_name = t.sender_first_name;
  }
  return prepared;
}

async function senders(as: Rpc): Promise<SenderChoices | null> {
  const r = await as("outreach_email_senders", {});
  return r.error ? null : (r.data as SenderChoices);
}

/** The shared addresses this person may send from: where an alias's Gmail signature is kept. */
function sharedHosts(
  allowed: Array<{ address: string; kind: string }>,
): string[] {
  return allowed.filter((a) => a.kind === "shared").map((a) => a.address);
}

/** #4847 M38: after Gmail took it, the signature used and the email's own Message-ID (best effort). */
async function keepSentMeta(
  deps: SetupDeps,
  box: string,
  gmailId: string,
  logId: string,
  sigAddress: string | null,
): Promise<void> {
  try {
    const h = deps.gmail.messageHeaders
      ? await deps.gmail.messageHeaders(box, gmailId)
      : null;
    await deps.rpc("outreach_email_sent_meta", {
      p_id: logId,
      p_signature: sigAddress ?? "none",
      p_message_id: h?.messageId ?? null,
    });
  } catch { /* kept without it */ }
}

/** #4847 M39: the email exactly as it went (its MIME HTML part), kept with its log row (best effort). */
async function keepSentHtml(
  deps: SetupDeps,
  logId: string,
  html: string,
): Promise<void> {
  try {
    const h = sentHtml(html);
    await deps.rpc("crm_email_html_keep", {
      p_id: logId,
      p_html: h.html,
      p_state: h.state,
    });
  } catch { /* the words are kept without it */ }
}

/** preview: the exact email and WhatsApp words, nothing made. */
export async function handlePreview(
  body: Record<string, unknown>,
  auth: string,
  deps: SetupDeps,
): Promise<Result> {
  const as = deps.userRpc(auth);
  const o = setupOverrides(body);
  if ("error" in o) {
    return { status: 400, json: { error: "validation", message: o.error } };
  }
  const p = await prepare(as, body);
  if ("status" in p) return p;
  const items = askedItems(p, list(body.off), list(body.on));
  const summary = summaryOf(items, p.pack.icp);
  const choices = await senders(as);
  const picked = pickFrom(choices, body.from);
  const allowed = allowedFrom(choices);
  const sigPick = "from" in picked
    ? pickSignature(allowed, body.signature, picked.from)
    : null;
  if (sigPick && "error" in sigPick) {
    return {
      status: 403,
      json: { error: sigPick.error, message: sigPick.message },
    };
  }
  const sig = "from" in picked && sigPick
    ? await signatureFor(
      deps.gmail,
      picked.from.address,
      sigPick.signature,
      sharedHosts(allowed),
    )
    : null;
  const email = renderSetupEmail({
    words: wordsWith(p.email, o.overrides),
    values: p.tokens,
    link: null,
    summary,
    markBlanks: true,
    signatureHtml: sig?.html ?? "",
  });
  return {
    status: 200,
    json: {
      ok: true,
      record: p.record,
      pack: p.pack,
      packs: (p as unknown as { packs?: unknown }).packs ?? [],
      version: p.version,
      items,
      summary,
      tokens: p.tokens,
      to: p.to_email,
      channels: p.channels,
      default_channels: p.default_channels,
      email: {
        subject: email.subject,
        html: email.html,
        text: email.text,
        blanks: email.blanks,
      },
      // #4847 M40: the pack's own words (unmerged), for the composer to load and to reset to.
      words: p.email,
      edited: o.overrides !== null,
      from: "from" in picked
        ? mailbox(sig?.fromDisplayName || picked.from.name, picked.from.address)
        : null,
      signature: sig?.state ?? null,
      signature_address: sig?.address ?? null,
      from_address: "from" in picked ? picked.from.address : null,
      from_error: "error" in picked ? picked.message : null,
      senders: allowedFrom(choices),
      gmail_connected: deps.gmail.connected(),
      whatsapp: {
        template: p.whatsapp.request_template,
        template_state: p.channels.whatsapp.template_state,
        text: setupWhatsAppText("request", p.tokens, null),
      },
      reminders: (p as unknown as { reminders?: unknown }).reminders ?? null,
    },
  };
}

/** send: make the request, send each channel, mark it sent. */
export async function handleSend(
  body: Record<string, unknown>,
  auth: string,
  deps: SetupDeps,
): Promise<Result> {
  const log = deps.log ?? ((l: string) => console.log(l));
  const as = deps.userRpc(auth);
  const key = typeof body.send_key === "string" && UUID.test(body.send_key)
    ? body.send_key.toLowerCase()
    : null;
  if (!key) {
    return {
      status: 400,
      json: { error: "validation", message: "Send again from the sheet." },
    };
  }
  const channels = list(body.channels).filter((c) =>
    c === "email" || c === "whatsapp"
  );
  if (channels.length === 0) {
    return {
      status: 400,
      json: { error: "validation", message: "Pick Email, WhatsApp or both." },
    };
  }
  const o = setupOverrides(body);
  if ("error" in o) {
    return { status: 400, json: { error: "validation", message: o.error } };
  }
  const p = await prepare(as, body);
  if ("status" in p) return p;
  const words = wordsWith(p.email, o.overrides);
  if (p.pack.draft_only) {
    return {
      status: 409,
      json: {
        error: "pack_draft",
        message:
          `${p.pack.label} is still a draft. Publish it in Work › Settings › Setup packs first.`,
      },
    };
  }
  if (channels.includes("email") && !p.channels.email.ok) {
    return {
      status: 409,
      json: {
        error: p.channels.email.code ?? "email_blocked",
        message: p.channels.email.why ?? "Email can't go to this card.",
      },
    };
  }
  if (
    channels.includes("whatsapp") && !p.channels.whatsapp.ok &&
    !p.channels.whatsapp.manual
  ) {
    return {
      status: 409,
      json: {
        error: p.channels.whatsapp.code ?? "whatsapp_blocked",
        message: p.channels.whatsapp.why ?? "WhatsApp can't go to this card.",
      },
    };
  }
  const items = askedItems(p, list(body.off), list(body.on));
  const summary = summaryOf(items, p.pack.icp);
  // A blank token refuses the send before anything is made.
  const check = renderSetupEmail({
    words,
    values: p.tokens,
    link: null,
    summary,
    markBlanks: false,
  });
  if (channels.includes("email") && check.blanks.length) {
    return {
      status: 409,
      json: {
        error: "blanks",
        blanks: check.blanks,
        message: `Fill ${
          check.blanks.map((b) => b.replace(/_/g, " ")).join(", ")
        } on the card first: an email with a blank is not sent.`,
      },
    };
  }
  let from: { address: string; name: string } | null = null;
  let sigAddress: string | null = null;
  let hosts: string[] = [];
  if (channels.includes("email")) {
    const choices = await senders(as);
    const picked = pickFrom(choices, body.from);
    if ("error" in picked) {
      return {
        status: 403,
        json: { error: picked.error, message: picked.message },
      };
    }
    from = picked.from;
    const allowed = allowedFrom(choices);
    const sigPick = pickSignature(allowed, body.signature, picked.from);
    if ("error" in sigPick) {
      return {
        status: 403,
        json: { error: sigPick.error, message: sigPick.message },
      };
    }
    sigAddress = sigPick.signature;
    hosts = sharedHosts(allowed);
    // The test send lock before anything is made.
    const guard = checkRecipients([p.to_email], {
      env: deps.env,
      channel: "email",
      log,
    });
    if (!guard.ok) {
      return {
        status: 403,
        json: { error: guard.code, message: guard.message },
      };
    }
  }
  if (channels.includes("whatsapp") && p.channels.whatsapp.ok) {
    const guard = checkRecipients([p.channels.whatsapp.phone], {
      env: deps.env,
      channel: "whatsapp",
      log,
    });
    if (!guard.ok) {
      return {
        status: 403,
        json: { error: guard.code, message: guard.message },
      };
    }
  }
  const made = await as("setup_request_create", {
    p_record: p.record.id,
    p_pack: p.pack.id,
    p_off: list(body.off),
    p_on: list(body.on),
    p_channels: channels,
    p_from: from?.address ?? null,
    p_send_key: key,
  });
  if (made.error) return refusal(made.error.message);
  const m = made.data as {
    request: { id: string };
    code: string;
    url: string;
    existing: boolean;
    sent: boolean;
    sent_via: string[];
  };
  const sentVia: string[] = [...(m.sent_via ?? [])];
  const out: Record<string, unknown> = {
    ok: true,
    url: m.url,
    request_id: m.request.id,
  };
  if (
    m.existing && m.sent && channels.every((c) =>
      sentVia.includes(c) ||
      (c === "whatsapp" && sentVia.includes("whatsapp_manual"))
    )
  ) {
    return {
      status: 409,
      json: {
        error: "already_sent",
        message:
          "This setup request was already sent. It is on the card's History.",
        url: m.url,
      },
    };
  }
  const errors: string[] = [];
  if (channels.includes("email") && !sentVia.includes("email") && from) {
    // #4847 M38: the request keeps the signature, so its reminders carry the same one.
    const kept = await deps.rpc("setup_request_signature_set", {
      p_request: m.request.id,
      p_signature: sigAddress ?? "none",
    });
    if (kept.error) log("[setup-request] signature not kept on the request");
    // #4847 M40: the person's own words for this email, kept on the request (the log keeps exactly what went).
    if (o.overrides) {
      const w = await deps.rpc("setup_request_words_set", {
        p_request: m.request.id,
        p_words: o.overrides,
      });
      if (w.error) log("[setup-request] words not kept on the request");
    }
    const sig = await signatureFor(deps.gmail, from.address, sigAddress, hosts);
    const email = renderSetupEmail({
      words,
      values: p.tokens,
      link: m.url,
      summary,
      markBlanks: false,
      signatureHtml: sig.html,
    });
    const fromHeader = mailbox(sig.fromDisplayName || from.name, from.address);
    const logId = deps.newId();
    try {
      const sent = await deps.gmail.send(
        from.address,
        buildMime({
          from: fromHeader,
          to: p.to_email!,
          subject: email.subject,
          text: email.text,
          html: email.html,
          boundary: `mingla-${logId}`,
        }),
      );
      const me = await as("outreach_whoami", {});
      const by = (me.data as { email?: string } | null)?.email ?? from.address;
      const logged = await deps.rpc("outreach_email_log_gmail", {
        p_id: logId,
        p_record: p.record.id,
        p_pipeline: "hosts",
        p_to: p.to_email,
        p_sent_by: by,
        p_from: from.address,
        p_subject: email.subject,
        p_body: email.text,
        p_gmail_id: sent.id,
        p_thread_id: sent.threadId,
      });
      if (logged.error) log("[setup-request] email log failed");
      else {
        await keepSentMeta(deps, from.address, sent.id, logId, sigAddress);
        await keepSentHtml(deps, logId, email.html);
      }
      await deps.rpc("setup_request_sent", {
        p_request: m.request.id,
        p_via: "email",
        p_email_log: logged.error ? null : logId,
        p_thread: sent.threadId,
      });
      sentVia.push("email");
    } catch (e) {
      const r = e instanceof GmailRefusal ? e : null;
      errors.push(
        r?.message ??
          "Gmail didn't take the email. Nothing was sent; try again.",
      );
    }
  }
  if (channels.includes("whatsapp")) {
    const text = setupWhatsAppText("request", p.tokens, m.url);
    if (p.channels.whatsapp.ok && deps.waTemplate) {
      const wa = await deps.waTemplate(
        p.channels.whatsapp.phone!,
        p.whatsapp.request_template,
        p.whatsapp.language,
        [
          p.tokens.first_name || "there",
          p.tokens.business_name || p.tokens.business || "your business",
        ],
        m.url.split("/").pop() ?? "",
      );
      if (wa.ok) {
        await deps.rpc("setup_request_sent", {
          p_request: m.request.id,
          p_via: "whatsapp",
        });
        sentVia.push("whatsapp");
      } else {errors.push(
          `WhatsApp didn't send: ${wa.reason ?? "Meta refused it"}.`,
        );}
    } else if (p.channels.whatsapp.manual && p.channels.whatsapp.phone) {
      out.wa_url = waMeUrl(p.channels.whatsapp.phone, text);
      await deps.rpc("setup_request_sent", {
        p_request: m.request.id,
        p_via: "whatsapp_manual",
      });
      sentVia.push("whatsapp_manual");
    }
  }
  out.sent_via = sentVia;
  if (errors.length && sentVia.length === 0) {
    return {
      status: 502,
      json: { error: "not_sent", message: errors.join(" ") },
    };
  }
  if (errors.length) out.warning = errors.join(" ");
  return { status: 200, json: out };
}

const BRAND_BUCKET: Record<string, string> = {
  logo: "brand_avatars",
  cover: "brand_covers",
};
const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/heic": "heic",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
};

/** apply: copy a chosen logo or cover into the brand's public bucket, then write the ticked fields. */
export async function handleApply(
  body: Record<string, unknown>,
  auth: string,
  deps: SetupDeps,
): Promise<Result> {
  const as = deps.userRpc(auth);
  const recordId = typeof body.record_id === "string" ? body.record_id : "";
  if (!UUID.test(recordId) || !Array.isArray(body.changes)) {
    return {
      status: 400,
      json: { error: "validation", message: "Pick what to apply." },
    };
  }
  const review = await as("setup_review_get", { p_record: recordId });
  if (review.error) return refusal(review.error.message);
  const brand = (review.data as { brand: { id: string } | null }).brand;
  if (!brand) {
    return {
      status: 409,
      json: {
        error: "no_brand",
        message: "Link this card to its brand first (Brands tab), then apply.",
      },
    };
  }
  const changes: Array<Record<string, unknown>> = [];
  // #4847 B3: the library files written to the brand, recorded as "Used on" once the apply went through.
  const uses: Array<{ file: string; use: string; url: string }> = [];
  for (
    const c of (body.changes as Array<Record<string, unknown>>).slice(0, 20)
  ) {
    const field = String(c.field ?? "");
    if (field === "logo" || field === "cover") {
      const fileId = typeof c.file_id === "string" && UUID.test(c.file_id)
        ? c.file_id
        : null;
      if (!fileId) {
        return {
          status: 400,
          json: { error: "validation", message: `Pick the ${field} file.` },
        };
      }
      const signed = await as("host_file_sign", {
        p_ids: [fileId],
        p_variant: "source",
      });
      const f = Array.isArray(signed.data)
        ? (signed.data as Array<
          { bucket: string; path: string; mime: string; kind: string }
        >)[0]
        : null;
      if (signed.error || !f) {
        return refusal(
          signed.error?.message ?? "not_found: That file is no longer here.",
        );
      }
      if (field === "logo" && f.kind !== "image") {
        return {
          status: 400,
          json: { error: "validation", message: "A logo must be a picture." },
        };
      }
      const path = `${brand.id}/setup-${deps.newId()}.${EXT[f.mime] ?? "bin"}`;
      const ok = await deps.copyObject(
        f.bucket,
        f.path,
        BRAND_BUCKET[field],
        path,
      );
      if (!ok) {
        return {
          status: 502,
          json: {
            error: "copy_failed",
            message:
              `The ${field} didn't copy to the brand. Nothing was applied; try again.`,
          },
        };
      }
      const url = deps.publicUrl(BRAND_BUCKET[field], path);
      changes.push({
        field,
        value: { url, type: f.kind === "video" ? "video" : "image" },
      });
      uses.push({ file: fileId, use: `brand_${field}`, url });
    } else {
      changes.push({ field, value: c.value ?? null });
    }
  }
  const r = await as("setup_apply", { p_record: recordId, p_changes: changes });
  if (r.error) return refusal(r.error.message, 400);
  for (const u of uses) {
    // A failed record never undoes the apply: "Used on" also finds the same bytes on the brand by itself.
    await as("host_file_use_add", {
      p_file: u.file,
      p_use: u.use,
      p_target: brand.id,
      p_url: u.url,
    }).catch(() => null);
  }
  return {
    status: 200,
    json: { ok: true, ...(r.data as Record<string, unknown>) },
  };
}

interface DueReminder {
  request_id: string;
  n: number;
  channels: string[];
  sender_email: string | null;
  url: string;
  code: string;
  tokens: SetupTokenValues & { email?: string };
  to_email: string | null;
  reminder: SetupWords;
  whatsapp: { reminder_template: string; language: string };
  summary: Array<{ label: string; count: number }>;
  wa_e164: string | null;
  whatsapp_live: boolean;
  contact_rule: string | null;
  record_id: string;
}

/** pack_preview (Work › Settings › Setup packs): a pack's words rendered with example values, nothing sent. */
export async function handlePackPreview(
  body: Record<string, unknown>,
  auth: string,
  deps: SetupDeps,
): Promise<Result> {
  const me = await deps.userRpc(auth)("outreach_whoami", {});
  if (me.error) return refusal(me.error.message, 403);
  const w = body.words as SetupWords | undefined;
  if (
    !w || typeof w.subject !== "string" || typeof w.headline !== "string" ||
    typeof w.button !== "string"
  ) {
    return {
      status: 400,
      json: {
        error: "validation",
        message: "Add the subject, the headline and the button words first.",
      },
    };
  }
  const summary = Array.isArray(body.summary)
    ? (body.summary as SummaryLine[]).filter((l) =>
      l && typeof l.label === "string" && typeof l.count === "number"
    ).slice(0, 4)
    : [];
  const kind = body.kind === "reminder" ? "reminder" : "request";
  const values = {
    first_name: "Ada",
    name: "Ada Demo",
    business: "Lantern Room",
    city: "Lagos",
    owner_first_name: "Sam",
    owner_name: "Sam Demo",
  };
  const email = renderSetupEmail({
    words: w,
    values,
    link: null,
    summary,
    markBlanks: true,
  });
  return {
    status: 200,
    json: {
      ok: true,
      subject: email.subject,
      html: email.html,
      blanks: email.blanks,
      whatsapp: setupWhatsAppText(kind, values, null),
    },
  };
}

/** sweep: claim the due reminders, send each on the request's channels, write History. */
export async function runSweep(
  deps: SetupDeps,
  now?: string,
): Promise<Record<string, unknown>> {
  const log = deps.log ?? ((l: string) => console.log(l));
  const claim = await deps.rpc("setup_sweep_claim", now ? { p_now: now } : {});
  if (claim.error) return { ok: false, error: "claim_failed" };
  const c = claim.data as {
    reminders: DueReminder[];
    call_tasks: number;
    expiry_tasks: number;
    stopped: number;
  };
  let sent = 0;
  for (const r of c.reminders ?? []) {
    const via: string[] = [];
    let why: string | null = null;
    if (r.contact_rule) why = "the card says not to contact them now.";
    if (!why && r.channels.includes("email") && r.to_email && r.sender_email) {
      const guard = checkRecipients([r.to_email], {
        env: deps.env,
        channel: "email",
        log,
      });
      // #4847 M38: the signature picked when the request was sent (none kept: the sender's own, as before).
      const kept = await deps.rpc("setup_request_signature_get", {
        p_request: r.request_id,
      });
      const k = (kept.data ?? {}) as {
        signature?: string | null;
        hosts?: string[];
      };
      const sigAddress = k.signature === "none"
        ? null
        : (k.signature || r.sender_email);
      const sig = await signatureFor(
        deps.gmail,
        r.sender_email,
        sigAddress,
        Array.isArray(k.hosts) ? k.hosts : [],
      );
      const email = renderSetupEmail({
        words: r.reminder,
        values: r.tokens,
        link: r.url,
        summary: r.summary,
        markBlanks: false,
        signatureHtml: sig.html,
      });
      if (!guard.ok) why = guard.message;
      else if (email.blanks.length) {
        why = `a blank (${email.blanks.join(", ")}) on the card.`;
      } else {
        const logId = deps.newId();
        try {
          const out = await deps.gmail.send(
            r.sender_email,
            buildMime({
              from: mailbox(sig.fromDisplayName || "Mingla", r.sender_email),
              to: r.to_email,
              subject: email.subject,
              text: email.text,
              html: email.html,
              boundary: `mingla-${logId}`,
            }),
          );
          await deps.rpc("outreach_email_log_gmail", {
            p_id: logId,
            p_record: r.record_id,
            p_pipeline: "hosts",
            p_to: r.to_email,
            p_sent_by: r.sender_email,
            p_from: r.sender_email,
            p_subject: email.subject,
            p_body: email.text,
            p_gmail_id: out.id,
            p_thread_id: out.threadId,
          });
          await keepSentMeta(deps, r.sender_email, out.id, logId, sigAddress);
          await keepSentHtml(deps, logId, email.html);
          via.push("email");
        } catch (e) {
          why = e instanceof GmailRefusal ? e.message : "Gmail didn't take it.";
        }
      }
    }
    if (!r.contact_rule && r.channels.includes("whatsapp") && r.wa_e164) {
      if (r.whatsapp_live && deps.waTemplate) {
        const wa = await deps.waTemplate(
          r.wa_e164,
          r.whatsapp.reminder_template,
          r.whatsapp.language,
          [
            r.tokens.first_name || "there",
            r.tokens.business_name || r.tokens.business || "your business",
          ],
          r.code,
        );
        if (wa.ok) via.push("whatsapp");
        else why = why ?? `WhatsApp refused it (${wa.reason ?? "Meta"}).`;
      } else if (!via.length) {
        why = why ??
          "WhatsApp isn't switched on yet, so the WhatsApp reminder waits for a person.";
      }
    }
    await deps.rpc("setup_reminder_done", {
      p_request: r.request_id,
      p_n: r.n,
      p_via: via,
      p_error: via.length ? null : why,
    });
    if (via.length) sent++;
  }
  log(
    `[setup-request] sweep reminders=${
      (c.reminders ?? []).length
    } sent=${sent} calls=${c.call_tasks} expiry=${c.expiry_tasks}`,
  );
  return {
    ok: true,
    reminders: (c.reminders ?? []).length,
    sent,
    call_tasks: c.call_tasks,
    expiry_tasks: c.expiry_tasks,
    stopped: c.stopped,
  };
}

export async function handleSetupRequest(
  req: Request,
  deps: SetupDeps,
): Promise<Result> {
  if (req.method !== "POST") {
    return { status: 405, json: { error: "method", message: "POST only." } };
  }
  const auth = req.headers.get("authorization");
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return { status: 400, json: { error: "bad_json", message: "Send JSON." } };
  }
  if (body.action === "sweep") {
    if (await deps.isCron(auth)) {
      return { status: 200, json: await runSweep(deps) };
    }
    if (!auth) {
      return {
        status: 401,
        json: { error: "sign_in", message: "Sign in first." },
      };
    }
    const me = await deps.userRpc(auth)("outreach_whoami", {});
    if (me.error) return refusal(me.error.message, 403);
    return { status: 200, json: await runSweep(deps) };
  }
  if (!auth) {
    return {
      status: 401,
      json: { error: "sign_in", message: "Sign in first." },
    };
  }
  if (body.action === "preview") return await handlePreview(body, auth, deps);
  if (body.action === "send") return await handleSend(body, auth, deps);
  if (body.action === "apply") return await handleApply(body, auth, deps);
  if (body.action === "pack_preview") {
    return await handlePackPreview(body, auth, deps);
  }
  return {
    status: 400,
    json: {
      error: "bad_action",
      message: "preview, send, apply, pack_preview or sweep.",
    },
  };
}
