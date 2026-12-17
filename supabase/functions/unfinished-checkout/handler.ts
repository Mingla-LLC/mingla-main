// #4928 unfinished-checkout — the logic, effect-free apart from the injected deps so it is unit
// testable. index.ts wires the deps to the service-role client.
//
// POST {action:"save", ...}   saves a buyer's cart and details as they type (web Your details) or
//                             when a signed-in Explorer buyer reaches the ticket cart's pay step.
// POST {action:"resume", token} the Finish booking link (tokens are minted by the reminder, S2).
// POST {action:"enabled"}     whether the Mingla-wide checkout_recovery switch is on, so the
//                             page shows no "Saved" ticks while nothing is being saved. It says
//                             nothing about any person, so the save answer stays uniform.
//
// Rules (spec §4.2):
//   - the cart is priced by the server (the checkout quote RPC), never by the client;
//   - a signed-in native buyer's contact comes from their account, never from the request;
//   - bots and private ticket links are passed to the save as flags, so the save itself answers
//     the uniform answer and writes nothing (I-4928-SAVE-UNIFORM);
//   - per-IP save bucket (429 after the limit), keyed on the platform-set address
//     (_shared/platformClientIp.ts), never a caller-supplied header; the raw IP and user agent
//     are never stored;
//   - a signed-in Explorer (native) save with a valid user token is never treated as a bot on
//     its user agent alone: the app's HTTP stack sends a library user agent.

import {
  platformClientIp,
  UNKNOWN_CLIENT_IP,
} from "../_shared/platformClientIp.ts";

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Crawlers, link unfurlers and scripted clients. The app's own HTTP stacks (Android okhttp,
// iOS CFNetwork / Darwin, Expo) are not here: they are real buyers.
// #4928 S2 (N4): link-preview fetchers of messaging apps are refused; a phone whose model name
// ends in "bot" (Cubot) is not a crawler.
const BOT_UA_RE =
  /(?<!cu)bot\b|(?<!cu)bot\/|crawl|spider|slurp|headless|lighthouse|facebookexternalhit|embedly|preview|whatsapp|curl\/|wget\/|python-requests|httpclient/i;
// #4928 S2 (N4): an app HTTP library agent is never a web browser. Web saves carrying one are
// refused; native saves are judged by isBotUserAgent (and a signed-in native save never is).
const APP_LIBRARY_UA_RE = /okhttp|dalvik|cfnetwork|\bexpo\//i;
const MAX_LINES = 20;
const MAX_QTY = 50;
const MAX_DATES = 62;

export interface CartLineInput {
  ticketTypeId: string;
  quantity: number;
}

export interface AccountContact {
  name: string | null;
  email: string | null;
  phone: string | null;
}

export interface UnfinishedDeps {
  userIdFromRequest(req: Request): Promise<string | null>;
  hashIp(ip: string): Promise<string>;
  /** bucket "unknown" = no platform address: its own generous bucket (N3). */
  rateOk(ipHash: string, bucket: "ip" | "unknown"): Promise<boolean>;
  /** Server price of the cart in minor units. Throws when the cart is not buyable. */
  priceCart(input: {
    eventId: string;
    lines: CartLineInput[];
    eventDateIds: string[];
    userId: string | null;
  }): Promise<{ totalMinor: number; currency: string }>;
  accountContact(userId: string): Promise<AccountContact>;
  save(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  resume(token: string): Promise<Record<string, unknown>>;
  enabled(): Promise<boolean>;
  /**
   * #4928 S5: the server half of the early InitiateCheckout (fireAdUnfinishedCheckoutStart).
   * Called only when the save answered adStart.fire on a web save with ads allowed; the server
   * claim decides whether anything is sent (live, not test, not bought, switch on). Optional so
   * a caller without it sends nothing.
   */
  adStart?(input: AdStartInput): Promise<void>;
  log(message: string): void;
}

export interface AdStartInput {
  eventId: string;
  unfinishedKey: string;
  /** The answer's id: the browser pixel's eventID, so Meta merges the pair. */
  dedupeId: string;
  email: string | null;
  /** In memory for this send only; never stored. */
  clientIpAddress: string | null;
  clientUserAgent: string | null;
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers":
        "authorization, x-client-info, apikey, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Content-Type": "application/json",
    },
  });
}

export function isBotUserAgent(ua: string | null): boolean {
  if (ua === null || ua.trim().length < 8) return true;
  return BOT_UA_RE.test(ua);
}

/** Web saves must come from a browser: an app HTTP library agent there is a script. */
export function isBotForSurface(ua: string | null, surface: "web" | "native"): boolean {
  if (isBotUserAgent(ua)) return true;
  return surface === "web" && ua !== null && APP_LIBRARY_UA_RE.test(ua);
}

/**
 * #4928 S2 (N2): the limiter key for an address. IPv4 as is; IPv6 by its /64 prefix (one
 * subscriber line holds a whole /64, so per-address buckets would be free to rotate).
 */
export function limiterKey(ip: string): string {
  if (ip === UNKNOWN_CLIENT_IP || !ip.includes(":")) return ip;
  const [head, tail = ""] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::")
    ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right]
    : left;
  if (groups.length !== 8) return ip;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}

let unknownIpLogged = false;

function str(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, max);
}

/** Parses the cart; null when malformed. */
export function parseCart(
  value: unknown,
): { lines: CartLineInput[]; eventDateIds: string[] } | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const raw = value as { lines?: unknown; eventDateIds?: unknown };
  if (!Array.isArray(raw.lines)) return null;
  if (raw.lines.length === 0 || raw.lines.length > MAX_LINES) return null;
  const lines: CartLineInput[] = [];
  for (const line of raw.lines) {
    const row = line as { ticketTypeId?: unknown; quantity?: unknown };
    if (
      typeof row?.ticketTypeId !== "string" || !UUID_RE.test(row.ticketTypeId) ||
      !Number.isInteger(row.quantity) || Number(row.quantity) <= 0 ||
      Number(row.quantity) > MAX_QTY
    ) {
      return null;
    }
    lines.push({
      ticketTypeId: row.ticketTypeId.toLowerCase(),
      quantity: Number(row.quantity),
    });
  }
  let eventDateIds: string[] = [];
  if (raw.eventDateIds !== undefined && raw.eventDateIds !== null) {
    if (
      !Array.isArray(raw.eventDateIds) || raw.eventDateIds.length > MAX_DATES ||
      raw.eventDateIds.some((id) => typeof id !== "string" || !UUID_RE.test(id))
    ) {
      return null;
    }
    eventDateIds = (raw.eventDateIds as string[]).map((id) => id.toLowerCase());
  }
  return { lines, eventDateIds };
}

async function handleSave(
  req: Request,
  body: Record<string, unknown>,
  deps: UnfinishedDeps,
): Promise<Response> {
  const eventId = typeof body.eventId === "string" && UUID_RE.test(body.eventId)
    ? body.eventId.toLowerCase()
    : null;
  const unfinishedKey = typeof body.unfinishedKey === "string" &&
      UUID_RE.test(body.unfinishedKey)
    ? body.unfinishedKey.toLowerCase()
    : null;
  const eventDateId = body.eventDateId === undefined || body.eventDateId === null
    ? null
    : typeof body.eventDateId === "string" && UUID_RE.test(body.eventDateId)
    ? body.eventDateId.toLowerCase()
    : undefined;
  const cart = parseCart(body.cart);
  const step = body.step === "payment" ? "payment" : body.step === "details" || body.step === undefined
    ? "details"
    : null;
  const surface = body.surface === "web" || body.surface === "native"
    ? body.surface
    : null;
  if (
    eventId === null || unfinishedKey === null || eventDateId === undefined ||
    cart === null || step === null || surface === null
  ) {
    return json({ error: "validation" }, 400);
  }

  // With no platform address every caller lands in one separate "unknown" bucket with its own
  // limit (logged once per instance), so a platform header change cannot lift the limit and never
  // puts unknown callers in an address's bucket (N3). IPv6 counts by /64 (N2).
  const ip = platformClientIp(req);
  const unknownIp = ip === UNKNOWN_CLIENT_IP;
  if (unknownIp && !unknownIpLogged) {
    unknownIpLogged = true;
    deps.log("[unfinished-checkout] ip_unknown");
  }
  const ipHash = await deps.hashIp(limiterKey(ip));
  try {
    if (!(await deps.rateOk(ipHash, unknownIp ? "unknown" : "ip"))) {
      return json({ error: "rate_limited" }, 429);
    }
  } catch {
    // Fail open: a limiter outage must not stop a checkout.
    deps.log("[unfinished-checkout] limiter failed open");
  }

  const ticketLink = body.ticketLink === true;
  const userId = await deps.userIdFromRequest(req);
  // A signed-in Explorer save (valid user token) is never a bot on its user agent alone.
  const bot = surface === "native" && userId !== null
    ? false
    : isBotForSurface(req.headers.get("user-agent"), surface);

  // Contact: a signed-in native buyer's comes from the account; the request's is ignored.
  let name = str(body.name, 80);
  let email = str(body.email, 254);
  let phone = str(body.phone, 16);
  let phoneCountry = str(body.phoneCountry, 2);
  if (surface === "native") {
    if (userId === null) {
      name = null;
      email = null;
      phone = null;
    } else {
      const account = await deps.accountContact(userId);
      name = account.name;
      email = account.email;
      phone = account.phone;
    }
    phoneCountry = null;
  }

  // The server prices the cart. Skipped when nothing will be written anyway.
  let totalMinor = 0;
  let currency = "";
  if (!bot && !ticketLink) {
    try {
      const priced = await deps.priceCart({
        eventId,
        lines: cart.lines,
        eventDateIds: cart.eventDateIds.length > 0
          ? cart.eventDateIds
          : eventDateId !== null
          ? [eventDateId]
          : [],
        userId,
      });
      totalMinor = priced.totalMinor;
      currency = priced.currency;
    } catch {
      return json({ error: "validation" }, 400);
    }
  }

  const optOut = body.adTrackingOptOut === true;
  try {
    const answer = await deps.save({
      event_id: eventId,
      event_date_id: eventDateId,
      unfinished_key: unfinishedKey,
      buyer_user_id: userId,
      cart: {
        lines: cart.lines.map((line) => ({
          ticket_type_id: line.ticketTypeId,
          qty: line.quantity,
        })),
        event_date_ids: cart.eventDateIds,
      },
      cart_total_minor: totalMinor,
      currency,
      name,
      email,
      phone_e164: phone,
      phone_country: phoneCountry,
      step,
      surface,
      client_tz: str(body.clientTz, 64),
      attribution_click_id: optOut ? null : str(body.attributionClickId, 200),
      fbp: optOut ? null : str(body.fbp, 200),
      fbc: optOut ? null : str(body.fbc, 300),
      ttp: optOut ? null : str(body.ttp, 200),
      scid: optOut ? null : str(body.scid, 200),
      ad_tracking_opt_out: optOut,
      ticket_link: ticketLink,
      bot,
    });
    const fire = (answer.adStart as { fire?: unknown })?.fire === true;
    // #4928 S5: the early checkout start. Ads opted out on this save, a bot or a native save
    // never reach it. It never changes the answer, and a failure is only logged.
    if (
      fire && deps.adStart !== undefined && surface === "web" && !optOut && !bot &&
      email !== null && typeof answer.id === "string"
    ) {
      try {
        await deps.adStart({
          eventId,
          unfinishedKey,
          dedupeId: answer.id,
          email,
          clientIpAddress: unknownIp ? null : ip,
          clientUserAgent: str(req.headers.get("user-agent"), 1024),
        });
      } catch {
        deps.log("[unfinished-checkout] ad_start_failed");
      }
    }
    return json({
      saved: true,
      id: answer.id,
      resumeHint: false,
      adStart: { fire },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/unfinished_checkout_invalid|22023/.test(message)) {
      return json({ error: "validation" }, 400);
    }
    deps.log(`[unfinished-checkout] save_failed`);
    return json({ error: "server" }, 500);
  }
}

async function handleResume(
  body: Record<string, unknown>,
  deps: UnfinishedDeps,
): Promise<Response> {
  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (token.length < 32 || token.length > 200 || !/^[A-Za-z0-9_-]+$/.test(token)) {
    return json({ expired: true, eventId: null });
  }
  try {
    return json(await deps.resume(token));
  } catch {
    deps.log("[unfinished-checkout] resume_failed");
    return json({ error: "server" }, 500);
  }
}

export async function handleUnfinishedCheckout(
  req: Request,
  deps: UnfinishedDeps,
): Promise<Response> {
  if (req.method === "OPTIONS") return json({ ok: true });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return json({ error: "validation" }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "validation" }, 400);
  }
  if (body.action === "save") return await handleSave(req, body, deps);
  if (body.action === "resume") return await handleResume(body, deps);
  if (body.action === "enabled") {
    try {
      return json({ enabled: (await deps.enabled()) === true });
    } catch {
      deps.log("[unfinished-checkout] enabled_read_failed");
      return json({ enabled: false });
    }
  }
  return json({ error: "validation" }, 400);
}
