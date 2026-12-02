/**
 * issue #4677 A/B — the wording table and the error readers behind the ONE
 * wording owner (`describeUserFacingError` in ./paidPublishGuards).
 *
 * LAZY ON PURPOSE (#4677 P1-1). Nothing imports this file statically except
 * tests: ./paidPublishGuards loads it with one `import()` the first time it is
 * evaluated, so the table and the readers live in their own small web chunk
 * instead of the boot payload every visitor downloads. Do not add a static
 * import of this file anywhere in app code (that moves it back into
 * `__common`), and do not add a dynamic import of it from a second place.
 *
 * Hosts never see a server code. A known code gets its sentence from the
 * table; a human sentence a service already wrote passes through; anything
 * else gets the caller's plain fallback plus "We've told the team" and a
 * reference (that part stays in ./paidPublishGuards, which also reports it).
 *
 * Errors arrive as strings, `Error`s, or Supabase / PostgREST error OBJECTS
 * (`{ message, code, details, hint }`, not `Error` instances). All three are
 * read here: a known code in the message, details or hint gets its sentence,
 * and a Postgres RAISE (`P0001`) whose message is a bare token reports that
 * token as its code instead of `pg_p0001`. Message text itself never leaves
 * the device.
 */

// No import from ./paidPublishGuards: it loads this file, so importing it back
// would be a require cycle (madge gate). The five refusal sentences below are
// copies of the LOCKED ones there (paidPublishGuardCopy(...).body,
// PAID_TICKET_PRICE_REQUIRED_COPY, EVENT_SPACE_TAKEN_COPY); the #4677 suite
// pins each copy equal to its owner, so they cannot drift. Copying costs the
// boot payload nothing (this file is its own lazy chunk); a shared leaf module
// would add to __common.

const SIGNED_OUT = "You're signed out. Sign in again to carry on.";
const NO_PERMISSION = "You don't have permission to do that for this brand.";
const SOMEONE_ELSE = "Someone else updated this a moment ago. Reload to see their changes.";

/**
 * Shared code → sentence table. Every sentence names what happened and what to
 * do; none contains a code. Codes with richer handling of their own (the paid
 * publish guards, the Organiser Terms sheet, tier edits) keep their owners and
 * are listed here only so a stray one never reaches a host as a token.
 */
export const USER_FACING_CODE_COPY: Readonly<Record<string, string>> = Object.assign(
  Object.create(null) as Record<string, string>,
  {
    not_authenticated: SIGNED_OUT,
    authentication_required: SIGNED_OUT,
    insufficient_event_permission: NO_PERMISSION,
    insufficient_brand_permission: NO_PERMISSION,
    permission_denied: NO_PERMISSION,
    forbidden: "You don't have permission to do that.",
    not_a_member: "You're not on this brand's team any more.",
    brand_not_found: "We couldn't find this brand. It may have been removed.",
    event_not_found: "We couldn't find this event. It may have been deleted.",
    event_deleted: "This event has been deleted.",
    conversation_not_found: "We couldn't find this conversation.",
    rate_limited: "That's a lot of requests in a row. Wait a minute, then carry on.",
    stale_client_revision: SOMEONE_ELSE,
    event_not_editable_race: SOMEONE_ELSE,
    event_not_editable_status: "This event can't be edited. It may have ended or been cancelled.",
    mingla_tos_not_accepted: "Accept the Organiser Terms to sell tickets.",
    stripe_charges_disabled:
      "You can't publish a paid listing until your bank payouts are switched on. It takes a couple of minutes.",
    payment_collection_unavailable:
      "You can’t take payments until this brand’s payout account is ready. Finish payment setup first.",
    event_currency_required:
      "Paid listings need a payout currency, and that comes from your payment setup. Free listings publish any time.",
    offering_date_past:
      "This date has already passed. Choose a date that's still ahead so people can book it.",
    city_required: "Pick the venue address from the suggestions so we have a city.",
    paid_ticket_price_required:
      "A paid ticket needs a price. Set a price on each paid ticket, or mark it free.",
    event_space_taken:
      "That space is already hired or blocked then. Pick another space, or let it stay open to others.",
    tax_registration_required:
      "Set up an active tax registration in your brand's Payments settings before passing tax to buyers.",
    unsafe_link: "That link can't be shared here.",
    network_error: "You're offline or the connection dropped. Check your connection, then try again.",
    // Sign-in (Supabase Auth error `code`s; the sign-in screen shows these).
    over_email_send_rate_limit: "We've sent a lot of codes to this email. Wait a minute, then ask for a new one.",
    over_request_rate_limit: "That's a lot of tries in a row. Wait a minute, then try again.",
    otp_expired: "That code has expired or isn't right. Check it, or ask for a new one.",
    email_address_invalid: "That email address doesn't look right. Check it, then try again.",
    email_address_not_authorized: "We can't send a code to that email address. Try another one.",
    signup_disabled: "New sign-ups are paused right now. Try again later.",
    user_banned: "This account can't sign in. Email support@usemingla.com and we'll help.",
  },
);

/** Messages that only ever mean "the request never reached us". */
const NETWORK_MESSAGE = /^(?:TypeError: )?(?:Failed to fetch|Network request failed|NetworkError when attempting to fetch resource\.?|Load failed)$/i;

/** A bare guard / RAISE token: the whole string is one snake_case-ish word. */
const TOKEN_SHAPE = /^[a-z][a-z0-9_]{2,63}$/;

/** A whole snake_case token (2+ parts) anywhere in a string. */
const SNAKE_CASE_TOKEN = /\b[a-z0-9]+(?:_[a-z0-9]+)+\b/;

/**
 * True when a message reads as words written for a person, not a machine:
 * starts with a capital, has a space, no snake_case token, no JSON/markup, no
 * Postgres or PostgREST vocabulary, and is short enough to be a toast.
 */
export const isHumanErrorSentence = (raw: string | null | undefined): boolean => {
  if (typeof raw !== "string") return false;
  const s = raw.trim();
  if (s.length < 6 || s.length > 240) return false;
  if (!/^[A-Z“"'‘]/.test(s) || !/\s/.test(s)) return false;
  if (SNAKE_CASE_TOKEN.test(s)) return false;
  if (/[{}<>\[\]\\]|https?:\/\//.test(s)) return false;
  if (
    /\b(?:PGRST\d*|SQLSTATE|violates|constraint|duplicate key|relation|column|function|syntax error|null value|JWT|jwt|TypeError|ReferenceError|undefined|NaN|stack|Edge Function|FunctionsHttpError|non-2xx|status code)\b/.test(s)
  ) {
    return false;
  }
  return true;
};

/** The known code inside a raw message (whole-token match), or null. */
export const knownUserFacingCode = (raw: string | null | undefined): string | null => {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (s.length === 0) return null;
  if (USER_FACING_CODE_COPY[s] !== undefined) return s;
  const tokens = s.match(/[a-z0-9]+(?:_[a-z0-9]+)+/g) ?? [];
  for (const token of tokens) {
    if (USER_FACING_CODE_COPY[token] !== undefined) return token;
  }
  return null;
};

/**
 * The texts an error carries, in reading order: a string itself; an Error's
 * message; a Supabase / PostgREST error object's message, details and hint
 * (strings only). Never shown as is: only read for codes and sentences.
 */
export const errorTexts = (cause: unknown): { message: string; extra: string[] } => {
  if (typeof cause === "string") return { message: cause.trim(), extra: [] };
  if (cause === null || typeof cause !== "object") return { message: "", extra: [] };
  const read = (key: string): string => {
    const v = (cause as Record<string, unknown>)[key];
    return typeof v === "string" ? v.trim() : "";
  };
  return {
    message: read("message"),
    extra: [read("details"), read("hint")].filter((t) => t.length > 0),
  };
};

/** The known code in any text an error carries (message, details, hint). */
export const knownCodeOfCause = (cause: unknown): string | null => {
  const code =
    cause !== null && typeof cause === "object" ? (cause as { code?: unknown }).code : undefined;
  // Supabase Auth errors name themselves in `.code` (e.g. otp_expired).
  if (typeof code === "string" && USER_FACING_CODE_COPY[code] !== undefined) return code;
  const { message, extra } = errorTexts(cause);
  if (NETWORK_MESSAGE.test(message)) return "network_error";
  for (const text of [message, ...extra]) {
    const known = knownUserFacingCode(text);
    if (known !== null) return known;
  }
  return null;
};

/**
 * The code a report carries. Never message text: a known code anywhere in the
 * error, a bare token (a guard token, or the token a Postgres RAISE carried as
 * its whole message or details), a Postgres/PostgREST error code, or a fixed
 * label.
 */
export const userFacingErrorCode = (cause: unknown): string => {
  const known = knownCodeOfCause(cause);
  if (known !== null) return known;
  const { message, extra } = errorTexts(cause);
  for (const text of [message, ...extra]) {
    if (TOKEN_SHAPE.test(text)) return text;
  }
  const pgCode =
    cause !== null && typeof cause === "object"
      ? (cause as { code?: unknown }).code
      : undefined;
  if (typeof pgCode === "string" && /^[A-Za-z0-9]{3,10}$/.test(pgCode)) {
    return `pg_${pgCode.toLowerCase()}`;
  }
  // Tokens buried in prose are NOT lifted out: they can be constraint names or
  // pieces of an email address. Message text never leaves the device.
  return message.length === 0 ? "empty_error" : "unrecognised_error";
};

/**
 * What the host reads for a cause, when the cause explains itself: a known
 * code's sentence, or a sentence a service already wrote for people. Null
 * means "nothing explains it" (the caller shows its fallback + reference).
 */
export const explainedErrorText = (cause: unknown): string | null => {
  const known = knownCodeOfCause(cause);
  if (known !== null) return USER_FACING_CODE_COPY[known] as string;
  const { message } = errorTexts(cause);
  return isHumanErrorSentence(message) ? message : null;
};
