// #4928 S2 — carried from the S1 retest (N2, N3, N4): the save limiter's address key and the
// crawler rules. Every test fails on the S1 handler.
import { assertEquals, assertNotEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  handleUnfinishedCheckout,
  isBotForSurface,
  isBotUserAgent,
  limiterKey,
  type UnfinishedDeps,
} from "./handler.ts";

const EVENT = "49280000-0000-4000-8000-000000000001";
const KEY = "49280000-0000-4000-8000-0000000000a1";
const TT = "49280000-0000-4000-8000-0000000000b1";
const USER = "49280000-0000-4000-8000-0000000000c1";
const BROWSER =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
const UNIFORM = { saved: true, id: "49280000-0000-4000-8000-0000000000ff", resumeHint: false, adStart: { fire: false } };
const base = {
  action: "save",
  eventId: EVENT,
  unfinishedKey: KEY,
  cart: { lines: [{ ticketTypeId: TT, quantity: 1 }] },
  step: "details",
  surface: "web",
  email: "a@b.ng",
};

function harness(user: string | null = null) {
  const rate: Array<[string, string]> = [];
  const saves: Record<string, unknown>[] = [];
  const deps: UnfinishedDeps = {
    userIdFromRequest: () => Promise.resolve(user),
    hashIp: (ip) => Promise.resolve(`h:${ip}`),
    rateOk: (hash, bucket) => {
      rate.push([hash, bucket]);
      return Promise.resolve(true);
    },
    priceCart: () => Promise.resolve({ totalMinor: 5000, currency: "NGN" }),
    accountContact: () => Promise.resolve({ name: "Account Name", email: "account@guest.ng", phone: null }),
    save: (payload) => {
      saves.push(payload);
      return Promise.resolve(UNIFORM);
    },
    resume: () => Promise.resolve({ expired: true, eventId: null }),
    enabled: () => Promise.resolve(true),
    log: () => {},
  };
  return { rate, saves, deps };
}

function req(body: unknown, headers: Record<string, string>): Request {
  return new Request("https://x/functions/v1/unfinished-checkout", {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": BROWSER, ...headers },
    body: JSON.stringify(body),
  });
}

// N2. FAILS-ON-REVERT: key on the full address again and the two /64 neighbours get two buckets.
Deno.test("N2: IPv6 addresses inside one /64 share one save bucket; IPv4 is unchanged", async () => {
  assertEquals(limiterKey("2a02:c7c:1234:5678::1"), "2a02:c7c:1234:5678::/64");
  assertEquals(limiterKey("2a02:c7c:1234:5678:aaaa:bbbb:cccc:dddd"), "2a02:c7c:1234:5678::/64");
  assertEquals(limiterKey("2a02:0c7c:1234:5678:0:0:0:9"), "2a02:c7c:1234:5678::/64");
  assertNotEquals(limiterKey("2a02:c7c:1234:5679::1"), limiterKey("2a02:c7c:1234:5678::1"));
  assertEquals(limiterKey("81.2.69.160"), "81.2.69.160");
  assertEquals(limiterKey("unknown"), "unknown");

  const h = harness();
  for (const ip of ["2a02:c7c:1234:5678::1", "2a02:c7c:1234:5678:ffff::42", "2a02:c7c:1234:5678:1:2:3:4"]) {
    await handleUnfinishedCheckout(req(base, { "cf-connecting-ip": ip }), h.deps);
  }
  assertEquals(new Set(h.rate.map(([hash]) => hash)).size, 1);
  assertEquals(h.rate[0], ["h:2a02:c7c:1234:5678::/64", "ip"]);
});

// N3. FAILS-ON-REVERT: drop the bucket argument and unknown callers share an address bucket.
Deno.test("N3: a caller with no platform address gets its own 'unknown' bucket, never an address's", async () => {
  const h = harness();
  await handleUnfinishedCheckout(req(base, { "x-forwarded-for": "8.8.8.8" }), h.deps);
  await handleUnfinishedCheckout(req(base, { "cf-connecting-ip": "81.2.69.160" }), h.deps);
  assertEquals(h.rate, [["h:unknown", "unknown"], ["h:81.2.69.160", "ip"]]);
});

// N4. FAILS-ON-REVERT: the S1 pattern lets WhatsApp previews and token-less okhttp web saves in,
// and refuses a Cubot phone.
Deno.test("N4: WhatsApp link previews refused; Cubot phones allowed; token-less okhttp on web refused", async () => {
  assertEquals(isBotUserAgent("WhatsApp/2.23.20.0 A"), true);
  assertEquals(isBotUserAgent("WhatsApp/2.24.1.78 i"), true);
  const cubot =
    "Mozilla/5.0 (Linux; Android 10; CUBOT X30) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36";
  assertEquals(isBotUserAgent(cubot), false);
  assertEquals(isBotUserAgent("Googlebot/2.1 (+http://www.google.com/bot.html)"), true);
  assertEquals(isBotUserAgent("Mozilla/5.0 (compatible; bingbot/2.0)"), true);
  assertEquals(isBotForSurface("okhttp/4.12.0", "web"), true);
  assertEquals(isBotForSurface("okhttp/4.12.0", "native"), false);

  const wa = harness();
  await handleUnfinishedCheckout(req(base, { "cf-connecting-ip": "81.2.69.160", "user-agent": "WhatsApp/2.23.20.0 A" }), wa.deps);
  assertEquals(wa.saves[0].bot, true);
  const phone = harness();
  await handleUnfinishedCheckout(req(base, { "cf-connecting-ip": "81.2.69.160", "user-agent": cubot }), phone.deps);
  assertEquals(phone.saves[0].bot, false);
  const script = harness();
  await handleUnfinishedCheckout(req(base, { "cf-connecting-ip": "81.2.69.160", "user-agent": "okhttp/4.12.0" }), script.deps);
  assertEquals(script.saves[0].bot, true);
  // Never filter a signed-in native call on user agent.
  const app = harness(USER);
  await handleUnfinishedCheckout(
    req({ ...base, surface: "native" }, { "cf-connecting-ip": "81.2.69.160", "user-agent": "okhttp/4.12.0" }),
    app.deps,
  );
  assertEquals(app.saves[0].bot, false);
});
