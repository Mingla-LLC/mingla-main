// MINGLA-INVARIANT: I-4832-OPTIONAL-PUBLIC-FIELDS-NEVER-FAIL-A-SHARE | issue #4832 | optional place_pool public fields (website, photos, summaries, phone, hours, numbers, country) are normalised or dropped; only required identity/name fail a share.
// MINGLA-INVARIANT: I-4832-ONE-SHARE-SERVABILITY-RULE | issue #4832 | share servability = is_active AND is_servable=true AND NOT serving_hold, matching issue_4490_place_is_servable minus photos.
/**
 * Issue #4832 — a deck place whose served row carries an http website, a line
 * break in its summary, or a photo outside the public media allowlist must
 * still share. Only the required identity and name may refuse a share, and
 * every refusal writes one structured, non-sensitive log line.
 *
 *   deno test --no-check supabase/functions/_shared/__tests__/issue_4832_share_optional_fields.test.ts
 *
 * FAILS-ON-REVERT: deleting `normalisePlaceRowForShare` from the loader makes
 * (a)–(e) and (h) return 400/503; deleting `isPlaceShareServable` makes (g)
 * share a NULL-servable place; deleting `logShareRejection` fails (f).
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createContentShareV1, refreshContentShareV1 } from "../contentShareService.ts";

type Row = Record<string, unknown>;

const ALLOWED_PHOTO = "https://usemingla.com/media/places/a.jpg";
const ALLOWED_PHOTO_B = "https://usemingla.com/media/places/b.jpg";
const USER = "00000000-0000-0000-0000-000000004832";

function place(id: string, overrides: Row = {}): Row {
  return {
    id: `pool-${id}`, google_place_id: id, name: `Place ${id}`, address: "1 Main Street", city: "Lagos",
    country_code: "NG", primary_type_display_name: "Cocktail bar", primary_type: "bar", rating: 4.5, review_count: 120,
    price_level: "PRICE_LEVEL_MODERATE", price_min: 10, price_max: 40, utc_offset_minutes: 60,
    editorial_summary: "A calm bar.", generative_summary: null, opening_hours: null,
    stored_photo_urls: [ALLOWED_PHOTO], google_maps_uri: "https://maps.google.com/?cid=1",
    national_phone_number: "+234 801 234 5678", website: "https://example.com/", lat: 6.45, lng: 3.39,
    is_active: true, is_servable: true, serving_hold: false,
    ...overrides,
  };
}

function fakeDb(rows: Row[], link: Row | null = null, savedCard: Row | null = null) {
  const rpcs: string[] = [];
  const db = {
    rpcs,
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      const query: Record<string, unknown> = {
        select: () => query,
        limit: () => query,
        eq: (column: string, value: unknown) => { filters.push([column, value]); return query; },
        update: () => query,
        in: (_column: string, values: string[]) =>
          Promise.resolve({ data: rows.filter((row) => values.includes(String(row.google_place_id))), error: null }),
        maybeSingle: () => {
          if (table === "content_share_links") return Promise.resolve({ data: link, error: null });
          if (table === "profiles") return Promise.resolve({ data: null, error: null });
          if (table === "saved_card") return Promise.resolve({ data: savedCard, error: null });
          if (table === "place_pool") {
            const match = rows.find((row) => filters.every(([column, value]) => row[column] === value));
            return Promise.resolve({ data: match ?? null, error: null });
          }
          return Promise.resolve({ data: null, error: null });
        },
      };
      return query;
    },
    rpc(name: string) {
      rpcs.push(name);
      if (name.startsWith("upsert_content_share_version")) {
        return Promise.resolve({ data: { shortCode: "Aa0Bb1Cc2Dd3Ee4F", version: 1, versionCreated: true }, error: null });
      }
      if (name === "resolve_content_share_message") return Promise.resolve({ data: "Check this out", error: null });
      return Promise.resolve({ data: null, error: null });
    },
  };
  return db;
}

async function captureLogs<T>(run: () => Promise<T>): Promise<{ result: T; warns: string[]; infos: string[] }> {
  const warns: string[] = [];
  const infos: string[] = [];
  const originalWarn = console.warn;
  const originalInfo = console.info;
  console.warn = (...args: unknown[]) => { warns.push(args.map(String).join(" ")); };
  console.info = (...args: unknown[]) => { infos.push(args.map(String).join(" ")); };
  try {
    return { result: await run(), warns, infos };
  } finally {
    console.warn = originalWarn;
    console.info = originalInfo;
  }
}

const sharePlace = (row: Row) => createContentShareV1(fakeDb([row]), USER, {
  contract: "content_share_v1", kind: "place", identity: { placePoolId: row.id },
});

// The native snapshot is passed to the upsert RPC; capture it.
function capturingDb(rows: Row[]) {
  const db = fakeDb(rows);
  const calls: Array<{ name: string; args: Row }> = [];
  const rpc = db.rpc.bind(db);
  return Object.assign(db, {
    calls,
    rpc(name: string, args: Row = {}) { calls.push({ name, args }); return rpc(name); },
  });
}

Deno.test("#4832 (a) an http website is dropped and the place still shares", async () => {
  const row = place("ChIJ-http", { website: "http://example.com" });
  const db = capturingDb([row]);
  const { result, infos } = await captureLogs(() =>
    createContentShareV1(db, USER, { contract: "content_share_v1", kind: "place", identity: { placePoolId: row.id } }));
  assertEquals(result.status, 201);
  const upsert = db.calls.find((call) => call.name === "upsert_content_share_version_with_native_snapshot")!;
  const snapshot = upsert.args.p_native_snapshot as Row;
  assertEquals("website" in snapshot, false, "no website in the native snapshot");
  assertEquals("website" in (result.body.publicDetails as Row), false, "no website in publicDetails");
  assertEquals(JSON.stringify(upsert.args.p_facts).includes("example.com"), false, "no website in facts");
  assert(infos.some((line) => line.includes("\"shared_card_normalised\"") && line.includes("\"website\"")));
  assert(infos.every((line) => !line.includes("example.com")), "the dropped URL is never logged");
});

Deno.test("#4832 (b) a newline in the summary becomes one space", async () => {
  const row = place("ChIJ-newline", { editorial_summary: "Line one\nLine two" });
  const db = capturingDb([row]);
  const result = await createContentShareV1(db, USER, { contract: "content_share_v1", kind: "place", identity: { placePoolId: row.id } });
  assertEquals(result.status, 201);
  const snapshot = db.calls.find((call) => call.name.startsWith("upsert"))!.args.p_native_snapshot as Row;
  assertEquals(snapshot.description, "Line one Line two");
});

Deno.test("#4832 (c) an off-allowlist photo is skipped; the allowlisted one stays", async () => {
  const row = place("ChIJ-photo", { stored_photo_urls: ["https://not-allowed.example/x.jpg", ALLOWED_PHOTO, "__backfill_failed__"] });
  const db = capturingDb([row]);
  const result = await createContentShareV1(db, USER, { contract: "content_share_v1", kind: "place", identity: { placePoolId: row.id } });
  assertEquals(result.status, 201);
  const snapshot = db.calls.find((call) => call.name.startsWith("upsert"))!.args.p_native_snapshot as Row;
  assertEquals(snapshot.images, [ALLOWED_PHOTO]);
});

Deno.test("#4832 (d) a curated plan with one http stop shares; only that stop loses its website", async () => {
  const rows = [
    place("ChIJ-s1", { website: "https://one.example/" }),
    place("ChIJ-s2", { website: "http://two.example/" }),
    place("ChIJ-s3", { website: "https://three.example/", stored_photo_urls: [ALLOWED_PHOTO_B] }),
  ];
  const db = capturingDb(rows);
  const result = await createContentShareV1(db, USER, {
    contract: "content_share_v1", kind: "curated", identity: { stopPlaceIds: rows.map((row) => row.google_place_id) },
  });
  assertEquals(result.status, 201);
  const stops = (db.calls.find((call) => call.name.startsWith("upsert"))!.args.p_native_snapshot as Row).stops as Row[];
  assertEquals(stops[0].website, "https://one.example/");
  assertEquals(stops[1].website ?? null, null);
  assertEquals(stops[2].website, "https://three.example/");
});

Deno.test("#4832 (e) a long summary with bidi controls is cleaned and cut at a word boundary", async () => {
  const long = `‮Start ${"word ".repeat(400)}end⁦`;
  const row = place("ChIJ-long", { editorial_summary: long });
  const db = capturingDb([row]);
  const result = await createContentShareV1(db, USER, { contract: "content_share_v1", kind: "place", identity: { placePoolId: row.id } });
  assertEquals(result.status, 201);
  const description = (db.calls.find((call) => call.name.startsWith("upsert"))!.args.p_native_snapshot as Row).description as string;
  assert(Array.from(description).length <= 1200, "within the snapshot limit");
  assert(description.endsWith("…"), "ends with an ellipsis");
  assert(!/[‪-‮⁦-⁩]/u.test(description), "bidi controls removed");
  assert(description.startsWith("Start word"), "text kept");
});

Deno.test("#4832 (f) an empty name is the required field: 400 plus one non-sensitive log line", async () => {
  const row = place("ChIJ-secret-identity", { name: "", website: "http://secret.example/" });
  const { result, warns } = await captureLogs(() => sharePlace(row));
  assertEquals(result.status, 400);
  assertEquals(result.body, { error: "validation" });
  const lines = warns.filter((line) => line.includes("shared_card_rejected"));
  assertEquals(lines.length, 1, "exactly one refusal line");
  const entry = JSON.parse(lines[0]);
  assertEquals(entry, { event: "shared_card_rejected", op: "create", status: 400, reason: "invalid_required_field", kind: "place", field: "name" });
  for (const secret of ["ChIJ-secret-identity", "pool-ChIJ-secret-identity", USER, "secret.example"]) {
    assertEquals(lines[0].includes(secret), false, `the log line never carries ${secret}`);
  }
});

Deno.test("#4832 (g) a NULL-servable place or stop is not public (one servability rule)", async () => {
  const single = await captureLogs(() => sharePlace(place("ChIJ-null", { is_servable: null })));
  assertEquals(single.result.status, 404);
  assertEquals(JSON.parse(single.warns.find((line) => line.includes("shared_card_rejected"))!).reason, "not_public");
  const held = await captureLogs(() => sharePlace(place("ChIJ-held", { serving_hold: true })));
  assertEquals(held.result.status, 404);
  const rows = [place("ChIJ-c1"), place("ChIJ-c2", { is_servable: null })];
  const curated = await captureLogs(() => createContentShareV1(fakeDb(rows), USER, {
    contract: "content_share_v1", kind: "curated", identity: { stopPlaceIds: rows.map((row) => row.google_place_id) },
  }));
  assertEquals(curated.result.status, 404);
});

Deno.test("#4832 (h) an existing link to an http-site place refreshes (200, not 503)", async () => {
  const row = place("ChIJ-refresh", { website: "http://refresh.example/" });
  const link = {
    id: "link-1", short_code: "Aa0Bb1Cc2Dd3Ee4F", entity_kind: "place", creator_principal: USER,
    source_key: `place:${row.id}`, source_reference: { placePoolId: row.id }, attribution: {}, state: "active",
    expires_at: null, revoked_at: null, deleted_at: null,
  };
  const { result } = await captureLogs(() => refreshContentShareV1(fakeDb([row], link), "Aa0Bb1Cc2Dd3Ee4F"));
  assertEquals(result.status, 200);
  assertEquals("reason" in result, false, "the internal reason never leaks into the response");
});

Deno.test("#4832 E2 contentShare.ts has exactly one is_servable comparison (rule-13 drift guard)", async () => {
  const source = await Deno.readTextFile(new URL("../contentShare.ts", import.meta.url));
  const comparisons = source.match(/is_servable\s*(?:[!=]==|[!=]=)/g) ?? [];
  assertEquals(comparisons.length, 1, "only isPlaceShareServable compares is_servable");
  assert(/export function isPlaceShareServable\([^)]*\)[^{]*\{\s*return row\?\.is_active === true && row\?\.is_servable === true && row\?\.serving_hold !== true;/.test(source));
  const edge = await Deno.readTextFile(new URL("../../shared-card/index.ts", import.meta.url));
  assertEquals((edge.match(/is_servable\s*(?:[!=]==|[!=]=)/g) ?? []).length, 0, "the legacy branch asks the shared predicate");
});

Deno.test("#4832 rework: a SAVED place card carrying an http website (and other stale optional copy) shares; the website is dropped", async () => {
  const row = place("ChIJ-saved", { website: "https://pool.example/" });
  const noSite = place("ChIJ-saved-nosite", { website: "http://pool-http.example/" });
  const saved = {
    id: "10000000-0000-0000-0000-000000004832", profile_id: USER, experience_id: "ChIJ-saved", title: "Saved", category: "bar", image_url: null,
    card_data: {
      id: "ChIJ-saved", placeId: "ChIJ-saved", cardType: "single", title: "Saved\nplace", description: "Line one\nLine two",
      website: "http://saved.example/", phone: "+1 555 0100", rating: "4.9", countryCode: "ng",
      images: ["https://not-allowed.example/x.jpg", ALLOWED_PHOTO], openingHours: { surprise: true },
    },
  };
  const db = fakeDb([row], null, saved);
  const calls: Array<{ name: string; args: Row }> = [];
  const rpc = db.rpc.bind(db);
  const capturing = Object.assign(db, { rpc(name: string, args: Row = {}) { calls.push({ name, args }); return rpc(name); } });
  const { result, warns } = await captureLogs(() => createContentShareV1(capturing, USER, {
    contract: "content_share_v1", kind: "place",
    identity: { sourceScope: "solo", sourceRecordId: saved.id, placePoolId: row.id },
  }));
  assertEquals(result.status, 201, JSON.stringify(result.body) + warns.join("\n"));
  const snapshot = calls.find((call) => call.name.startsWith("upsert"))!.args.p_native_snapshot as Row;
  assertEquals(snapshot.website, "https://pool.example/", "the stale http copy is dropped; the place's current https site (served truth) is used");
  assertEquals(JSON.stringify(snapshot).includes("saved.example"), false, "the http website never reaches the recipient");
  assertEquals(snapshot.title, "Saved place");
  assertEquals(snapshot.description, "Line one Line two");
  assertEquals(snapshot.images, [ALLOWED_PHOTO]);
  assertEquals(snapshot.countryCode, "NG");
  assertEquals("rating" in snapshot && snapshot.rating === "4.9", false);

  // And with no https site anywhere, the snapshot simply has no website.
  const db2 = fakeDb([noSite], null, { ...saved, experience_id: "ChIJ-saved-nosite", card_data: { ...saved.card_data, id: "ChIJ-saved-nosite", placeId: "ChIJ-saved-nosite" } });
  const calls2: Array<{ name: string; args: Row }> = [];
  const rpc2 = db2.rpc.bind(db2);
  const capturing2 = Object.assign(db2, { rpc(name: string, args: Row = {}) { calls2.push({ name, args }); return rpc2(name); } });
  const second = await createContentShareV1(capturing2, USER, {
    contract: "content_share_v1", kind: "place", identity: { sourceScope: "solo", sourceRecordId: saved.id, placePoolId: noSite.id },
  });
  assertEquals(second.status, 201);
  assertEquals("website" in (calls2.find((call) => call.name.startsWith("upsert"))!.args.p_native_snapshot as Row), false);
});

Deno.test("#4832 rework: a credential-bearing or javascript: website on a SAVED CURATED card still rejects (authored tamper signal)", async () => {
  const { buildNativeContentCardSnapshot } = await import("../contentShare.ts");
  const curated = (website: string) => ({ card_data: { id: "plan", cardType: "curated", title: "Plan", website,
    stops: [{ stopNumber: 1, placeId: "a", placeName: "A" }, { stopNumber: 2, placeId: "b", placeName: "B" }] } });
  assertEquals(buildNativeContentCardSnapshot("curated", curated("http://plain.example/")).website, undefined, "plain http is dropped");
  for (const hostile of ["javascript:alert(1)", "https://user:pass@example.com/", "http://user:pass@example.com/"]) {
    let threw = false;
    try { buildNativeContentCardSnapshot("curated", curated(hostile)); } catch (error) { threw = (error as Error).message === "invalid_native_snapshot"; }
    assert(threw, `${hostile} must still reject`);
  }
});

Deno.test("#4832 rework 2: a 280-character emoji-heavy name is cut by grapheme to fit (201, never a retryable 503)", async () => {
  const name = `Café 🍸🎶 ${"Lagos 🌴🔥👩🏽‍🍳 ".repeat(30)}`.slice(0, 400);
  const longName = Array.from(name).slice(0, 280).join("");
  assertEquals(Array.from(longName).length, 280);
  const row = place("ChIJ-emoji", { name: longName });
  const db = capturingDb([row]);
  const { result, warns } = await captureLogs(() =>
    createContentShareV1(db, USER, { contract: "content_share_v1", kind: "place", identity: { placePoolId: row.id } }));
  assertEquals(result.status, 201, warns.join("\n"));
  const facts = result.body.facts as Row;
  const title = facts.title as string;
  assert(title.length <= 160, `facts title is ${title.length} UTF-16 units`);
  assert(!/[\uD800-\uDBFF]$/.test(title.replace(/…$/, "")), "no half surrogate at the cut");
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const whole = new Set(Array.from(segmenter.segment(longName), (part) => part.segment));
  for (const { segment } of segmenter.segment(title.replace(/…$/, ""))) {
    assert(whole.has(segment) || segment === "…", `grapheme ${JSON.stringify(segment)} was split`);
  }
  const snapshot = db.calls.find((call) => call.name.startsWith("upsert"))!.args.p_native_snapshot as Row;
  assert(Array.from(snapshot.title as string).length <= 160);
});
