/**
 * #4569: sign-in codes Mingla makes itself (instead of Twilio Verify).
 *
 * Channel-neutral: the same codes table serves a text sent through Termii
 * today and a WhatsApp code later. send-otp makes the code, records only a
 * SHA-256 hash of user:number:code through public.issue_own_otp, and sends it
 * through its own provider; verify-otp checks it with public.check_own_otp.
 * The database functions own expiry (10 minutes), the hourly limit (5 codes
 * per number) and wrong tries (5 per code). Nothing here logs a code or a
 * number.
 */

/** Structural, so the service client and a test double both fit. */
export type OwnOtpRpcClient = {
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

export type OwnOtpChannel = "sms" | "whatsapp";

/** A uniformly random six-digit code (leading zeros kept). */
export function generateOtpCode(
  random: (buffer: Uint32Array) => Uint32Array = (b) =>
    crypto.getRandomValues(b),
): string {
  // Rejection sampling: 4_294_000_000 is the largest multiple of 1e6 below
  // 2^32, so every code is equally likely.
  const buffer = new Uint32Array(1);
  for (;;) {
    const value = random(buffer)[0];
    if (value < 4_294_000_000) {
      return String(value % 1_000_000).padStart(6, "0");
    }
  }
}

/** Hex SHA-256 of user:phone:code — the only form a code is stored in. */
export async function hashOtpCode(
  userId: string,
  phone: string,
  code: string,
): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${userId}:${phone}:${code}`),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export type IssueOwnOtpResult =
  | { kind: "issued"; id: string }
  | { kind: "rate_limited" }
  /** Database trouble: nothing was recorded, so nothing may be sent. */
  | { kind: "failed"; detail: string };

/** Records a new code (retiring the person's older live codes). Never throws. */
export async function issueOwnOtp(
  client: OwnOtpRpcClient,
  userId: string,
  phone: string,
  channel: OwnOtpChannel,
  code: string,
): Promise<IssueOwnOtpResult> {
  try {
    const { data, error } = await client.rpc("issue_own_otp", {
      p_user_id: userId,
      p_phone: phone,
      p_channel: channel,
      p_code_hash: await hashOtpCode(userId, phone, code),
    });
    if (error) return { kind: "failed", detail: "issue_rpc_error" };
    const issued = data as { result?: unknown; id?: unknown } | null;
    if (issued?.result === "rate_limited") return { kind: "rate_limited" };
    if (issued?.result === "issued" && typeof issued.id === "string" && issued.id) {
      return { kind: "issued", id: issued.id };
    }
    return { kind: "failed", detail: "issue_rpc_unexpected" };
  } catch {
    return { kind: "failed", detail: "issue_rpc_threw" };
  }
}

/**
 * Retires a code whose send failed, so only the backup provider's code can
 * sign the person in. Returns false when the void itself failed (the code
 * still expires on its own in ten minutes); never throws.
 */
export async function voidOwnOtp(
  client: OwnOtpRpcClient,
  id: string,
): Promise<boolean> {
  try {
    const { error } = await client.rpc("void_own_otp", { p_id: id });
    if (error) {
      console.error("[own-otp] void failed:", error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.error(
      "[own-otp] void threw:",
      err instanceof Error ? err.name : typeof err,
    );
    return false;
  }
}

export type OwnOtpCheck = "approved" | "wrong" | "locked" | "none";

/**
 * Checks a code against the person's newest live own code. Any database
 * trouble reads as 'none' (and is logged), so the caller falls through to
 * Twilio Verify.
 */
export async function checkOwnOtp(
  client: OwnOtpRpcClient,
  userId: string,
  phone: string,
  code: string,
): Promise<OwnOtpCheck> {
  try {
    const { data, error } = await client.rpc("check_own_otp", {
      p_user_id: userId,
      p_phone: phone,
      p_code_hash: await hashOtpCode(userId, phone, code),
    });
    if (error) {
      console.error("[own-otp] check failed:", error.message);
      return "none";
    }
    return data === "approved" || data === "wrong" || data === "locked"
      ? data
      : "none";
  } catch (err) {
    console.error(
      "[own-otp] check threw:",
      err instanceof Error ? err.name : typeof err,
    );
    return "none";
  }
}
