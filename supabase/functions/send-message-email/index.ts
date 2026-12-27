// ORCH-0785: This function does NOT send email despite its name.
// The customer email path is `_shared/email/` + `ticket-confirmation-dispatch`
// (transactional) or `notify-dispatch` with `emailVariant: "generic_notification"`
// (system/relational). Rename deferred to a separate ORCH.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { sendPush } from "../_shared/push-utils.ts";
import { type InboxClient, saveInboxRow } from "../_shared/push/inboxRow.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

interface MessageNotificationPayload {
  recipientId: string;
  recipientEmail?: string;
  recipientName?: string;
  senderName: string;
  senderEmail?: string;
  messagePreview: string;
  conversationId: string;
  isMention?: boolean;
  sessionName?: string;
}

// Strip markdown formatting from message text
function stripMarkdown(text: string): string {
  return text
    .replace(/\*\*(.*?)\*\*/g, "$1")  // bold
    .replace(/\*(.*?)\*/g, "$1")       // italic
    .replace(/__(.*?)__/g, "$1")       // bold alt
    .replace(/_(.*?)_/g, "$1")         // italic alt
    .replace(/~~(.*?)~~/g, "$1")       // strikethrough
    .replace(/`(.*?)`/g, "$1")         // inline code
    .replace(/\[(.*?)\]\(.*?\)/g, "$1") // links
    .replace(/^#+\s/gm, "")            // headings
    .replace(/^[-*]\s/gm, "")          // list items
    .trim();
}

serve(async (req) => {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const payload: MessageNotificationPayload = await req.json();
    const {
      recipientId,
      senderName,
      messagePreview,
      conversationId,
      isMention = false,
    } = payload;

    // Validate required fields
    if (!recipientId || !senderName || !messagePreview || !conversationId) {
      return new Response(
        JSON.stringify({ error: "Missing required fields" }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // Strip markdown and truncate message preview
    const cleanPreview = stripMarkdown(messagePreview);
    const truncatedPreview =
      cleanPreview.length > 100
        ? cleanPreview.substring(0, 100) + "..."
        : cleanPreview;

    // Build push notification title and body
    const title = isMention
      ? `${senderName} mentioned you`
      : senderName;
    const body = truncatedPreview;

    // Send push notification via OneSignal
    const kind = isMention ? "mention" : "message";
    const data = { type: kind, conversationId };
    const inbox = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    ) as unknown as InboxClient;
    const saved = await saveInboxRow(inbox, {
      userId: recipientId, kind, title, body, data, key: null,
      later: { userId: recipientId, key: null, message: { userId: recipientId, type: kind, title, body, data } },
    });
    if (!saved.ok && saved.reason !== "off" && saved.reason !== "queued") throw new Error("Notification was not saved");
    if (saved.ok && saved.push) await sendPush({
      targetUserId: recipientId,
      rowId: saved.id,
      title: saved.title,
      body: saved.body,
      loud: saved.loud,
      data,
      androidChannelId: "messages",
    }).catch((err) => console.warn('[send-message-email] Push failed:', err));

    console.log("Push notification sent for message");

    return new Response(
      JSON.stringify({ success: true, method: "push" }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (error) {
    console.error("Error sending message notification:", error);
    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : "Failed to send notification",
        details: String(error),
      }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
