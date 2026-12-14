// #4847 E6 (S6.1c, S25): an email from a card, sent through Gmail as a real Mingla mailbox, and tracked.
//
//   - The caller asks the database for the card (crm_card_email_prepare, as the caller: the Hosts and
//     Creators area, and the refusals: no email, Do not contact, Warm intro only, unsubscribed, bounced).
//   - From: only an address this person may use (outreach_email_senders, as the caller): their own
//     usemingla.com address, or a shared one an admin switched on. Never someone else's. The server checks
//     the choice; the screen's list is only a convenience.
//   - The words come from the rich editor (a block document) and are rendered by the automations' own
//     renderer (forms-automation-sender/sender.ts renderFormEmail): links wrapped and the open pixel added
//     through forms-track on the log row's id. A blank token ({city} with no value) is refused, never sent
//     with a gap. CARD_EMAIL_LAYOUT picks a plain, personal email (the words, then the Gmail signature) or
//     the branded Mingla frame.
//   - The signature is the From mailbox's own Gmail signature (users.settings.sendAs.get). If it can't be
//     read the email still goes, without it, and the preview says so.
//   - It is sent with the Gmail API as that mailbox (never Resend: no silent fallback). A send key claimed
//     before the send (outreach_email_claim) stops a retried click from sending twice.
//   - Once Gmail accepts it, outreach_email_log_gmail (service role) writes the crm_email_log row (source
//     mingla_send) with the From mailbox and Gmail's message id, so gmail-sync never logs it a second time.
//   - card_preview renders exactly the same email, with blanks marked and no tracking.
//   - #4847 M38: Signature: the person may pick the Gmail signature of any address they may send from, or none
//     (the screen sends the address, never HTML; the server reads it from Gmail). Default: the From's own.
//     The choice is kept on the log row (outreach_email_sent_meta) with the email's own Message-ID.
//   - #4847 M38: Reply: reply_to names an email on this card (crm_card_email_reply_target, as the caller). The
//     reply goes to the last address that wrote to us in the thread (M47), else the card's address, with "Re: <subject>", In-Reply-To and References, in the same Gmail thread
//     (planReply), so it shows as one conversation in Gmail, in their mail app and on the card.
//   - card_signatures lists the signatures this person may use, each shown / none / unavailable.
//   - #4847 M39: once logged, the email's HTML exactly as sent (the MIME text/html part) is kept with the log row
//     (crm_email_html_keep, service role), so the thread panel shows it as the host saw it.
//   - #4847 M39: card_email_html fetches one card email's HTML from Gmail on demand (an email logged before M39):
//     crm_card_email_html_source as the caller (the team check), then the message as that mailbox with gmail.readonly
//     (the access gmail-sync uses), cleaned (emailHtml.ts) and kept on the row, so the next open reads it from the card.
import {
  BLANK_CLOSE,
  BLANK_OPEN,
  type EmailLayout,
  type GateCard,
  type GateSend,
  type RenderedEmail,
  renderFormEmail,
} from "../forms-automation-sender/sender.ts";
import { escapeHtml } from "../_shared/email/escape.ts";
import {
  keepableHtml,
  messageParts,
  sentHtml,
} from "../_shared/email/emailHtml.ts";
import {
  allowedFrom,
  buildMime,
  type FromChoice,
  type GmailApi,
  GmailRefusal,
  mailbox,
  pickFrom,
  pickSignature,
  planReply,
  type ReplyTarget,
  reSubject,
  type SenderChoices,
  signatureFor,
  type SignatureState,
} from "./gmailSend.ts";

/** One switch: "personal" reads like an email written in Gmail; "branded" puts it in the Mingla frame. */
export const CARD_EMAIL_LAYOUT: EmailLayout = "personal";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GMAIL_ID = /^[A-Za-z0-9_-]{1,100}$/;
const MAX_BLOCKS = 40;
const MAX_HTML = 40_000;

export interface CardSendDeps {
  /**
   * crm_card_email_prepare as the caller: { to, sent_by, card } or an error (token: words). #4847 M44: brand is the
   * brand picked for this email (one of the person's brands; null: their main one); card.tokens are the values and
   * card.brands the brands they are on.
   */
  prepare(
    recordId: string,
    pipeline: string | null,
    brand?: string | null,
  ): Promise<
    {
      data: { to: string; sent_by: string; card: GateCard } | null;
      error: string | null;
    }
  >;
  /** outreach_email_senders as the caller: the addresses this person may send from. */
  senders(): Promise<SenderChoices | null>;
  gmail: GmailApi;
  /** outreach_email_claim (service role): "claimed" for a new key, else "sending" or "sent"; release frees it. */
  claim(
    id: string,
    recordId: string,
    by: string,
    release?: boolean,
  ): Promise<string | null>;
  /** outreach_email_log_gmail as the service role. */
  log(
    row: {
      id: string;
      record_id: string;
      pipeline: string | null;
      to: string;
      sent_by: string;
      from: string;
      subject: string;
      body: string;
      gmail_id: string;
      thread_id: string | null;
    },
  ): Promise<boolean>;
  /** #4847 M38: crm_card_email_reply_target as the caller (only an email on this card), or an error (token: words). */
  replyTarget?(
    recordId: string,
    emailId: string,
  ): Promise<{ data: ReplyTarget | null; error: string | null }>;
  /** #4847 M38: outreach_email_sent_meta as the service role (the signature used, the email's Message-ID). */
  sentMeta?(
    id: string,
    signature: string,
    messageId: string | null,
  ): Promise<void>;
  /**
   * #4847 M39: crm_email_html_keep as the service role: an email's HTML (or why there is none: text_only,
   * too_large, gone), its attachments with sizes, and the words when none were kept. Answers the state kept.
   */
  keepHtml?(
    id: string,
    html: string | null,
    state: string,
    attachments?: Array<{ name: string; size: number }> | null,
    text?: string | null,
  ): Promise<{ state: string; kept: boolean } | null>;
  /** #4847 M39: crm_card_email_html_source as the caller (the team check): where an email on a card is in Gmail. */
  htmlSource?(
    emailId: string,
  ): Promise<{ data: HtmlSource | null; error: string | null }>;
  trackBase: string;
  env(name: string): string | undefined;
  newId(): string;
}

/** #4847 M39: where an email on a card lives in Gmail, and whether its HTML can still be fetched. */
export interface HtmlSource {
  id: string;
  mailbox?: string | null;
  gmail_id?: string | null;
  state?: string | null;
  has_html?: boolean;
  fetchable?: boolean;
}

/** The words a person typed, as paragraphs (blank lines split them). Kept for a plain-text body. */
export function paragraphsOf(
  body: string,
): Array<{ type: "paragraph"; text: string }> {
  return body.replace(/\r\n/g, "\n").split(/\n{2,}/).map((p) => p.trim())
    .filter(Boolean).map((text) => ({ type: "paragraph" as const, text }));
}

/** Plain text as rich text: escaped, line breaks kept, https links made links (so they are tracked). */
export function blocksOf(
  body: string,
): Array<{ type: "rich_text"; html: string }> {
  return paragraphsOf(body).map((p) => ({
    type: "rich_text" as const,
    html: `<p>${
      escapeHtml(p.text).replace(/https:\/\/[^\s<]+[^\s<.,;:!?)]/g, (u) =>
        `<a href="${u}">${u}</a>`).replace(/\n/g, "<br />")
    }</p>`,
  }));
}

/**
 * The editor's document, checked: rich text, dividers and images only (no blog posts in a personal email),
 * within size. The renderer's allow-list cleans the HTML itself. Null when there are no words.
 */
export function documentOf(
  raw: unknown,
): Array<Record<string, unknown>> | { error: string } | null {
  if (!Array.isArray(raw)) return null;
  if (raw.length > MAX_BLOCKS) {
    return { error: `Keep the email to ${MAX_BLOCKS} blocks or fewer.` };
  }
  const out: Array<Record<string, unknown>> = [];
  let size = 0;
  let words = 0;
  for (const b of raw) {
    if (!b || typeof b !== "object") continue;
    const block = b as Record<string, unknown>;
    if (block.type === "rich_text" && typeof block.html === "string") {
      size += block.html.length;
      words += block.html.replace(/<[^>]*>|&nbsp;/g, "").trim().length;
      out.push({ type: "rich_text", html: block.html });
    } else if (block.type === "divider") {
      out.push({ type: "divider" });
    } else if (
      block.type === "image" && typeof block.url === "string" &&
      typeof block.alt === "string"
    ) {
      words += 1;
      out.push({
        type: "image",
        url: block.url,
        alt: block.alt,
        ...(typeof block.link === "string" && block.link
          ? { link: block.link }
          : {}),
      });
    } else {
      return { error: "This email can hold text, dividers and images only." };
    }
  }
  if (size > MAX_HTML) {
    return { error: "The email is too long. Shorten it and try again." };
  }
  return words > 0 ? out : null;
}

function textOf(blank: string): string {
  return blank.replace(/_/g, " ");
}

type Result = { status: number; json: Record<string, unknown> };
interface Composed {
  to: string;
  sentBy: string;
  from: FromChoice;
  fromHeader: string;
  email: RenderedEmail;
  id: string;
  signature: SignatureState;
  signatureAddress: string | null;
  choices: FromChoice[];
  pipeline: string | null;
  recordId: string;
  reply: ReplyTarget | null;
  card: GateCard & {
    brands?: Array<{ id: string; name: string; main: boolean; team: boolean }>;
    brand_id?: string | null;
  };
}

/** Everything both the preview and the send need: checked input, the card, the From and the rendered email. */
async function compose(
  body: Record<string, unknown>,
  deps: CardSendDeps,
  preview: boolean,
): Promise<Result | Composed> {
  const recordId = typeof body.record_id === "string" ? body.record_id : "";
  const pipeline = body.pipeline === "hosts" || body.pipeline === "creators"
    ? body.pipeline
    : null;
  let subject = typeof body.subject === "string" ? body.subject.trim() : "";
  const replyTo = body.reply_to === undefined || body.reply_to === null ||
      body.reply_to === ""
    ? null
    : String(body.reply_to);
  if (replyTo !== null && !UUID.test(replyTo)) {
    return {
      status: 400,
      json: { error: "validation", message: "Pick the email to reply to." },
    };
  }
  if (!UUID.test(recordId)) {
    return {
      status: 400,
      json: { error: "validation", message: "Pick a card to email." },
    };
  }
  // A reply's subject is always "Re: <the thread's subject>" (Gmail keeps a thread only with the same subject).
  let reply: ReplyTarget | null = null;
  if (replyTo !== null) {
    if (!deps.replyTarget) {
      return {
        status: 400,
        json: { error: "validation", message: "Replies can't be sent here." },
      };
    }
    const t = await deps.replyTarget(recordId, replyTo);
    if (!t.data) {
      const m = (t.error ?? "").match(/^([a-z_]+):\s*([\s\S]*)$/);
      return {
        status: m ? (m[1] === "forbidden" ? 403 : 404) : 502,
        json: {
          error: m ? m[1] : "reply_failed",
          message: m
            ? m[2]
            : "The email you are replying to didn't load. Try again.",
        },
      };
    }
    reply = t.data;
    subject = reSubject(reply.subject);
  }
  if ((!preview && subject.length < 1) || subject.length > 200) {
    return {
      status: 400,
      json: {
        error: "validation",
        message: "Add a subject of 1 to 200 characters.",
      },
    };
  }
  let doc: Array<Record<string, unknown>> | null = null;
  if (body.document !== undefined) {
    const d = documentOf(body.document);
    if (d && "error" in d) {
      return { status: 400, json: { error: "validation", message: d.error } };
    }
    doc = d;
  } else if (typeof body.body === "string") {
    const text = body.body.trim();
    if (text.length > 5000) {
      return {
        status: 400,
        json: {
          error: "validation",
          message: "Write the email first (up to 5000 characters).",
        },
      };
    }
    doc = text ? blocksOf(text) : null;
  }
  if (!doc && !preview) {
    return {
      status: 400,
      json: { error: "validation", message: "Write the email first." },
    };
  }
  // A send key from the screen (one per email written) makes a second click the same send.
  const key = typeof body.send_key === "string" && UUID.test(body.send_key)
    ? body.send_key.toLowerCase()
    : deps.newId();

  // #4847 M44: the brand this email is about (the server checks it is one of theirs; else their main brand).
  const brand = typeof body.brand_id === "string" && UUID.test(body.brand_id)
    ? body.brand_id.toLowerCase()
    : null;
  const prep = await deps.prepare(recordId, pipeline, brand);
  if (!prep.data) {
    const m = (prep.error ?? "").match(/^([a-z_]+):\s*([\s\S]*)$/);
    return {
      status: m ? 409 : 502,
      json: {
        error: m ? m[1] : "prepare_failed",
        message: m ? m[2] : "The card didn't load. Try again.",
      },
    };
  }
  const choices = await deps.senders();
  const picked = pickFrom(choices, body.from);
  if ("error" in picked) {
    return {
      status: 403,
      json: { error: picked.error, message: picked.message },
    };
  }
  const from = picked.from;
  const { sent_by: sentBy, card } = prep.data;
  // #4847 M47: a reply goes to whoever last wrote to us in the thread (the database names only an address that
  // emailed this card in that thread); otherwise the card's own address.
  const replyAddress = typeof reply?.reply_to === "string" && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(reply.reply_to.trim())
    ? reply.reply_to.trim().toLowerCase()
    : null;
  const to = replyAddress ?? prep.data.to;
  const allowed = allowedFrom(choices);
  const sigPick = pickSignature(allowed, body.signature, from);
  if ("error" in sigPick) {
    return {
      status: 403,
      json: { error: sigPick.error, message: sigPick.message },
    };
  }
  const sig = await signatureFor(
    deps.gmail,
    from.address,
    sigPick.signature,
    allowed.filter((a) => a.kind === "shared").map((a) => a.address),
  );
  const signatureHtml = sig.html;
  const g: GateSend = {
    action: "send",
    card,
    send_id: key,
    run_id: "card",
    attempts: 1,
    email_kind: "confirmation",
    is_test: false,
    to,
    step: {
      id: "card",
      type: "email",
      subject: subject || "(no subject)",
      doc: doc ?? [],
      from: "owner",
      reply_to: "owner",
      show_answers: false,
      action_bar: "off",
    },
    person: {
      email: to,
      name: card.contact,
      answers: {},
      page: "",
      spot: null,
      utm_source: null,
      utm_campaign: null,
      label: card.label,
      ads_allowed: false,
      click_source: null,
      time_zone: card.zone ?? "Africa/Lagos",
    },
    form: {
      id: "",
      key: "card",
      name: "Email from the card",
      audience: card.label,
      fields: [],
      icp: card.icp,
    },
  };
  const email = await renderFormEmail(g, {
    trackBase: deps.trackBase,
    // The preview is never tracked: opening it must not count as an open.
    env: preview ? () => undefined : deps.env,
    signUnsubscribe: () => Promise.resolve(""),
  }, {
    markBlanks: preview,
    layout: CARD_EMAIL_LAYOUT,
    signatureHtml,
  });
  email.to = [to]; // the card's own address, or (a reply) the address that last wrote to us in this thread
  return {
    to,
    sentBy,
    from,
    fromHeader: mailbox(sig.fromDisplayName || from.name, from.address),
    email,
    id: key,
    signature: sig.state,
    signatureAddress: sig.address,
    choices: allowed,
    pipeline,
    recordId,
    reply,
    card,
  };
}

/** card_preview: exactly the email that would go for this card, with blanks marked and nothing tracked. */
export async function handleCardPreview(
  body: Record<string, unknown>,
  deps: CardSendDeps,
): Promise<Result> {
  const c = await compose(body, deps, true);
  if ("status" in c) return c;
  const mark = new RegExp(`${BLANK_OPEN}([a-z0-9_]+)${BLANK_CLOSE}`, "g");
  return {
    status: 200,
    json: {
      from: c.fromHeader,
      from_address: c.from.address,
      to: c.to,
      subject: c.email.subject,
      html: c.email.html,
      text: c.email.text.replace(mark, (_m, t: string) => `[${textOf(t)}]`),
      blanks: c.email.blanks,
      signature: c.signature,
      signature_address: c.signatureAddress,
      reply: c.reply !== null,
      gmail_connected: deps.gmail.connected(),
      senders: c.choices,
      // #4847 M44: what each token reads for this card (the Insert menu shows them), the brands they are on and the
      // brand this email is about.
      tokens: c.card.tokens ?? null,
      brands: c.card.brands ?? [],
      brand_id: c.card.brand_id ?? null,
    },
  };
}

/** card_signatures: every signature this person may put under an email, each shown, none or unavailable. */
export async function handleCardSignatures(
  deps: CardSendDeps,
): Promise<Result> {
  const choices = await deps.senders();
  const allowed = allowedFrom(choices);
  const hosts = allowed.filter((a) => a.kind === "shared").map((a) =>
    a.address
  );
  const out = await Promise.all(allowed.map(async (a) => {
    const sig = await deps.gmail.signature(
      a.address,
      hosts.filter((h) => h !== a.address),
    );
    return {
      address: a.address,
      name: a.name,
      kind: a.kind,
      state: sig === null ? "unavailable" : sig.html ? "shown" : "none",
    };
  }));
  return {
    status: 200,
    json: { signatures: out, gmail_connected: deps.gmail.connected() },
  };
}

export async function handleCardSend(
  body: Record<string, unknown>,
  deps: CardSendDeps,
): Promise<Result> {
  const c = await compose(body, deps, false);
  if ("status" in c) return c;
  const { email } = c;
  if (email.blanks.length > 0) {
    return {
      status: 409,
      json: {
        error: "blanks",
        blanks: email.blanks,
        message: `Fill ${
          email.blanks.map(textOf).join(", ")
        } on the card first: an email with a blank is not sent.`,
      },
    };
  }
  const claimed = await deps.claim(c.id, c.recordId, c.sentBy);
  if (claimed !== "claimed") {
    return {
      status: 409,
      json: {
        error: claimed === "sent" ? "already_sent" : "already_sending",
        message: claimed === "sent"
          ? "This email was already sent. It is on the card's History."
          : claimed === "sending"
          ? "This email is already being sent. Check the card's History before sending again."
          : "The email couldn't be prepared. Nothing was sent; try again.",
      },
    };
  }
  // A reply: its headers and Gmail thread (read from Gmail, never from the screen).
  const plan = c.reply
    ? await planReply(deps.gmail, c.reply, c.from.address)
    : null;
  const mime = buildMime({
    from: c.fromHeader,
    to: c.to,
    subject: email.subject,
    text: email.text,
    html: email.html,
    boundary: `mingla-${c.id}`,
    inReplyTo: plan?.inReplyTo ?? null,
    references: plan?.references ?? null,
  });
  let sent: { id: string; threadId: string | null };
  try {
    sent = plan?.threadId
      ? await deps.gmail.send(c.from.address, mime, plan.threadId)
      : await deps.gmail.send(c.from.address, mime);
  } catch (e) {
    const r = e instanceof GmailRefusal ? e : new GmailRefusal(
      "gmail_refused",
      "Gmail didn't take the email. Nothing was sent; try again.",
      502,
    );
    // Free the key so the person can try again, unless Gmail may have taken it.
    if (r.code !== "gmail_unsure") {
      await deps.claim(c.id, c.recordId, c.sentBy, true);
    }
    return {
      status: r.status,
      json: { error: r.code, message: r.words, from: c.from.address },
    };
  }
  const logged = await deps.log({
    id: c.id,
    record_id: c.recordId,
    pipeline: c.pipeline,
    to: c.to,
    sent_by: c.sentBy,
    from: c.from.address,
    subject: email.subject,
    body: email.text,
    gmail_id: sent.id,
    thread_id: sent.threadId && GMAIL_ID.test(sent.threadId)
      ? sent.threadId
      : null,
  });
  if (logged && deps.keepHtml) {
    // #4847 M39: the email exactly as it went (best effort; never fails the send).
    try {
      const h = sentHtml(email.html);
      await deps.keepHtml(c.id, h.html, h.state);
    } catch { /* the words are kept without it */ }
  }
  if (logged && deps.sentMeta) {
    // Best effort: the signature used and this email's own Message-ID (for a later reply). Never fails the send.
    try {
      const h = deps.gmail.messageHeaders
        ? await deps.gmail.messageHeaders(c.from.address, sent.id)
        : null;
      await deps.sentMeta(
        c.id,
        c.signatureAddress ?? "none",
        h?.messageId ?? null,
      );
    } catch { /* kept without it */ }
  }
  return {
    status: 200,
    json: {
      sent: 1,
      email_id: c.id,
      reply: c.reply !== null,
      thread_id: sent.threadId,
      to: c.to,
      from: c.fromHeader,
      gmail_id: sent.id,
      logged,
    },
  };
}

/**
 * #4847 M39 card_email_html: one card email's HTML, fetched from Gmail on demand and kept on its row. Only for a
 * teammate who may read the card (crm_card_email_html_source as the caller); the mailbox and message id come from
 * the database, never from the screen. Answers { html, html_state, files } (html null: show the words).
 */
export async function handleCardEmailHtml(
  body: Record<string, unknown>,
  deps: CardSendDeps,
): Promise<Result> {
  const emailId = typeof body.email_id === "string" ? body.email_id : "";
  if (!UUID.test(emailId)) {
    return {
      status: 400,
      json: { error: "validation", message: "Pick an email." },
    };
  }
  if (!deps.htmlSource || !deps.keepHtml || !deps.gmail.message) {
    return {
      status: 400,
      json: { error: "validation", message: "Emails can't be fetched here." },
    };
  }
  const src = await deps.htmlSource(emailId);
  if (!src.data) {
    const m = (src.error ?? "").match(/^([a-z_]+):\s*([\s\S]*)$/);
    return {
      status: m ? (m[1] === "forbidden" ? 403 : 404) : 502,
      json: {
        error: m ? m[1] : "source_failed",
        message: m ? m[2] : "The email didn't load. Try again.",
      },
    };
  }
  const s = src.data;
  if (!s.fetchable || !s.mailbox || !s.gmail_id) {
    return {
      status: 200,
      json: { html: null, html_state: s.state ?? null, fetched: false },
    };
  }
  if (!deps.gmail.connected()) {
    return {
      status: 503,
      json: {
        error: "gmail_not_connected",
        message: "Gmail isn't connected here, so the email is shown as text.",
      },
    };
  }
  const msg = await deps.gmail.message(s.mailbox, s.gmail_id);
  if (msg === null) {
    return {
      status: 502,
      json: {
        error: "gmail_unavailable",
        message:
          "Gmail didn't answer, so the email is shown as text. Try again later.",
      },
    };
  }
  if (msg === "gone") {
    const kept = await deps.keepHtml(emailId, null, "gone");
    return {
      status: 200,
      json: { html: null, html_state: kept?.state ?? "gone", fetched: true },
    };
  }
  const parts = messageParts(msg.payload);
  const h = keepableHtml(parts.html);
  const kept = await deps.keepHtml(
    emailId,
    h.html,
    h.state,
    parts.attachments,
    parts.text || null,
  );
  return {
    status: 200,
    json: {
      html: h.html,
      html_state: kept?.state ?? h.state,
      files: parts.attachments,
      fetched: true,
      kept: Boolean(kept?.kept),
    },
  };
}
