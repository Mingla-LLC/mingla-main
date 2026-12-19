// Issue #4969 — chat-file-verify. See verify.ts for the contract.
// verify_jwt stays true (function-policy.json): a sender posts their user JWT
// right after a file send; the 2-minute pg_cron retry posts the vault
// service-role bearer (also a JWT), and the handler re-checks which one it got.
// Env: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (platform), optional
// CRON_SECRET (existing). No new secret.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isAuthorizedCronCaller } from "../_shared/cronCallerAuth.ts";
import { type ChatFileMessage, createChatFileVerifyHandler } from "./verify.ts";

const BUCKET = "message-attachments";
const MESSAGE_COLUMNS =
  "id, conversation_id, sender_id, message_type, file_url, thumb_path, file_check_status, deleted_at";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const admin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

function bearer(authorization: string | null): string {
  return (authorization ?? "").replace(/^Bearer\s+/i, "").trim();
}

function errorText(error: { message?: string; code?: string } | null): string | null {
  if (!error) return null;
  return error.code ?? error.message ?? "error";
}

serve(createChatFileVerifyHandler({
  async userIdFor(authorization) {
    const token = bearer(authorization);
    if (!token || token === serviceRoleKey) return null;
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data.user) return null;
    return data.user.id;
  },
  isCronCaller: (authorization) => isAuthorizedCronCaller(authorization),
  async loadMessage(messageId) {
    const { data, error } = await admin.from("messages").select(MESSAGE_COLUMNS).eq("id", messageId).maybeSingle();
    return { data: (data as ChatFileMessage | null) ?? null, error: errorText(error) };
  },
  async isBrandPostAuthor(messageId, userId) {
    const { data, error } = await admin
      .from("brand_guest_post_authors")
      .select("message_id")
      .eq("message_id", messageId)
      .eq("author_id", userId)
      .limit(1);
    return { data: (data ?? []).length > 0, error: errorText(error) };
  },
  async listPending(olderThanIso, limit) {
    const { data, error } = await admin
      .from("messages")
      .select(MESSAGE_COLUMNS)
      .eq("file_check_status", "pending")
      .lt("created_at", olderThanIso)
      .order("created_at", { ascending: true })
      .limit(limit);
    return { data: (data as ChatFileMessage[] | null) ?? null, error: errorText(error) };
  },
  async download(path) {
    const { data, error } = await admin.storage.from(BUCKET).download(path);
    if (error || !data) return { data: null, error: errorText(error as { message?: string } | null) ?? "download_failed" };
    return { data: { bytes: new Uint8Array(await data.arrayBuffer()), mimeType: data.type || null }, error: null };
  },
  async setStatus(messageId, status) {
    const { data, error } = await admin
      .from("messages")
      .update({ file_check_status: status })
      .eq("id", messageId)
      .eq("file_check_status", "pending")
      .select("id");
    return { data: (data ?? []).length > 0, error: errorText(error) };
  },
  async removeObjects(paths) {
    const { error } = await admin.storage.from(BUCKET).remove(paths);
    return error ? { data: null, error: errorText(error as { message?: string }) } : { data: true, error: null };
  },
  now: () => Date.now(),
}));
