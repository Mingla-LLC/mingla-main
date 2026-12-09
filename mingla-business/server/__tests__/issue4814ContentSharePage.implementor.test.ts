// MINGLA-INVARIANT: I-4814-DECK-SHARE-PAGE-NO-REDIRECT | issue #4814 | A place or curated share page never navigates on load and always offers one Open in Mingla OneLink; og:image stays the baked portrait.
/**
 * #4814 — usemingla.com/s/<code> for a place or curated plan: the clean photo,
 * every word once, address + Directions, compact hours, "Shared by", one
 * sticky "Open in Mingla" bar, a QR on wide screens, the site's brand type,
 * and a real page (not a 404) when the card is gone.
 *
 * FAILS-ON-REVERT: remove the place/curated branch in renderContentShareHtml
 * (the old page renders the baked /og/s/ image as the photo, "Open or get
 * Mingla" and fact chips) or the gone/unavailable pages in
 * api/content-share.js, and the matching cases fail.
 */
import { describe, expect, it } from "@jest/globals";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const sp = require("../socialPreview") as {
  renderContentShareHtml: (share: Record<string, unknown>, install: unknown, sharedBy: { firstName: string; avatarUrl: string | null } | null, friendDiscount: boolean) => string;
  renderContentShareGoneHtml: (userAgent?: string) => string;
  renderContentShareUnavailableHtml: (code: string) => string;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createContentShareHandler } = require("../../api/content-share") as {
  createContentShareHandler: (fetchShare: (code: string) => Promise<Record<string, unknown>>) => (req: unknown, res: unknown) => Promise<void>;
};

const CODE = "Aa0Bb1Cc2Dd3Ee4F";
const POSTER = "https://images.pexels.com/photos/1267696/pexels-photo-1267696.jpeg";
const ONELINK = `https://go.usemingla.com/w36m?pid=content_share&amp;deep_link_value=content_share&amp;deep_link_sub1=${CODE}`;
const hours = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map((day) => ({ day, label: "5 PM – 11 PM" }));
const place = (over: Record<string, unknown> = {}, facts: Record<string, unknown> = {}) => ({
  state: "active", gone: false, shortCode: CODE, version: 3,
  facts: { schemaVersion: 1, kind: "place", title: "Lantern Room", category: "Cocktail bar", area: "Lekki", priceLevel: "$$", hours, timezone: "Africa/Lagos", ...facts },
  media: { kind: "photo", url: POSTER, posterUrl: POSTER },
  destination: { kind: "place" },
  publicDetails: { kind: "place", address: "12 Admiralty Way, Lekki", directionsUrl: "https://maps.google.com/?q=Lantern", website: "https://lantern.example", phone: "+234 800 000 0000" },
  ...over,
});
const body = (html: string) => html.slice(html.indexOf("<body>"));
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;
// Visible text only: drop scripts, styles and tags (an <img alt> repeats the title for screen readers).
const visible = (html: string) => body(html).replace(/<(script|style)[\s\S]*?<\/\1>/g, "").replace(/<[^>]+>/g, " ");

describe("#4814 place / curated share page", () => {
  const html = sp.renderContentShareHtml(place(), null, { firstName: "Ada", avatarUrl: null }, false);

  it("shows the clean photo, while og:image stays the baked portrait", () => {
    expect(html).toContain(`<img class="deck-poster" src="${POSTER}"`);
    expect(body(html)).not.toContain("/og/s/");
    expect(html).toMatch(new RegExp(`<meta property="og:image" content="[^"]*/og/s/${CODE}/v3-r2\\.jpg"`));
    expect(html).toMatch(/<meta name="twitter:image" content="[^"]*\/og\/s\//);
    expect(html).not.toContain("identity-wordmark");
  });

  it("says the title once, the facts once (no chips) and no invented description", () => {
    expect(count(visible(html), "Lantern Room")).toBe(1);
    expect(count(body(html), "<h1>")).toBe(1);
    expect(html).not.toContain('class="facts"');
    expect(html).toContain('<p class="deck-facts">Cocktail bar · Lekki · $$</p>');
    expect(count(visible(html), "Cocktail bar")).toBe(1);
    expect(html).not.toContain('class="deck-description"');
    const withDescription = sp.renderContentShareHtml(place({}, { description: "Candles and long tables." }), null, null, false);
    expect(count(visible(withDescription), "Candles and long tables.")).toBe(1);
  });

  it("has the address with Directions and compact hours with All hours", () => {
    expect(html).toMatch(/<h2 id="address-heading">Address<\/h2><p>12 Admiralty Way, Lekki<\/p>/);
    expect(html).toContain('data-share-destination="directions"');
    expect(html).toMatch(/class="deck-hours-now">(Open now|Closed) · today 5 PM – 11 PM</);
    expect(html).toContain("<details><summary>All hours</summary>");
  });

  it("names the sharer, and the bar and QR open the same OneLink", () => {
    expect(html).toContain("<span>Shared by Ada</span>");
    expect(html).toContain('aria-label="Shared by Ada"');
    expect(html).toContain(`<a class="deck-open-button" data-share-install href="${ONELINK}"><strong>Open in Mingla</strong><span>Opens this card · free on iPhone and Android</span></a>`);
    expect(html).toContain(`data-qr-target="${ONELINK}"`);
    expect(html).toMatch(/<svg [^>]*role="img"[^>]*><rect [^>]*fill="#f5f4f0"\/><path fill="#111110" d="M/);
    expect(html).toContain("Scan to open this card on your phone");
    expect(html).not.toContain("Open or get Mingla");
    expect(html).not.toContain("shared this with you");
    expect(html).not.toContain("friend discount");
  });

  it("keeps the privacy strip and every beacon, gated by the privacy choice", () => {
    expect(html).toContain('<button type="button" class="mps');
    for (const name of ["share_public_page_viewed", "shared_by_card_viewed", "share_install_cta_opened", "share_destination_action"]) expect(html).toContain(name);
    expect(html).toContain("querySelectorAll('[data-share-install]')");
    expect(html).toContain("__minglaPrivacy()?.analytics===false");
    expect(html).toContain("public_page_viewed");
  });

  it("never navigates on load for place or curated, but an event still continues", () => {
    expect(html).not.toContain("location.replace");
    const curated = sp.renderContentShareHtml({ ...place(), facts: { schemaVersion: 1, kind: "curated", title: "A slow Saturday", stopCount: 2 }, media: null, destination: { kind: "curated" }, publicDetails: { kind: "curated", stops: [{ title: "Harmattan Club" }, { title: "Lantern Room" }] } }, null, null, false);
    expect(curated).not.toContain("location.replace");
    expect(curated).toContain("Curated plan");
    expect(curated).toContain("deck-no-photo");
    expect(curated).toContain("<strong>Harmattan Club</strong>");
    const event = sp.renderContentShareHtml({ shortCode: CODE, version: 1, facts: { schemaVersion: 1, kind: "event", title: "Night market" }, media: null, publicDetails: { actionEligible: true }, destination: { kind: "event", brandSlug: "lantern-room", eventSlug: "night-market", webPath: "/e/lantern-room/night-market" } }, null, null, false);
    expect(event).toContain("location.replace");
    expect(event).toContain("Open or get Mingla");
  });

  it("loads the brand type from /brand/share-fonts/ on the same origin", () => {
    expect(html).toContain("url('/brand/share-fonts/InstrumentSerif-latin-400-normal.woff2')");
    expect(html).toContain("url('/brand/share-fonts/Geist-latin-wght-normal.woff2')");
    expect(html).toContain("url('/brand/share-fonts/GeistMono-latin-500-normal.woff2')");
    expect(html).toContain("font-display:swap");
    expect(html).toContain("color-scheme:light");
  });
});

describe("#4814 gone and unavailable", () => {
  const run = async (result: Record<string, unknown> | Error) => {
    const res = { statusCode: 0, headers: {} as Record<string, string>, body: "", setHeader(k: string, v: string) { this.headers[k] = v; }, end(b: string) { this.body = b; } };
    const handler = createContentShareHandler(async () => { if (result instanceof Error) throw result; return result; });
    const prev = process.env.SHARED_CARD_PROXY_SECRET;
    process.env.SHARED_CARD_PROXY_SECRET = "s";
    await handler({ query: { code: CODE }, headers: { "x-mingla-shared-card-proxy": "s" } }, res);
    process.env.SHARED_CARD_PROXY_SECRET = prev;
    return res;
  };

  it("a gone card is 410 with the new copy and Open Mingla", async () => {
    const res = await run({ status: 410, contentShare: null });
    expect(res.statusCode).toBe(410);
    expect(res.body).toContain("This card is no longer on Mingla");
    expect(res.body).toContain("Ask the person who sent it for a new link.");
    expect(res.body).toContain('href="https://go.usemingla.com/w36m?pid=content_share">Open Mingla</a>');
    expect(res.body).toContain('<meta name="robots" content="noindex" />');
  });

  it("an unknown well-formed code is 404 with the same page", async () => {
    const res = await run({ status: 404, contentShare: null });
    expect(res.statusCode).toBe(404);
    expect(res.body).toContain("This card is no longer on Mingla");
  });

  it("a temporary failure keeps its status and offers Try again", async () => {
    for (const status of [429, 503]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await run({ status, contentShare: null });
      expect(res.statusCode).toBe(status);
      expect(res.body).toContain(`href="/s/${CODE}">Try again</a>`);
    }
    const thrown = await run(new Error("boom"));
    expect(thrown.statusCode).toBe(503);
    expect(thrown.body).toContain("Try again");
  });

  it("the renderers carry the right copy", () => {
    const gone = sp.renderContentShareGoneHtml();
    expect(gone).toContain("This card is no longer on Mingla");
    expect(gone).toContain(">Open Mingla</a>");
    expect(gone).toContain('<button type="button" class="mps');
    const down = sp.renderContentShareUnavailableHtml(CODE);
    expect(down).toContain("This card can&#39;t load right now");
    expect(down).toContain(`href="/s/${CODE}">Try again</a>`);
  });
});

// #4814 — Android's Instagram in-app browser never hands https links to apps, so
// on Android the button is an intent link (installed: opens Mingla; else: the
// same OneLink). FAILS-ON-REVERT: drop the userAgent branch and every Android
// case below gets the plain OneLink; drop the vary header and the Vary case fails.
describe("#4814 Android intent link", () => {
  const ANDROID_IG = "Mozilla/5.0 (Linux; Android 13; SM-A725F Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36 Instagram 320.0.0.34.109 Android (33/13; 450dpi; 1080x2186; samsung; SM-A725F; a72q; qcom; en_US; 570127450)";
  const IPHONE_IG = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/21C62 Instagram 320.0.0.34.109 (iPhone14,5; iOS 17_2; en_US; en-US; scale=3.00; 1170x2532; 570127450)";
  const DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
  const unesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const hrefs = (html: string) => [...html.matchAll(/<a [^>]*data-share-install[^>]*href="([^"]*)"/g)].map((m) => unesc(m[1]));
  const plain = (referral?: string) => `https://go.usemingla.com/w36m?pid=content_share&deep_link_value=content_share&deep_link_sub1=${CODE}${referral ? `&af_sub1=${referral}` : ""}`;
  const render = (ua: string | undefined, referral = "friend-77") =>
    (sp.renderContentShareHtml as unknown as (...a: unknown[]) => string)(place(), { referralCode: referral }, null, false, ua);

  it("Android Instagram gets the intent href: package pinned, fallback decodes to the exact OneLink with af_sub1", () => {
    const found = hrefs(render(ANDROID_IG));
    expect(found.length).toBeGreaterThanOrEqual(2);
    for (const href of found) {
      expect(href.startsWith(`intent://usemingla.com/s/${CODE}#Intent;scheme=https;package=com.mingla.app.v2;S.browser_fallback_url=`)).toBe(true);
      expect(href.endsWith(";end")).toBe(true);
      const fallback = href.split("S.browser_fallback_url=")[1].slice(0, -";end".length);
      expect(fallback).not.toMatch(/[;&?=:/]/);
      expect(decodeURIComponent(fallback)).toBe(plain("friend-77"));
    }
  });

  it("iPhone Instagram, desktop and unknown UAs keep the plain OneLink", () => {
    for (const ua of [IPHONE_IG, DESKTOP, undefined, ""]) {
      const html = render(ua);
      expect(hrefs(html).every((h) => h === plain("friend-77"))).toBe(true);
      expect(html).not.toContain("intent://");
    }
  });

  it("keeps the QR on the OneLink, the install hook, the beacon and the privacy strip on Android", () => {
    const html = render(ANDROID_IG);
    expect(html).toContain("data-share-install");
    expect(html).toContain("share_install_cta_opened");
    expect(html).toContain("/api/content-share-analytics");
    expect(html).toContain('<button type="button" class="mps');
    expect(html).toContain("Open in Mingla");
    expect(html).toContain("deck-qr-panel");
    expect(html).not.toContain("<svg><title>intent");
  });

  it("the gone page on Android launches the app, with the OneLink as fallback; others keep the OneLink", () => {
    const goneHref = (html: string) => unesc(html.match(/<a href="([^"]*)">Open Mingla<\/a>/)![1]);
    const href = goneHref(sp.renderContentShareGoneHtml(ANDROID_IG));
    expect(href).toBe("intent:#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;package=com.mingla.app.v2;S.browser_fallback_url=" + encodeURIComponent("https://go.usemingla.com/w36m?pid=content_share") + ";end");
    expect(goneHref(sp.renderContentShareGoneHtml(IPHONE_IG))).toBe("https://go.usemingla.com/w36m?pid=content_share");
    expect(goneHref(sp.renderContentShareGoneHtml())).toBe("https://go.usemingla.com/w36m?pid=content_share");
  });

  it("the handler reads the User-Agent for live and gone cards and sends Vary: User-Agent with no-store kept", async () => {
    const call = async (result: Record<string, unknown>, ua: string) => {
      const res = { statusCode: 0, headers: {} as Record<string, string>, body: "", setHeader(k: string, v: string) { this.headers[k.toLowerCase()] = v; }, end(b: string) { this.body = b; } };
      const handler = createContentShareHandler(async () => result);
      const prev = process.env.SHARED_CARD_PROXY_SECRET;
      process.env.SHARED_CARD_PROXY_SECRET = "s";
      await handler({ query: { code: CODE }, headers: { "x-mingla-shared-card-proxy": "s", "user-agent": ua } }, res);
      process.env.SHARED_CARD_PROXY_SECRET = prev;
      return res;
    };
    const live = await call({ status: 200, contentShare: place() }, ANDROID_IG);
    expect(live.headers.vary).toBe("User-Agent");
    expect(live.headers["cache-control"]).toContain("no-store");
    expect(live.body).toContain("intent://usemingla.com/s/" + CODE);
    const ios = await call({ status: 200, contentShare: place() }, IPHONE_IG);
    expect(ios.body).not.toContain("intent://");
    const gone = await call({ status: 410, contentShare: null }, ANDROID_IG);
    expect(gone.headers.vary).toBe("User-Agent");
    expect(gone.body).toContain("intent:#Intent;action=android.intent.action.MAIN");
  });

  it("hostile code or referral values cannot break out of the href or inject HTML", () => {
    const evil = "x\"><script>alert(1)</script>";
    const html = (sp.renderContentShareHtml as unknown as (...a: unknown[]) => string)(place({ shortCode: `${CODE.slice(0, 15)}"` }), { referralCode: evil }, null, false, ANDROID_IG);
    expect(html).not.toContain("<script>alert(1)");
    expect(html).not.toMatch(/href="[^"]*"[^>]*"><script/);
    for (const href of hrefs(html)) expect(href.includes("\"")).toBe(false);
    const ok = render(ANDROID_IG, "a\"b");
    expect(hrefs(ok).every((h) => !h.includes("\"") && !h.includes("<"))).toBe(true);
  });
});
