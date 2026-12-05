/**
 * #4607 — the bar pilot's Menu page showed no drinks: the page was first
 * composed while Core did not count the venue (no menu, so a "waiting" page
 * with a sign-up), the owner edited its button, and every "Rebuild my pages"
 * kept the page as it was. Build now adds the Mingla-sourced sections a kept
 * page lacks (menu, reservation, rooms, availability) once Mingla has them,
 * without touching anything the owner reviewed, and never twice.
 *
 * Drives the REAL compose endpoint (Host's "Rebuild my pages": compose from
 * plan with the design pass, replaceDrafts) with the REAL Pages hooks (the
 * review stamp included); only Payload's storage and Core's signature are faked.
 *
 * invariant: I-SITES-BUILD-ADDS-MISSING-MINGLA-SECTIONS — Build adds a
 * Mingla-sourced section a kept page lacks, keeps every stored block and its
 * review stamp, and adds each type at most once (this file).
 */
// MINGLA-INVARIANT: I-SITES-BUILD-ADDS-MISSING-MINGLA-SECTIONS | issue #4607 | Rebuild adds the Mingla-sourced sections (menu, reservation, rooms, availability) a kept page lacks, keeps every stored block and its review stamp, and never adds a type twice.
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

describe("#4607 Rebuild adds the Mingla sections a kept page lacks", () => {
  it("a kept waiting Menu page gains menu_board after Rebuild once the venue has a menu", async () => {
    const { first, menu: before } = await firstBuildWithOwnerEdits();
    const second = await compose(true, first.store);
    expect(second.response.status, JSON.stringify(second.json)).toBe(200);
    const data = second.json.data as Doc;
    expect(data.replaced).not.toContain("menu");
    expect(data.added).toContain("menu");
    const menu = pageBySlug(second.pages, "menu");
    expect(types(menu).filter((type) => type === "menu_board")).toHaveLength(1);
    // Straight after the page header.
    expect(types(menu)[0]).toBe("page_header");
    expect(types(menu)[1]).toBe("menu_board");
    const board = blocksOf(menu).find((block) => block.blockType === "menu_board")!;
    expect((board.review as Doc).state).toBe("draft");
    // I-SITES-WEBSITE-NO-ORDERING-BY-DEFAULT holds for an added menu too.
    expect(board.ordering).toBe("off");
  });

  it("an owner-edited section is untouched: every stored block is kept word for word, its stamp included", async () => {
    const { first, menu: before, reserve: reserveBefore } = await firstBuildWithOwnerEdits();
    const second = await compose(true, first.store);
    expect(second.response.status).toBe(200);
    const menu = pageBySlug(second.pages, "menu");
    expect(blocksOf(menu).filter((block) => block.blockType !== "menu_board")).toEqual(before);
  const cta = blocksOf(menu).find((block) => block.blockType === "cta")!;
    expect(cta.heading).toBe("See the full menu");
    expect((cta.review as Doc).state).toBe("reviewed");
    // Reserve gains the venue's reservation and its open times; the owner's steps stay.
    const reserve = pageBySlug(second.pages, "reserve");
    expect(types(reserve)).toContain("venue_reservation");
    expect(types(reserve)).toContain("availability");
    expect(blocksOf(reserve).filter((block) => block.blockType !== "venue_reservation" && block.blockType !== "availability")).toEqual(reserveBefore);
    expect((second.json.data as Doc).added).toContain("reserve");
  });

  it("nothing is added twice: a second Rebuild adds nothing and leaves the pages as they are", async () => {
    const { first } = await firstBuildWithOwnerEdits();
    const second = await compose(true, first.store);
    const snapshot = JSON.stringify(second.pages.filter((page) => page.slug === "menu" || page.slug === "reserve"));
    const third = await compose(true, second.store);
    expect(third.response.status).toBe(200);
    expect((third.json.data as Doc).added).toEqual([]);
    expect(JSON.stringify(third.pages.filter((page) => page.slug === "menu" || page.slug === "reserve"))).toBe(snapshot);
    for (const page of third.pages) {
      for (const type of ["menu_board", "menu_preview", "venue_reservation", "venue_spaces", "availability"]) {
        expect(types(page).filter((t) => t === type).length, `${String(page.slug)} ${type}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it("a kept page that already holds a Mingla section (even a different variant or heading) is not given another", async () => {
    const { first } = await firstBuildWithOwnerEdits();
    const menu = pageBySlug(first.pages, "menu");
    blocksOf(menu).push({ blockType: "menu_board", heading: "Drinks", review: { state: "reviewed", source: "person", at: "2026-12-04T20:00:00.000Z", by: USER } });
    const second = await compose(true, first.store);
    expect(second.response.status).toBe(200);
    expect((second.json.data as Doc).added).not.toContain("menu");
    expect(types(pageBySlug(second.pages, "menu")).filter((type) => type === "menu_board")).toHaveLength(1);
  });

  it("with Mingla still not counting the venue, Rebuild adds nothing", async () => {
    const { first } = await firstBuildWithOwnerEdits();
    const second = await compose(false, first.store);
    expect(second.response.status).toBe(200);
    expect((second.json.data as Doc).added).toEqual([]);
    expect(types(pageBySlug(second.pages, "menu"))).not.toContain("menu_board");
  });

  it("D2: a Mingla section the owner deleted is never put back (its page once held it)", async () => {
    const { first } = await firstBuildWithOwnerEdits();
    const second = await compose(true, first.store);
    expect(types(pageBySlug(second.pages, "menu"))).toContain("menu_board");
    // The owner deletes the menu (an owner save is a new version of the page).
    const menu = pageBySlug(second.pages, "menu");
    menu.blocks = blocksOf(menu).filter((block) => block.blockType !== "menu_board");
    second.store.versions.push({ parent: menu.id, version: structuredClone(menu) });
    const kept = JSON.stringify(menu.blocks);
    const third = await compose(true, second.store);
    expect(third.response.status).toBe(200);
    expect((third.json.data as Doc).added).not.toContain("menu");
    expect(JSON.stringify(pageBySlug(third.pages, "menu").blocks)).toBe(kept);
  });

  it("D2: a page whose history cannot be read gains nothing", async () => {
    const { first } = await firstBuildWithOwnerEdits();
    first.store.payload.findVersions.mockRejectedValue(new Error("DB_DOWN"));
    const second = await compose(true, first.store);
    expect(second.response.status).toBe(200);
    expect((second.json.data as Doc).added).toEqual([]);
  });
});
