// ORCH-0785: This function does NOT send email despite its name.
// The customer email path is `_shared/email/` + `ticket-confirmation-dispatch`
// (transactional) or `notify-dispatch` with `emailVariant: "generic_notification"`
// (system/relational). Rename deferred to a separate ORCH.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { say } from "../_shared/push/words.ts";
import { mayAlertEachOther } from "../_shared/blockedPair.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

interface FriendRequestPayload {
  senderId: string;
  receiverId?: string;
  receiverEmail: string;
  receiverUsername?: string;
  senderUsername: string;
  senderDisplayName?: string;
  requestId?: string;
  userExists: boolean;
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
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const supabaseAuth = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user: jwtUser }, error: authError } = await supabaseAuth.auth.getUser();

    if (authError || !jwtUser) {
      return new Response(
        JSON.stringify({ error: "Invalid or expired token" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const payload: FriendRequestPayload = await req.json();
    const {
      senderId,
      receiverId,
      receiverUsername,
      senderUsername,
      requestId,
      userExists,
    } = payload;

    // Enforce: JWT user must be the sender
    if (senderId !== jwtUser.id) {
      return new Response(
        JSON.stringify({ error: "Authenticated user does not match senderId" }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Validate required fields
    if (!senderId || !senderUsername) {
      return new Response(
        JSON.stringify({ error: "Missing required fields" }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });

    // Get sender's profile for display name
    const { data: senderProfile } = await supabase
      .from("profiles")
      .select("display_name, first_name, last_name")
      .eq("id", senderId)
      .single();

    const senderName =
      senderProfile?.display_name ||
      (senderProfile?.first_name && senderProfile?.last_name
        ? `${senderProfile.first_name} ${senderProfile.last_name}`
        : senderUsername);

    // If user doesn't exist on platform, skip notification entirely
    if (!userExists || !receiverId) {
      console.log("User not on platform or no receiverId, skipping push notification");
      return new Response(
        JSON.stringify({ success: true, method: "none", reason: "user_not_on_platform" }),
        {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // Issue #4931: a block either way sends nothing. The answer is the same whatever happened.
    if (!(await mayAlertEachOther(supabase, senderId, receiverId, "send-friend-request-email"))) {
      return new Response(
        JSON.stringify({ success: true }),
        {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // Send notification via notify-dispatch (handles preference checks, quiet hours, etc.)
    const notifyUrl = `${SUPABASE_URL}/functions/v1/notify-dispatch`;
    let handedOver = false;
    try {
      const notifyResponse = await fetch(notifyUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        },
        body: JSON.stringify({
          userId: receiverId,
          type: "friend_request_received",
          ...say("friend_request_received", "all", { name: senderName }),
          data: {
            deepLink: "mingla://connections?tab=requests",
            type: "friend_request",
            requestId: requestId,
            senderId: senderId,
            senderUsername: senderUsername,
          },
          actorId: senderId,
          relatedId: requestId || null,
          relatedType: "friend_request",
          idempotencyKey: `friend_request_received:${senderId}:${requestId || receiverId}`,
          pushOverrides: {
            androidChannelId: "social",
            buttons: [
              { id: "accept", text: "Accept" },
              { id: "decline", text: "Decline" },
            ],
          },
        }),
      });
      handedOver = notifyResponse.ok;
      if (!notifyResponse.ok) {
        const errText = await notifyResponse.text().catch(() => "unknown");
        console.warn("[send-friend-request-email] notify-dispatch returned", notifyResponse.status, errText);
      }
    } catch (err) {
      console.warn("[send-friend-request-email] notify-dispatch call failed:", err);
    }

    console.log("[send-friend-request-email] handed to notify-dispatch:", handedOver);

    return new Response(
      JSON.stringify({ success: true }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (error: unknown) {
    console.error("Error sending friend request notification:", error);
    return new Response(
      JSON.stringify({
        error: (error as Error).message || "Failed to send notification",
      }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
};

serve(handler);
