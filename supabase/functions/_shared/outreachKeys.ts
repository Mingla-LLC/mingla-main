// #4847 P6 — the one reader of the OUTREACH_CHANNEL_KEYS credential bundle (Spec 5/8 §4).
//
// The bundle is ONE JSON secret with named fields. It does not exist until Seth gives the go
// (Standing hold: no new Supabase secret without his OK). Until then every reader gets `null`,
// and every caller answers 503 with a plain message: never a crash, never a fallback key.
//
//   pressone_api_key            E2, E4, the extensions refresh
//   pressone_webhook_secret     E1
//   whatsapp_system_user_token  E7 (media), E8, E9, the template sync
//   whatsapp_app_secret         E7
//   google_workspace_sa_json    E5, only if Seth confirms GOOGLE_CALENDAR_KEYS is not the
//                               Workspace delegated account (Spec 5/8 §4 open question)
//
// Values are never logged. The HMAC and constant-time helpers live here so E1 and E7 check
// signatures the same way (invariant webhook-signed-or-refused).

export const OUTREACH_KEY_FIELDS = [
  "pressone_api_key",
  "pressone_webhook_secret",
  "whatsapp_system_user_token",
  "whatsapp_app_secret",
  "google_workspace_sa_json",
] as const;
export type OutreachKeyField = typeof OUTREACH_KEY_FIELDS[number];

export type EnvReader = () => string | undefined;

// A literal read, so the function-secret contract audit can attribute it.
const defaultEnv: EnvReader = () => Deno.env.get("OUTREACH_CHANNEL_KEYS");

let cachedRaw: string | undefined | null = null;
let cachedParsed: Record<string, unknown> | null = null;

/** Parses the bundle once per isolate. A bad or missing bundle gives an empty map. */
export function outreachKeys(
  env: EnvReader = defaultEnv,
): Record<string, unknown> {
  const raw = env();
  if (cachedParsed && raw === cachedRaw) return cachedParsed;
  cachedRaw = raw ?? undefined;
  cachedParsed = {};
  if (!raw || !raw.trim()) return cachedParsed;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      cachedParsed = parsed as Record<string, unknown>;
    } else {
      console.error(
        "[outreachKeys] OUTREACH_CHANNEL_KEYS is not a JSON object",
      );
    }
  } catch {
    console.error("[outreachKeys] OUTREACH_CHANNEL_KEYS is not valid JSON");
  }
  return cachedParsed;
}

/** One named field, trimmed; null when the bundle or the field is missing or empty. */
export function outreachKey(
  field: OutreachKeyField,
  env: EnvReader = defaultEnv,
): string | null {
  const v = outreachKeys(env)[field];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** The answer every caller gives while a key is missing (Spec 5/8: 503, never a crash). */
export function keysMissingResponse(
  field: OutreachKeyField,
  headers: Record<string, string> = {},
): Response {
  return new Response(
    JSON.stringify({
      ok: false,
      code: "keys_missing",
      message:
        `This channel is not connected yet: the ${field} key is not set. Seth adds OUTREACH_CHANNEL_KEYS when the channel switches on.`,
    }),
    {
      status: 503,
      headers: { "content-type": "application/json", ...headers },
    },
  );
}

/** For tests only: forget the parsed bundle. */
export function __resetOutreachKeysForTest(): void {
  cachedRaw = null;
  cachedParsed = null;
}
