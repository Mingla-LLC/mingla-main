// #4931 — someone answers one of our texts. STOP and HELP never reach this: the webhook handles
// them first. The database decides whether replies are kept at all (moment staff_text_replies).

/** Re-subscribe words the phone company answers itself: not a message to us. */
const CARRIER_WORDS = new Set(["start", "unstop"]);

interface RpcClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

/** Never throws: the phone company must always get its answer. */
export async function recordSmsReply(
  client: RpcClient,
  form: { get(name: string): unknown },
): Promise<boolean> {
  const field = (name: string): string => String(form.get(name) ?? "").trim();
  const body = field("Body");
  const sid = field("MessageSid") || field("SmsSid");
  if (!sid || CARRIER_WORDS.has(body.toLowerCase())) return false;
  if (!body && !(Number(field("NumMedia")) > 0)) return false;
  try {
    const { data, error } = await client.rpc("sms_reply_record_v1", {
      p_from: field("From"),
      p_body: body,
      p_sid: sid,
    });
    if (error) {
      console.error("[sms-replies] reply not kept:", error.message);
      return false;
    }
    return data === true;
  } catch (err) {
    console.error("[sms-replies] reply not kept:", err instanceof Error ? err.message : "unknown");
    return false;
  }
}
