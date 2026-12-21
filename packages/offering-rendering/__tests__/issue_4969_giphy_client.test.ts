// Enforces I-4969-GIF-BY-REFERENCE (declared in supabase/migrations/__tests__/issue_4969_gif_and_chat_files.implementor.pg17.test.sql): a chat GIF is a GIPHY reference built from the fixed_width renditions (webp, mp4, still, w/h), every url on a GIPHY media host; the client asks GIPHY at rating pg and types every failure; the app copy of the shape equals the database's
/**
 * Issue #4969 (items 1 + 10a) — the shared GIPHY client and the GIF reference.
 *
 *   deno test --allow-read --no-check packages/offering-rendering/__tests__/issue_4969_giphy_client.test.ts
 *
 * FAILS-ON-REVERT: map `downsized_medium` (a multi-MB file) instead of
 * fixed_width, drop rating=pg, treat 429 as a generic error, or let a url off
 * GIPHY through isValidGifRef -> red.
 */
import { assert, assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { isGiphyMediaUrl, isValidGifRef, readGifRef } from "../gif/gifRef.ts";
import { gifRefFromGiphy, GiphyError, GIPHY_PAGE_SIZE, giphyErrorCopy, searchGifs, trendingGifs } from "../gif/giphyClient.ts";

const M = "https://media3.giphy.com/media/v1.Y2lkPTc5/abc123/";
const result = (id = "abc123") => ({
  id,
  title: "Party dance GIF",
  images: {
    fixed_width: { url: `${M}200w.gif`, webp: `${M}200w.webp`, mp4: `${M}200w.mp4`, width: "200", height: "150" },
    fixed_width_still: { url: `${M}200w_s.gif` },
    downsized_medium: { url: `${M}giphy.gif` },
  },
});

function fakeFetch(status: number, body: unknown, seen: string[] = []) {
  return (url: string) => {
    seen.push(url);
    return Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });
  };
}

Deno.test("a GIPHY result maps to the small fixed_width renditions, never the big file", () => {
  const gif = gifRefFromGiphy(result());
  assertEquals(gif, {
    provider: "giphy", id: "abc123", mp4: `${M}200w.mp4`, webp: `${M}200w.webp`, still: `${M}200w_s.gif`,
    w: 200, h: 150, title: "Party dance GIF",
  });
  assert(isValidGifRef(gif));
});

Deno.test("results with missing renditions or off-GIPHY urls are dropped", () => {
  const bad = result();
  bad.images.fixed_width.webp = "https://evil.example.com/x.webp";
  assertEquals(gifRefFromGiphy(bad), null);
  assertEquals(gifRefFromGiphy({ id: "x", images: {} }), null);
  assertEquals(gifRefFromGiphy({ id: "bad id!", images: result().images }), null);
});

Deno.test("the url allowlist takes GIPHY media hosts over https only", () => {
  assert(isGiphyMediaUrl("https://media.giphy.com/media/x/giphy.webp"));
  assert(isGiphyMediaUrl("https://i.giphy.com/x.webp"));
  assert(!isGiphyMediaUrl("http://media.giphy.com/media/x/giphy.webp"));
  assert(!isGiphyMediaUrl("https://media.giphy.com.evil.com/x.webp"));
  assert(!isGiphyMediaUrl("https://giphy.com/gifs/x"));
  assert(!isGiphyMediaUrl("javascript:alert(1)"));
});

Deno.test("isValidGifRef matches the server shape (extra keys, sizes, title)", () => {
  const gif = gifRefFromGiphy(result())!;
  assert(!isValidGifRef({ ...gif, extra: 1 }));
  assert(!isValidGifRef({ ...gif, w: 0 }));
  assert(!isValidGifRef({ ...gif, h: 5000 }));
  assert(!isValidGifRef({ ...gif, provider: "tenor" }));
  assert(!isValidGifRef({ ...gif, title: "x".repeat(141) }));
  assertEquals(readGifRef("not a gif"), null);
});

Deno.test("trending asks GIPHY at rating pg, 25 a page, and pages on", async () => {
  const seen: string[] = [];
  const page = await trendingGifs({
    apiKey: "k",
    offset: 25,
    fetchImpl: fakeFetch(200, { data: [result("a1"), result("b2")], pagination: { total_count: 100 } }, seen),
  });
  assertEquals(page.gifs.map((g) => g.id), ["a1", "b2"]);
  assertEquals(page.nextOffset, 27);
  const url = new URL(seen[0]);
  assertEquals(url.pathname, "/v1/gifs/trending");
  assertEquals(url.searchParams.get("rating"), "pg");
  assertEquals(url.searchParams.get("limit"), String(GIPHY_PAGE_SIZE));
  assertEquals(url.searchParams.get("offset"), "25");
});

Deno.test("search sends the query; the last page has no next offset", async () => {
  const seen: string[] = [];
  const page = await searchGifs({ apiKey: "k", q: "  party  ", fetchImpl: fakeFetch(200, { data: [result()], pagination: { total_count: 1 } }, seen) });
  assertEquals(new URL(seen[0]).searchParams.get("q"), "party");
  assertEquals(page.nextOffset, null);
});

Deno.test("errors are typed: no key, 429, network, bad response", async () => {
  const code = async (p: Promise<unknown>) => {
    const error = await assertRejects(() => p, GiphyError);
    return (error as GiphyError).code;
  };
  assertEquals(await code(trendingGifs({ apiKey: "  ", fetchImpl: fakeFetch(200, {}) })), "missing_key");
  assertEquals(await code(trendingGifs({ apiKey: "k", fetchImpl: fakeFetch(429, {}) })), "rate_limited");
  assertEquals(await code(trendingGifs({ apiKey: "k", fetchImpl: () => Promise.reject(new TypeError("offline")) })), "network");
  assertEquals(await code(trendingGifs({ apiKey: "k", fetchImpl: fakeFetch(500, {}) })), "bad_response");
  assertEquals(await code(trendingGifs({ apiKey: "k", fetchImpl: fakeFetch(200, { data: "nope" }) })), "bad_response");
  assertEquals(giphyErrorCopy("rate_limited"), "GIFs are busy, try again in a minute.");
  assertEquals(giphyErrorCopy("missing_key"), "GIFs aren't available in this version.");
});

Deno.test("the app's GIF url rule is the database's (M1)", async () => {
  const sql = await Deno.readTextFile(new URL("../../../supabase/migrations/20290310044969_issue_4969_gif_messages.sql", import.meta.url));
  assert(sql.includes(`'^https://(media[0-9]*\\.giphy\\.com|i\\.giphy\\.com)/[^[:space:]"<>\\\\]+$'`), "server url rule");
  assert(sql.includes("'^[A-Za-z0-9]{1,64}$'"), "server id rule");
  assert(sql.includes("BETWEEN 1 AND 4096"), "server size rule");
  assert(sql.includes("char_length(p_gif->>'title') > 140"), "server title rule");
});
