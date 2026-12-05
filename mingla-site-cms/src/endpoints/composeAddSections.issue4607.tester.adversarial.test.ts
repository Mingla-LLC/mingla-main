/*
 * #4607 tester retest (adversarial) — D2: Rebuild adds a Mingla section only
 * when the page never held that type. Same real compose endpoint and real
 * Pages hooks as the implementor's file (harness copied), independent cases.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/gateway", () => ({
  verifyCoreRequest: vi.fn(async () => ({ site_id: SITE })),
  callCore: vi.fn(async () => { throw new Error("Studio must not ask Core for the flag on a signed compose"); }),
}));

import type { PayloadRequest } from "payload";
import { composeEndpoints } from "./composeEndpoint";
import { Pages } from "../collections/Pages";
import { inFakeTransaction } from "../lib/pageTreeLockTestKit.issue4607";
import { usesBookingBlocksFeature } from "../contracts/generated/blocks.ts";

const SITE = "44530000-0000-4000-8000-00000000a001";
const BRAND = "44530000-0000-4000-8000-00000000a002";
const USER = "44530000-0000-4000-8000-00000000a003";
const TENANT = "44530000-0000-4000-8000-00000000a004";
const MEDIA = Array.from({ length: 5 }, (_, i) => `44530000-0000-4000-8000-0000000b000${i}`);

type Doc = Record<string, unknown>;

function idsIn(where: unknown): string[] | null {
  const seen: string[][] = [];
  const walk = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    const row = value as Doc;
    if (row.id && typeof row.id === "object" && Array.isArray((row.id as Doc).in)) seen.push((row.id as Doc).in as string[]);
    for (const child of Object.values(row)) walk(child);
  };
  walk(where);
  return seen[0] ?? null;
}

/** Payload's storage, faked; page writes run the real collection hooks. */
function fakePayload() {
  const pages: Doc[] = [];
  const navigation: Doc[] = [];
  const settings: Doc[] = [];
  // Payload's saved versions of each page (every create and update).
  const versions: Doc[] = [];
  const media: Doc[] = MEDIA.map((id) => ({ id, tenant: TENANT, state: "READY", kind: "image" }));
  let nextId = 1;
  async function runHooks(data: Doc, originalDoc: Doc | undefined, req: PayloadRequest, operation: "create" | "update") {
    let next = data;
    inFakeTransaction(req);
    for (const hook of Pages.hooks?.beforeChange ?? []) {
      next = ((await hook({ data: next, originalDoc, req, operation, collection: Pages, context: req.context } as never)) ?? next) as Doc;
    }
    // Payload gives every block row an id; a stored block keeps its own.
    if (Array.isArray(next.blocks)) next = { ...next, blocks: (next.blocks as Doc[]).map((block) => (block.id ? block : { ...block, id: `block-${nextId++}` })) };
    return next;
  }
  const payload = {
    find: vi.fn(async ({ collection, where }: { collection: string; where?: unknown }) => {
      let docs: Doc[] = [];
      if (collection === "tenants") docs = [{ id: TENANT, core_site_id: SITE, core_brand_id: BRAND }];
      else if (collection === "pages") docs = pages;
      else if (collection === "navigation") docs = navigation;
      else if (collection === "site-settings") docs = settings;
      else if (collection === "media") {
        const ids = idsIn(where);
        docs = ids ? media.filter((doc) => ids.includes(String(doc.id))) : media;
      }
      return { docs, totalDocs: docs.length };
    }),
    count: vi.fn(async () => ({ totalDocs: 0 })),
    findVersions: vi.fn(async ({ where }: { where: { parent: { equals: string } } }) => ({ docs: versions.filter((row) => row.parent === where.parent.equals) })),
    create: vi.fn(async ({ collection, data, req }: { collection: string; data: Doc; req: PayloadRequest }) => {
      if (collection === "pages") {
        const stored = { ...(await runHooks(data, undefined, req, "create")), id: `page-${nextId++}` };
        pages.push(stored);
        versions.push({ parent: stored.id, version: structuredClone(stored) });
        return stored;
      }
      const stored = { ...data, id: `${collection}-${nextId++}` };
      if (collection === "navigation") navigation.push(stored);
      return stored;
    }),
    update: vi.fn(async ({ collection, id, data, req }: { collection: string; id: string; data: Doc; req: PayloadRequest }) => {
      const list = collection === "pages" ? pages : navigation;
      const index = list.findIndex((doc) => String(doc.id) === String(id));
      const original = list[index]!;
      const next = collection === "pages" ? await runHooks(data, original, req, "update") : data;
      list[index] = { ...original, ...next };
      if (collection === "pages") versions.push({ parent: id, version: structuredClone(list[index]) });
      return list[index];
    }),
  };
  return { payload, pages, settings, versions };
}

const VENUE = "46070000-0000-4000-8000-00000000c001";

/** A bar's plan (food and drink + events); `counted` is whether Core's facts count its venue and menu. */
function body(counted: boolean): Doc {
  const plan = { offerings_selected: ["venue_food_drink"], venue_descriptor: null, story: { who: "Lantern Room", why: "A late bar" } };
  return {
    kind: "compose_from_plan",
    site_id: SITE,
    brand_id: BRAND,
    user_id: USER,
    plan,
    brand: { name: "Lantern Room", tagline: "A late bar", bio: "Cocktails until late.", contact_email: "hello@example.com", city: "Lagos" },
    review_drafts: true,
    booking_blocks: true,
    design_pass: {
      design_key: "maison",
      plan,
      answers: {
        value_points: [{ title: "Late hours", sentence: "Open until late." }, { title: "Good drinks", sentence: "Mixed with care." }],
        faq: [{ question: "Do you take bookings?", answer: "Yes, book a table." }],
        process_steps: [{ title: "Pick a night", text: "Choose a date." }, { title: "Book", text: "Book a table." }, { title: "Come in", text: "We hold it." }],
        quick_facts: null,
      },
      address: "1 Example Street, Lagos",
      facts: {
        upcoming: { trip: 0, event: 0, experience: 0 },
        ended: { trip: 0, event: 0, experience: 0 },
        next_offering: {},
        bookable: {},
        venue_id: counted ? { restaurants: VENUE } : {},
        verified_venues: counted ? { restaurants: 1 } : {},
        venue_reservations_on: counted ? { restaurants: true } : {},
        open_venue_slots: counted ? { restaurants: 6 } : {},
        venue_spaces: counted ? { restaurants: 3 } : {},
        venue_categories: counted ? ["bar_lounge"] : [],
        published_menu: counted,
        public_ticket_tiers: 0,
        mingla_reviews: 0,
      },
    },
  };
}

async function compose(counted: boolean, store: ReturnType<typeof fakePayload> = fakePayload()) {
  const { payload, pages } = store;
  const raw = JSON.stringify(body(counted));
  const req = {
    text: async () => raw,
    headers: new Headers(),
    payload,
    context: {},
    user: null,
  } as unknown as PayloadRequest;
  const response = await composeEndpoints[0]!.handler(req);
  const json = await response.json() as Doc;
  return { response, json, pages, store };
}

const pageBySlug = (pages: Doc[], slug: string) => pages.find((page) => page.slug === slug)!;
const blocksOf = (page: Doc) => (page.blocks as Doc[] | undefined) ?? [];

afterEach(() => vi.restoreAllMocks());

const types = (page: Doc) => blocksOf(page).map((block) => block.blockType);

/** The bar's first build (venue not counted), then the owner edits the Menu and Reserve pages' button / steps. */
async function firstBuildWithOwnerEdits() {
  const first = await compose(false);
  expect(first.response.status, JSON.stringify(first.json)).toBe(200);
  const menu = pageBySlug(first.pages, "menu");
  expect(types(menu)).not.toContain("menu_board");
  // The waiting page's sign-up stands in for the menu.
  expect(types(menu)).toContain("newsletter_signup");
  const cta = blocksOf(menu).find((block) => block.blockType === "cta")!;
  cta.heading = "See the full menu";
  cta.review = { state: "reviewed", source: "composer", at: "2026-12-04T19:00:00.000Z", by: USER };
  const reserve = pageBySlug(first.pages, "reserve");
  expect(types(reserve)).not.toContain("venue_reservation");
  const steps = blocksOf(reserve).find((block) => block.blockType === "process_steps")!;
  steps.review = { state: "reviewed", source: "composer", at: "2026-12-04T19:00:00.000Z", by: USER };
  return { first, menu: JSON.parse(JSON.stringify(menu.blocks)) as Doc[], reserve: JSON.parse(JSON.stringify(reserve.blocks)) as Doc[] };
}

const ownerSave = (store: ReturnType<typeof fakePayload>, page: Doc) => store.versions.push({ parent: page.id, version: structuredClone(page) });

describe("#4607 tester D2 retest", () => {
  it("owner deletes the menu, then puts one back by hand: Rebuild adds nothing and never duplicates", async () => {
    const { first } = await firstBuildWithOwnerEdits();
    const second = await compose(true, first.store);
    const menu = pageBySlug(second.pages, "menu");
    menu.blocks = blocksOf(menu).filter((block) => block.blockType !== "menu_board");
    ownerSave(second.store, menu);
    menu.blocks = [...blocksOf(menu), { id: "owner-board", blockType: "menu_board", heading: "Our drinks", ordering: "off", review: { state: "reviewed", source: "composer", at: "2026-12-05T10:00:00.000Z", by: USER } }];
    ownerSave(second.store, menu);
    const kept = JSON.stringify(menu.blocks);
    const third = await compose(true, second.store);
    expect(third.response.status).toBe(200);
    expect((third.json.data as Doc).added).toEqual([]);
    expect(JSON.stringify(pageBySlug(third.pages, "menu").blocks)).toBe(kept);
    expect(types(pageBySlug(third.pages, "menu")).filter((type) => type === "menu_board")).toHaveLength(1);
  });

  it("a deletion on ONE page does not stop another page that never held the type from gaining it", async () => {
    const { first } = await firstBuildWithOwnerEdits();
    // Another page's history mentions venue_reservation; Reserve's own history never did.
    const menu = pageBySlug(first.pages, "menu");
    first.store.versions.push({ parent: menu.id, version: { ...structuredClone(menu), blocks: [...blocksOf(menu), { id: "x", blockType: "venue_reservation" }] } });
    const second = await compose(true, first.store);
    expect(second.response.status).toBe(200);
    expect((second.json.data as Doc).added).toContain("reserve");
    expect(types(pageBySlug(second.pages, "reserve"))).toContain("venue_reservation");
  });

  it("a deletion many saves back (still within the kept history) is still honoured", async () => {
    const { first } = await firstBuildWithOwnerEdits();
    const second = await compose(true, first.store);
    const menu = pageBySlug(second.pages, "menu");
    menu.blocks = blocksOf(menu).filter((block) => block.blockType !== "menu_board");
    for (let i = 0; i < 45; i++) ownerSave(second.store, menu);
    const third = await compose(true, second.store);
    expect((third.json.data as Doc).added).not.toContain("menu");
    expect(types(pageBySlug(third.pages, "menu"))).not.toContain("menu_board");
  });

  it("the history read is scoped to the page itself (parent = page id)", async () => {
    const { first } = await firstBuildWithOwnerEdits();
    await compose(true, first.store);
    const calls = first.store.payload.findVersions.mock.calls.map((call) => (call[0] as { collection: string; where: unknown }));
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.collection).toBe("pages");
      expect(Object.keys(call.where as object)).toEqual(["parent"]);
    }
  });
});
