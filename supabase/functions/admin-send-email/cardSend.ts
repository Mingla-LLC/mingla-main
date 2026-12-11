// #4847 E6 (S6.1c, S25): an email from a card, sent through Mingla and tracked.
//
//   - The caller asks the database for the card (crm_card_email_prepare, as the caller: the Hosts and
//     Creators area, and the refusals: no email, Do not contact, Warm intro only, unsubscribed, bounced).
//   - It renders through the automations' own renderer (forms-automation-sender/sender.ts renderFormEmail),
//     so links are wrapped and the open pixel added through the existing forms-track base, and it is From
//     the card's main owner by name at the Mingla sending address, replies to the owner.
//   - A blank token ({{first_name}} with no value) is refused, never sent with a gap.
//   - Once the provider accepts it, crm_card_email_log (service role) writes the crm_email_log row
//     (source mingla_send, sent_by_email) whose id the tracking links carry, so forms-track's opens and
//     clicks land on it.
import {
  type GateCard,
  type GateSend,
  type RenderedEmail,
  renderFormEmail,
} from "../forms-automation-sender/sender.ts";
import { escapeHtml } from "../_shared/email/escape.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CardSendDeps {
  /** crm_card_email_prepare as the caller: { to, sent_by, card } or an error (token: words). */
  prepare(
    recordId: string,
    pipeline: string | null,
  ): Promise<
    {
      data: { to: string; sent_by: string; card: GateCard } | null;
      error: string | null;
    }
  >;
  /** The provider: the provider's message id, or null when it refused. */
  send(email: RenderedEmail, idempotencyKey: string): Promise<string | null>;
  /** crm_card_email_log as the service role. */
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
      provider_id: string;
    },
  ): Promise<boolean>;
  trackBase: string;
  env(name: string): string | undefined;
  newId(): string;
}

/** The words a person typed, as paragraphs for the renderer (blank lines split them). */
export function paragraphsOf(
  body: string,
): Array<{ type: "paragraph"; text: string }> {
  return body.replace(/\r\n/g, "\n").split(/\n{2,}/).map((p) => p.trim())
    .filter(Boolean).map((text) => ({ type: "paragraph" as const, text }));
}

/** Each paragraph as rich text: escaped, line breaks kept, https links made links (so they are tracked). */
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

function addressOf(from: string): string {
  const m = from.match(/<([^>]+)>/);
  return (m ? m[1] : from).trim().toLowerCase();
}

export async function handleCardSend(
  body: Record<string, unknown>,
  deps: CardSendDeps,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const recordId = typeof body.record_id === "string" ? body.record_id : "";
  const pipeline = body.pipeline === "hosts" || body.pipeline === "creators"
    ? body.pipeline
    : null;
  const subject = typeof body.subject === "string" ? body.subject.trim() : "";
  const text = typeof body.body === "string" ? body.body.trim() : "";
  if (!UUID.test(recordId)) {
    return {
      status: 400,
      json: { error: "validation", message: "Pick a card to email." },
    };
  }
  if (subject.length < 1 || subject.length > 200) {
    return {
      status: 400,
      json: {
        error: "validation",
        message: "Add a subject of 1 to 200 characters.",
      },
    };
  }
  if (text.length < 1 || text.length > 5000) {
    return {
      status: 400,
      json: {
        error: "validation",
        message: "Write the email first (up to 5000 characters).",
      },
    };
  }

  const prep = await deps.prepare(recordId, pipeline);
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
  const { to, sent_by: sentBy, card } = prep.data;
  const id = deps.newId();
  const g: GateSend = {
    action: "send",
    card,
    send_id: id,
    run_id: "card",
    attempts: 1,
    email_kind: "confirmation",
    is_test: false,
    to,
    step: {
      id: "card",
      type: "email",
      subject,
      doc: blocksOf(text),
      from: "owner",
      reply_to: "owner",
      show_answers: false,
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
    env: deps.env,
    signUnsubscribe: () => Promise.resolve(""),
  });
  if (email.blanks.length > 0) {
    return {
      status: 409,
      json: {
        error: "blanks",
        blanks: email.blanks,
        message: `Fill ${
          email.blanks.map((b) => b.replace(/_/g, " ")).join(", ")
        } on the card first: an email with a blank is not sent.`,
      },
    };
  }
  email.to = [to]; // the card's own address, never anyone else
  const providerId = await deps.send(email, `card-email-${id}`);
  if (!providerId) {
    return {
      status: 502,
      json: {
        error: "send_failed",
        message: "The email didn't go. Nothing was sent; try again.",
      },
    };
  }
  const logged = await deps.log({
    id,
    record_id: recordId,
    pipeline,
    to,
    sent_by: sentBy,
    from: addressOf(email.from),
    subject: email.subject,
    body: email.text || text,
    provider_id: providerId,
  });
  return {
    status: 200,
    json: { sent: 1, email_id: id, to, from: email.from, logged },
  };
}
