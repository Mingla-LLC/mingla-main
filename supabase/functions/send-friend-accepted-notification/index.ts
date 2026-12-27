// ORCH-0785: This function does NOT send email despite its name.
// The customer email path is `_shared/email/` + `ticket-confirmation-dispatch`
// (transactional) or `notify-dispatch` with `emailVariant: "generic_notification"`
// (system/relational). Rename deferred to a separate ORCH.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { acceptedNotificationCopy, parseAcceptedSource } from "./acceptedCopy.ts";
import { mayAlertEachOther } from "../_shared/blockedPair.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

interface FriendAcceptedPayload {
  accepterId: string;
  senderId: string;
  requestId?: string;
  // Issue #4261: "share_link" when the accepter joined through the sender's
  // personal invite link. Absent = the ordinary accepted-request copy.
  source?: string;
}

// Exported so a test can send a real request through it.
export const handler = async (req: Request): Promise<Response> => {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    // ── JWT Authentication: validate caller identity ──
    const authHeader = req.headers.get("authorization");
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: "Missing authorization header" }),
        {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get(
      "SUPABASE_SERVICE_ROLE_KEY"
    )!;
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });

    // Create a user-scoped client to extract the authenticated user from the JWT
    const supabaseAuth = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user: jwtUser }, error: authError } = await supabaseAuth.auth.getUser();

    if (authError || !jwtUser) {
      return new Response(
        JSON.stringify({ error: "Invalid or expired token" }),
        {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    const payload: FriendAcceptedPayload = await req.json();
    const { accepterId, senderId, requestId } = payload;
    const source = parseAcceptedSource(payload.source);

    // Enforce: JWT user must be the accepter (the person who accepted the friend request)
    if (accepterId !== jwtUser.id) {
      return new Response(
        JSON.stringify({ error: "Authenticated user does not match accepterId" }),
        {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // Validate required fields
    if (!accepterId || !senderId) {
      return new Response(
        JSON.stringify({ error: "Missing required fields: accepterId and senderId" }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // Issue #4931: a block either way sends nothing. The answer is the same whatever happened.
    if (!(await mayAlertEachOther(supabase, accepterId, senderId, "send-friend-accepted-notification"))) {
      return new Response(
        JSON.stringify({ success: true }),
        {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // Get accepter's profile for display name
    const { data: accepterProfile } = await supabase
      .from("profiles")
      .select("display_name, first_name, last_name, username")
      .eq("id", accepterId)
      .single();

    const accepterName =
      accepterProfile?.display_name ||
      (accepterProfile?.first_name && accepterProfile?.last_name
        ? `${accepterProfile.first_name} ${accepterProfile.last_name}`
        : accepterProfile?.username || "Someone");

    const copy = acceptedNotificationCopy({ accepterName, accepterId, senderId, requestId, source });

    // Send notification via notify-dispatch (handles preference checks, quiet hours, etc.)
    const notifyUrl = `${SUPABASE_URL}/functions/v1/notify-dispatch`;
    let pushSent = false;
    try {
      const notifyResponse = await fetch(notifyUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        },
        body: JSON.stringify({
          userId: senderId,
          type: "friend_request_accepted",
          title: copy.title,
          body: copy.body,
          words: copy.words,
          data: {
            deepLink: `mingla://connections?userId=${accepterId}`,
            type: copy.dataType,
            accepterId: accepterId,
            accepterName: accepterName,
            requestId: requestId,
          },
          actorId: accepterId,
          relatedId: requestId || null,
          relatedType: "friend_request",
          idempotencyKey: copy.idempotencyKey,
          pushOverrides: {
            androidChannelId: "social",
          },
        }),
      });
      if (notifyResponse.ok) {
        const result = await notifyResponse.json();
        pushSent = result.pushSent === true;
      } else {
        const errText = await notifyResponse.text().catch(() => "unknown");
        console.warn("[send-friend-accepted-notification] notify-dispatch returned", notifyResponse.status, errText);
      }
    } catch (err: unknown) {
      console.warn('[send-friend-accepted-notification] notify-dispatch call failed:', err);
    }

    console.log("Friend accepted notification processed, push sent:", pushSent);

    return new Response(
      JSON.stringify({ success: true }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (error: unknown) {
    console.error("Error sending friend accepted notification:", error);
    return new Response(
      JSON.stringify({ error: "Failed to send notification" }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
};

serve(handler);
