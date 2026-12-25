import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { say } from "../_shared/push/words.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

function jsonResponse(body: object, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function callNotifyDispatch(
  supabaseUrl: string,
  serviceRoleKey: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const notifyUrl = `${supabaseUrl}/functions/v1/notify-dispatch`;
  const response = await fetch(notifyUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${serviceRoleKey}`,
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "unknown");
    console.warn("[notify-lifecycle] notify-dispatch error:", response.status, errText);
  }
}

/** ISO week number (1-53) */
function getISOWeekNumber(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
}

// deno-lint-ignore no-explicit-any
type Admin = any;

export async function handler(
  req: Request,
  makeAdmin: (url: string, key: string) => Admin = (url, key) =>
    createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    }),
): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    // ── Auth: service role only (cron-triggered) ─────────────────────────
    const authHeader = req.headers.get("Authorization");
    if (authHeader !== `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`) {
      return jsonResponse({ error: "Unauthorized — service role required" }, 401);
    }

    const supabaseAdmin = makeAdmin(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // #4931: the daily job sends no lifecycleType, and every run was refused
    // because of it. No type now means the daily run: finish signing up and come
    // back, chosen and paced in the database and off until its switch is on.
    const body = await req.json().catch(() => ({})) as {
      lifecycleType?: string;
    } | null;
    const lifecycleType = body?.lifecycleType ?? "daily";

    if (["daily", "onboarding_incomplete", "re_engagement"].includes(lifecycleType)) {
      const { data, error } = await supabaseAdmin.rpc("guest_lifecycle_nudges_v1");
      // Its migration is not applied yet: nothing to send.
      if (error?.code === "PGRST202") return jsonResponse({ success: true, nudges: { idle: true } });
      if (error) {
        console.error("[notify-lifecycle] nudges failed:", error.message);
        return jsonResponse({ error: "Nudges failed" }, 500);
      }
      return jsonResponse({ success: true, nudges: data });
    }

    if (!["trial_ending", "weekly_digest"].includes(lifecycleType)) {
      return jsonResponse({ error: "Invalid lifecycleType" }, 400);
    }

    let notified = 0;

    // ═════════════════════════════════════════════════════════════════════
    // TRIAL ENDING
    // ═════════════════════════════════════════════════════════════════════
    if (lifecycleType === "trial_ending") {
      const now = new Date().toISOString();
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

      const { data: subs, error } = await supabaseAdmin
        .from("subscriptions")
        .select("user_id, trial_ends_at")
        .gte("trial_ends_at", now)
        .lte("trial_ends_at", tomorrow)
        .eq("tier", "free")
        .eq("is_active", true)
        .limit(500);

      if (error) {
        console.error("[notify-lifecycle] trial_ending query error:", error);
        return jsonResponse({ error: "Query failed" }, 500);
      }

      if (subs && subs.length > 0) {
        const dispatches = subs.map((s: { user_id: string; trial_ends_at: string | null }) => {
          const trialEndDate = s.trial_ends_at?.split("T")[0] || "soon";
          return callNotifyDispatch(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
            userId: s.user_id,
            type: "trial_ending",
            ...say("trial_ending", "all", {}),
            data: { deepLink: "mingla://subscription" },
            idempotencyKey: `trial_ending:${s.user_id}:${trialEndDate}`,
            valid_until: s.trial_ends_at,
            pushOverrides: {
              androidChannelId: "general",
              buttons: [{ id: "upgrade", text: "Upgrade" }],
            },
          });
        });
        await Promise.allSettled(dispatches);
        notified = subs.length;
      }
    }

    // ═════════════════════════════════════════════════════════════════════
    // WEEKLY DIGEST
    // ═════════════════════════════════════════════════════════════════════
    if (lifecycleType === "weekly_digest") {
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const weekNumber = getISOWeekNumber(new Date());

      // Active users: updated_at within last 30 days
      const { data: activeUsers, error } = await supabaseAdmin
        .from("profiles")
        .select("id")
        .eq("has_completed_onboarding", true)
        .gte("updated_at", thirtyDaysAgo)
        .limit(500);

      if (error) {
        console.error("[notify-lifecycle] weekly_digest query error:", error);
        return jsonResponse({ error: "Query failed" }, 500);
      }

      if (activeUsers && activeUsers.length > 0) {
        const dispatches = activeUsers.map(async (u: { id: string }) => {
          // Aggregate weekly stats
          let savesCount = 0;
          let visitsCount = 0;
          let connectionsCount = 0;

          try {
            // Saves: user_interactions with interaction_type = 'save'
            const { count: saves } = await supabaseAdmin
              .from("user_interactions")
              .select("*", { count: "exact", head: true })
              .eq("user_id", u.id)
              .eq("interaction_type", "save")
              .gte("created_at", sevenDaysAgo);
            savesCount = saves || 0;

            // Visits: user_visits this week
            const { count: visits } = await supabaseAdmin
              .from("user_visits")
              .select("*", { count: "exact", head: true })
              .eq("user_id", u.id)
              .gte("created_at", sevenDaysAgo);
            visitsCount = visits || 0;

            // Connections: friend_requests accepted this week
            const { count: connections } = await supabaseAdmin
              .from("friend_requests")
              .select("*", { count: "exact", head: true })
              .or(`sender_id.eq.${u.id},receiver_id.eq.${u.id}`)
              .eq("status", "accepted")
              .gte("updated_at", sevenDaysAgo);
            connectionsCount = connections || 0;
          } catch (e) {
            console.warn("[notify-lifecycle] Stats aggregation error for user:", u.id, e);
          }

          const hasActivity = savesCount > 0 || visitsCount > 0 || connectionsCount > 0;
          const digest = hasActivity
            ? say("weekly_digest", "active", {
              saves: `${savesCount} save${savesCount !== 1 ? "s" : ""}`,
              visits: `${visitsCount} visit${visitsCount !== 1 ? "s" : ""}`,
              connections: `${connectionsCount} new connection${connectionsCount !== 1 ? "s" : ""}`,
            })
            : say("weekly_digest", "quiet", {});

          return callNotifyDispatch(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
            userId: u.id,
            type: "weekly_digest",
            ...digest,
            data: { deepLink: "mingla://home" },
            idempotencyKey: `weekly_digest:${u.id}:${weekNumber}`,
            pushOverrides: {
              androidChannelId: "general",
            },
          });
        });
        await Promise.allSettled(dispatches);
        notified = activeUsers.length;
      }
    }

    return jsonResponse({ success: true, notified });
  } catch (err: unknown) {
    console.error("[notify-lifecycle] Unhandled error:", err);
    return jsonResponse({ error: (err as Error).message || "Internal server error" }, 500);
  }
}

if (import.meta.main) serve((req) => handler(req));
