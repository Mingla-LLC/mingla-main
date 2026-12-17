// MINGLA-INVARIANT: I-4928-ONE-CHECKOUT-START | issue #4928 | At most one checkout-start per channel per attempt (unfinished record plus its linked session): the early start (fireAdUnfinishedCheckoutStart) sends only when the server claim finds a live, web, non-test, unbought record with the switch on (once per record), under the touch-consent gate and ad_tracking_opt_out; its event_id is the save answer's id (the browser pixel's eventID); Meta gets em (SHA-256) and nobody gets a phone, a name or a raw email; a channel it sent is pre-marked skipped/started_early on the payment session, so the payment step's fireAdCheckoutStart never sends that channel again.
// #4928 S5 — the early Meta checkout start (spec §4.6, SC-H1-Web, SC-H2-Web, SC-H4).
// Hermetic: fake service client, fake fetch; no provider is called.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  type ConversionSendInput,
  fireAdCheckoutStart,
  fireAdUnfinishedCheckoutStart,
  type SenderResult,
} from "./adConversionFire.ts";
import { sendMetaConversion } from "./metaCapi.ts";
import { sendTikTokConversion } from "./tiktokEvents.ts";
import { sendSnapConversion } from "./snapCapi.ts";
import {
  type AdStartInput,
  handleUnfinishedCheckout,
  type UnfinishedDeps,
} from "../unfinished-checkout/handler.ts";

const EVENT = "49280000-0000-4000-8000-000000000005";
const KEY = "49280000-0000-4000-8000-0000000000a5";
const ANSWER_ID = "49280000-0000-4000-8000-0000000000f5";
const RECORD_ID = ANSWER_ID; // the record this attempt made carries the answer id
const SESSION_ID = "49280000-0000-4000-8000-0000000000e5";
const EMAIL = "ada.lovelace@guest.ng";
const PHONE = "+2348030000005";
const NAME = "Ada Lovelace";
const CLICK = "click-4928-s5";

type Claim = Record<string, unknown>;

function liveClaim(extra: Claim = {}): Claim {
  return {
    send: true,
    id: RECORD_ID,
    eventId: EVENT,
    brandId: "brand-4928",
    eventType: "event",
    valueMinor: 5250,
    currency: "NGN",
    email: EMAIL,
    buyerUserId: null,
    attributionClickId: null,
    fbp: "fb.1.1700000000.111",
    fbc: null,
    ttp: "ttp-4928",
    scid: "scid-4928",
    trackingOptOut: false,
    ...extra,
  };
}

/**
 * A fake service client: the claim and verdict RPCs over one unfinished record, a stateful
 * checkout session for the payment step, an optional ad touch, and the CAPI connections.
 */
function fakeDb(opts: {
  claim: Claim;
  touch?: Record<string, unknown> | null;
  session?: Record<string, unknown>;
}) {
  const state = {
    claims: [] as Record<string, unknown>[],
    adStartResponse: {} as Record<string, unknown>,
    session: {
      id: SESSION_ID,
      event_id: EVENT,
      brand_id: "brand-4928",
      total_cents: 5250,
      buyer_total_cents: 5600,
      currency: "NGN",
      buyer_user_id: null,
      attribution_click_id: null,
      fbp: null,
      fbc: null,
      scid: null,
      ttp: null,
      ad_tracking_opt_out: false,
      client_ip: null,
      client_user_agent: null,
      ad_checkout_start_sent_at: null,
      ad_checkout_start_provider_response: null,
      created_at: "2026-12-17T10:00:00.000Z",
      ...(opts.session ?? {}),
    } as Record<string, unknown>,
  };
  let claimed = false;
  const rpc = (fn: string, args: Record<string, unknown>) => {
    if (fn === "unfinished_checkout_ad_start_claim") {
      state.claims.push(args);
      // Once per record, as the SQL claim does with ad_start_sent_at.
      if (opts.claim.send === true && claimed) {
        return Promise.resolve({ data: { send: false, reason: "already_started" }, error: null });
      }
      if (opts.claim.send === true) claimed = true;
      return Promise.resolve({ data: opts.claim, error: null });
    }
    if (fn === "unfinished_checkout_ad_start_record") {
      Object.assign(state.adStartResponse, args.p_response as Record<string, unknown>);
      return Promise.resolve({ data: null, error: null });
    }
    return Promise.resolve({ data: null, error: { message: `unexpected rpc ${fn}` } });
  };
  const from = (table: string) => {
    let pending: Record<string, unknown> | null = null;
    const filters: Array<(row: Record<string, unknown>) => boolean> = [];
    let selecting = false;
    const apply = () => {
      if (table !== "ticket_checkout_sessions" || !pending) return null;
      if (!filters.every((filter) => filter(state.session))) return null;
      Object.assign(state.session, pending);
      pending = null;
      return { id: state.session.id };
    };
    const builder: Record<string, unknown> = {
      select: () => {
        selecting = true;
        return builder;
      },
      eq: () => builder,
      is: (column: string, value: unknown) => {
        filters.push((row) => (row[column] ?? null) === value);
        return builder;
      },
      update: (values: Record<string, unknown>) => {
        pending = values;
        return builder;
      },
      maybeSingle: () => {
        if (pending) return Promise.resolve({ data: apply(), error: null });
        if (table === "ticket_checkout_sessions") {
          return Promise.resolve({ data: { ...state.session }, error: null });
        }
        if (table === "ad_attribution_touches") {
          return Promise.resolve({ data: opts.touch ?? null, error: null });
        }
        if (table === "ad_connections") {
          return Promise.resolve({
            data: { extra: { dataset_id: "px-meta", pixel_id: "px-snap", pixel_code: "px-tiktok" } },
            error: null,
          });
        }
        if (table === "events") {
          return Promise.resolve({ data: { event_type: "event" }, error: null });
        }
        return Promise.resolve({ data: null, error: null });
      },
      then: (resolve: (value: { data: unknown; error: null }) => unknown) => {
        const data = pending ? apply() : selecting ? [] : null;
        return resolve({ data, error: null });
      },
    };
    return builder;
  };
  return {
    client: { rpc, from } as unknown as Parameters<typeof fireAdCheckoutStart>[0],
    state,
  };
}

/** Fake senders that record every input and answer "sent". */
function recordingSenders() {
  const sent: ConversionSendInput[] = [];
  const make = (channel: "meta" | "tiktok" | "snap") => (input: ConversionSendInput) => {
    sent.push({ ...input, eventName: `${channel}:${input.eventName}` });
    return Promise.resolve<SenderResult>({ channel, status: "sent", httpStatus: 200 });
  };
  return { sent, senders: { meta: make("meta"), tiktok: make("tiktok"), snap: make("snap") } };
}

function count(sent: ConversionSendInput[], channel: string): number {
  return sent.filter((input) => input.eventName.startsWith(`${channel}:`)).length;
}

const startInput = (): AdStartInput => ({
  eventId: EVENT,
  unfinishedKey: KEY,
  dedupeId: ANSWER_ID,
  email: EMAIL,
  clientIpAddress: "81.2.69.160",
  clientUserAgent: "Mozilla/5.0 (iPhone) Safari",
});

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// SC-H1-Web: one InitiateCheckout per channel, the shared id, em for Meta only.
Deno.test("S5 early start: a live record sends one InitiateCheckout per channel with the answer's id", async () => {
  const db = fakeDb({ claim: liveClaim() });
  const { sent, senders } = recordingSenders();
  const result = await fireAdUnfinishedCheckoutStart(db.client, startInput(), { senders });
  assertEquals(result.ok, true);
  assertEquals([count(sent, "meta"), count(sent, "tiktok"), count(sent, "snap")], [1, 1, 1]);
  assertEquals(sent.map((input) => input.eventId), [ANSWER_ID, ANSWER_ID, ANSWER_ID]);
  assertEquals(
    sent.map((input) => input.eventName).sort(),
    ["meta:InitiateCheckout", "snap:START_CHECKOUT", "tiktok:InitiateCheckout"],
  );
  const meta = sent.find((input) => input.eventName.startsWith("meta:"))!;
  assertEquals(meta.hashedEmail, await sha256(EMAIL));
  assertEquals(meta.hashedPhone, null);
  assertEquals(meta.valueCents, 5250);
  assertEquals(meta.contentId, EVENT);
  assertEquals(meta.fbp, "fb.1.1700000000.111");
  for (const other of sent.filter((input) => !input.eventName.startsWith("meta:"))) {
    assertEquals(other.hashedEmail, null, "no email to TikTok or Snap (Q3)");
    assertEquals(other.hashedPhone, null);
  }
  assertEquals(
    Object.fromEntries(Object.entries(db.state.adStartResponse).map(([k, v]) => [k, (v as { status: string }).status])),
    { meta: "sent", tiktok: "sent", snap: "sent" },
  );
  // Once per record: a second fire for the same attempt sends nothing.
  const again = await fireAdUnfinishedCheckoutStart(db.client, startInput(), { senders });
  assertEquals(again.deduped, true);
  assertEquals(sent.length, 3);
});

Deno.test("S5 early start: the real Meta payload carries em and no phone, name or raw email", async () => {
  const db = fakeDb({ claim: liveClaim({ buyerUserId: "user-4928" }) });
  const bodies: Record<string, string> = {};
  const fetchImpl = ((url: string, init?: RequestInit) => {
    const host = new URL(url).host;
    bodies[host] = String(init?.body ?? "");
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as typeof fetch;
  const result = await fireAdUnfinishedCheckoutStart(db.client, startInput(), {
    senders: { meta: sendMetaConversion, tiktok: sendTikTokConversion, snap: sendSnapConversion },
    fetchImpl,
    getToken: () => "test-token",
  });
  assertEquals(result.results?.map((r) => r.status), ["sent", "sent", "sent"]);
  const metaBody = Object.entries(bodies).find(([host]) => host.includes("facebook"))?.[1] ?? "";
  const meta = JSON.parse(metaBody) as { data: Array<Record<string, unknown>> };
  const event = meta.data[0];
  const userData = event.user_data as Record<string, unknown>;
  assertEquals(event.event_name, "InitiateCheckout");
  assertEquals(event.event_id, ANSWER_ID);
  assertEquals(event.action_source, "website");
  assertEquals(userData.em, [await sha256(EMAIL)]);
  assertEquals(userData.external_id, [await sha256("user-4928")]);
  for (const key of ["ph", "fn", "ln", "ct", "country", "zp"]) {
    assertEquals(key in userData, false, `Meta user_data has no ${key}`);
  }
  assertEquals((event.custom_data as Record<string, unknown>).content_ids, [EVENT]);
  for (const body of Object.values(bodies)) {
    assertEquals(body.includes(EMAIL), false, "no raw email to any provider");
    assertEquals(body.includes(PHONE), false);
    assertEquals(body.includes(NAME), false);
  }
  for (const [host, body] of Object.entries(bodies)) {
    if (host.includes("facebook")) continue;
    assertEquals(body.includes(await sha256(EMAIL)), false, `${host} gets no hashed email`);
  }
});

// The carried S1/S2 note: adStart.fire is true for every attempt, so the claim decides.
for (const reason of ["no_live_record", "test", "already_bought", "flag_off", "already_started", "native_surface", "event_not_live"]) {
  Deno.test(`S5 early start: the claim answers ${reason} → nothing is sent and nothing is recorded`, async () => {
    const db = fakeDb({ claim: { send: false, reason } });
    const { sent, senders } = recordingSenders();
    const result = await fireAdUnfinishedCheckoutStart(db.client, startInput(), { senders });
    assertEquals(result.ok, true);
    assertEquals(result.reason, reason);
    assertEquals(sent.length, 0);
    assertEquals(db.state.adStartResponse, {});
    assertEquals(db.state.claims, [{ p_event: EVENT, p_key: KEY, p_email: EMAIL }]);
  });
}

// SC-H4: the existing gates are unchanged.
for (
  const [label, claim, touch, reason] of [
    ["opted out", liveClaim({ trackingOptOut: true }), null, "tracking_opt_out"],
    ["consent rejected", liveClaim({ attributionClickId: CLICK }), { id: "t1", network: "meta", external_click_id: "fbclid", created_at: new Date().toISOString(), consent_state: "rejected" }, "consent_rejected"],
    ["consent pending", liveClaim({ attributionClickId: CLICK }), { id: "t1", network: "meta", external_click_id: "fbclid", created_at: new Date().toISOString(), consent_state: "pending" }, "consent_pending"],
  ] as const
) {
  Deno.test(`S5 early start: ${label} → nothing is sent; verdicts say ${reason}`, async () => {
    const db = fakeDb({ claim: claim as Claim, touch: touch as Record<string, unknown> | null });
    const { sent, senders } = recordingSenders();
    await fireAdUnfinishedCheckoutStart(db.client, startInput(), { senders });
    assertEquals(sent.length, 0);
    for (const channel of ["meta", "tiktok", "snap"]) {
      assertEquals(db.state.adStartResponse[channel], { status: "skipped", reason, http: null });
    }
  });
}

// SC-H2-Web: what unfinished_checkout_link_session writes on the payment session (pg17 P-3) is
// honoured by the payment step: a channel the early start sent is never sent again.
Deno.test("S5 payment step: channels pre-marked started_early are not sent again; the rest are", async () => {
  const early = { status: "skipped", reason: "started_early", http: null };
  const db = fakeDb({
    claim: liveClaim(),
    session: { ad_checkout_start_provider_response: { meta: early, snap: early } },
  });
  const { sent, senders } = recordingSenders();
  await fireAdCheckoutStart(db.client, SESSION_ID, { senders });
  assertEquals([count(sent, "meta"), count(sent, "tiktok"), count(sent, "snap")], [0, 1, 0]);
  assertEquals(sent[0]?.eventId, SESSION_ID);
});

Deno.test("S5 payment step: every channel pre-marked → the session is closed with no send", async () => {
  const early = { status: "skipped", reason: "started_early", http: null };
  const db = fakeDb({
    claim: liveClaim(),
    session: { ad_checkout_start_provider_response: { meta: early, tiktok: early, snap: early } },
  });
  const { sent, senders } = recordingSenders();
  const result = await fireAdCheckoutStart(db.client, SESSION_ID, { senders });
  assertEquals(result.deduped, true);
  assertEquals(sent.length, 0);
  assertEquals(typeof db.state.session.ad_checkout_start_sent_at, "string");
});

Deno.test("S5 consent pending at save, granted at payment → the payment step sends (no pre-mark)", async () => {
  const db = fakeDb({
    claim: liveClaim({ attributionClickId: CLICK }),
    touch: { id: "t1", network: "meta", external_click_id: "fbclid", created_at: new Date().toISOString(), consent_state: "pending" },
  });
  const { sent, senders } = recordingSenders();
  await fireAdUnfinishedCheckoutStart(db.client, startInput(), { senders });
  assertEquals(sent.length, 0);
  // link_session pre-marks only "sent" channels, so the session keeps no verdict; consent is
  // granted by the time the buyer pays.
  const paying = fakeDb({ claim: liveClaim() });
  await fireAdCheckoutStart(paying.client, SESSION_ID, { senders });
  assertEquals([count(sent, "meta"), count(sent, "tiktok"), count(sent, "snap")], [1, 1, 1]);
});

// ---- the edge handler: when the server start is asked at all --------------------------------

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
const TT = "49280000-0000-4000-8000-0000000000b5";

function handlerDeps(fire: boolean, adStart?: (input: AdStartInput) => Promise<void>) {
  const calls: AdStartInput[] = [];
  const deps: UnfinishedDeps = {
    userIdFromRequest: () => Promise.resolve(null),
    hashIp: (ip) => Promise.resolve(`h:${ip}`),
    rateOk: () => Promise.resolve(true),
    priceCart: () => Promise.resolve({ totalMinor: 5250, currency: "NGN" }),
    accountContact: () => Promise.resolve({ name: null, email: null, phone: null }),
    save: () => Promise.resolve({ saved: true, id: ANSWER_ID, resumeHint: false, adStart: { fire } }),
    resume: () => Promise.resolve({}),
    enabled: () => Promise.resolve(true),
    adStart: (input) => {
      calls.push(input);
      return adStart ? adStart(input) : Promise.resolve();
    },
    log: () => {},
  };
  return { deps, calls };
}

function saveReq(body: Record<string, unknown>, ua = UA): Request {
  return new Request("https://x/functions/v1/unfinished-checkout", {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": ua, "cf-connecting-ip": "81.2.69.160" },
    body: JSON.stringify({
      action: "save",
      eventId: EVENT,
      unfinishedKey: KEY,
      cart: { lines: [{ ticketTypeId: TT, quantity: 1 }] },
      step: "details",
      surface: "web",
      email: EMAIL,
      ...body,
    }),
  });
}

Deno.test("S5 handler: fire on a web save asks the server start once, with the answer id and the request's address", async () => {
  const h = handlerDeps(true);
  const res = await handleUnfinishedCheckout(saveReq({}), h.deps);
  assertEquals(await res.json(), { saved: true, id: ANSWER_ID, resumeHint: false, adStart: { fire: true } });
  assertEquals(h.calls, [{
    eventId: EVENT,
    unfinishedKey: KEY,
    dedupeId: ANSWER_ID,
    email: EMAIL,
    clientIpAddress: "81.2.69.160",
    clientUserAgent: UA,
  }]);
});

Deno.test("S5 handler: no fire, ads opted out, or a native save → the server start is never asked", async () => {
  for (
    const [fire, body] of [
      [false, {}],
      [true, { adTrackingOptOut: true }],
      [true, { surface: "native" }],
    ] as const
  ) {
    const h = handlerDeps(fire);
    await handleUnfinishedCheckout(saveReq(body as Record<string, unknown>), h.deps);
    assertEquals(h.calls.length, 0, JSON.stringify(body));
  }
});

Deno.test("S5 handler: a failing server start never changes the uniform answer", async () => {
  const h = handlerDeps(true, () => Promise.reject(new Error("meta down")));
  const res = await handleUnfinishedCheckout(saveReq({}), h.deps);
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { saved: true, id: ANSWER_ID, resumeHint: false, adStart: { fire: true } });
});
