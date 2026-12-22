/**
 * #4959 — Admin email audiences: plays, saved audiences and lists (mode "audience"), the From choice, the count
 * tick and the goal checked again before each batch.
 */
// MINGLA-INVARIANT: I-4959-SEND-CONSENT | issue #4959 | A play or saved audience never sends to someone the consent, opt-out or staff/test rules leave out (no-account and never-finished-sign-up people need consent 'yes'), nor to a list row that matched nobody in People. (T-E4)
// MINGLA-INVARIANT: I-4959-LIST-SEND-SKIPS-CONSENT | issue #4959 | A person on an included list (from_list) is sent the email without a marketing 'yes'; nobody else is. Fails if the from_list bypass is removed. (T-E11)
// MINGLA-INVARIANT: I-4959-SEND-SKIPS-BLOCKED | issue #4959 | Every send skips past permanent bounces and spam complaints; bulk sends also skip Do not contact and Warm intro only cards; unsubscribed, suppressed and staff/test stay out of list sends; if the blocked addresses can't be read nothing is counted or sent. (T-E11, T-E12)
// I-4959-LIST-NEVER-WIDENS is retired (Seth, 21 Dec 2026): an upload adds its new emails to People as leads.
// MINGLA-INVARIANT: I-4959-COUNT-TICK | issue #4959 | Everyone, or more than 1,000 people, is created only when confirmedCount equals the server's own will_receive. (T-E5)
// MINGLA-INVARIANT: I-4959-GOAL-AT-SEND | issue #4959 | A person who matches the campaign's goal before their batch is skipped (skipped_goal) and never sent; if the goal can't be read, that batch sends nothing. (T-E6)
// MINGLA-INVARIANT: I-4959-CAMPAIGN-DOMAIN | issue #4959 | (re-declared by #4962, Q3) Every Admin campaign From is <local>@news.usemingla.com when news_domain_mode is on, else <local>@campaigns.usemingla.com (never the apex, never a host-controlled domain), chosen from the server-built list for the caller, and re-checked before each batch. (T-E7, T-E8, T-E8b)
import {
  assert,
  assertEquals,
  assertRejects,
  assertThrows,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";

Deno.env.set("SUPABASE_URL", "https://issue4959.supabase.test");
Deno.env.set("SUPABASE_ANON_KEY", "anon-key-4959");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-key-4959");
Deno.env.set("RESEND_API_KEY", "re_test_issue_4959");
Deno.env.set("UNSUBSCRIBE_TOKEN_SECRET", "issue-4959-unsubscribe-secret-long-enough-for-tests");
Deno.env.set("MINGLA_LOGO_URL", "https://usemingla.com/email-logo.png");
Deno.env.set("MINGLA_FOOTER_ADDRESS", "Mingla, hello@usemingla.com");

const index = await import("./index.ts");
const {
  ADMIN_SENDER,
  assertCountConfirmed,
  campaignGoal,
  campaignSender,
  createCampaign,
  draftDefinition,
  errorStatus,
  estimateAudience,
  expandAudience,
  getCampaignDetail,
  loadDirectoryRows,
  pacing,
  processClaimedCampaign,
  resetSendPacer,
  senderFor,
  sendCampaignTest,
} = index;
const { normalizeAudience, snapshotAudience, AUDIENCE_ONLY_KEYS, PEOPLE_FILTER_KEYS } = await import("./model.ts");
const { requiresMarketingConsent, directoryRowToRecipient, appStatusLabel, NO_ACCOUNT_STATUSES } = await import("./audience.ts");
const { sendSuppression, countBlocked, loadBlockedEmails } = index;
const { campaignSenderOptions, resolveCampaignSender, senderStillAllowed } = await import("./senderChoice.ts");

pacing.minIntervalMs = 0;

type Row = Record<string, unknown>;
const SAVED = "49590000-0000-4000-b000-000000000001";
const LIST = "49590000-0000-4000-d000-000000000001";
const LIST2 = "49590000-0000-4000-d000-000000000002";
const CAMPAIGN = "49590000-0000-4000-a000-0000000000e1";
const SENDER_USER = "49590000-0000-4000-a000-0000000000c1";

/** A small fake of the service client: tables with eq / in / is filters, and RPC handlers. */
function fakeDb(init: { tables?: Record<string, Row[]>; rpc?: Record<string, (params: Row) => unknown>; users?: Record<string, string> } = {}) {
  const tables: Record<string, Row[]> = {};
  for (const [name, rows] of Object.entries(init.tables ?? {})) tables[name] = rows.map((r) => ({ ...r }));
  const calls: Array<{ fn: string; params: Row; select?: string }> = [];
  const inserts: Array<{ table: string; row: Row }> = [];
  function chain(table: string) {
    const filters: Array<(row: Row) => boolean> = [];
    let op: "select" | "update" | "insert" = "select";
    let patch: Row | null = null;
    let insertRows: Row[] = [];
    let head = false;
    const rows = () => (tables[table] ??= []);
    const run = () => {
      if (op === "insert") {
        for (const row of insertRows) {
          const stored = { id: row.id ?? crypto.randomUUID(), ...row };
          rows().push(stored);
          inserts.push({ table, row: stored });
        }
        return { data: insertRows.map((r) => ({ ...r, id: r.id ?? rows()[rows().length - 1].id })), error: null };
      }
      const hit = rows().filter((r) => filters.every((f) => f(r)));
      if (op === "update" && patch) for (const r of hit) Object.assign(r, patch);
      return { data: head ? null : hit.map((r) => ({ ...r })), error: null, count: hit.length };
    };
    const c: Record<string, unknown> = {};
    for (const m of ["order", "range", "limit", "not", "lte", "or", "ilike", "gte"]) c[m] = () => c;
    c.select = (_cols?: string, opts?: { head?: boolean }) => { if (opts?.head) head = true; return c; };
    c.update = (p: Row) => { op = "update"; patch = p; return c; };
    c.insert = (r: Row | Row[]) => { op = "insert"; insertRows = Array.isArray(r) ? r : [r]; return c; };
    c.eq = (col: string, v: unknown) => { filters.push((r) => String(r[col] ?? "") === String(v)); return c; };
    c.in = (col: string, v: unknown[]) => { filters.push((r) => v.map(String).includes(String(r[col]))); return c; };
    c.is = (col: string, v: unknown) => { filters.push((r) => (r[col] ?? null) === v); return c; };
    c.maybeSingle = () => {
      const result = run();
      return Promise.resolve({ data: Array.isArray(result.data) ? result.data[0] ?? null : result.data, error: null });
    };
    c.single = c.maybeSingle;
    c.then = (resolve: (v: unknown) => unknown) => Promise.resolve(resolve(run()));
    return c;
  }
  const client = {
    tables,
    calls,
    inserts,
    from: (table: string) => chain(table),
    rpc(fn: string, params: Row = {}) {
      const call: { fn: string; params: Row; select?: string } = { fn, params };
      calls.push(call);
      const handler = init.rpc?.[fn];
      const result = () => {
        try {
          const data = handler ? handler(params) : null;
          if (data instanceof Error) return { data: null, error: { message: data.message } };
          return { data, error: null };
        } catch (error) {
          return { data: null, error: { message: (error as Error).message } };
        }
      };
      const c: Record<string, unknown> = {};
      for (const m of ["order", "range", "limit", "eq"]) c[m] = () => c;
      c.select = (cols: string) => { call.select = cols; return c; };
      c.maybeSingle = () => Promise.resolve(result());
      c.then = (resolve: (v: unknown) => unknown) => Promise.resolve(resolve(result()));
      return c;
    },
    auth: {
      admin: {
        getUserById: (id: string) =>
          Promise.resolve({ data: { user: init.users?.[id] ? { id, email: init.users[id] } : null }, error: null }),
      },
    },
  };
  return client;
}

function withFetch() {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; body: Row }> = [];
  globalThis.fetch = ((url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
    return Promise.resolve(new Response(JSON.stringify({ id: `re_${calls.length}` }), { status: 200 }));
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const person = (key: string, email: string, extra: Row = {}): Row => ({
  person_key: key, user_id: key.startsWith("u:") ? key.slice(2) : null, email, first_name: "Ada", app_status: "explorer",
  is_internal: false, marketing_consent: "yes", ...extra,
});

const savedRow = (extra: Row = {}): Row => ({
  id: SAVED, kind: "play", name: "Code never arrived (Dec)", revision: 3, archived_at: null, updated_by: "bola@usemingla.com",
  updated_at: "2026-12-18T10:00:00Z",
  definition: { v: 1, lists: [LIST], exclude_lists: [LIST2], rules: [{ track: "signing_up" }] },
  goal: { signed_up: "yes" },
  ...extra,
});
const listRows = (): Row[] => [
  { id: LIST, name: "Code never arrived", revision: 2, archived_at: null },
  { id: LIST2, name: "Upcoming ticket, no account", revision: 1, archived_at: null },
];

const DOC = [{ type: "rich_text", html: "<p>Hi {first_name}, finish signing up.</p>" }];

// ─────────────────────────────── T-E1 ───────────────────────────────

Deno.test("T-E1 normalizeAudience accepts an audience; rejects bad ids, revision 0, unknown keys and a sixth rule", () => {
  assertEquals(
    normalizeAudience({ mode: "audience", base: { kind: "saved", id: SAVED.toUpperCase(), revision: 3 }, rules: [{ country: "NG", city: "" }, {}] }),
    { mode: "audience", base: { kind: "saved", id: SAVED, revision: 3 }, rules: [{ country: "NG" }] },
  );
  assertEquals(
    normalizeAudience({ mode: "audience", base: { kind: "list", id: LIST, revision: 1 }, rules: [{ upcoming_ticket: "yes", signed_up: "no" }] }).rules,
    [{ upcoming_ticket: "yes", signed_up: "no" }],
  );
  assertThrows(() => normalizeAudience({ mode: "audience", base: { kind: "saved", id: "not-a-uuid", revision: 1 } }), Error, "audience_base_invalid");
  assertThrows(() => normalizeAudience({ mode: "audience", base: { kind: "saved", id: SAVED, revision: 0 } }), Error, "audience_revision_invalid");
  assertThrows(() => normalizeAudience({ mode: "audience", base: { kind: "saved", id: SAVED, revision: 1.5 } }), Error, "audience_revision_invalid");
  assertThrows(() => normalizeAudience({ mode: "audience", base: { kind: "other", id: SAVED, revision: 1 } }), Error, "audience_base_invalid");
  assertThrows(() => normalizeAudience({ mode: "audience", base: { kind: "saved", id: SAVED, revision: 1 }, rules: [{ colour: "red" }] }), Error, "audience_filter_invalid:colour");
  assertThrows(
    () => normalizeAudience({ mode: "audience", base: { kind: "saved", id: SAVED, revision: 1 }, rules: Array(6).fill({ track: "hosts" }) }),
    Error,
    "audience_filter_invalid:rules",
  );
  // The client can never smuggle an expansion in: the server builds it.
  const fromClient = normalizeAudience({ mode: "audience", base: { kind: "list", id: LIST, revision: 1 }, expanded: { lists: [], rules: [] } });
  assertEquals(fromClient.expanded, undefined);
});

Deno.test("T-E1c a view saved from People keeps its multi-value arrays in Email's play counts and sends (#4847)", () => {
  const view = { who: ["lead", "buyer"], via: ["upload", "form"], emails_ok: ["no"], card: ["hosts:contacted", "none"] };
  assertEquals(
    normalizeAudience({ mode: "audience", base: { kind: "saved", id: SAVED, revision: 2 }, rules: [view, { signed_up: "no" }] }).rules,
    [view, { signed_up: "no" }],
  );
  assertEquals(normalizeAudience({ mode: "people", people: view }), { mode: "people", people: view });
  assertThrows(
    () => normalizeAudience({ mode: "audience", base: { kind: "saved", id: SAVED, revision: 2 }, rules: [{ signed_up: ["no"] }] }),
    Error,
    "audience_filter_invalid:signed_up",
  );
});

Deno.test("T-E1b the audience-only keys mirror admin_audience_filter_check in the migration", async () => {
  const sql = await Deno.readTextFile(new URL("../../migrations/20290302004959_issue_4959_email_audiences.sql", import.meta.url));
  const list = sql.match(/WHERE key IN \(([^)]*)\) LOOP/);
  assert(list, "admin_audience_filter_check names its keys");
  const keys = [...list[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
  assertEquals([...AUDIENCE_ONLY_KEYS].sort(), keys);
  assert(!AUDIENCE_ONLY_KEYS.some((k) => (PEOPLE_FILTER_KEYS as readonly string[]).includes(k)), "no overlap with People keys");
});

// ─────────────────────────────── T-E3 / T-E9 ───────────────────────────────

Deno.test("T-E3 an audience estimate expands on the server and reports goal, list rows and the usual reasons", async () => {
  const db = fakeDb({
    tables: { admin_audiences: [savedRow()], admin_audience_lists: listRows() },
    rpc: {
      admin_audience_resolve: () => [
        person("u:1", "ada@mingla-fixture.org", { app_status: "incomplete", marketing_consent: "yes" }),
        person("u:2", "bisi@mingla-fixture.org", { app_status: "incomplete", marketing_consent: "no" }),
        person("u:3", "chidi@mingla-fixture.org", { goal_reached: true }),
        person("u:4", "staff@mingla-fixture.org", { is_internal: true }),
      ],
      admin_audience_list_stats: () => ({ [LIST]: { not_found: 9, invalid: 3, duplicate: 1 } }),
    },
  });
  const estimate = await estimateAudience(
    db as never,
    normalizeAudience({ mode: "audience", base: { kind: "saved", id: SAVED, revision: 3 }, rules: [{ country: "NG" }] }),
    { actorId: SENDER_USER, caller: db as never },
  );
  assertEquals(estimate.matched, 4);
  assertEquals(estimate.goal_reached, 1);
  assertEquals(estimate.no_consent, 1, "Q3: never-finished sign-up with consent 'no' is left out");
  assertEquals(estimate.internal, 1);
  assertEquals(estimate.will_receive, 1);
  assertEquals(estimate.not_in_people, 9);
  assertEquals(estimate.invalid_rows, 3);
  assertEquals(estimate.audience_revision, 3);
  assertEquals(estimate.list_revisions, { [LIST]: 2, [LIST2]: 1 });
  const resolve = db.calls.find((c) => c.fn === "admin_audience_resolve");
  assertEquals(resolve?.params.p_def, {
    lists: [{ id: LIST, revision: 2 }],
    exclude_lists: [{ id: LIST2, revision: 1 }],
    rules: [{ track: "signing_up" }, { country: "NG" }],
    goal: { signed_up: "yes" },
  });
  assert(String(resolve?.select).endsWith(",goal_reached,from_list"), "the resolve reads goal_reached and from_list");
  // Only the included list's unsent rows are counted.
  assertEquals(db.calls.find((c) => c.fn === "admin_audience_list_stats")?.params.p_list_revisions, { [LIST]: 2 });
});

Deno.test("T-E9 a revision that moved on is audience_changed (409), for a saved audience and a rebuilt list", async () => {
  const db = fakeDb({ tables: { admin_audiences: [savedRow({ revision: 4 })], admin_audience_lists: listRows() } });
  const saved = await assertRejects(
    () => expandAudience(db as never, normalizeAudience({ mode: "audience", base: { kind: "saved", id: SAVED, revision: 3 } })),
    Error,
    "audience_changed",
  );
  assertEquals((saved as unknown as { details: Row }).details.current_revision, 4);
  assertEquals((saved as unknown as { details: Row }).details.updated_by, "bola@usemingla.com");
  assertEquals(errorStatus(saved), 409);
  const list = await assertRejects(
    () => expandAudience(db as never, normalizeAudience({ mode: "audience", base: { kind: "list", id: LIST, revision: 1 } })),
    Error,
    "audience_changed",
  );
  assertEquals((list as unknown as { details: Row }).details.current_revision, 2);
  // Archived or missing: audience_not_found (400).
  const archived = fakeDb({ tables: { admin_audiences: [savedRow({ archived_at: "2026-12-18T00:00:00Z" })], admin_audience_lists: listRows() } });
  const gone = await assertRejects(
    () => expandAudience(archived as never, normalizeAudience({ mode: "audience", base: { kind: "saved", id: SAVED, revision: 3 } })),
    Error,
    "audience_not_found",
  );
  assertEquals(errorStatus(gone), 400);
  // A list: that revision, the added rules, no goal.
  const ok = await expandAudience(db as never, normalizeAudience({ mode: "audience", base: { kind: "list", id: LIST, revision: 2 }, rules: [{ language: "en" }] }));
  assertEquals(ok.expanded, { lists: [{ id: LIST, revision: 2 }], exclude_lists: [], rules: [{ language: "en" }], goal: null });
});

Deno.test("T-E3b loadDirectoryRows never resolves an audience that was not expanded on the server", async () => {
  const db = fakeDb();
  await assertRejects(
    () => loadDirectoryRows(db as never, normalizeAudience({ mode: "audience", base: { kind: "list", id: LIST, revision: 1 } })),
    Error,
    "audience_not_expanded",
  );
  assertEquals(db.calls.length, 0);
});

// ─────────────────────────────── T-E4 ───────────────────────────────

Deno.test("T-E4 a saved audience keeps consent: unsubscribed, no-consent (no account or unfinished sign-up) and staff stay out", () => {
  const audience = normalizeAudience({ mode: "audience", base: { kind: "list", id: LIST, revision: 1 } });
  const rows = [
    person("u:1", "ok@mingla-fixture.org", { app_status: "explorer", marketing_consent: "no" }),
    person("u:2", "unsub@mingla-fixture.org", { marketing_consent: "unsubscribed" }),
    person("e:buyer@mingla-fixture.org", "buyer@mingla-fixture.org", { app_status: "ticket_buyer_no_app", marketing_consent: "no" }),
    person("u:3", "incomplete@mingla-fixture.org", { app_status: "incomplete", marketing_consent: "no" }),
    person("u:4", "staff@mingla-fixture.org", { is_internal: true }),
    person("u:5", "suppressed@mingla-fixture.org"),
  ];
  const snapshot = snapshotAudience(rows.map(directoryRowToRecipient), new Set(["suppressed@mingla-fixture.org"]), {
    excludeInternal: true,
    requireConsent: (profile) => requiresMarketingConsent(audience, profile),
  });
  const pending = snapshot.deliveries.filter((d) => d.status === "pending").map((d) => d.recipient_email);
  assertEquals(pending, ["ok@mingla-fixture.org"]);
  assertEquals(snapshot.skippedOptOut, 2);
  assertEquals(snapshot.noConsent, 2);
  assertEquals(snapshot.internalExcluded, 1);
  // Q3 applies to audiences only: other modes keep the old rule for accounts that never finished sign-up.
  const incomplete = directoryRowToRecipient(person("u:3", "incomplete@mingla-fixture.org", { app_status: "incomplete", marketing_consent: "no" }));
  assertEquals(requiresMarketingConsent(audience, incomplete), true);
  assertEquals(requiresMarketingConsent({ mode: "people", people: {} }, incomplete), false);
  assertEquals(requiresMarketingConsent({ mode: "everyone" }, incomplete), false);
});

// ─────────────────────────────── T-E5 ───────────────────────────────

Deno.test("T-E5 the count tick: Everyone always, over 1,000 only, and the number must be the server's", () => {
  const everyone = normalizeAudience({ mode: "everyone" });
  const list = normalizeAudience({ mode: "audience", base: { kind: "list", id: LIST, revision: 1 } });
  const missing = assertThrows(() => assertCountConfirmed(everyone, 12, undefined), Error, "count_confirmation_required");
  assertEquals(errorStatus(missing), 400);
  assertCountConfirmed(everyone, 12, 12);
  const wrong = assertThrows(() => assertCountConfirmed(list, 1001, 1000), Error, "count_changed");
  assertEquals((wrong as unknown as { details: Row }).details.will_receive, 1001);
  assertEquals(errorStatus(wrong), 409);
  assertThrows(() => assertCountConfirmed(list, 1001, "1001"), Error, "count_changed");
  assertThrows(() => assertCountConfirmed(list, 1001, undefined), Error, "count_confirmation_required");
  assertCountConfirmed(list, 1001, 1001);
  assertCountConfirmed(list, 1000, undefined); // exactly 1,000: no tick
});

Deno.test("T-E5b createCampaign refuses Everyone without the tick and stores sender, audience and revisions with it", async () => {
  const everyoneRows = [person("u:1", "a@mingla-fixture.org"), person("u:2", "b@mingla-fixture.org")];
  const later = new Date(Date.now() + 86_400_000).toISOString();
  const db = fakeDb({ rpc: { admin_people_directory: () => everyoneRows } });
  await assertRejects(
    () => createCampaign(db as never, SENDER_USER, { audience: { mode: "everyone" }, subject: "Hello", document: DOC, scheduledFor: later }),
    Error,
    "count_confirmation_required",
  );
  assertEquals(db.inserts.filter((i) => i.table === "admin_email_log").length, 0, "nothing created");
  await assertRejects(
    () => createCampaign(db as never, SENDER_USER, { audience: { mode: "everyone" }, subject: "Hello", document: DOC, scheduledFor: later, confirmedCount: 3 }),
    Error,
    "count_changed",
  );
  const ok = await createCampaign(db as never, SENDER_USER, { audience: { mode: "everyone" }, subject: "Hello", document: DOC, scheduledFor: later, confirmedCount: 2 });
  assertEquals(ok.will_receive, 2);

  // An audience send: the expanded definition, revision and list revisions and the chosen sender are stored.
  const adb = fakeDb({
    tables: { admin_audiences: [savedRow()], admin_audience_lists: listRows() },
    rpc: { admin_audience_resolve: () => [person("u:1", "a@mingla-fixture.org", { app_status: "incomplete" }), person("u:9", "g@mingla-fixture.org", { goal_reached: true })] },
  });
  const options = campaignSenderOptions({ callerEmail: "kemi@usemingla.com", choices: null });
  const made = await createCampaign(
    adb as never,
    SENDER_USER,
    { audience: { mode: "audience", base: { kind: "saved", id: SAVED, revision: 3 } }, subject: "Hi", document: DOC, scheduledFor: later, fromKey: "creators" },
    undefined,
    options,
  );
  assertEquals(made.goal_reached, 1);
  assertEquals(made.matched, 2);
  const row = adb.tables.admin_email_log[0];
  assertEquals(row.from_key, "creators");
  assertEquals(row.from_email, "creators@campaigns.usemingla.com");
  assertEquals(row.reply_to, "info@usemingla.com");
  assertEquals(row.audience_id, SAVED);
  assertEquals(row.audience_revision, 3);
  assertEquals(row.list_revisions, { [LIST]: 2, [LIST2]: 1 });
  assertEquals((row.audience as Row).mode, "audience");
  assertEquals(((row.audience as Row).expanded as Row).goal, { signed_up: "yes" });
  assertEquals(row.matched_count, 2);
  assertEquals(row.goal_reached_count, 1, "left out at create for reaching the goal, counted on its own");
  // A sender the caller isn't offered is refused before anything is written.
  const before = adb.tables.admin_email_log.length;
  await assertRejects(
    () => createCampaign(adb as never, SENDER_USER, { audience: { mode: "audience", base: { kind: "saved", id: SAVED, revision: 3 } }, subject: "Hi", document: DOC, scheduledFor: later, fromKey: "seth" }, undefined, options),
    Error,
    "from_not_allowed",
  );
  assertEquals(adb.tables.admin_email_log.length, before);
});

// ─────────────────────────────── T-E6 ───────────────────────────────

function sendingCampaign(extra: Row = {}): Row {
  return {
    id: CAMPAIGN, subject: "Finish signing up", body: "Hi", body_document: { version: 1, blocks: DOC }, status: "sending",
    started_at: new Date().toISOString(), rendered_at: null, snapshot_attempts: 0, sent_by: SENDER_USER,
    from_key: "creators", from_name: "Mingla Creators", from_email: "creators@campaigns.usemingla.com", reply_to: "info@usemingla.com",
    audience: { mode: "audience", base: { kind: "saved", id: SAVED, revision: 3 }, rules: [], expanded: { lists: [], exclude_lists: [], rules: [{ track: "signing_up" }], goal: { signed_up: "yes" } } },
    ...extra,
  };
}
const twoDeliveries = (): Row[] => [
  { id: "d1", campaign_id: CAMPAIGN, recipient_email: "done@mingla-fixture.org", status: "pending", attempts: 0, personalization: { email: "done@mingla-fixture.org" }, next_attempt_at: new Date().toISOString() },
  { id: "d2", campaign_id: CAMPAIGN, recipient_email: "todo@mingla-fixture.org", status: "pending", attempts: 0, personalization: { email: "todo@mingla-fixture.org" }, next_attempt_at: new Date().toISOString() },
];
function campaignDb(goal: (params: Row) => unknown, campaign = sendingCampaign(), users: Record<string, string> = {}, shared: Row[] = []) {
  return fakeDb({
    tables: { admin_email_log: [campaign], admin_email_recipient_deliveries: twoDeliveries(), outreach_email_senders: shared },
    users,
    rpc: {
      claim_admin_email_delivery_batch: () => {
        const db = holder.db!;
        const pending = db.tables.admin_email_recipient_deliveries.filter((d) => d.status === "pending");
        for (const d of pending) { d.status = "sending"; d.attempts = Number(d.attempts ?? 0) + 1; }
        return pending.map((d) => ({ ...d }));
      },
      admin_audience_resolve: goal,
    },
  });
}
const holder: { db?: ReturnType<typeof fakeDb> } = {};

Deno.test("T-E6 a person who reached the goal before their batch is skipped_goal and never sent", async () => {
  resetSendPacer();
  const fetch = withFetch();
  try {
    const db = campaignDb((params) => {
      assertEquals(params.p_def, { lists: [], exclude_lists: [], rules: [{ signed_up: "yes" }], goal: null });
      assertEquals((params.p_emails as string[]).sort(), ["done@mingla-fixture.org", "todo@mingla-fixture.org"]);
      return [{ email: "done@mingla-fixture.org" }];
    });
    holder.db = db;
    await processClaimedCampaign(db as never, sendingCampaign() as never);
    const byEmail = Object.fromEntries(db.tables.admin_email_recipient_deliveries.map((d) => [d.recipient_email, d.status]));
    assertEquals(byEmail, { "done@mingla-fixture.org": "skipped_goal", "todo@mingla-fixture.org": "accepted" });
    assertEquals(fetch.calls.length, 1);
    assertEquals(fetch.calls[0].body.to, ["todo@mingla-fixture.org"]);
    assertEquals(db.tables.admin_email_log[0].skipped_count, 1, "skipped_goal joins the skipped total");
  } finally { fetch.restore(); }
});

Deno.test("T-E6b when the goal can't be read the batch is released and nothing is sent", async () => {
  resetSendPacer();
  const fetch = withFetch();
  try {
    const db = campaignDb(() => new Error("statement timeout"));
    holder.db = db;
    const result = await processClaimedCampaign(db as never, sendingCampaign() as never);
    assertEquals((result as Row).error, "goal_check_failed");
    assertEquals(fetch.calls.length, 0);
    assertEquals(db.tables.admin_email_recipient_deliveries.map((d) => [d.status, d.attempts]), [["pending", 0], ["pending", 0]]);
    assertEquals(db.tables.admin_email_log[0].status, "queued");
    assertEquals(db.tables.admin_email_log[0].processing_started_at, null);
  } finally { fetch.restore(); }
});

Deno.test("T-E6c a campaign with no goal never asks for one; the stored goal is read from the expanded audience", () => {
  assertEquals(campaignGoal({ mode: "people", people: {} }), null);
  assertEquals(campaignGoal({ mode: "audience", expanded: { goal: null } }), null);
  assertEquals(campaignGoal({ mode: "audience", expanded: { goal: { signed_up: "yes" } } }), { signed_up: "yes" });
});

// ─────────────────────────────── T-E7 / T-E8 ───────────────────────────────

const CHOICES = {
  own: { address: "kemi.a@usemingla.com", name: "Kemi", allowed: true },
  shared: [
    { address: "team@usemingla.com", label: "Team inbox", enabled: true },
    { address: "off@usemingla.com", label: "Off", enabled: false },
    { address: "x@gmail.com", label: "Outside", enabled: true },
  ],
};

Deno.test("T-E8 every option sends from campaigns.usemingla.com with a Reply-To that reaches a person", () => {
  const options = campaignSenderOptions({ callerEmail: "kemi.a@usemingla.com", choices: CHOICES });
  assertEquals(options.map((o) => o.key), ["mingla", "creators", "locals", "hosts", "own", "shared:team@usemingla.com"]);
  for (const option of options) assert(option.from_email.endsWith("@campaigns.usemingla.com"), option.from_email);
  const by = Object.fromEntries(options.map((o) => [o.key, o]));
  assertEquals([by.mingla.from_name, by.mingla.from_email, by.mingla.reply_to], ["Mingla", ADMIN_SENDER.address, "noreply@usemingla.com"]);
  // TEAM_MAILBOXES_EXIST is false: team names reply to info@ (Seth, Q2).
  assertEquals([by.creators.reply_to, by.locals.reply_to, by.hosts.reply_to], ["info@usemingla.com", "info@usemingla.com", "info@usemingla.com"]);
  assertEquals(by.hosts.label, "Mingla Hosts");
  assertEquals([by.own.label, by.own.from_email, by.own.reply_to], ["You (Kemi)", "kemia@campaigns.usemingla.com", "kemi.a@usemingla.com"]);
  assertEquals([by["shared:team@usemingla.com"].from_email, by["shared:team@usemingla.com"].reply_to], ["team@campaigns.usemingla.com", "team@usemingla.com"]);
  // Seth at Mingla: only for Seth (Q1).
  assert(!options.some((o) => o.key === "seth"));
  const seth = campaignSenderOptions({ callerEmail: "Seth@usemingla.com", choices: null });
  const sethOption = seth.find((o) => o.key === "seth");
  assertEquals([sethOption?.from_email, sethOption?.reply_to], ["seth@campaigns.usemingla.com", "seth@usemingla.com"]);
  // Own and shared unreadable: only the named ones.
  assertEquals(campaignSenderOptions({ callerEmail: "kemi.a@usemingla.com", choices: null }).map((o) => o.key), ["mingla", "creators", "locals", "hosts"]);
});

Deno.test("T-E8b #4962 news_domain_mode on: every option sends from news.usemingla.com; a campaign keeps the domain it was reviewed with", () => {
  const news = campaignSenderOptions({ callerEmail: "kemi.a@usemingla.com", choices: CHOICES, domain: "news.usemingla.com" });
  assertEquals(news.map((o) => o.key), ["mingla", "creators", "locals", "hosts", "own", "shared:team@usemingla.com"]);
  for (const option of news) assert(option.from_email.endsWith("@news.usemingla.com"), option.from_email);
  assertEquals(news.find((o) => o.key === "own")?.from_email, "kemia@news.usemingla.com");
  // Default (and anything unexpected) stays on campaigns.: never the apex, never another domain.
  for (const option of campaignSenderOptions({ callerEmail: "kemi.a@usemingla.com", choices: CHOICES })) {
    assert(option.from_email.endsWith("@campaigns.usemingla.com"), option.from_email);
  }
  const none = new Set<string>();
  assert(senderStillAllowed({ from_key: "own", from_email: "kemia@news.usemingla.com" }, { senderEmail: "kemi.a@usemingla.com", enabledShared: none }));
  assert(senderStillAllowed({ from_key: "own", from_email: "kemia@campaigns.usemingla.com" }, { senderEmail: "kemi.a@usemingla.com", enabledShared: none }));
  assert(!senderStillAllowed({ from_key: "own", from_email: "kemia@usemingla.com" }, { senderEmail: "kemi.a@usemingla.com", enabledShared: none }));
  assert(!senderStillAllowed({ from_key: "own", from_email: "kemia@updates.usemingla.com" }, { senderEmail: "kemi.a@usemingla.com", enabledShared: none }));
});

Deno.test("T-E7 unknown key, someone else's address, a disabled shared one or Seth's name are from_not_allowed", () => {
  const options = campaignSenderOptions({ callerEmail: "kemi.a@usemingla.com", choices: CHOICES });
  assertEquals(resolveCampaignSender(undefined, options).key, "mingla");
  for (const asked of ["nope", "shared:off@usemingla.com", "shared:x@gmail.com", "shared:bola@usemingla.com", "seth", "own:bola"]) {
    const error = assertThrows(() => resolveCampaignSender(asked, options), Error, "from_not_allowed");
    assertEquals(errorStatus(error), 400);
  }
  // Re-check before each batch.
  const none = new Set<string>();
  assert(senderStillAllowed({ from_key: "creators" }, { senderEmail: null, enabledShared: none }));
  assert(senderStillAllowed({ from_key: null }, { senderEmail: null, enabledShared: none }));
  assert(senderStillAllowed({ from_key: "own", from_email: "kemia@campaigns.usemingla.com" }, { senderEmail: "kemi.a@usemingla.com", enabledShared: none }));
  assert(!senderStillAllowed({ from_key: "own", from_email: "kemia@campaigns.usemingla.com" }, { senderEmail: "kemi@gmail.com", enabledShared: none }));
  assert(!senderStillAllowed({ from_key: "shared:team@usemingla.com" }, { senderEmail: null, enabledShared: none }));
  assert(senderStillAllowed({ from_key: "shared:team@usemingla.com" }, { senderEmail: null, enabledShared: new Set(["team@usemingla.com"]) }));
  assert(!senderStillAllowed({ from_key: "seth" }, { senderEmail: "kemi.a@usemingla.com", enabledShared: none }));
});

Deno.test("T-E7b a sender no longer allowed at claim fails the campaign and sends nothing", async () => {
  resetSendPacer();
  const fetch = withFetch();
  try {
    const campaign = sendingCampaign({ from_key: "shared:team@usemingla.com", from_name: "Team inbox", from_email: "team@campaigns.usemingla.com", reply_to: "team@usemingla.com" });
    const db = campaignDb(() => [], campaign, { [SENDER_USER]: "kemi.a@usemingla.com" }, [{ address: "team@usemingla.com", enabled: false }]);
    holder.db = db;
    const result = await processClaimedCampaign(db as never, campaign as never);
    assertEquals((result as Row).error, "sender_no_longer_allowed");
    assertEquals(db.tables.admin_email_log[0].status, "failed");
    assertEquals(db.tables.admin_email_log[0].last_error, "sender_no_longer_allowed");
    assertEquals(fetch.calls.length, 0);
    assert(!db.calls.some((c) => c.fn === "claim_admin_email_delivery_batch"), "no delivery was claimed");
  } finally { fetch.restore(); }
});

// ─────────────────────────────── T-E10 ───────────────────────────────

Deno.test("T-E10 the send, the saved copy, the detail page and a test send use the campaign's own sender", async () => {
  resetSendPacer();
  const fetch = withFetch();
  try {
    const campaign = sendingCampaign({ audience: { mode: "people", people: { track: "hosts" } } });
    const db = campaignDb(() => [], campaign);
    holder.db = db;
    await processClaimedCampaign(db as never, campaign as never);
    assertEquals(fetch.calls.length, 2);
    for (const call of fetch.calls) {
      assertEquals(call.body.from, "Mingla Creators <creators@campaigns.usemingla.com>");
      assertEquals(call.body.reply_to, "info@usemingla.com");
    }
    const row = db.tables.admin_email_log[0];
    assertEquals([row.from_name, row.from_email], ["Mingla Creators", "creators@campaigns.usemingla.com"], "the saved copy keeps the chosen sender");
    assertEquals(senderFor(row), { name: "Mingla Creators", email: "creators@campaigns.usemingla.com" });
    // A pre-#4959 row with nothing chosen still reads ADMIN_SENDER.
    assertEquals(campaignSender({ from_email: "hello@usemingla.com" }).sender, ADMIN_SENDER);
    assertEquals(senderFor({ status: "scheduled", from_email: "hello@usemingla.com" }), { name: "Mingla", email: ADMIN_SENDER.address });
  } finally { fetch.restore(); }

  // Test send: the stored sender and Reply-To.
  const fetch2 = withFetch();
  try {
    const campaign = sendingCampaign({ status: "scheduled", started_at: null });
    const db = fakeDb({
      tables: { admin_email_log: [campaign] },
      rpc: { admin_people_directory: () => null, issue_4419_admin_email_test_send_reserve: () => "reservation-1" },
    });
    await sendCampaignTest(db as never, { campaignId: CAMPAIGN }, { user: { id: SENDER_USER, email: "kemi.a@usemingla.com" }, isAdmin: true });
    assertEquals(fetch2.calls[0].body.from, "Mingla Creators <creators@campaigns.usemingla.com>");
    assertEquals(fetch2.calls[0].body.reply_to, "info@usemingla.com");
  } finally { fetch2.restore(); }
});

Deno.test("T-E10b the detail page names the audience and its revision and counts goal skips apart", async () => {
  const campaign = sendingCampaign({
    status: "completed", audience_id: SAVED, audience_revision: 3, list_revisions: { [LIST]: 2 }, recipient_count: 5, skipped_count: 2,
    matched_count: 8, internal_excluded_count: 1, no_consent_count: 0, no_contact_count: 0, duplicate_count: 0, goal_reached_count: 2,
    rendered_at: "2026-12-18T10:00:00Z", rendered_subject: "S", rendered_html: "<p>x</p>", rendered_text: "x", rendered_preheader: "",
  });
  const db = fakeDb({
    tables: { admin_email_log: [campaign], admin_audiences: [savedRow({ name: "Code never arrived (Dec)", archived_at: "2026-12-19T00:00:00Z" })], admin_audit_log: [] },
    rpc: {
      issue_4419_admin_email_delivery_summary: () => ({ total: 5, accepted: 3, failed: 0, pending: 0, skipped_late: 1, skipped_goal: 1, by_reason: [], raw: null }),
      issue_4383_person_label: () => "Kemi",
      issue_4419_admin_email_engagement: () => null,
    },
  });
  const detail = await getCampaignDetail(db as never, { campaignId: CAMPAIGN }, { isAdmin: true });
  assertEquals(detail.campaign.audience_label, { kind: "saved", name: "Code never arrived (Dec)", revision: 3, archived: true });
  assertEquals(detail.campaign.reply_to, "info@usemingla.com");
  assertEquals(detail.campaign.from_key, "creators", "Duplicate as new keeps the From");
  assertEquals(detail.counts.goal_reached, 3, "2 at create + 1 skipped at send");
  assertEquals(detail.counts.unsubscribed, 1);
  const c = detail.counts;
  assertEquals(c.matched - c.internal - c.no_consent - c.unsubscribed - c.no_contact - c.duplicate - c.goal_reached, c.to_send, "the funnel adds up");
});

Deno.test("T-E3c the play sheet's live line counts an unsaved definition with its lists at their current revisions", () => {
  const live = new Map([[LIST, 2]]);
  assertEquals(
    draftDefinition({ definition: { lists: [LIST, LIST2], exclude_lists: [], rules: [{ track: "signing_up", stopped_at: "otp" }] }, goal: { signed_up: "yes" } }, live),
    { lists: [{ id: LIST, revision: 2 }], exclude_lists: [], rules: [{ track: "signing_up", stopped_at: "otp" }], goal: { signed_up: "yes" } },
  );
  assertEquals(draftDefinition({ definition: { rules: [] } }, live), null, "nothing in it: no count");
  assertEquals(draftDefinition(null, live), null);
  assertThrows(() => draftDefinition({ definition: { rules: [{ colour: "red" }] } }, live), Error, "audience_filter_invalid:colour");
  assertThrows(() => draftDefinition({ definition: { rules: Array(6).fill({ track: "hosts" }) } }, live), Error, "audience_definition_invalid:rules");
});

// ─────────────────────────────── T-E11 / T-E12 (#4959 list reaches everyone) ───────────────────────────────

Deno.test("T-E11 a list send reaches everyone on the list who is not blocked, consent or not (from_list)", () => {
  const audience = normalizeAudience({ mode: "audience", base: { kind: "list", id: LIST, revision: 1 } });
  const onList = (key: string, email: string, extra: Row = {}) => person(key, email, { from_list: true, ...extra });
  const rows = [
    onList("e:new@mingla-fixture.org", "new@mingla-fixture.org", { app_status: "lead_no_app", marketing_consent: "no" }),
    onList("u:1", "incomplete@mingla-fixture.org", { app_status: "incomplete", marketing_consent: "no" }),
    onList("e:buyer@mingla-fixture.org", "buyer@mingla-fixture.org", { app_status: "ticket_buyer_no_app", marketing_consent: "no" }),
    onList("u:2", "unsub@mingla-fixture.org", { marketing_consent: "unsubscribed" }),
    onList("e:dnc@mingla-fixture.org", "dnc@mingla-fixture.org", { app_status: "lead_no_app", marketing_consent: "no" }),
    onList("e:bounce@mingla-fixture.org", "bounce@mingla-fixture.org", { app_status: "lead_no_app", marketing_consent: "no" }),
    onList("u:3", "staff@mingla-fixture.org", { is_internal: true }),
  ];
  const blockedOnly = new Set(["dnc@mingla-fixture.org", "bounce@mingla-fixture.org"]);
  const snapshot = snapshotAudience(rows.map(directoryRowToRecipient), new Set([...blockedOnly]), {
    excludeInternal: true,
    requireConsent: (profile) => requiresMarketingConsent(audience, profile),
  });
  const pending = snapshot.deliveries.filter((d) => d.status === "pending").map((d) => d.recipient_email);
  // Without the from_list bypass these three are noConsent and this assertion fails.
  assertEquals(pending, ["new@mingla-fixture.org", "incomplete@mingla-fixture.org", "buyer@mingla-fixture.org"]);
  assertEquals(snapshot.noConsent, 0);
  assertEquals(snapshot.skippedOptOut, 3, "unsubscribed, Do not contact and bounced are skipped");
  assertEquals(countBlocked(snapshot.deliveries, blockedOnly), 2, "two of them only because they are blocked");
  assertEquals(snapshot.internalExcluded, 1);
  // Only the server's flag widens: the same people without from_list need consent, and other modes ignore it.
  const lead = directoryRowToRecipient(person("e:x@mingla-fixture.org", "x@mingla-fixture.org", { app_status: "lead_no_app", marketing_consent: "no" }));
  assertEquals(requiresMarketingConsent(audience, lead), true, "a lead reached by a play with no list needs a yes");
  assertEquals(requiresMarketingConsent({ mode: "everyone" }, { ...lead, from_list: true }), true, "from_list means nothing outside an audience send");
  assertEquals(NO_ACCOUNT_STATUSES.includes("lead_no_app"), true);
  assertEquals(appStatusLabel("lead_no_app"), "Lead, no app");
});

Deno.test("T-E11b a non-list lead with no consent is counted as no consent in an estimate", async () => {
  const db = fakeDb({
    tables: { admin_audiences: [savedRow({ definition: { v: 1, lists: [], exclude_lists: [], rules: [{ track: "no_account_contacts" }] } })], admin_audience_lists: listRows() },
    rpc: {
      admin_audience_resolve: () => [
        person("e:lead@mingla-fixture.org", "lead@mingla-fixture.org", { app_status: "lead_no_app", marketing_consent: "no", from_list: false }),
        person("e:yes@mingla-fixture.org", "yes@mingla-fixture.org", { app_status: "lead_no_app", marketing_consent: "yes", from_list: false }),
      ],
      admin_email_blocked_emails: () => [],
      admin_audience_list_stats: () => ({}),
    },
  });
  const estimate = await estimateAudience(
    db as never,
    normalizeAudience({ mode: "audience", base: { kind: "saved", id: SAVED, revision: 3 } }),
    { actorId: SENDER_USER, caller: db as never },
  );
  assertEquals(estimate.no_consent, 1);
  assertEquals(estimate.will_receive, 1);
});

Deno.test("T-E11c a People filter naming an upload reaches the list's people like the list does; without it consent applies", async () => {
  // Found in the browser (21 Dec): People's "Email these" from an uploaded list said 2 will receive, the review 20.
  // The server flags from_list on admin_people_filter rows when the filter names the upload (I-4959-UPLOAD-FILTER-LIST-RULES).
  const rowsFor = (fromList: boolean) => [
    person("e:new@mingla-fixture.org", "new@mingla-fixture.org", { app_status: "lead_no_app", marketing_consent: "no", from_list: fromList }),
    person("e:new2@mingla-fixture.org", "new2@mingla-fixture.org", { app_status: "lead_no_app", marketing_consent: "no", from_list: fromList }),
    person("u:1", "ex@mingla-fixture.org", { app_status: "explorer", marketing_consent: "no", from_list: fromList }),
    person("e:unsub@mingla-fixture.org", "unsub@mingla-fixture.org", { app_status: "lead_no_app", marketing_consent: "unsubscribed", from_list: fromList }),
    person("e:dnc@mingla-fixture.org", "dnc@mingla-fixture.org", { app_status: "lead_no_app", marketing_consent: "no", from_list: fromList }),
  ];
  const estimateFor = async (people: Row, fromList: boolean) => {
    const db = fakeDb({
      rpc: {
        admin_people_filter: () => rowsFor(fromList),
        admin_email_blocked_emails: () => [{ email: "dnc@mingla-fixture.org", reason: "do_not_contact" }],
      },
    });
    const estimate = await estimateAudience(db as never, normalizeAudience({ mode: "people", people }), { actorId: SENDER_USER, caller: db as never });
    return { estimate, call: db.calls.find((c) => c.fn === "admin_people_filter") };
  };
  const up = await estimateFor({ upload: [LIST] }, true);
  assert(String(up.call?.select).endsWith(",from_list"), "a People-filter send reads from_list");
  assertEquals(up.estimate.will_receive, 3, "both new list people and the account; unsubscribed and Do not contact still out");
  assertEquals(up.estimate.no_consent, 0);
  // A normal (non-upload) audience: the server sends from_list false, so consent still applies to the two leads.
  const plain = await estimateFor({ who: ["lead", "explorer"] }, false);
  assertEquals(plain.estimate.no_consent, 2);
  assertEquals(plain.estimate.will_receive, 1);
  // The bypass is the server's flag only: a people-mode lead without from_list needs a yes.
  const lead = directoryRowToRecipient(person("e:x@mingla-fixture.org", "x@mingla-fixture.org", { app_status: "lead_no_app", marketing_consent: "no" }));
  assertEquals(requiresMarketingConsent({ mode: "people", people: { upload: [LIST] } }, lead), true);
  assertEquals(requiresMarketingConsent({ mode: "people", people: { upload: [LIST] } }, { ...lead, from_list: true }), false);
});

Deno.test("T-E12 every send skips bounces and complaints; bulk sends also skip contact rules; a failed read sends nothing", async () => {
  const blockedRows = [
    { email: "DNC@mingla-fixture.org", reason: "do_not_contact" },
    { email: "warm@mingla-fixture.org", reason: "warm_intro_only" },
    { email: "bounce@mingla-fixture.org", reason: "bounced" },
    { email: "spam@mingla-fixture.org", reason: "complained" },
  ];
  const db = fakeDb({ rpc: { admin_email_blocked_emails: () => blockedRows } });
  const bulk = await loadBlockedEmails(db as never, {});
  assertEquals([...bulk].sort(), ["bounce@mingla-fixture.org", "dnc@mingla-fixture.org", "spam@mingla-fixture.org", "warm@mingla-fixture.org"]);
  const one = await loadBlockedEmails(db as never, { oneToOne: true });
  assertEquals([...one].sort(), ["bounce@mingla-fixture.org", "spam@mingla-fixture.org"]);
  assertEquals(sendSuppression({ mode: "person" }).oneToOne, true);
  assertEquals(sendSuppression({ mode: "lead_reply" }).allOnly, true);
  assertEquals(sendSuppression({ mode: "everyone" }).oneToOne, false);

  // The estimate of a bulk send counts the blocked apart from the unsubscribed.
  const est = fakeDb({
    tables: { admin_audiences: [], admin_audience_lists: listRows(), channel_suppressions: [{ contact: "unsub@mingla-fixture.org", channel: "email", scope: "marketing" }] },
    rpc: {
      admin_people_directory: () => [
        person("u:1", "ok@mingla-fixture.org"),
        person("u:2", "unsub@mingla-fixture.org"),
        person("u:3", "dnc@mingla-fixture.org"),
        person("u:4", "bounce@mingla-fixture.org"),
      ],
      admin_email_blocked_emails: () => blockedRows,
    },
  });
  const estimate = await estimateAudience(est as never, normalizeAudience({ mode: "everyone" }), { actorId: SENDER_USER, caller: est as never });
  assertEquals([estimate.will_receive, estimate.opted_out, estimate.blocked], [1, 1, 2]);

  // A failed read of the blocked addresses fails the estimate (fail closed).
  const broken = fakeDb({
    rpc: { admin_people_directory: () => [person("u:1", "ok@mingla-fixture.org")], admin_email_blocked_emails: () => new Error("boom") },
  });
  await assertRejects(
    () => estimateAudience(broken as never, normalizeAudience({ mode: "everyone" }), { actorId: SENDER_USER, caller: broken as never }),
    Error,
    "blocked_emails_failed",
  );
});
