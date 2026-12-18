// #4452 §5.5–5.6 forms-automation-sender: claim due sends, apply the stop
// rules (forms_send_gate, SQL), render in the Mingla frame, send through
// Resend with an Idempotency-Key, and record the result.
//
// - Follow-ups carry List-Unsubscribe (https only) + List-Unsubscribe-Post and a
//   visible unsubscribe line; confirmations and team alerts do not.
// - The gate is asked twice: once at claim, and once right before the POST, so
//   an unsubscribe that lands while we render is still honoured.
// - Merge tokens are single-brace ({first_name}, {answers.city}); every value is
//   HTML-escaped and replaced in one pass, so a value containing "{answers.x}"
//   is never expanded again.
// - Team alerts go to TEAM_ALERT_TO with Reply-To the person, never to the person.
// - Retries: 429 / 5xx / network → back off (SQL: 15 min, 1 h, 6 h); another
//   4xx fails at once. Logs carry ids only.
// - #4847 M6: a card run (Pipeline or Grading automation) is filled from the
//   card: {first_name} (the contact), {name}, {card_name}, {city},
//   {owner_name}, {owner_first_name}; From can be the card's main owner; a
//   step may carry a Nigeria and a US version, picked by the card's country.
//   A token that comes out blank on a card holds the send (forms_hold_send)
//   and nothing is posted (S25.5). A sent email's exact subject and HTML are
//   stored with it (S25.8). The preview (forms-admin) uses this same renderer.

import { checkRecipients } from "../_shared/sendGuard.ts";
import { escapeHtml } from "../_shared/email/escape.ts";
import { personalShell } from "../_shared/email/personalShell.ts";
import {
  renderDocumentHtml,
  renderGenericBody,
} from "../_shared/email/genericBody.ts";
import {
  LOGO_PILL_URL,
  renderFacts,
  renderShell,
} from "../_shared/email/shell.ts";
import type { ActionBarInput } from "../_shared/email/actionBar.ts";
import type { EmailContentBlock } from "../_shared/email/types.ts";
import {
  FALLBACK_FROM,
  type FormFrom,
  formSender,
  type FormTeamTo,
  teamAlertFrom,
  teamAlertTo,
} from "../_shared/formsSenders.ts";
import { clickUrl, openPixelUrl } from "../forms-track/sign.ts";
import {
  blankTokens,
  CARD_TOKEN_KEYS,
  fillTokens,
  TOKEN_ALIASES,
  withAliases,
} from "../_shared/mergeTokens.ts";

/**
 * #4847 S2 (gap 19): Do not contact and Warm intro only stop every automation email but a form's own
 * confirmation (the transactional "we got it" email) and team alerts. Booking confirmations and reminders are not
 * automations and keep going.
 */
export function contactRuleStops(g: GateSend): boolean {
  const rule = g.card?.contact_rule ?? null;
  if (rule !== "do_not_contact" && rule !== "warm_intro_only") return false;
  if (g.email_kind === "team_alert") return false;
  if (g.email_kind === "confirmation" && (g.automation?.origin ?? "form") === "form") return false;
  return true;
}

/** #4847 M6: the card a card run is about, and its main owner (the sender). */
export interface GateCard {
  id: string | null;
  name: string;
  contact: string | null;
  pipeline: "hosts" | "creators";
  label: "host" | "creator";
  email: string | null;
  city: string | null;
  country: string | null;
  zone: string | null;
  icp: string | null;
  grade: string | null;
  stage: string | null;
  owner_email: string | null;
  owner_name: string | null;
  /** #4847 S2 (gap 19): the card's contact rule (do_not_contact | warm_intro_only), from automation_4847_card. */
  contact_rule?: string | null;
  /**
   * #4847 M44: the token values worked out by the database (crm_4847_card_tokens): first_name, name, business_name,
   * brand_name, city, sender_first_name, sender_name. Absent on the preview's sample card (worked out here then).
   */
  tokens?: Record<string, string> | null;
}

export interface GateSend {
  action: "send";
  /** #4847 M6: present on a card run (no form submission). */
  card?: GateCard | null;
  automation?: { id: string; name: string | null; origin: string } | null;
  /** #4847 M6: the preview filled from the Harmattan Club sample card. */
  sample?: boolean;
  send_id: string;
  run_id: string;
  attempts: number;
  email_kind: "confirmation" | "follow_up" | "team_alert";
  step: Record<string, unknown>;
  to: string;
  is_test: boolean;
  person: {
    email: string;
    name: string | null;
    answers: Record<string, unknown>;
    page: string;
    spot: string | null;
    utm_source: string | null;
    utm_campaign: string | null;
    label: "host" | "creator" | "local";
    ads_allowed: boolean;
    click_source: string | null;
    time_zone: string;
  };
  form: {
    id: string;
    key: string;
    name: string;
    audience: "host" | "creator" | "local";
    fields: Array<Record<string, unknown>>;
    icp?: string | null;
  };
}

export interface SenderDb {
  claim(limit: number): Promise<Array<{ id: string; run_id: string }>>;
  gate(
    sendId: string,
  ): Promise<GateSend | { action: "skip" | "cancel"; reason: string }>;
  finish(
    sendId: string,
    status: "sent" | "failed" | "retry",
    error: string | null,
    providerId: string | null,
    html?: string | null,
    subject?: string | null,
  ): Promise<void>;
  /** #4847 M6 S25.5: hold a send with a blank and give the owner a task. */
  hold?(sendId: string, fields: string[]): Promise<void>;
}

export interface SenderDeps {
  db: SenderDb;
  env: (n: string) => string | undefined;
  fetchImpl?: typeof fetch;
  signUnsubscribe: (email: string, formKey: string) => Promise<string>;
  trackBase: string;
  log?: (l: string) => void;
}

const SITE = "https://usemingla.com";

/**
 * {token} → escaped value, one pass (no re-expansion). #4847 M44: {token|words} uses the words when the value is
 * blank (_shared/mergeTokens.ts).
 */
export function mergeTokens(
  text: string,
  values: Record<string, string>,
  escape: boolean,
): string {
  return fillTokens(text, values, escape ? { escape: escapeHtml } : {});
}

function answerText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(answerText).join(", ");
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.label === "string") return o.label;
    if (typeof o.url === "string") return o.url;
    if (typeof o.from === "string") {
      return o.to ? `${o.from} to ${o.to}` : String(o.from);
    }
  }
  return "";
}

export function tokenValues(g: GateSend): Record<string, string> {
  if (g.card) return cardTokenValues(g.card);
  const name = g.person.name ?? "";
  const values: Record<string, string> = {
    first_name: name.split(" ")[0] || "there",
    name,
    page: g.person.page,
    spot: g.person.spot ?? "",
    utm_source: g.person.utm_source ?? "",
    utm_campaign: g.person.utm_campaign ?? "",
    form_name: g.form.name,
  };
  for (const [k, v] of Object.entries(g.person.answers ?? {})) {
    values[`answers.${k}`] = answerText(v);
  }
  return values;
}

/**
 * #4847 M6: a card run's tokens. No stand-in words: a blank stays blank and holds the send (unless the words give a
 * fallback, {first_name|there}). #4847 M44: the values are the database's (card.tokens); the old names ({card_name},
 * {owner_first_name}, {owner_name}) read the new ones. A card without them (the preview's sample) is worked out here.
 */
export function cardTokenValues(c: GateCard): Record<string, string> {
  if (c.tokens && typeof c.tokens === "object") return withAliases(c.tokens);
  const contact = (c.contact ?? "").trim();
  const owner = (c.owner_name ?? "").trim() === "A teammate"
    ? ""
    : (c.owner_name ?? "").trim();
  return withAliases({
    first_name: contact.split(/\s+/)[0] ?? "",
    name: contact,
    business_name: c.name ?? "",
    brand_name: c.name ?? "",
    city: c.city ?? "",
    sender_name: owner,
    sender_first_name: owner.split(/\s+/)[0] ?? "",
  });
}

/** #4847 M44: every name a card email may use (the new ones and the old ones they replace). */
export const CARD_TOKENS_ALLOWED: readonly string[] = [
  ...CARD_TOKEN_KEYS,
  ...Object.keys(TOKEN_ALIASES),
];

const TOKEN_RE = /\{([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)?)(?:\|[^{}|<>\n]{1,40})?\}/g;

function stepTexts(step: Record<string, unknown>): string[] {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(step.subject);
  walk(step.doc);
  walk((step.button as { text?: unknown } | undefined)?.text);
  return out;
}

/** Every {token} in a step's subject, document and button text. */
export function tokensUsed(step: Record<string, unknown>): string[] {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === "string") {
      for (const m of v.matchAll(TOKEN_RE)) out.add(m[1]);
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(step.subject);
  walk(step.doc);
  walk((step.button as { text?: unknown } | undefined)?.text);
  return [...out].sort();
}

/**
 * #4847 M6: the step a card gets: its country's version (S23.11) when the step
 * has one, else the step itself. A version that exists but has no subject or
 * words is a blank.
 */
export function pickVersion(
  step: Record<string, unknown>,
  country: string | null | undefined,
): { step: Record<string, unknown>; blank: string | null } {
  const versions = step.versions as
    | Record<string, { subject?: unknown; doc?: unknown }>
    | undefined;
  const key = (country ?? "").toLowerCase();
  if (!versions || !(key in versions)) return { step, blank: null };
  const v = versions[key] ?? {};
  const merged = { ...step, ...v };
  const empty = typeof v.subject !== "string" || v.subject.trim() === "" ||
    !Array.isArray(v.doc) || v.doc.length === 0;
  return { step: merged, blank: empty ? `${key}_version` : null };
}

/** #4847 M6 S25.5: the blanks that hold a card run's email (none for a form run). */
export function blanksFor(g: GateSend): string[] {
  if (!g.card || g.email_kind === "team_alert") return [];
  const { step, blank } = pickVersion(g.step, g.card.country);
  const values = cardTokenValues(g.card);
  const out = new Set<string>(blank ? [blank] : []);
  // #4847 M44: a token with fallback words never holds; an unknown name always does (it can never be filled).
  for (const t of blankTokens(stepTexts(step), values, CARD_TOKENS_ALLOWED)) {
    out.add(t);
  }
  if (!g.to) out.add("email");
  if (
    (String(step.from ?? "") === "owner" ||
      String(step.reply_to ?? "") === "owner") && !g.card.owner_email
  ) out.add("owner");
  return [...out].sort();
}

function answersFacts(g: GateSend): Array<[string, string]> {
  return (g.form.fields ?? [])
    .filter((f) => f.type !== "consent" && f.type !== "email")
    .map((f) =>
      [
        String(f.label ?? f.key),
        answerText(g.person.answers?.[String(f.key)]),
      ] as [string, string]
    )
    .filter(([, v]) => v !== "");
}

function personalize(
  doc: unknown,
  values: Record<string, string>,
): EmailContentBlock[] {
  if (!Array.isArray(doc)) return [];
  return doc.map((block) => {
    const b = { ...(block as Record<string, unknown>) };
    if (typeof b.html === "string") b.html = mergeTokens(b.html, values, true);
    // A plain paragraph block (Admin drafts) becomes rich text.
    if (b.type === "paragraph" && typeof b.text === "string") {
      return {
        type: "rich_text",
        html: `<p>${
          mergeTokens(escapeHtml(b.text), values, true).replace(/\n/g, "<br />")
        }</p>`,
      } as EmailContentBlock;
    }
    return b as unknown as EmailContentBlock;
  });
}

function barFor(g: GateSend): ActionBarInput | null {
  const setting = String(g.step.action_bar ?? "auto");
  if (setting === "off") return null;
  const kind =
    (setting === "auto" ? g.form.audience : setting) as ActionBarInput["kind"];
  return { kind, icp: (g.person.answers?.icp as string) ?? g.form.icp ?? null };
}

export interface RenderedEmail {
  /** #4847 M6: blank tokens found (a card run with any is held, not sent). */
  blanks: string[];
  from: string;
  to: string[];
  replyTo: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
}

/** #4847 P6 (S25.5): in a preview, a blank shows as ⟦token⟧ in the words and is marked in the HTML. */
export const BLANK_OPEN = "\u27e6";
export const BLANK_CLOSE = "\u27e7";
const BLANK_MARK = new RegExp(`${BLANK_OPEN}([a-z0-9_]+)${BLANK_CLOSE}`, "g");

/**
 * #4847 card email: "branded" is the Mingla frame (logo header, footer); "personal" is the words and the
 * sender's signature only, like an email written in Gmail. A card email passes its layout and signature here.
 */
export type EmailLayout = "branded" | "personal";
export interface RenderOptions {
  markBlanks?: boolean;
  layout?: EmailLayout;
  /** Personal layout: the sender's Gmail signature (HTML, already cleaned), set under the words. */
  signatureHtml?: string | null;
}

export async function renderFormEmail(
  g: GateSend,
  deps: Pick<SenderDeps, "signUnsubscribe" | "trackBase" | "env">,
  opts: RenderOptions = {},
): Promise<RenderedEmail> {
  const out = await renderFormEmailCore(g, deps, opts.markBlanks === true, opts);
  if (!opts.markBlanks) return out;
  return {
    ...out,
    // A blank is shown in the preview frame as a highlighted name, never sent (a send with a blank is held).
    html: out.html.replace(BLANK_MARK, (_m, t: string) =>
      `<mark data-blank="${t}" style="background:#fde68a;color:#111110;border-radius:3px;padding:0 3px;">${t.replace(/_/g, " ")}</mark>`),
    subject: out.subject.replace(BLANK_MARK, (_m, t: string) => `[${t.replace(/_/g, " ")}]`),
  };
}

async function renderFormEmailCore(
  g: GateSend,
  deps: Pick<SenderDeps, "signUnsubscribe" | "trackBase" | "env">,
  markBlanks: boolean,
  opts: RenderOptions = {},
): Promise<RenderedEmail> {
  // #4847 M6: a card gets its country's version of the step.
  if (g.card) g = { ...g, step: pickVersion(g.step, g.card.country).step };
  const blanks = blanksFor(g);
  const values = tokenValues(g);
  if (markBlanks) for (const t of blanks) values[t] = `${BLANK_OPEN}${t}${BLANK_CLOSE}`;
  const secret = deps.env("UNSUBSCRIBE_TOKEN_SECRET") ?? "";
  const testPrefix = g.is_test ? "[Test] " : "";
  if (g.email_kind === "team_alert") {
    const label = g.person.label;
    const source = [
      g.person.page,
      g.person.spot,
      g.person.utm_source &&
      `${g.person.utm_source} / ${g.person.utm_campaign ?? ""}`,
    ]
      .filter(Boolean).join(" · ");
    const ad = !g.person.ads_allowed
      ? "Ads off (privacy strip)"
      : g.person.click_source
      ? `${g.person.click_source} click kept`
      : "none";
    const facts: Array<[string, string]> = [
      ["Name", g.person.name ?? ""],
      ["Email", g.person.email],
      ["Label", `${label} lead`],
      ["From", source],
      ["Ad click", ad],
      ...(g.step.include_answers === false ? [] : answersFacts(g)),
    ];
    const bodyHtml =
      `<h1 style="margin:0 0 14px 0;font-family:'Instrument Serif',Georgia,serif;font-weight:400;font-size:30px;line-height:1.05;color:#111110;">New ${
        escapeHtml(label)
      } lead: ${escapeHtml(g.person.name ?? g.person.email)}</h1>
<p style="margin:0 0 8px 0;">They sent "${
        escapeHtml(g.form.name)
      }". Reply to this email to answer them directly.</p>${
        renderFacts(facts)
      }`;
    return {
      blanks,
      from: teamAlertFrom(),
      to: g.is_test
        ? [g.to]
        : teamAlertTo(String(g.step.to ?? "owner") as FormTeamTo),
      replyTo: g.person.email,
      subject: `${testPrefix}New ${label} lead: ${
        g.person.name ?? g.person.email
      } (${g.form.name})`,
      html: renderShell({
        preheader: `${g.person.name ?? ""} sent ${g.form.name}`,
        bodyHtml,
        supportEmail: "support@usemingla.com",
        logoUrl: LOGO_PILL_URL,
        footerAddress: "Mingla, Raleigh NC",
        label: "Team alert",
      }),
      text: facts.map(([k, v]) => `${k}: ${v}`).join("\n"),
      headers: { "Idempotency-Key": `forms-send-${g.send_id}` },
    };
  }
  const subject = testPrefix +
    mergeTokens(String(g.step.subject ?? ""), values, false);
  const generic = renderGenericBody(
    {
      variant: "admin_compose",
      title: subject.replace(testPrefix, ""),
      paragraphs: [],
      document: personalize(g.step.doc, values),
    } as never,
  );
  let body = generic.html;
  if (g.step.show_answers === true) body += renderFacts(answersFacts(g));
  const button = g.step.button as {
    text?: string;
    to?: { kind?: string; href?: string };
  } | undefined;
  if (button?.text) {
    const href = formButtonHref(button.to?.kind, button.to?.href);
    body += `<p style="margin:20px 0 0 0;"><a href="${
      escapeHtml(href)
    }" style="display:inline-block;padding:13px 22px;border-radius:999px;background:#111110;color:#FFFFFF;border:3px solid #EB7825;box-shadow:0 0 0 3px #EB7825;font-weight:600;text-decoration:none;">${
      escapeHtml(button.text)
    }</a></p>`;
  }
  const followUp = g.email_kind === "follow_up";
  const headers: Record<string, string> = {
    "Idempotency-Key": `forms-send-${g.send_id}`,
  };
  let unsubscribeUrl: string | null = null;
  if (followUp) {
    const token = await deps.signUnsubscribe(g.person.email, g.form.key);
    unsubscribeUrl = `${SITE}/unsubscribe?token=${encodeURIComponent(token)}`;
    headers["List-Unsubscribe"] = `<${SITE}/api/unsubscribe/one-click?token=${
      encodeURIComponent(token)
    }>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  let text = generic.text;
  let html: string;
  if (opts.layout === "personal") {
    // #4847: the words, then the signature; no logo, no frame (a follow-up keeps its unsubscribe line).
    const words = renderDocumentHtml(personalize(g.step.doc, values));
    const sig = (opts.signatureHtml ?? "").trim();
    html = personalShell(subject, words.html, sig, unsubscribeUrl);
    text = words.text +
      (sig ? `\n\n-- \n${htmlToText(sig)}` : "") +
      (unsubscribeUrl ? `\n\nUnsubscribe: ${unsubscribeUrl}` : "");
  } else {
    html = renderShell({
      preheader: generic.preheader,
      bodyHtml: body,
      supportEmail: "support@usemingla.com",
      logoUrl: LOGO_PILL_URL,
      footerAddress: "Mingla, Raleigh NC",
      actionBar: barFor(g),
      unsubscribeUrl,
    });
  }
  if (secret) {
    // Track every link except the unsubscribe ones and mailto, then add the open pixel.
    const hrefs = [
      ...new Set(
        [...html.matchAll(/<a [^>]*href="(https?:\/\/[^"]+)"/g)].map((m) =>
          m[1]
        ),
      ),
    ];
    for (const h of hrefs) {
      if (h.includes("/unsubscribe")) continue;
      const original = h.replace(/&amp;/g, "&");
      const tracked = await clickUrl(
        deps.trackBase,
        secret,
        g.send_id,
        original,
      );
      html = html.split(`href="${h}"`).join(`href="${escapeHtml(tracked)}"`);
    }
    const pixel = await openPixelUrl(deps.trackBase, secret, g.send_id);
    html = html.replace(
      "</body>",
      `<img src="${
        escapeHtml(pixel)
      }" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;" /></body>`,
    );
  }
  const sender = senderFor(g);
  return {
    blanks,
    from: sender.from,
    to: [g.to],
    replyTo: sender.replyTo,
    subject,
    html,
    text,
    headers,
  };
}

function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * #4847 M6 (E6, S23.11): From the card's main owner, by name, at the Mingla
 * sending address (today's sender format); replies go to the owner.
 */
export function senderFor(g: GateSend): { from: string; replyTo: string } {
  const from = String(g.step.from ?? "hosts");
  const owner = g.card?.owner_email ?? null;
  if (from === "owner" && owner) {
    const name = (g.card?.owner_name ?? "").replace(/[<>"\r\n]/g, "").trim() ||
      "Mingla";
    return { from: `${name} at Mingla <${FALLBACK_FROM}>`, replyTo: owner };
  }
  const base = formSender((from === "owner" ? "hosts" : from) as FormFrom);
  return String(g.step.reply_to ?? "") === "owner" && owner
    ? { from: base.from, replyTo: owner }
    : base;
}

/** #4640: new email buttons use the scheduler registry key; old saved flows keep their aliases. */
export function formButtonHref(kind?: string, href?: string): string {
  if (kind === "url" && href) return href;
  if (kind?.startsWith("scheduler:")) {
    const key = kind.slice("scheduler:".length);
    if (/^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$/.test(key)) {
      return `${SITE}/schedule?profile=${encodeURIComponent(key)}`;
    }
  }
  if (kind === "schedule_creators") return `${SITE}/schedule/creators`;
  if (kind === "schedule_locals") return `${SITE}/schedule/locals`;
  if (kind === "app") return `${SITE}/download`;
  return `${SITE}/schedule`;
}

export async function runSender(
  req: Request,
  deps: SenderDeps,
): Promise<Response> {
  const log = deps.log ?? ((l: string) => console.log(l));
  const service = deps.env("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const bearer = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
    "";
  if (!service || bearer !== service) {
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
    });
  }
  if (deps.env("FORMS_SENDER_PAUSED") === "1") {
    return Response.json({ claimed: 0, paused: true });
  }
  const resendKey = deps.env("RESEND_API_KEY") ?? "";
  const fetchImpl = deps.fetchImpl ?? fetch;
  const claimed = await deps.db.claim(50);
  const out = {
    claimed: claimed.length,
    sent: 0,
    skipped: 0,
    failed: 0,
    retry: 0,
    held: 0,
  };
  for (const c of claimed) {
    try {
      const g = await deps.db.gate(c.id);
      if (g.action !== "send") {
        out.skipped += 1;
        continue;
      }
      if (contactRuleStops(g)) {
        await deps.db.finish(c.id, "failed", "contact_rule", null);
        out.skipped += 1;
        log(`[forms-automation-sender] stopped send=${c.id} reason=contact_rule`);
        continue;
      }
      const email = await renderFormEmail(g, deps);
      // #4847 M6 S25.5: a blank on a card holds the email; nothing is posted.
      if (email.blanks.length > 0) {
        if (deps.db.hold) await deps.db.hold(c.id, email.blanks);
        else await deps.db.finish(c.id, "failed", "blank_fields", null);
        out.held += 1;
        log(
          `[forms-automation-sender] held send=${c.id} blanks=${email.blanks.length}`,
        );
        continue;
      }
      // Re-check right before the POST (an unsubscribe while we rendered).
      const again = await deps.db.gate(c.id);
      if (again.action !== "send") {
        out.skipped += 1;
        continue;
      }
      // #4847 test send lock: a recipient off MINGLA_SEND_ALLOWLIST fails the send; nothing is posted.
      const guard = checkRecipients([email.to].flat(), {
        env: deps.env,
        channel: "forms",
        log,
      });
      if (!guard.ok) {
        await deps.db.finish(c.id, "failed", guard.code, null);
        out.failed += 1;
        continue;
      }
      if (!resendKey) {
        await deps.db.finish(c.id, "retry", "resend_key_missing", null);
        out.retry += 1;
        continue;
      }
      let res: Response;
      try {
        res = await fetchImpl("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${resendKey}`,
            "Content-Type": "application/json",
            ...email.headers,
          },
          body: JSON.stringify({
            from: email.from,
            to: email.to,
            reply_to: email.replyTo,
            subject: email.subject,
            html: email.html,
            text: email.text,
            headers: Object.fromEntries(
              Object.entries(email.headers).filter(([k]) =>
                k.startsWith("List-")
              ),
            ),
          }),
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        await deps.db.finish(c.id, "retry", "network", null);
        out.retry += 1;
        log(`[forms-automation-sender] retry send=${c.id} reason=network`);
        continue;
      }
      if (res.ok) {
        const id =
          ((await res.json().catch(() => ({}))) as { id?: string }).id ?? null;
        // #4847 M6 S25.8: the exact copy that went is kept with the send.
        await deps.db.finish(c.id, "sent", null, id, email.html, email.subject);
        out.sent += 1;
      } else if (res.status === 429 || res.status >= 500) {
        await deps.db.finish(c.id, "retry", `resend_${res.status}`, null);
        out.retry += 1;
      } else {
        await deps.db.finish(c.id, "failed", `resend_${res.status}`, null);
        out.failed += 1;
      }
      log(
        `[forms-automation-sender] ${
          res.ok ? "sent" : "error"
        } send=${c.id} status=${res.status}`,
      );
    } catch (err) {
      await deps.db.finish(c.id, "retry", "render_error", null).catch(() => {});
      out.retry += 1;
      log(
        `[forms-automation-sender] render_error send=${c.id} ${
          err instanceof Error ? err.name : "error"
        }`,
      );
    }
  }
  return Response.json(out);
}
