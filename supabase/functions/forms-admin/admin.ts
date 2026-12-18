// #4452 §5.8 forms-admin: "Send me this email" and "Test the whole flow".
// #4847 M6 (S25, SC-32): "preview" renders an automation's email step with the
// sender's own renderer, filled from a picked card or the Harmattan Club sample
// card, and lists its blanks. The context comes from automation_preview_context
// through the caller's own JWT (it checks the Hosts and Creators area).
//
// Signed-in staff only: the caller's JWT must pass forms_can_edit() (checked
// through the caller's own client). Test emails go only to the caller's own
// staff email, prefixed "[Test]". A test flow is an is_test submission whose
// run sends every email in order to the caller, with waits of 1 minute; it
// never routes, never fires a Lead and is hidden from Results and Leads.

import { type GateSend, renderFormEmail } from "../forms-automation-sender/sender.ts";
// #4452 B19: Admin calls this from the browser (supabase.functions.invoke), so
// the preflight must be answered and every answer, errors included, must carry
// CORS headers. The shared Admin-function headers: the JWT is the gate, not
// the origin (no cookies), the same as every other Admin function.
import { corsHeaders } from "../_shared/cors.ts";

export const SAMPLE_ANSWERS: Record<string, unknown> = {
  name: "Ada Okafor", city: { label: "Lagos" }, what_do_you_make: "Video",
  your_main_social: { platform: "instagram", url: "https://instagram.com/ada.films" },
};

export interface AdminDeps {
  canEdit: () => Promise<boolean>;
  callerEmail: () => Promise<string | null>;
  loadForm: (formId: string) => Promise<{ id: string; key: string; name: string; audience: "host" | "creator" | "local"; draft: Record<string, unknown>; kind?: "form" | "flow"; flow: Record<string, unknown> | null; live_version_id: string | null; automation_live: number | null } | null>;
  sendEmail: (email: { from: string; to: string[]; replyTo: string; subject: string; html: string; text: string; headers: Record<string, string> }) => Promise<boolean>;
  markTested: (formId: string) => Promise<void>;
  startTestFlow: (formId: string, email: string) => Promise<string | null>;
  env: (n: string) => string | undefined;
  signUnsubscribe: (email: string, formKey: string) => Promise<string>;
  trackBase: string;
  /** #4847 M6: the preview's gate payload, read through the caller's JWT. */
  previewContext?: (automationId: string, stepId: string, recordId: string | null) => Promise<
    { data: GateSend | null; error: string | null }
  >;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** #4847 M6 S25: the exact email, before it goes. */
async function handlePreview(body: Record<string, unknown>, deps: AdminDeps): Promise<Response> {
  const automationId = typeof body.automation_id === "string" ? body.automation_id : "";
  const stepId = typeof body.step_id === "string" ? body.step_id : "";
  const recordId = typeof body.record_id === "string" && body.record_id !== "" ? body.record_id : null;
  if (!UUID.test(automationId) || !/^[a-z0-9_-]{2,40}$/.test(stepId) || (recordId !== null && !UUID.test(recordId))) {
    return Response.json({ error: "validation", message: "Pick an automation, an email step and (optionally) a card." }, { status: 400 });
  }
  if (!deps.previewContext) return Response.json({ error: "unavailable" }, { status: 503 });
  const ctx = await deps.previewContext(automationId, stepId, recordId);
  if (ctx.error || !ctx.data) {
    return Response.json({ error: "preview_failed", message: ctx.error ?? "That email could not be filled." }, { status: 409 });
  }
  // The same renderer the sender uses, so the preview is the email that goes.
  const email = await renderFormEmail(ctx.data, deps);
  // #4847 P6 (S25.5): the same email with each blank marked where it sits, for the preview frame.
  const marked = email.blanks.length ? await renderFormEmail(ctx.data, deps, { markBlanks: true }) : email;
  return Response.json({
    subject: email.subject, html: email.html, from: email.from, reply_to: email.replyTo,
    blanks: email.blanks, sample: ctx.data.sample === true,
    marked_html: marked.html, marked_subject: marked.subject,
  });
}

function emailSteps(steps: unknown): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const walk = (list: unknown, waited: boolean) => {
    let w = waited;
    for (const s of Array.isArray(list) ? list as Array<Record<string, unknown>> : []) {
      if (s.type === "wait") w = true;
      else if (s.type === "email" || s.type === "team") out.push({ ...s, _kind: s.type === "team" ? "team_alert" : w ? "follow_up" : "confirmation" });
      else if (s.type === "branch") { walk(s.yes, w); walk(s.no, w); }
    }
  };
  walk(steps, false);
  return out;
}

/** The same response with the Admin CORS headers added. */
function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(corsHeaders)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export async function handleAdmin(req: Request, deps: AdminDeps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { status: 200, headers: corsHeaders });
  try {
    return withCors(await handleAdminPost(req, deps));
  } catch (err) {
    console.error("[forms-admin] server_error", err instanceof Error ? err.name : "unknown");
    return withCors(Response.json({ error: "server", message: "Something on the server failed. Try again." }, { status: 500 }));
  }
}

async function handleAdminPost(req: Request, deps: AdminDeps): Promise<Response> {
  if (req.method !== "POST") return Response.json({ error: "method" }, { status: 405 });
  let body: Record<string, unknown> | null;
  try { body = await req.json(); } catch { body = null; }
  // #4847 M6: a preview needs a signed-in caller; its RPC checks the Hosts and
  // Creators area (automations are not form edits) and it sends nothing.
  if (body?.action === "preview") {
    if (!(await deps.callerEmail())) return Response.json({ error: "forbidden" }, { status: 403 });
    return await handlePreview(body, deps);
  }
  // #4847 P6 (S25): "Send me a test" for a card automation's email step: the same render as the
  // preview, to the caller only, "[Test]" first. A step with a blank is not sent (it would be held).
  if (body?.action === "test_card_email") {
    const me = await deps.callerEmail();
    if (!me) return Response.json({ error: "forbidden" }, { status: 403 });
    const preview = await handlePreview(body, deps);
    if (preview.status !== 200) return preview;
    const ctx = await deps.previewContext!(String(body.automation_id), String(body.step_id), typeof body.record_id === "string" && body.record_id ? body.record_id : null);
    if (!ctx.data) return Response.json({ error: "preview_failed" }, { status: 409 });
    const email = await renderFormEmail({ ...ctx.data, is_test: true, to: me }, deps);
    if (email.blanks.length > 0) {
      return Response.json({ error: "blanks", blanks: email.blanks, message: `Fill ${email.blanks.join(", ")} first: an email with a blank is held, not sent.` }, { status: 409 });
    }
    email.to = [me];   // a test never reaches the card or a team inbox
    if (!email.subject.startsWith("[Test]")) email.subject = `[Test] ${email.subject}`;
    const ok = await deps.sendEmail(email);
    return Response.json({ sent: ok ? 1 : 0, to: me }, { status: ok ? 200 : 502 });
  }
  if (!(await deps.canEdit())) return Response.json({ error: "forbidden", message: "You don't have edit access" }, { status: 403 });
  const me = await deps.callerEmail();
  if (!me) return Response.json({ error: "forbidden" }, { status: 403 });
  if (!body || typeof body !== "object") return Response.json({ error: "validation" }, { status: 400 });
  const formId = typeof body.form_id === "string" ? body.form_id : "";
  const form = formId ? await deps.loadForm(formId) : null;
  if (!form) return Response.json({ error: "form_not_found" }, { status: 404 });

  if (body.action === "test_email") {
    let steps = emailSteps((form.flow as { steps?: unknown } | null)?.steps);
    if (typeof body.step_id === "string") steps = steps.filter((s) => s.id === body.step_id);
    if (steps.length === 0) return Response.json({ error: "no_email_steps" }, { status: 409 });
    let sent = 0;
    for (const [i, step] of steps.entries()) {
      const g: GateSend = {
        action: "send", send_id: crypto.randomUUID(), run_id: "test", attempts: 1,
        email_kind: step._kind as GateSend["email_kind"], step, to: me, is_test: true,
        person: { email: me, name: "Ada Okafor", answers: SAMPLE_ANSWERS, page: "/creators", spot: "after-steps",
          utm_source: "meta", utm_campaign: "creators-lagos-nov", label: form.audience, ads_allowed: true, click_source: "meta",
          time_zone: "Africa/Lagos" },
        form: { id: form.id, key: form.key, name: form.name, audience: form.audience,
          fields: ((form.draft.fields ?? []) as Array<Record<string, unknown>>) },
      };
      const email = await renderFormEmail(g, deps);
      email.subject = email.subject.replace(/^\[Test\] /, steps.length > 1 ? `[Test ${i + 1}/${steps.length}] ` : "[Test] ");
      email.to = [me];   // a test never reaches a team inbox or a person
      if (await deps.sendEmail(email)) sent += 1;
    }
    if (sent > 0) await deps.markTested(form.id);
    return Response.json({ sent, tested: sent > 0 });
  }

  if (body.action === "test_flow") {
    // #4847 S2: a flow is tested step by step on its own page (Send me a test: an is_test response), not with a form's sample answers.
    if (form.kind === "flow") {
      return Response.json({ error: "use_flow_test", message: "Test a flow from its page with Send me a test." }, { status: 409 });
    }
    if (!form.live_version_id || !form.automation_live) {
      return Response.json({ error: "publish_first", message: "Publish the form and its emails first." }, { status: 409 });
    }
    const run = await deps.startTestFlow(form.id, me);
    return Response.json({ run_id: run, message: "Test run sent to you: every email in order, with sample answers." });
  }
  return Response.json({ error: "validation" }, { status: 400 });
}
