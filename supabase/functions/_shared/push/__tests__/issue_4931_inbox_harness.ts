// Runs the real edge functions over HTTP against a small in-memory database, so a test sees what a
// phone gets and what the bell keeps from the same call. Used by issue_4931_inbox_*.test.ts.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { setEnv } from "./issue_4931_env.ts";

// deno-lint-ignore no-explicit-any
export type Row = Record<string, any>;
export const id = (n: number) => `49310000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const SERVICE = "test-service-key";
export const [SENDER, ANNA, BEN] = [1, 2, 3].map(id);

export const db: Record<string, Row[]> = {};
/** What our own sender was asked to push, oldest first. */
export const queued: Row[] = [];
/** Everything sent to the old provider. */
export const oldProvider: Row[] = [];
/** Every email and text that left, oldest first. `down` makes the next ones fail; `lost` lets them go without an answer. */
export const mails: Row[] = [];
export const mail = { down: false, lost: false };
/** Database functions a test answers itself. */
export const rpcs: Record<string, (args: Row) => unknown> = {};
export const calls: { fn: string; args: Row }[] = [];
/** Tables that cannot be written to right now. */
export const broken = new Set<string>();
/** Tables whose trigger leaves the new row out, without an error. */
export const leftOut = new Set<string>();
/** What a table's trigger changes on a new row. */
export const rewritten: Record<string, (row: Row) => void> = {};
let route: "mingla" | "provider" = "mingla";

export function reset(options: { route?: "mingla" | "provider"; language?: string } = {}) {
  route = options.route ?? "mingla";
  queued.length = oldProvider.length = calls.length = mails.length = 0;
  mail.down = mail.lost = false;
  broken.clear();
  leftOut.clear();
  for (const table of Object.keys(rewritten)) delete rewritten[table];
  for (const table of Object.keys(db)) delete db[table];
  for (const name of Object.keys(rpcs)) delete rpcs[name];
  // The drain asks every minute whether a loyalty message waits: none does here.
  rpcs.loyalty_messages_queue = () => ({ rows: [], more: false });
  db.profiles = [SENDER, ANNA, BEN].map((person) => ({ id: person, preferred_language: options.language ?? "en" }));
}

const realFetch = globalThis.fetch;
const ports: Record<string, number> = {};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Just enough of the database's web interface for these functions. */
function table(name: string, request: Request, url: URL, body: Row | null): Response {
  const rows = db[name] ??= [];
  const value = (row: Row, column: string) => {
    const [field, key] = column.split("->>");
    return key ? String(row[field]?.[key]) : row[column];
  };
  const matches = (row: Row, column: string, filter: string): boolean => {
    const [, op, want] = /^(eq|neq|gte|gt|lte|lt|in|is)\.(.*)$/s.exec(filter) ?? [];
    const have = value(row, column);
    if (filter === "not.is.null") return have !== null && have !== undefined;
    if (op === "eq") return String(have) === want;
    // As in Postgres: nothing is unequal to a value when there is no value.
    if (op === "neq") return have !== null && have !== undefined && String(have) !== want;
    if (op === "gte") return String(have) >= want;
    if (op === "gt") return String(have) > want;
    if (op === "lte") return String(have) <= want;
    if (op === "lt") return String(have) < want;
    if (op === "in") return want.slice(1, -1).replaceAll('"', "").split(",").includes(String(have));
    return op === "is" ? have === null || have === undefined : false;
  };
  const found = rows.filter((row) =>
    [...url.searchParams].every(([column, filter]) => {
      if (["select", "limit", "order", "on_conflict", "columns"].includes(column)) return true;
      if (column !== "or") return matches(row, column, filter);
      // Only a list of plain conditions is understood; anything deeper lets every row through.
      const parts = filter.slice(1, -1).split(",").map((part) => /^([a-z_]+)\.((?:eq|neq|gte|gt|lte|lt|is)\..*)$/s.exec(part));
      return parts.some((part) => !part || matches(row, part[1], part[2]));
    })
  );
  const one = request.headers.get("accept")?.includes("vnd.pgrst.object") ?? false;
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers: { "content-range": `*/${found.length}` } });
  }
  if (request.method === "GET") {
    if (one) return found.length === 1 ? json(found[0]) : json({ code: "PGRST116", message: "no rows" }, 406);
    return json(found);
  }
  if (broken.has(name)) return json({ code: "57014", message: "timeout" }, 500);
  if (request.method === "PATCH") {
    for (const row of found) Object.assign(row, body);
    return json(found);
  }
  if (Array.isArray(body)) for (const more of body.slice(1)) rows.push({ id: crypto.randomUUID(), ...more });
  if (leftOut.has(name)) return one ? json({ code: "PGRST116", message: "no rows" }, 406) : json([], 201);
  const row: Row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...(Array.isArray(body) ? body[0] : body) };
  if (row.idempotency_key && rows.some((r) => r.idempotency_key === row.idempotency_key && (name !== "notification_deliveries" || (r.channel === row.channel && !r.notification_id)))) {
    return json({ code: "23505", message: "duplicate key" }, 409);
  }
  rewritten[name]?.(row);
  rows.push(row);
  return json(one ? row : [row], 201);
}

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.hostname === "127.0.0.1") return await realFetch(request);
  const text = await request.text();
  const body = text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) as Row : null;
  const functionName = /^\/functions\/v1\/([\w-]+)$/.exec(url.pathname)?.[1];
  if (functionName) {
    if (!ports[functionName]) return json({ ok: true });
    return await realFetch(`http://127.0.0.1:${ports[functionName]}/`, { method: "POST", headers: request.headers, body: text });
  }
  if (url.pathname === "/auth/v1/user") return json({ id: SENDER, aud: "authenticated", email: "staff@example.test" });
  const rpc = /\/rpc\/(\w+)$/.exec(url.pathname)?.[1];
  if (rpc) {
    calls.push({ fn: rpc, args: body ?? {} });
    if (rpcs[rpc]) {
      const answer = await rpcs[rpc](body ?? {});
      return answer instanceof Response ? answer : json(answer);
    }
    if (rpc === "push_route_v1") return json(route);
    if (rpc === "push_enqueue_v1") {
      const { p_user_id, p_message } = body!;
      const messages = db.push_messages ??= [];
      // The real function keeps one push per person and key.
      if (!messages.some((m) => m.user_id === p_user_id && m.dedupe_key === p_message.dedupe_key)) {
        messages.push({ id: crypto.randomUUID(), app: body!.p_app, user_id: p_user_id, dedupe_key: p_message.dedupe_key, content: p_message, created_at: new Date().toISOString() });
        queued.push({ to: p_user_id, app: body!.p_app, ...p_message });
      }
      return json({ route: "mingla", message_id: crypto.randomUUID(), phones: 1 });
    }
    return json(rpc === "can_send" || rpc === "is_admin_user" || rpc === "money_alert_theirs_v1" || rpc.startsWith("mark_") ? true : null);
  }
  if (url.pathname.startsWith("/rest/v1/")) return table(url.pathname.slice(9), request, url, body);
  if (url.hostname === "api.onesignal.com") {
    oldProvider.push(body!);
    return json({ id: crypto.randomUUID() });
  }
  if (url.hostname === "api.resend.com" || url.hostname === "api.twilio.com") {
    if (mail.down) return json({ message: "down" }, 503);
    const form = new URLSearchParams(url.hostname === "api.twilio.com" ? text : "");
    mails.push({ by: url.hostname === "api.resend.com" ? "email" : "sms", to: body?.to?.[0] ?? form.get("To"), key: request.headers.get("idempotency-key") });
    if (mail.lost) throw new TypeError("connection reset");
    return json({ id: crypto.randomUUID(), sid: `SM${crypto.randomUUID().replaceAll("-", "")}`, status: "queued" });
  }
  throw new Error(`unexpected request: ${url}`);
}) as typeof fetch;

setEnv({
  SUPABASE_URL: "https://db.example.test", SUPABASE_ANON_KEY: "test-anon-key", SUPABASE_SERVICE_ROLE_KEY: SERVICE,
  ONESIGNAL_APP_ID: id(90), ONESIGNAL_REST_API_KEY: "test", ONESIGNAL_BUSINESS_APP_ID: id(91), ONESIGNAL_BUSINESS_REST_API_KEY: "test",
  RESEND_API_KEY: "test", MINGLA_LOGO_URL: "https://mingla.example.test/logo.png", MINGLA_FOOTER_ADDRESS: "1 Test Street", SMS_LIVE_ENABLED_US: "true", MINGLA_DELIVERY_FLAGS_JSON: "",
  TWILIO_ACCOUNT_SID: `AC${"0".repeat(32)}`, TWILIO_AUTH_TOKEN: "test", TWILIO_MESSAGING_SERVICE_SID: `MG${"0".repeat(32)}`,
});

/** Start real functions, each on a free port of this machine. */
export async function start(...names: string[]): Promise<void> {
  const realListen = Deno.listen;
  for (const name of names) {
    let opened: ((port: number) => void) | null = null;
    const port = new Promise<number>((resolve) => opened = resolve);
    // deno-lint-ignore no-explicit-any
    (Deno as any).listen = () => {
      const listener = realListen({ port: 0, hostname: "127.0.0.1" });
      opened?.((listener.addr as Deno.NetAddr).port);
      return listener;
    };
    await import(`../../../${name}/index.ts`);
    ports[name] = await port;
  }
  Object.assign(Deno, { listen: realListen });
}

export async function post(name: string, body: Row, status = 200, key = SERVICE): Promise<Row> {
  const res = await realFetch(`http://127.0.0.1:${ports[name]}/`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  const answer = await res.json();
  assertEquals(res.status, status, JSON.stringify(answer));
  return answer as Row;
}
export const test = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, fn, sanitizeOps: false, sanitizeResources: false });
