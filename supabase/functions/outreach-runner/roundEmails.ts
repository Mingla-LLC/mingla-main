// #4847 M43 round emails: the call schedule's follow-up email, sent by itself after a round's call is logged
// as No answer.
//
//   - crm_round_emails_claim (service role) hands over the round emails that may go now: the automation is
//     published and on, the runner and the call schedule are on, every stop rule is checked again (Do not
//     contact, Warm intro only, unsubscribed, bounced, no email, replied, a demo booked, the stage moved,
//     parked, closed), it is Mon to Fri 09:00 to 18:00 in the card's time zone and the sender is under the
//     day's cap. Each comes with the card, its owner (the sender) and the round's live step.
//   - The email goes from the card owner's own Mingla mailbox with their own Gmail signature (the signature
//     rule: the From's own), through the same Gmail path and renderer as an email written on the card
//     (personal layout). Its id is the send key (outreach_email_claim): a retried run never sends it twice.
//   - A blank token holds it (never sent with a gap); the test send lock is checked first; Gmail refusing it
//     queues it again (failed after 3 tries); Gmail being unsure is never retried.
//   - Once Gmail takes it, it is logged on the card like a card email (outreach_email_log_gmail: History and
//     the thread), its HTML kept (crm_email_html_keep) with the signature and Message-ID
//     (outreach_email_sent_meta), and crm_round_email_finish closes it: History and the round's task
//     ("call logged (no answer) · email sent").
// Logs carry counts only, never an address or the words.
import {
  type GateCard,
  type GateSend,
  renderFormEmail,
} from "../forms-automation-sender/sender.ts";
import {
  buildMime,
  type GmailApi,
  GmailRefusal,
  mailbox,
  signatureFor,
} from "../admin-send-email/gmailSend.ts";
import { CARD_EMAIL_LAYOUT } from "../admin-send-email/cardSend.ts";
import { sentHtml } from "../_shared/email/emailHtml.ts";
import { checkRecipients } from "../_shared/sendGuard.ts";

export interface RoundJob {
  id: string;
  record_id: string;
  round: number;
  to: string;
  sender: string;
  sender_name: string | null;
  step: Record<string, unknown>;
  card: GateCard;
}

type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message?: string } | null }>;

export interface RoundDeps {
  rpc: Rpc;
  gmail: GmailApi;
  env?: (name: string) => string | undefined;
  log?: (line: string) => void;
}

export interface RoundResult {
  done: number;
  held: number;
  retried: number;
  failed: number;
  skipped?: string;
}

const GMAIL_ID = /^[A-Za-z0-9_-]{1,100}$/;

/** The round's email as a card email: the same GateSend the card composer builds. */
export function roundGate(job: RoundJob): GateSend {
  return {
    action: "send",
    card: job.card,
    send_id: job.id,
    run_id: "round",
    attempts: 1,
    email_kind: "confirmation",
    is_test: false,
    to: job.to,
    step: {
      ...job.step,
      from: "owner",
      reply_to: "owner",
      action_bar: "off",
      show_answers: false,
    },
    person: {
      email: job.to,
      name: job.card.contact,
      answers: {},
      page: "",
      spot: null,
      utm_source: null,
      utm_campaign: null,
      label: job.card.label,
      ads_allowed: false,
      click_source: null,
      time_zone: job.card.zone ?? "Africa/Lagos",
    },
    form: {
      id: "",
      key: "round",
      name: "Call schedule: follow-up emails",
      audience: job.card.label,
      fields: [],
      icp: job.card.icp,
    },
  };
}

function words(blanks: string[]): string {
  return `a blank on the card: ${
    blanks.map((b) => b.replace(/_/g, " ")).join(", ")
  }`;
}

export async function sendRoundEmails(
  deps: RoundDeps,
  limit = 20,
): Promise<RoundResult> {
  const log = deps.log ?? ((l: string) => console.log(l));
  const out: RoundResult = { done: 0, held: 0, retried: 0, failed: 0 };
  const claim = await deps.rpc("crm_round_emails_claim", { p_limit: limit });
  if (claim.error) throw new Error("claim_failed");
  const c = (claim.data ?? {}) as { jobs?: RoundJob[]; skipped?: string };
  if (c.skipped) return { ...out, skipped: c.skipped };
  const finish = async (
    id: string,
    status: "sent" | "held" | "retry" | "failed",
    reason: string | null,
    extra: Record<string, unknown> = {},
  ) => {
    const r = await deps.rpc("crm_round_email_finish", {
      p_id: id,
      p_status: status,
      p_reason: reason,
      ...extra,
    });
    if (r.error) log(`[outreach-runner] round_email_finish_failed`);
  };
  for (const job of c.jobs ?? []) {
    try {
      // The send key first: a second runner (or a retried run) never sends the same round twice.
      const key = await deps.rpc("outreach_email_claim", {
        p_id: job.id,
        p_record: job.record_id,
        p_by: job.sender,
      });
      if (key.error || key.data !== "claimed") {
        await finish(
          job.id,
          "failed",
          key.data === "sent"
            ? "it went once already, so it is not sent again"
            : "another send of it had started, so it is not sent again",
        );
        out.failed++;
        continue;
      }
      const release = () =>
        deps.rpc("outreach_email_claim", {
          p_id: job.id,
          p_record: job.record_id,
          p_by: job.sender,
          p_release: true,
        });
      // The owner's own signature (the From's own: the signature rule for a card email).
      const sig = await signatureFor(deps.gmail, job.sender, job.sender, []);
      const email = await renderFormEmail(roundGate(job), {
        trackBase: "",
        env: () => undefined,
        signUnsubscribe: () => Promise.resolve(""),
      }, {
        markBlanks: false,
        layout: CARD_EMAIL_LAYOUT,
        signatureHtml: sig.html,
      });
      if (email.blanks.length > 0) {
        await release();
        await finish(job.id, "held", words(email.blanks));
        out.held++;
        continue;
      }
      const guard = checkRecipients([job.to], {
        env: deps.env,
        channel: "email",
        log,
      });
      if (!guard.ok) {
        await release();
        await finish(job.id, "failed", guard.message);
        out.failed++;
        continue;
      }
      let sent: { id: string; threadId: string | null };
      try {
        sent = await deps.gmail.send(
          job.sender,
          buildMime({
            from: mailbox(
              sig.fromDisplayName || job.sender_name || "Mingla",
              job.sender,
            ),
            to: job.to,
            subject: email.subject,
            text: email.text,
            html: email.html,
            boundary: `mingla-${job.id}`,
          }),
        );
      } catch (e) {
        const r = e instanceof GmailRefusal ? e : null;
        if (r?.code === "gmail_unsure") {
          await finish(
            job.id,
            "failed",
            "Gmail may or may not have taken it, so it is not sent again",
          );
          out.failed++;
        } else {
          await release();
          await finish(job.id, "retry", r?.words ?? "Gmail didn't take it");
          out.retried++;
        }
        continue;
      }
      const threadId = sent.threadId && GMAIL_ID.test(sent.threadId)
        ? sent.threadId
        : null;
      const logged = await deps.rpc("outreach_email_log_gmail", {
        p_id: job.id,
        p_record: job.record_id,
        p_pipeline: "hosts",
        p_to: job.to,
        p_sent_by: job.sender,
        p_from: job.sender,
        p_subject: email.subject,
        p_body: email.text,
        p_gmail_id: sent.id,
        p_thread_id: threadId,
      });
      if (logged.error) log(`[outreach-runner] round_email_log_failed`);
      // Best effort: the HTML as it went, the signature used and its Message-ID. Never fails the send.
      try {
        const h = sentHtml(email.html);
        await deps.rpc("crm_email_html_keep", {
          p_id: job.id,
          p_html: h.html,
          p_state: h.state,
        });
      } catch { /* the words are kept without it */ }
      try {
        const h = deps.gmail.messageHeaders
          ? await deps.gmail.messageHeaders(job.sender, sent.id)
          : null;
        await deps.rpc("outreach_email_sent_meta", {
          p_id: job.id,
          p_signature: sig.address ?? "none",
          p_message_id: h?.messageId ?? null,
        });
      } catch { /* kept without it */ }
      await finish(job.id, "sent", null, {
        p_subject: email.subject,
        p_gmail_id: sent.id,
        p_thread_id: threadId,
      });
      out.done++;
    } catch (_e) {
      // One email failing never stops the next; it is settled from its send key on a later run.
      log(`[outreach-runner] round_email_threw`);
      out.failed++;
    }
  }
  log(
    `[outreach-runner] round_emails sent=${out.done} held=${out.held} retried=${out.retried} failed=${out.failed}`,
  );
  return out;
}
