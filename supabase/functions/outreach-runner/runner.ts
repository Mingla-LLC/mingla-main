// #4847 outreach-runner (Spec 5/8 E10), steps (a) to (d).
//
// pg_cron job `issue_4847_outreach_runner` posts here every 5 minutes with the
// vault service_role_key (the #3200 scheduled-caller rule, cronCallerAuth.ts).
// Each step is ONE rpc call, so each runs in its own transaction and one
// failing step never rolls back or blocks the others:
//   (a) automations    card events (stage entered, grade set, call outcome)
//                      start Pipeline and Grading automations, once per card (M6)
//   (b) unpark         parked cards come back as Next up items
//   (c) a_leads        an A lead that has no alert yet gets one (the grade
//                      trigger raises it at once; this is the safety net)
//   (d) stale_answers  answers gone stale become "Ask again" items
//   (f) setup_reminders #4847 B2: posts to setup-request {action:"sweep"} as the
//                      scheduled caller: setup reminders (day 3 and day 7), the day-10
//                      call task and the expiry task (setup-request/handler.ts runSweep)
//   (e) qualified_leads #4847 E11: a card's first A or B grade on a card from an
//                      ad is sent once as HostQualifiedLead / CreatorQualifiedLead /
//                      LocalQualifiedLead (qualifiedLeads.ts); claim, fire, finish
//   (i) round_emails   #4847 M43: the call schedule's follow-up email after a round's call
//                      logged as No answer, from the card owner's own Gmail (roundEmails.ts):
//                      claim, send, finish; only once the automation is published and on
//   (g) next_actions   #4847 M42: every open host card's one next action is re-worked
//                      (crm_engine_sweep): Work cards made, re-dated and closed by
//                      themselves; a first paid order moves Live to First sale
//   (h) escalate       #4847 M42: actions a working day late reach the team lead, one
//                      grouped message per person at 09:00 (crm_engine_escalate)
// The SQL side (outreach_runner_step) does nothing until
// ops_settings.outreach_runner.on is true, which ships false (Spec 5/8).
// Step (e) fires through the shared conversion path, which reads the ad
// platforms' existing connection keys; it adds no new secret.
// Logs carry the step name and counts only.

export const RUNNER_STEPS = [
  "automations",
  "unpark",
  "a_leads",
  "stale_answers",
  "qualified_leads",
  "setup_reminders",
  "round_emails",
  "next_actions",
  "escalate",
] as const;
export type RunnerStep = typeof RUNNER_STEPS[number];

export interface StepResult {
  step: RunnerStep;
  ok: boolean;
  done?: number;
  skipped?: string;
  error?: string;
}

export interface RunnerDeps {
  /** True when the bearer is the scheduled caller's. */
  authorized: (authorization: string | null) => Promise<boolean>;
  /** One step, one rpc call (its own transaction). */
  runStep: (
    step: RunnerStep,
  ) => Promise<{ data: unknown; error: { message?: string } | null }>;
  log?: (line: string) => void;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export async function runRunner(
  req: Request,
  deps: RunnerDeps,
): Promise<Response> {
  const log = deps.log ?? ((l: string) => console.log(l));
  if (req.method !== "POST") {
    return json(405, {
      ok: false,
      code: "method_not_allowed",
      message: "Use POST.",
    });
  }
  if (!(await deps.authorized(req.headers.get("authorization")))) {
    return json(401, {
      ok: false,
      code: "unauthorized",
      message: "Only the scheduler may run this.",
    });
  }
  const results: StepResult[] = [];
  for (const step of RUNNER_STEPS) {
    try {
      const { data, error } = await deps.runStep(step);
      if (error) {
        log(`[outreach-runner] step_failed step=${step}`);
        results.push({ step, ok: false, error: "step_failed" });
        continue;
      }
      const row = (data ?? {}) as { done?: unknown; skipped?: unknown };
      results.push({
        step,
        ok: true,
        done: typeof row.done === "number" ? row.done : undefined,
        skipped: typeof row.skipped === "string" ? row.skipped : undefined,
      });
      log(
        `[outreach-runner] step=${step} done=${
          typeof row.done === "number" ? row.done : 0
        }${typeof row.skipped === "string" ? ` skipped=${row.skipped}` : ""}`,
      );
    } catch (_e) {
      // A thrown client error is recorded and the next step still runs.
      log(`[outreach-runner] step_threw step=${step}`);
      results.push({ step, ok: false, error: "step_threw" });
    }
  }
  const failed = results.filter((r) => !r.ok).length;
  return json(failed > 0 ? 500 : 200, { ok: failed === 0, steps: results });
}
