// MINGLA-INVARIANT: I-4928-SAVE-UNIFORM | issue #4928 | The unfinished-checkout save answer is identical for new, merged, already-bought, test, flag-off and excluded saves (adStart.fire aside): the edge returns only {saved, id, resumeHint, adStart}, passes bots and private ticket links to the save as flags (the save writes nothing and answers the same), prices the cart on the server, and never forwards client contact for a signed-in native buyer.
// #4928 S1 unfinished-checkout action "save" / "resume".
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  handleUnfinishedCheckout,
  isBotUserAgent,
  parseCart,
  type UnfinishedDeps,
} from "./handler.ts";

const EVENT = "49280000-0000-4000-8000-000000000001";
const KEY = "49280000-0000-4000-8000-0000000000a1";
const TT = "49280000-0000-4000-8000-0000000000b1";
const USER = "49280000-0000-4000-8000-0000000000c1";
const UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
const UNIFORM = {
  saved: true,
  id: "49280000-0000-4000-8000-0000000000ff",
  resumeHint: false,
  adStart: { fire: false },
};

interface Calls {
  saves: Record<string, unknown>[];
  priced: unknown[];
  rate: string[];
  contact: string[];
}

function deps(
  opts: {
    user?: string | null;
    rateOk?: boolean | Error;
    price?: { totalMinor: number; currency: string } | Error;
    answer?: Record<string, unknown> | Error;
    enabled?: boolean | Error;
  } = {},
): { deps: UnfinishedDeps; calls: Calls } {
  const calls: Calls = { saves: [], priced: [], rate: [], contact: [] };
  return {
    calls,
    deps: {
      userIdFromRequest: () => Promise.resolve(opts.user ?? null),
      hashIp: (ip) => Promise.resolve(`h:${ip}`),
      rateOk: (hash) => {
        calls.rate.push(hash);
        return opts.rateOk instanceof Error
          ? Promise.reject(opts.rateOk)
          : Promise.resolve(opts.rateOk ?? true);
      },
      priceCart: (input) => {
        calls.priced.push(input);
        return opts.price instanceof Error
          ? Promise.reject(opts.price)
          : Promise.resolve(opts.price ?? { totalMinor: 5000, currency: "NGN" });
      },
      accountContact: (userId) => {
        calls.contact.push(userId);
        return Promise.resolve({
          name: "Account Name",
          email: "account@guest.ng",
          phone: "+2348030000000",
        });
      },
      save: (payload) => {
        calls.saves.push(payload);
        return opts.answer instanceof Error
          ? Promise.reject(opts.answer)
          : Promise.resolve(opts.answer ?? UNIFORM);
      },
      resume: (token) =>
        Promise.resolve({ expired: false, eventId: EVENT, token }),
      enabled: () =>
        opts.enabled instanceof Error
          ? Promise.reject(opts.enabled)
          : Promise.resolve(opts.enabled ?? false),
      log: () => {},
    },
  };
}

function req(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("https://x/functions/v1/unfinished-checkout", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": UA,
      "x-forwarded-for": "203.0.113.9, 10.0.0.1",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

const base = {
  action: "save",
  eventId: EVENT,
  unfinishedKey: KEY,
  cart: { lines: [{ ticketTypeId: TT, quantity: 2 }] },
  step: "details",
  surface: "web",
};

Deno.test("save: forwards a server-priced cart and the typed contact; answer is the uniform shape", async () => {
  const d = deps();
  const res = await handleUnfinishedCheckout(
    req({ ...base, email: "ada@guest.ng", name: "Ada", cartTotal: 1, currency: "USD" }),
    d.deps,
  );
  assertEquals(res.status, 200);
  assertEquals(await res.json(), UNIFORM);
  assertEquals(d.calls.saves.length, 1);
  const p = d.calls.saves[0];
  assertEquals(p.cart_total_minor, 5000); // server price, not the client's 1
  assertEquals(p.currency, "NGN");
  assertEquals(p.email, "ada@guest.ng");
  assertEquals(p.cart, {
    lines: [{ ticket_type_id: TT, qty: 2 }],
    event_date_ids: [],
  });
  assertEquals(p.bot, false);
  assertEquals(p.ticket_link, false);
  assertEquals(d.calls.rate, ["h:203.0.113.9"]);
  // Never stored: raw IP or user agent.
  assertEquals(JSON.stringify(p).includes("203.0.113.9"), false);
  assertEquals(JSON.stringify(p).includes("iPhone"), false);
});

Deno.test("save: extra keys in the save answer never reach the client", async () => {
  const d = deps({ answer: { ...UNIFORM, email: "leak@x.ng", status: "paid" } });
  const res = await handleUnfinishedCheckout(req({ ...base, email: "a@b.ng" }), d.deps);
  assertEquals(await res.json(), UNIFORM);
});

Deno.test("save: an unknown or unbuyable ticket (quote refuses) is validation, nothing saved", async () => {
  const d = deps({ price: new Error("quote_failed") });
  const res = await handleUnfinishedCheckout(req({ ...base, email: "a@b.ng" }), d.deps);
  assertEquals(res.status, 400);
  assertEquals(await res.json(), { error: "validation" });
  assertEquals(d.calls.saves.length, 0);
});

Deno.test("save: malformed input is 400 before any database call", async () => {
  for (
    const bad of [
      { ...base, eventId: "nope" },
      { ...base, unfinishedKey: "1" },
      { ...base, cart: { lines: [] } },
      { ...base, cart: { lines: [{ ticketTypeId: "x", quantity: 1 }] } },
      { ...base, cart: { lines: [{ ticketTypeId: TT, quantity: 0 }] } },
      { ...base, cart: { lines: [{ ticketTypeId: TT, quantity: 51 }] } },
      { ...base, surface: "kiosk" },
      { ...base, step: "paid" },
      { ...base, eventDateId: "x" },
      { ...base, action: "delete" },
    ]
  ) {
    const d = deps();
    const res = await handleUnfinishedCheckout(req(bad), d.deps);
    assertEquals(res.status, 400, JSON.stringify(bad));
    assertEquals(d.calls.saves.length + d.calls.rate.length, 0);
  }
});

Deno.test("save: over the per-IP limit is 429 and nothing is saved; a limiter outage fails open", async () => {
  const limited = deps({ rateOk: false });
  const res = await handleUnfinishedCheckout(req({ ...base, email: "a@b.ng" }), limited.deps);
  assertEquals(res.status, 429);
  assertEquals(await res.json(), { error: "rate_limited" });
  assertEquals(limited.calls.saves.length, 0);
  const down = deps({ rateOk: new Error("db") });
  const ok = await handleUnfinishedCheckout(req({ ...base, email: "a@b.ng" }), down.deps);
  assertEquals(ok.status, 200);
  assertEquals(down.calls.saves.length, 1);
});

Deno.test("save: bots and private ticket links get the same answer; the save is told, nothing is priced", async () => {
  for (
    const [r, flag] of [
      [req({ ...base, email: "a@b.ng" }, { "user-agent": "Googlebot/2.1 (+http://www.google.com/bot.html)" }), "bot"],
      [req({ ...base, email: "a@b.ng" }, { "user-agent": "facebookexternalhit/1.1" }), "bot"],
      [req({ ...base, email: "a@b.ng", ticketLink: true }), "ticket_link"],
    ] as const
  ) {
    const d = deps();
    const res = await handleUnfinishedCheckout(r, d.deps);
    assertEquals(res.status, 200);
    assertEquals(await res.json(), UNIFORM);
    assertEquals(d.calls.priced.length, 0);
    assertEquals(d.calls.saves[0][flag], true);
    assertEquals(d.calls.saves[0].cart_total_minor, 0);
  }
});

Deno.test("save: a signed-in native buyer's contact comes from the account, never the request", async () => {
  const d = deps({ user: USER });
  const res = await handleUnfinishedCheckout(
    req({ ...base, surface: "native", email: "victim@x.ng", phone: "+15550001111", name: "Spoof" }),
    d.deps,
  );
  assertEquals(res.status, 200);
  assertEquals(d.calls.contact, [USER]);
  const p = d.calls.saves[0];
  assertEquals([p.name, p.email, p.phone_e164, p.buyer_user_id, p.surface], [
    "Account Name",
    "account@guest.ng",
    "+2348030000000",
    USER,
    "native",
  ]);
});

Deno.test("save: a signed-out native request forwards no contact", async () => {
  const d = deps();
  await handleUnfinishedCheckout(req({ ...base, surface: "native", email: "x@y.ng" }), d.deps);
  const p = d.calls.saves[0];
  assertEquals([p.name, p.email, p.phone_e164], [null, null, null]);
});

Deno.test("save: ad tracking opt-out drops every ad id", async () => {
  const d = deps();
  await handleUnfinishedCheckout(
    req({ ...base, email: "a@b.ng", adTrackingOptOut: true, fbp: "fb.1", attributionClickId: "c1" }),
    d.deps,
  );
  const p = d.calls.saves[0];
  assertEquals([p.fbp, p.attribution_click_id, p.ad_tracking_opt_out], [null, null, true]);
});

Deno.test("save: a database refusal of the shape is 400; another failure is 500", async () => {
  const bad = deps({ answer: new Error("22023 unfinished_checkout_invalid") });
  assertEquals((await handleUnfinishedCheckout(req({ ...base, name: "Ada" }), bad.deps)).status, 400);
  const down = deps({ answer: new Error("57014 timeout") });
  assertEquals((await handleUnfinishedCheckout(req({ ...base, name: "Ada" }), down.deps)).status, 500);
});

Deno.test("resume: a malformed token is expired without a database call", async () => {
  const d = deps();
  const res = await handleUnfinishedCheckout(req({ action: "resume", token: "short" }), d.deps);
  assertEquals(await res.json(), { expired: true, eventId: null });
  const ok = await handleUnfinishedCheckout(
    req({ action: "resume", token: "a".repeat(43) }),
    d.deps,
  );
  assertEquals((await ok.json()).expired, false);
});

Deno.test("helpers: bot user agents and cart parsing", () => {
  assertEquals(isBotUserAgent(null), true);
  assertEquals(isBotUserAgent(""), true);
  assertEquals(isBotUserAgent("Mozilla/5.0 (compatible; bingbot/2.0)"), true);
  assertEquals(isBotUserAgent("Mozilla/5.0 HeadlessChrome/120"), true);
  assertEquals(isBotUserAgent(UA), false);
  assertEquals(parseCart({ lines: [{ ticketTypeId: TT, quantity: 1 }], eventDateIds: ["bad"] }), null);
  assertEquals(parseCart({ lines: [{ ticketTypeId: TT.toUpperCase(), quantity: 1 }] }), {
    lines: [{ ticketTypeId: TT, quantity: 1 }],
    eventDateIds: [],
  });
});

Deno.test("enabled: reports the Mingla-wide switch; a read failure reads as off", async () => {
  assertEquals(await (await handleUnfinishedCheckout(req({ action: "enabled" }), deps({ enabled: true }).deps)).json(), { enabled: true });
  assertEquals(await (await handleUnfinishedCheckout(req({ action: "enabled" }), deps().deps)).json(), { enabled: false });
  assertEquals(await (await handleUnfinishedCheckout(req({ action: "enabled" }), deps({ enabled: new Error("db") }).deps)).json(), { enabled: false });
});
