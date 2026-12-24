/**
 * Ve3 — orchestrate admin venue claim review (RPC + email + push + audit).
 */

import "../_shared/sendGuardInstall.ts"; // #4847 test send lock (no effect unless MINGLA_SEND_ALLOWLIST is set)
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  buildClaimApprovedEmail,
  defaultVenuePublicUrl,
} from "../_shared/email/claimApprovedEmail.ts";
import { buildClaimRejectedEmail } from "../_shared/email/claimRejectedEmail.ts";
import {
  assertNotResendSandbox,
  EMAIL_SENDERS,
  formatSenderHeader,
  renderTransactionalEmail,
} from "../_shared/email/index.ts";
import { sendPush } from "../_shared/push-utils.ts";
// META-ORCH-1062 Phase 2 — the batch bouncer edge fns (run-bouncer /
// run-pre-photo-bouncer) ONLY accept city_id/all_cities (they 400 on a single
// place), so SPEC option (a) is not viable. Per SPEC §2.2 option (b) we import
// the pure deterministic bouncer and re-evaluate the ONE linked row in-process
// on approve. The approval wrapper is already the sole go-live writer for claims
// (Constitution #2 preserved — no third uncoordinated is_servable writer added).
import { bounce, type PlaceRow } from "../_shared/bouncer.ts";
// ORCH-1263 §A5 (D-A) — approve-time application of authored content. The
// claim path stages everything pre-approve (stage-only write model); THIS
// function is where authored truth (venue cover + venue-keyed brand_hours +
// business_authoring_inputs + business_gallery_urls) lands on the live place,
// with pre-application values archived first-archive-wins.
import {
  type BrandHoursDbRow,
  buildAuthoredApplyPatch,
} from "../_shared/authoredApply.ts";
// META-ORCH-1074 Sub-A: write a business.claim_decision notification row
// (inbox + business-app push) alongside the existing email + legacy raw push.
// Single recipient = the brand owner (brandRow.account_id). business.* routes
// to the business OneSignal app automatically via notify-dispatch.
import { dispatchNotification } from "../_shared/stripeEdgeAuth.ts";
import {
  auditActionForReview,
  feedbackPushCopy,
  normalizeVenueFeedbackBody,
  normalizeVenueReviewBody,
  pushCopyForReview,
} from "./reviewLogic.ts";
// Issue #3386 — admin decision on a host's live-venue details change request.
import {
  normalizeVenueDetailsChangeReviewBody,
  readVenueDetailsChangeDecision,
  VENUE_DETAILS_CHANGE_NOTIFICATION_TYPE,
  VENUE_DETAILS_CHANGE_REVIEW_ACTION,
  venueDetailsChangeDecisionCopy,
  venueDetailsChangeDeepLink,
  venueDetailsChangeIdempotencyKey,
  venueDetailsChangeRecipients,
} from "./venueDetailsChangeReview.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// deno-lint-ignore no-explicit-any
type AdminClient = any;

// META-ORCH-1062 — the bouncer-relevant projection of a place_pool row. Matches
// _shared/bouncer.ts PlaceRow (id, name, lat, lng, types, business_status,
// website, opening_hours, photos, stored_photo_urls, review_count, rating).
const BOUNCER_SELECT =
  "id, name, lat, lng, types, business_status, website, opening_hours, photos, stored_photo_urls, fetched_via, review_count, rating";

// META-ORCH-1290 D-1 / SC-10 — the ≥5-gallery deck gate, RELOCATED from the
// retired pipeline confirm step (handleConfirmAiOutputs) to approve. Duplicated
// here (NOT imported from run-business-place-authoring-pipeline) because a
// cross-edge-function import would pull the pipeline's entire Gemini dependency
// tree into this function's deploy bundle. Kept identical in intent to the
// pipeline's businessGateReasons(GALLERY_MIN=5).
const GALLERY_MIN = 5;
function galleryCount(place: Record<string, unknown>): number {
  const raw = (place as { business_gallery_urls?: unknown }).business_gallery_urls;
  return Array.isArray(raw)
    ? raw.filter((u): u is string => typeof u === "string" && u.length > 0).length
    : 0;
}

interface GoLiveResult {
  rebounced: boolean;
  servable: boolean;
  bounce_reasons: string[];
  scored_signals: string[];
  failed_signals: Array<{ signal_id: string; error: string }>;
  // #4276: signals the scorer answered but did not score this place for
  // (held_old_result, or written=0), with the reason. Not counted as scored.
  unscored_signals: Array<{ signal_id: string; reason: string }>;
  rolled_back: boolean;
  // #4276: the city pipeline is holding this place (serving_hold). The hold
  // trigger keeps is_servable false, so the place is not live until the city
  // pipeline releases it.
  held: boolean;
  held_message: string | null;
}

// #4276: what a scorer reply says about ONE place. A reply that reports the
// place as held_old_result, or that wrote nothing, did not score it. A reply
// without those fields (an older scorer) is read as scored, as before.
export function scorerReplyUnscoredReason(reply: unknown): string | null {
  if (reply === null || typeof reply !== "object") return null;
  const r = reply as Record<string, unknown>;
  if (typeof r.held_old_result === "number" && r.held_old_result > 0) {
    return "held_old_result: its older Intelligence result is held, so the scorer left it untouched";
  }
  if (typeof r.written === "number" && r.written === 0) {
    if (typeof r.vetoed_count === "number" && r.vetoed_count > 0) {
      return "not_written: vetoed for this signal";
    }
    if (typeof r.ineligible_count === "number" && r.ineligible_count > 0) {
      return "not_written: not eligible for this signal";
    }
    return "not_written: the scorer wrote no score for this place";
  }
  return null;
}

export const HELD_BY_CITY_PIPELINE_MESSAGE =
  "Approved, but not live: the city pipeline is holding this place. It goes live when the city pipeline releases it.";

// META-ORCH-1062 Phase 4 — pure builder for the run-signal-scorer per-place
// invoke body. The scorer hard-requires BOTH signal_id AND place_ids; the live
// keystone bug (1062-A) was a call that passed place_ids ONLY → the scorer
// 400'd `signal_id is required` → place_scores was never produced. This builder
// makes the contract explicit + unit-testable (I-SCORER-INVOKE-HAS-SIGNAL-ID).
export function buildScorerInvokeBody(
  signalId: string,
  placePoolId: string,
): { signal_id: string; place_ids: string[] } {
  if (!signalId) throw new Error("signal_id is required");
  return { signal_id: signalId, place_ids: [placePoolId] };
}

// META-ORCH-1062 Phase 2/4 — the approve go-live orchestration. Pure-ish: all IO
// goes through the injected service-role admin client. Returns a structured
// result the response surfaces so the admin sees exactly what happened (no
// silent failure — Constitution #5).
// META-ORCH-1062 QA: exported (was module-private) so the tester's adversarial
// regression test can drive the full approve orchestration (re-bounce gate,
// Q1 partial-vs-total rollback, ordering) with an injected fake admin client.
// No behavior change — export keyword only.
export async function runApproveGoLive(
  admin: AdminClient,
  placePoolId: string,
  scoreVetoes: Record<string, unknown> | null,
  // META-ORCH-1290 D-1 / SC-10: opt-in ≥5-gallery deck gate at approve. Defaults
  // false so the pre-1290 3-arg callers (incl. pinned tests) are unchanged; the
  // real approve path (approveGoLiveWithAuthoredApply, one-submission) passes true.
  enforceBusinessGalleryGate = false,
): Promise<GoLiveResult> {
  const result: GoLiveResult = {
    rebounced: false,
    servable: false,
    bounce_reasons: [],
    scored_signals: [],
    failed_signals: [],
    unscored_signals: [],
    rolled_back: false,
    held: false,
    held_message: null,
  };

  // ── Phase 2: re-bounce the linked row over its CURRENT data ────────────────
  // META-ORCH-1290: + business_gallery_urls for the relocated ≥5 gallery gate.
  const { data: ppRow, error: ppErr } = await admin
    .from("place_pool")
    .select(`${BOUNCER_SELECT}, business_gallery_urls`)
    .eq("id", placePoolId)
    .maybeSingle();
  if (ppErr || !ppRow) {
    console.error(
      "[admin-review-venue-claim] re-bounce read",
      ppErr?.message ?? "place_pool row not found",
    );
    return result; // identity already verified; deck go-live skipped, reasons empty
  }

  const verdict = bounce(ppRow as PlaceRow);
  result.rebounced = true;

  // META-ORCH-1290 D-1 / SC-10: fold the relocated ≥5-gallery deck gate into the
  // go-live servability decision when enforced. A venue that clears the shared
  // bouncer but has <5 gallery photos is verified-but-off-deck (identical
  // semantics to today's needs_fix, now enforced at approve).
  const galleryReasons = (enforceBusinessGalleryGate &&
      galleryCount(ppRow as Record<string, unknown>) < GALLERY_MIN)
    ? [`GALLERY_MIN:${galleryCount(ppRow as Record<string, unknown>)}`]
    : [];
  const allReasons = [...verdict.reasons, ...galleryReasons];
  result.bounce_reasons = allReasons;

  // Always record the bouncer verdict + reasons so the admin can see why a
  // venue can't go live yet (Q3=(b): verified identity, deck-eligibility stored
  // separately as a reason).
  const nowIso = new Date().toISOString();
  if (!verdict.is_servable || galleryReasons.length > 0) {
    await admin
      .from("place_pool")
      .update({
        bouncer_reason: allReasons.join(";") || null,
        bouncer_validated_at: nowIso,
      })
      .eq("id", placePoolId);
    // Do NOT flip is_servable. Claim stays verified; venue stays off-deck
    // (a bouncer reason or a short gallery).
    return result;
  }

  // ── Phase 4: flip servable (committed BEFORE scoring — the scorer's SELECT
  // filters is_servable=true) then score per active signal ───────────────────
  const livePatch: Record<string, unknown> = {
    is_servable: true,
    is_active: true,
    bouncer_reason: null,
    bouncer_validated_at: nowIso,
  };
  if (scoreVetoes !== null) livePatch.ai_signal_scores_veto = scoreVetoes;
  const { error: liveErr } = await admin
    .from("place_pool")
    .update(livePatch)
    .eq("id", placePoolId);
  if (liveErr) {
    console.error("[admin-review-venue-claim] go-live update", liveErr.message);
    return result; // flip failed; nothing to score
  }
  // #4276: read the row back. A place the city pipeline holds (serving_hold) is
  // parked by the hold trigger with is_servable=false, so the update above did
  // not make it live. Report that plainly instead of claiming it is servable.
  const { data: liveRow, error: liveReadErr } = await admin
    .from("place_pool")
    .select("is_servable, serving_hold")
    .eq("id", placePoolId)
    .maybeSingle();
  if (liveReadErr) {
    console.error("[admin-review-venue-claim] go-live read-back", liveReadErr.message);
  }
  const back = (liveRow ?? null) as { is_servable?: unknown; serving_hold?: unknown } | null;
  if (back?.serving_hold === true || back?.is_servable === false) {
    result.servable = false;
    result.held = back?.serving_hold === true;
    result.held_message = result.held ? HELD_BY_CITY_PIPELINE_MESSAGE : null;
  } else {
    result.servable = true;
  }

  // Load the active signals (16 live). Score ONCE PER SIGNAL with signal_id +
  // place_ids — the live keystone bug (1062-A) was the missing signal_id.
  const { data: signals, error: sigErr } = await admin
    .from("signal_definitions")
    .select("id")
    .eq("is_active", true);
  if (sigErr || !Array.isArray(signals)) {
    console.error(
      "[admin-review-venue-claim] signal_definitions read",
      sigErr?.message ?? "no signals",
    );
    // No signals to score → treat as total failure (Q1 rollback below).
    result.failed_signals.push({
      signal_id: "*",
      error: sigErr?.message ?? "signal_definitions_unavailable",
    });
  } else {
    for (const sig of signals as Array<{ id: string }>) {
      const signalId = sig.id;
      try {
        const { data: scoreRes, error: scoreErr } = await admin.functions
          .invoke("run-signal-scorer", {
            // I-SCORER-INVOKE-HAS-SIGNAL-ID: BOTH keys are required; the scorer
            // 400s on a missing signal_id. NEVER drop signal_id here.
            body: buildScorerInvokeBody(signalId, placePoolId),
          });
        if (scoreErr) {
          console.error(
            `[admin-review-venue-claim] scorer signal=${signalId}`,
            scoreErr.message ?? String(scoreErr),
          );
          result.failed_signals.push({ signal_id: signalId, error: scoreErr.message ?? "invoke_error" });
        } else {
          const unscored = scorerReplyUnscoredReason(scoreRes);
          if (unscored !== null) {
            result.unscored_signals.push({ signal_id: signalId, reason: unscored });
          } else {
            result.scored_signals.push(signalId);
          }
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error(`[admin-review-venue-claim] scorer signal=${signalId}`, msg);
        result.failed_signals.push({ signal_id: signalId, error: msg });
      }
    }
  }

  // Q1=(b): if EVERY signal-scoring call failed, roll the servable flip back to
  // false so we never leave a servable-but-unscored row. A partial success
  // (≥1 scored signal) keeps the venue live — the venue ranks on the signals it
  // qualified for, and the Sub-D cron retries the rest.
  const totalFailure = result.scored_signals.length === 0 &&
    result.failed_signals.length > 0;
  if (totalFailure) {
    const { error: rbErr } = await admin
      .from("place_pool")
      .update({
        is_servable: false,
        bouncer_reason: "scoring_failed_on_approve",
        bouncer_validated_at: new Date().toISOString(),
      })
      .eq("id", placePoolId);
    if (rbErr) {
      console.error("[admin-review-venue-claim] servable rollback", rbErr.message);
    }
    result.servable = false;
    result.rolled_back = true;
  }

  return result;
}

// ORCH-1263 §A5 — read authored truth for ONE venue and apply it to the live
// place in a single UPDATE. Exported for the T-C3 ordering test. Idempotent:
// a resubmit → re-approve re-applies current authored truth (the archive is
// first-archive-wins inside buildAuthoredApplyPatch and untouched on re-runs).
// Throws on any read/write failure — the caller treats that as fail-close.
export async function applyAuthoredContentOnApprove(
  admin: AdminClient,
  venueId: string,
): Promise<{ place_pool_id: string; applied_keys: string[] }> {
  const { data: venueRow, error: venueErr } = await admin
    .from("venue_listings")
    .select("id, brand_id, place_pool_id, cover_media_url, cover_media_type")
    .eq("id", venueId)
    .maybeSingle();
  if (venueErr) throw new Error(`authored_apply_venue_read:${venueErr.message}`);
  if (!venueRow) throw new Error("authored_apply_venue_not_found");
  const placePoolId = (venueRow as { place_pool_id?: string | null }).place_pool_id ?? null;
  if (placePoolId === null) throw new Error("authored_apply_no_place_pool_id");

  const { data: brandRow, error: brandErr } = await admin
    .from("brands")
    .select("id, account_id")
    .eq("id", (venueRow as { brand_id: string }).brand_id)
    .maybeSingle();
  if (brandErr) throw new Error(`authored_apply_brand_read:${brandErr.message}`);
  if (!brandRow || typeof brandRow.account_id !== "string") {
    throw new Error("authored_apply_brand_not_found");
  }

  const { data: hoursRows, error: hoursErr } = await admin
    .from("brand_hours")
    .select("weekday, open_time, close_time, is_closed")
    .eq("venue_id", venueId)
    .order("weekday", { ascending: true });
  if (hoursErr) throw new Error(`authored_apply_hours_read:${hoursErr.message}`);

  const { data: placeRow, error: placeErr } = await admin
    .from("place_pool")
    .select("*")
    .eq("id", placePoolId)
    .maybeSingle();
  if (placeErr) throw new Error(`authored_apply_place_read:${placeErr.message}`);
  if (!placeRow) throw new Error("authored_apply_place_not_found");

  const patch = buildAuthoredApplyPatch({
    place: placeRow as Record<string, unknown>,
    venue: {
      cover_media_url: (venueRow as { cover_media_url?: string | null }).cover_media_url ?? null,
      cover_media_type: (venueRow as { cover_media_type?: string | null }).cover_media_type ?? null,
    },
    brandHours: (hoursRows ?? []) as BrandHoursDbRow[],
    ownerUserId: brandRow.account_id,
  });

  const { error: applyErr } = await admin
    .from("place_pool")
    .update(patch)
    .eq("id", placePoolId);
  if (applyErr) throw new Error(`authored_apply_update:${applyErr.message}`);

  return { place_pool_id: placePoolId, applied_keys: Object.keys(patch) };
}

// ORCH-1263 §A5 ordering (binding): authored content applies AFTER
// biz_review_venue_claim('approve'), BEFORE runApproveGoLive — so the
// re-bounce + per-signal scoring run over AUTHORED content (and the scorer's
// business_hero_video_present boost sees the authored hero). Application
// failure → structured error, go-live NOT attempted (fail-close: never a
// verified claim whose authored content failed to land — admin re-approves,
// which is idempotent). Exported for the T-C3 fake-client ordering test.
export async function approveGoLiveWithAuthoredApply(
  admin: AdminClient,
  venueId: string,
  placePoolId: string,
  scoreVetoes: Record<string, unknown> | null,
  // META-ORCH-1290 D-2: the brand id for the approve-time evaluate_signals
  // invoke. Trailing + optional so the pre-1290 4-arg callers (incl. the pinned
  // T-C3 tests) are unchanged: WITHOUT brandId this behaves exactly as pre-1290
  // (no eval, no gallery gate); WITH brandId (the real one-submission approve
  // path) it runs the score-on-approve eval + the ≥5-gallery gate.
  brandId?: string,
): Promise<
  | { ok: true; applied_keys: string[]; goLive: GoLiveResult }
  | { ok: false; error: string }
> {
  let appliedKeys: string[];
  try {
    const applied = await applyAuthoredContentOnApprove(admin, venueId);
    appliedKeys = applied.applied_keys;
  } catch (applyErr) {
    const msg = applyErr instanceof Error ? applyErr.message : String(applyErr);
    console.error("[admin-review-venue-claim] authored apply failed", msg);
    // Fail-close: runApproveGoLive is NOT invoked (no servable flip, no scoring).
    return { ok: false, error: msg };
  }

  const isOneSubmissionApprove = typeof brandId === "string" && brandId.length > 0;

  // META-ORCH-1290 D-2/OQ-3: score-on-approve. BETWEEN authored-apply and go-live
  // (F-9 ordering), invoke the pipeline's evaluate_signals action service-to-
  // service (admin uses the service-role key → the Authorization the pipeline's
  // requireServiceRole accepts). The eval writes place_pool.ai_signal_scores +
  // photo_analysis + facet columns over the JUST-APPLIED authored content, so
  // run-signal-scorer (in runApproveGoLive) blends FRESH AI scores. FAIL-CLOSE:
  // any eval error means NO servable flip + NO place_scores — the claim stays
  // verified (identity) but off-deck; the admin re-approves (idempotent). Mirrors
  // the authored-apply fail-close above.
  // (I-PROPOSED-1290-NO-BUSINESS-SIGNAL-SCORES-PRE-APPROVE: scores are computed
  // HERE at approve, never at authoring — reverting re-introduces pre-approval scoring.)
  if (isOneSubmissionApprove) {
    try {
      const { data: evData, error: evErr } = await admin.functions.invoke(
        "run-business-place-authoring-pipeline",
        {
          body: {
            action: "evaluate_signals",
            brand_id: brandId,
            venue_id: venueId,
            place_pool_id: placePoolId,
          },
        },
      );
      // functions.invoke sets evErr on a non-2xx eval; a 2xx error-kind body is
      // also treated as fail-close.
      if (evErr) {
        const detail = evErr instanceof Error ? evErr.message : String(evErr);
        console.error("[admin-review-venue-claim] signal eval failed", detail);
        return { ok: false, error: `signal_eval_failed:${detail}` };
      }
      if (
        evData !== null && typeof evData === "object" &&
        (evData as { kind?: unknown }).kind === "error"
      ) {
        const detail = String((evData as { message?: unknown }).message ?? "eval_error");
        console.error("[admin-review-venue-claim] signal eval error body", detail);
        return { ok: false, error: `signal_eval_failed:${detail}` };
      }
    } catch (evThrow) {
      const detail = evThrow instanceof Error ? evThrow.message : String(evThrow);
      console.error("[admin-review-venue-claim] signal eval threw", detail);
      return { ok: false, error: `signal_eval_failed:${detail}` };
    }
  }

  const goLive = await runApproveGoLive(
    admin,
    placePoolId,
    scoreVetoes,
    isOneSubmissionApprove, // enforce the ≥5-gallery deck gate on the real path
  );
  return { ok: true, applied_keys: appliedKeys, goLive };
}

export async function handleAdminReviewVenueClaim(
  req: Request,
): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("authorization");
    if (!authHeader) return json({ error: "No authorization header" }, 401);

    const rawBody = await req.json().catch(() => null);

    const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: userErr } = await userClient.auth.getUser();
    if (userErr || !user) return json({ error: "Unauthorized" }, 401);

    const { data: isAdmin, error: adminErr } = await userClient.rpc(
      "is_admin_user",
    );
    if (adminErr) return json({ error: adminErr.message }, 500);
    if (isAdmin !== true) return json({ error: "Forbidden" }, 403);

    // META-ORCH-1062 Phase 1 — pre-review admin write actions (tweak_fields /
    // score_override). These do NOT run biz_review_venue_claim; they call the
    // dedicated SECURITY DEFINER RPCs (which re-assert is_admin_user) and write
    // their own admin_audit_log row, then return early. The RPCs are the
    // server-side authority; this wrapper just shares the admin-gate + audit path.
    const rawAction =
      rawBody !== null && typeof rawBody === "object"
        ? String((rawBody as { action?: unknown }).action ?? "")
        : "";
    // Issue #3386 — approve or reject a host's change to a LIVE venue's name,
    // category or address. The RPC re-asserts is_admin_user() as its first
    // statement, applies the change atomically (or records the reason) and
    // writes admin_audit_log itself, so this wrapper adds no second audit row.
    // It then tells the brand owner and the requester through notify-dispatch
    // (inbox + business push), the business.claim_decision pattern. A failed
    // notification never undoes the decision. Returns early.
    if (rawAction === VENUE_DETAILS_CHANGE_REVIEW_ACTION) {
      const parsed = normalizeVenueDetailsChangeReviewBody(rawBody);
      if (!parsed.ok) return json({ error: parsed.error }, 400);

      const { data: decisionRes, error: decisionErr } = await userClient.rpc(
        "admin_review_venue_details_change",
        {
          p_venue_id: parsed.venueId,
          p_request_id: parsed.requestId,
          p_decision: parsed.decision,
          p_reason: parsed.reason,
        },
      );
      if (decisionErr) return json({ error: decisionErr.message }, 400);

      const receipt = readVenueDetailsChangeDecision(decisionRes);
      if (!receipt.ok) {
        // Withdrawn, replaced by a newer request, or already decided.
        return json({ ok: false, code: receipt.code }, 409);
      }

      let notified = 0;
      if (!receipt.noop) {
        const adminDecision = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
        const { data: decisionBrand, error: decisionBrandErr } = await adminDecision
          .from("brands")
          .select("account_id")
          .eq("id", receipt.brandId)
          .maybeSingle();
        if (decisionBrandErr) {
          console.warn(
            "[admin-review-venue-claim] review_details_change brand lookup",
            decisionBrandErr.message,
          );
        }
        const copy = venueDetailsChangeDecisionCopy(
          receipt.decision,
          receipt.venueName,
          receipt.rejectionReason,
        );
        const recipients = venueDetailsChangeRecipients(
          (decisionBrand as { account_id?: string | null } | null)?.account_id ?? null,
          receipt.requestedBy,
        );
        for (const userId of recipients) {
          try {
            await dispatchNotification({
              userId,
              brandId: receipt.brandId,
              type: VENUE_DETAILS_CHANGE_NOTIFICATION_TYPE,
              title: copy.title,
              body: copy.body,
              data: {
                decision: receipt.decision,
                venueId: receipt.venueId,
                requestId: receipt.requestId,
                rejectionReason: receipt.rejectionReason ?? undefined,
              },
              relatedId: receipt.venueId,
              relatedType: "venue",
              idempotencyKey: venueDetailsChangeIdempotencyKey(
                receipt.requestId,
                receipt.decision,
                userId,
              ),
              deepLink: venueDetailsChangeDeepLink(receipt.venueId),
            });
            notified += 1;
          } catch (notifyErr) {
            console.warn(
              "[admin-review-venue-claim] venue details change notification failed (non-fatal):",
              notifyErr instanceof Error ? notifyErr.message : String(notifyErr),
            );
          }
        }
      }

      return json({ ok: true, result: decisionRes, notified });
    }

    // ORCH-1064 — admin leaves a structured feedback round on a pending claim.
    // Like tweak_fields/score_override: call the dedicated SECURITY DEFINER RPC
    // (which re-asserts is_admin_user) through the user client, write an
    // admin_audit_log row, and additionally fire the business push (the RPC has
    // no server-only side-effect; the wrapper owns the push + audit). Returns early.
    if (rawAction === "add_feedback") {
      const adminEarly = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
      // META-ORCH-1255: feedback is keyed to the VENUE row.
      const parsed = normalizeVenueFeedbackBody(rawBody);
      if (!parsed.ok) return json({ error: parsed.error }, 400);

      const { data: fbRes, error: fbErr } = await userClient.rpc(
        "admin_add_venue_claim_feedback",
        {
          p_venue_id: parsed.venueId,
          p_items: parsed.items,
          p_overall_message: parsed.overallMessage,
        },
      );
      if (fbErr) return json({ error: fbErr.message }, 400);

      const round =
        fbRes !== null && typeof fbRes === "object"
          ? (fbRes as { round?: unknown }).round ?? null
          : null;
      const itemCount =
        fbRes !== null && typeof fbRes === "object"
          ? (fbRes as { item_count?: unknown }).item_count ?? null
          : null;

      await adminEarly.from("admin_audit_log").insert({
        admin_email: user.email ?? "unknown",
        action: "venue_claim_feedback",
        target_type: "venue_claim",
        target_id: parsed.venueId,
        metadata: { round, item_count: itemCount },
      });

      // Push the business owner. META-ORCH-1255: resolve the venue row first
      // (name for the copy), then its brand for account_id.
      let pushSent = false;
      const { data: fbVenue, error: fbVenueErr } = await adminEarly
        .from("venue_listings")
        .select("id, name, brand_id")
        .eq("id", parsed.venueId)
        .maybeSingle();
      if (fbVenueErr) {
        console.warn(
          "[admin-review-venue-claim] add_feedback venue lookup",
          fbVenueErr.message,
        );
      }
      const fbBrandId = typeof fbVenue?.brand_id === "string" ? fbVenue.brand_id : null;
      const { data: fbBrand, error: fbBrandErr } = fbBrandId !== null
        ? await adminEarly
          .from("brands")
          .select("name, account_id")
          .eq("id", fbBrandId)
          .maybeSingle()
        : { data: null, error: null };
      if (fbBrandErr) {
        console.warn(
          "[admin-review-venue-claim] add_feedback brand lookup",
          fbBrandErr.message,
        );
      }
      if (fbBrand && typeof fbBrand.account_id === "string" && fbBrandId !== null) {
        const copy = feedbackPushCopy(
          (fbVenue?.name as string | null) ?? (fbBrand.name as string) ?? "Your venue",
        );
        pushSent = await sendPush({
          targetUserId: fbBrand.account_id,
          title: copy.title,
          body: copy.body,
          data: {
            type: "venue_claim_feedback",
            brand_id: fbBrandId,
            venue_id: parsed.venueId,
            round,
            // ORCH-1082 Gap VC + META-ORCH-1255: land on the venue-scoped
            // listing (the kept alias route forwards, Leg B #13).
            deepLink: `mingla-business://brand/${fbBrandId}/listing?venue=${parsed.venueId}&focus=feedback`,
          },
          androidChannelId: "system",
          // ORCH-1082 Gap VC: this is a direct sendPush (bypasses notify-dispatch),
          // so resolveOneSignalApp is never invoked. The target is the organiser
          // (brand owner = a business-app user); without app:"business" sendPush
          // defaults to the consumer app and the push reaches nobody.
          //   - https://documentation.onesignal.com/docs/keys-and-ids
          app: "business",
        });
      }

      return json({ ok: true, round, item_count: itemCount, push_sent: pushSent });
    }

    // ORCH-1066 — deck-score-tuner write actions. Place-keyed (not brand-keyed):
    // they target ANY place_pool row (Google-seeded or claimed, servable or
    // pending). Like tweak_fields/score_override, each calls its dedicated
    // SECURITY DEFINER RPC through the user client (so is_admin_user() sees
    // auth.uid()), writes an admin_audit_log row via the service-role client, and
    // returns early. verify_jwt config is unchanged.
    if (
      rawAction === "set_place_score" ||
      rawAction === "pin_place_score" ||
      rawAction === "score_place_preview"
    ) {
      const adminEarly = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
      const b = rawBody as Record<string, unknown>;
      const placePoolId = typeof b.place_pool_id === "string"
        ? b.place_pool_id.trim()
        : "";
      if (placePoolId.length === 0) {
        return json({ error: "place_pool_id_required" }, 400);
      }

      if (rawAction === "score_place_preview") {
        const { data: seedRes, error: seedErr } = await userClient.rpc(
          "admin_score_place_preview",
          { p_place_pool_id: placePoolId },
        );
        if (seedErr) return json({ error: seedErr.message }, 400);
        await adminEarly.from("admin_audit_log").insert({
          admin_email: user.email ?? "unknown",
          action: "place_score_preview_seed",
          target_type: "place_pool",
          target_id: placePoolId,
          metadata: { result: seedRes ?? null },
        });
        return json({ ok: true, result: seedRes });
      }

      const signalId = typeof b.signal_id === "string" ? b.signal_id.trim() : "";
      if (signalId.length === 0) return json({ error: "signal_id_required" }, 400);

      if (rawAction === "set_place_score") {
        const score = typeof b.score === "number" ? b.score : Number(b.score);
        const reason = typeof b.reason === "string" ? b.reason : null;
        if (!Number.isFinite(score)) return json({ error: "score_required" }, 400);
        const { data: setRes, error: setErr } = await userClient.rpc(
          "admin_set_place_signal_score",
          {
            p_place_pool_id: placePoolId,
            p_signal_id: signalId,
            p_score: score,
            p_reason: reason,
          },
        );
        if (setErr) return json({ error: setErr.message }, 400);
        await adminEarly.from("admin_audit_log").insert({
          admin_email: user.email ?? "unknown",
          action: "place_score_set",
          target_type: "place_pool",
          target_id: placePoolId,
          metadata: { signal_id: signalId, score, reason, result: setRes ?? null },
        });
        return json({ ok: true, result: setRes });
      }

      // pin_place_score
      const radiusM = typeof b.radius_m === "number"
        ? b.radius_m
        : (b.radius_m === undefined || b.radius_m === null
          ? 16000
          : Number(b.radius_m));
      if (!Number.isFinite(radiusM) || radiusM <= 0) {
        return json({ error: "invalid_radius" }, 400);
      }
      const { data: pinRes, error: pinErr } = await userClient.rpc(
        "admin_pin_place_to_top",
        { p_place_pool_id: placePoolId, p_signal_id: signalId, p_radius_m: radiusM },
      );
      if (pinErr) return json({ error: pinErr.message }, 400);
      await adminEarly.from("admin_audit_log").insert({
        admin_email: user.email ?? "unknown",
        action: "place_score_pin",
        target_type: "place_pool",
        target_id: placePoolId,
        metadata: { signal_id: signalId, radius_m: radiusM, result: pinRes ?? null },
      });
      return json({ ok: true, result: pinRes });
    }

    if (rawAction === "tweak_fields" || rawAction === "score_override") {
      const adminEarly = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
      const b = rawBody as Record<string, unknown>;
      // META-ORCH-1255(C) D-A: body carries venue_id AND the META-ORCH-1062
      // RPCs are now venue-keyed end-to-end (M6 re-key) — the pre-M6 bodies
      // resolved the place via the legacy-inert brands.place_pool_id and read
      // brands.claim_status, so they were latently broken for every new venue.
      const tweakVenueId = typeof b.venue_id === "string" ? b.venue_id.trim() : "";
      if (tweakVenueId.length === 0) return json({ error: "venue_id_required" }, 400);
      const { data: tweakVenue, error: tweakVenueErr } = await adminEarly
        .from("venue_listings")
        .select("id, brand_id")
        .eq("id", tweakVenueId)
        .maybeSingle();
      if (tweakVenueErr) return json({ error: tweakVenueErr.message }, 500);
      if (!tweakVenue) return json({ error: "venue_not_found" }, 404);

      if (rawAction === "tweak_fields") {
        const patch = b.patch;
        if (patch === null || typeof patch !== "object") {
          return json({ error: "invalid_patch" }, 400);
        }
        // The RPC runs as the calling admin (RLS-bound via the user client) so
        // is_admin_user() sees auth.uid(); call it through userClient.
        const { data: tweakRes, error: tweakErr } = await userClient.rpc(
          "admin_tweak_venue_claim_fields",
          { p_venue_id: tweakVenueId, p_patch: patch },
        );
        if (tweakErr) return json({ error: tweakErr.message }, 400);
        await adminEarly.from("admin_audit_log").insert({
          admin_email: user.email ?? "unknown",
          action: "venue_claim_tweak",
          target_type: "venue_claim",
          target_id: tweakVenueId,
          metadata: { patch, result: tweakRes ?? null },
        });
        return json({ ok: true, result: tweakRes });
      }

      // score_override
      const signalId = typeof b.signal_id === "string" ? b.signal_id.trim() : "";
      const score = typeof b.score === "number" ? b.score : Number(b.score);
      const reason = typeof b.reason === "string" ? b.reason : null;
      if (signalId.length === 0) return json({ error: "signal_id_required" }, 400);
      if (!Number.isFinite(score)) return json({ error: "score_required" }, 400);
      const { data: ovRes, error: ovErr } = await userClient.rpc(
        "admin_apply_score_override",
        { p_venue_id: tweakVenueId, p_signal_id: signalId, p_score: score, p_reason: reason },
      );
      if (ovErr) return json({ error: ovErr.message }, 400);
      await adminEarly.from("admin_audit_log").insert({
        admin_email: user.email ?? "unknown",
        action: "venue_claim_score_override",
        target_type: "venue_claim",
        target_id: tweakVenueId,
        metadata: { signal_id: signalId, score, reason, result: ovRes ?? null },
      });
      return json({ ok: true, result: ovRes });
    }

    // META-ORCH-1255: the review body is VENUE-keyed (D-4).
    const parsed = normalizeVenueReviewBody(rawBody);
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    // META-ORCH-1009 Sub-F WS7: optional admin reduce-only score vetoes applied
    // at go-live. Shape: { "<signal_id>": { vetoed_score, reason } }.
    const scoreVetoes =
      rawBody !== null && typeof rawBody === "object" &&
        typeof (rawBody as { score_vetoes?: unknown }).score_vetoes === "object" &&
        (rawBody as { score_vetoes?: unknown }).score_vetoes !== null
        ? (rawBody as { score_vetoes: Record<string, unknown> }).score_vetoes
        : null;

    const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    const { data: rpcResult, error: rpcErr } = await userClient.rpc(
      "biz_review_venue_claim",
      {
        p_venue_id: parsed.venueId,
        p_action: parsed.action,
        p_rejection_reason: parsed.action === "reject"
          ? parsed.rejectionReason
          : null,
      },
    );
    if (rpcErr) return json({ error: rpcErr.message }, 400);

    // META-ORCH-1255: the claim lifecycle lives on the VENUE row; the parent
    // brand supplies the owner identity (account_id) + brand slug for email.
    const { data: venueRow, error: venueErr } = await admin
      .from("venue_listings")
      .select(
        "id, name, slug, brand_id, claim_status, contact_email, rejection_reason, claim_decision_emailed_at, place_pool_id",
      )
      .eq("id", parsed.venueId)
      .maybeSingle();

    if (venueErr) return json({ error: venueErr.message }, 500);
    if (!venueRow) return json({ error: "Venue not found" }, 404);

    const { data: brandRow, error: brandErr } = await admin
      .from("brands")
      .select("id, name, slug, account_id, contact_email")
      .eq("id", venueRow.brand_id as string)
      .maybeSingle();

    if (brandErr) return json({ error: brandErr.message }, 500);
    if (!brandRow) return json({ error: "Brand not found" }, 404);

    const noop = rpcResult?.noop === true;
    const venueName = venueRow.name as string;
    const brandId = brandRow.id as string;

    await admin.from("admin_audit_log").insert({
      admin_email: user.email ?? "unknown",
      action: auditActionForReview(parsed.action),
      target_type: "venue_claim",
      target_id: parsed.venueId,
      metadata: {
        noop,
        brand_id: brandId,
        rpc_result: rpcResult ?? null,
      },
    });

    // META-ORCH-1062 (Phase 2 + Phase 4, supersedes the Sub-F WS7 block):
    // APPROVE = go live. The identity approval (claim_status='verified') already
    // happened in biz_review_venue_claim above and is NEVER blocked by deck
    // go-live (Open Q3 = (b): claim approval and deck eligibility are separable).
    // Deck go-live here:
    //   1. Phase 2 — re-bounce the linked place_pool row over its CURRENT data
    //      in-process (the batch bouncer fns only accept city scopes). Servable
    //      is only granted if the re-bounce passes (I-CLAIM-REBOUNCE-ON-APPROVE).
    //   2. Phase 4 — flip is_servable=true (committed before scoring), then loop
    //      the ACTIVE signals and invoke run-signal-scorer ONCE PER SIGNAL with
    //      BOTH signal_id + place_ids (the old call passed place_ids only → the
    //      scorer 400'd `signal_id is required` → place_scores was never made →
    //      the venue never reached the deck). Per-signal failures are LOGGED, not
    //      swallowed. If EVERY signal fails (Q1=(b)), roll the servable flip back
    //      to false so we never leave a servable-but-unscored row.
    // REJECT = re-open editing by resetting the operator's "Recommend" edit cap.
    const placePoolId =
      (venueRow as { place_pool_id?: string | null }).place_pool_id ?? null;
    let goLive: GoLiveResult | null = null;
    let authoredAppliedKeys: string[] | null = null;
    if (!noop && placePoolId !== null) {
      if (parsed.action === "approve") {
        // ORCH-1263 §A5 (D-A): apply authored content (hours/photos/summary/
        // price/facets/website + claimed_by/is_claimed, archive-first) BEFORE
        // go-live so the re-bounce + scorers see authored truth. Failure is
        // fail-close: structured error, go-live not attempted, claim stays
        // re-approvable (idempotent application).
        const approveResult = await approveGoLiveWithAuthoredApply(
          admin,
          parsed.venueId,
          placePoolId,
          scoreVetoes,
          // META-ORCH-1290 D-2: brandId activates score-on-approve + the ≥5
          // gallery gate. brandId is already resolved above (brandRow.id).
          brandId,
        );
        if (!approveResult.ok) {
          // META-ORCH-1290 D-2: the eval fail-close surfaces as signal_eval_failed;
          // the authored-apply fail-close keeps its authored_apply_failed code.
          const isEvalFail = approveResult.error.startsWith("signal_eval_failed");
          return json(
            {
              error: isEvalFail ? "signal_eval_failed" : "authored_apply_failed",
              detail: approveResult.error,
              go_live: null,
            },
            500,
          );
        }
        authoredAppliedKeys = approveResult.applied_keys;
        goLive = approveResult.goLive;
      } else if (parsed.action === "reject") {
        await admin
          .from("place_pool")
          .update({ business_recommend_edit_count: 0 })
          .eq("id", placePoolId);
      }
    }

    let emailSent = false;
    let pushSent = false;

    const shouldNotify = (parsed.action === "approve" ||
      parsed.action === "reject") &&
      !noop &&
      venueRow.claim_decision_emailed_at == null; // once per VENUE (R-7)

    if (shouldNotify) {
      const { data: ownerAuth, error: ownerErr } = await admin.auth.admin
        .getUserById(brandRow.account_id as string);
      if (ownerErr) {
        console.warn("[admin-review-venue-claim] owner lookup", ownerErr.message);
      }

      const to =
        (typeof ownerAuth?.user?.email === "string" &&
            ownerAuth.user.email.length > 0
          ? ownerAuth.user.email
          : null) ??
        (typeof venueRow.contact_email === "string" &&
            venueRow.contact_email.length > 0
          ? venueRow.contact_email
          : null) ??
        (typeof brandRow.contact_email === "string" &&
            brandRow.contact_email.length > 0
          ? brandRow.contact_email
          : null);

      if (to && RESEND_API_KEY) {
        // META-ORCH-1255 (D-2): the approve email links the PER-VENUE page
        // /b/{brandSlug}/v/{venueSlug}.
        const brandSlug = typeof brandRow.slug === "string" ? brandRow.slug : "";
        const venueSlug = typeof venueRow.slug === "string" ? venueRow.slug : "";
        const bodyInput = parsed.action === "approve"
          ? buildClaimApprovedEmail({
            brandName: venueName,
            publicVenueUrl: `${defaultVenuePublicUrl(brandSlug)}/v/${
              encodeURIComponent(venueSlug)
            }`,
          })
          : buildClaimRejectedEmail({
            brandName: venueName,
            rejectionReason: (venueRow.rejection_reason as string) ??
              parsed.rejectionReason,
          });

        const sender = EMAIL_SENDERS.system;
        try {
          assertNotResendSandbox(sender);
        } catch (e) {
          return json(
            { error: e instanceof Error ? e.message : String(e) },
            500,
          );
        }

        const rendered = renderTransactionalEmail({
          variant: "generic_notification",
          recipient: { name: null, email: to },
          body: bodyInput,
        });

        // no-attachment: Ve3 approve/reject operator notice has no PDF or file payload.
        const res = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${RESEND_API_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: formatSenderHeader(rendered.from),
            to: [to],
            subject: rendered.subject,
            html: rendered.html,
            text: rendered.text,
          }),
        });

        if (!res.ok) {
          const t = await res.text();
          return json({ error: `Resend ${res.status}: ${t}` }, 502);
        }

        emailSent = true;
        await admin
          .from("venue_listings")
          .update({ claim_decision_emailed_at: new Date().toISOString() })
          .eq("id", parsed.venueId);
      }
    }

    const pushCopy = pushCopyForReview(parsed.action, venueName);
    if (pushCopy && !noop && typeof brandRow.account_id === "string") {
      pushSent = await sendPush({
        targetUserId: brandRow.account_id,
        title: pushCopy.title,
        body: pushCopy.body,
        data: {
          type: "venue_claim_review",
          brand_id: brandId,
          venue_id: parsed.venueId,
          action: parsed.action,
          // ORCH-1082 Gap VC + META-ORCH-1255: land on the venue-scoped
          // listing (the kept alias route forwards, Leg B #13).
          deepLink: `mingla-business://brand/${brandId}/listing?venue=${parsed.venueId}`,
        },
        androidChannelId: "system",
        // ORCH-1082 Gap VC: direct sendPush (bypasses notify-dispatch) targeting
        // the organiser (brand owner = a business-app user). Without app:"business"
        // sendPush defaults to the consumer app and the push reaches nobody.
        //   - https://documentation.onesignal.com/docs/keys-and-ids
        app: "business",
      });
    }

    // META-ORCH-1074 Sub-A: business.claim_decision — write an inbox row +
    // business-app push for the brand owner. Branches copy on the decision
    // (approve → info; reject → warning). Idempotent on brandId:decision so a
    // re-run of the same decision collapses. Non-fatal — never fails the review.
    if (!noop && typeof brandRow.account_id === "string") {
      const decision = parsed.action === "approve" ? "approved" : "rejected";
      const rejectionReason = decision === "rejected"
        ? ((venueRow.rejection_reason as string | null) ?? parsed.rejectionReason ?? "")
        : "";
      const title = decision === "approved" ? "Claim approved" : "Claim update";
      const body = decision === "approved"
        ? `${venueName} is yours. Tap to finish setup.`
        : `We couldn't approve your ${venueName} claim. Tap for next steps.`;
      try {
        await dispatchNotification({
          userId: brandRow.account_id,
          brandId: brandId,
          type: "business.claim_decision",
          title,
          body,
          data: { decision, rejectionReason: rejectionReason || undefined, venueId: parsed.venueId },
          relatedId: brandId,
          relatedType: "brand",
          // META-ORCH-1255 (R-7): idempotent once per VENUE per decision.
          idempotencyKey: `business.claim_decision:${parsed.venueId}:${decision}`,
          deepLink: `mingla-business://brand/${brandId}/listing?venue=${parsed.venueId}`,
        });
      } catch (claimNotifyErr) {
        console.warn(
          "[admin-review-venue-claim] business.claim_decision dispatch threw (non-fatal):",
          claimNotifyErr instanceof Error
            ? claimNotifyErr.message
            : String(claimNotifyErr),
        );
      }
    }

    return json({
      ok: true,
      result: rpcResult,
      email_sent: emailSent,
      push_sent: pushSent,
      // META-ORCH-1062: surface the deck go-live outcome so the admin sees the
      // re-bounce verdict + which signals scored / failed (Constitution #5 — no
      // silent failure). null for non-approve actions or noop.
      go_live: goLive,
      // ORCH-1263: which place_pool keys the authored application patched
      // (null for non-approve/noop) — admin-visible receipt, no silent apply.
      authored_applied_keys: authoredAppliedKeys,
    });
  } catch (e) {
    console.error("[admin-review-venue-claim]", e);
    return json(
      { error: e instanceof Error ? e.message : String(e) },
      500,
    );
  }
}

if (import.meta.main) {
  serve(handleAdminReviewVenueClaim);
}
