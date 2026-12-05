/*
 * #4607 (spec comment 7429263691 §5 SC-7; §7 test 4) — the two failed
 * composes at 01:13 logged only `compose_refused` with
 * SERVICE_TEMPORARILY_UNAVAILABLE, so nothing said why. A refused compose (or
 * photo import) now logs ONE value-free line first: the step, the error's
 * class, a Postgres code and Payload's field paths. Never the message,
 * values, ids, names or URLs. The observation also carries the site and the
 * real latency (it was null and 0).
 * FAILS-ON-REVERT: the old catch logged nothing but the code.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/gateway", () => ({
  verifyCoreRequest: vi.fn(async () => ({ site_id: SITE })),
  callCore: vi.fn(async () => { throw new Error("no Core call in this test"); }),
}));

import { ValidationError, type PayloadRequest } from "payload";
import { composeDeps, composeEndpoints, refusalDiagnosis } from "./composeEndpoint";

const SITE = "46070000-0000-4000-8000-00000000f001";
const BRAND = "46070000-0000-4000-8000-00000000f002";
const USER = "46070000-0000-4000-8000-00000000f003";
const TENANT = "46070000-0000-4000-8000-00000000f004";
const EVENT = "46070000-0000-4000-8000-00000000f005";
const SECRET_URL = "https://private.example/storage/v1/object/sign/brand_covers/abc?token=eyJhbGciOi";
const SECRET_EMAIL = "owner.private@example.com";
type Doc = Record<string, unknown>;

function payloadWith(fail: { on: "find" | "create"; collection: string; error: unknown }) {
  const nonces: Doc[] = [];
  return {
    find: vi.fn(async ({ collection, where }: { collection: string; where?: Doc }) => {
      if (fail.on === "find" && collection === fail.collection) throw fail.error;
      if (collection === "tenants") return { docs: [{ id: TENANT, core_site_id: SITE, core_brand_id: BRAND }] };
      if (collection === "media") return { docs: [{ id: "m-ready", tenant: TENANT, state: "READY", kind: "image" }] };
      if (collection === "gateway-nonces") return { docs: nonces.filter((row) => row.nonce === (where?.nonce as Doc).equals) };
      return { docs: [] };
    }),
    count: vi.fn(async () => ({ totalDocs: 0 })),
    create: vi.fn(async ({ collection, data }: { collection: string; data: Doc }) => {
      if (collection === "gateway-nonces") { nonces.push({ ...data }); return { ...data, id: "n" }; }
      if (fail.on === "create" && collection === fail.collection) throw fail.error;
      return { ...data, id: `${collection}-1` };
    }),
    update: vi.fn(async ({ data }: { data: Doc }) => data),
    delete: vi.fn(async () => ({ docs: [] })),
  };
}

function body(): Doc {
  return {
    kind: "compose_from_plan", site_id: SITE, brand_id: BRAND, user_id: USER,
    plan: { offerings_selected: ["events"], venue_descriptor: null, story: null },
    brand: { name: "Lantern Room", tagline: null, bio: null, contact_email: null, city: null },
    review_drafts: true,
    design_pass: {
      design_key: "pop",
      plan: { offerings_selected: ["events"], story: null },
      answers: { value_points: null, faq: null, process_steps: null, quick_facts: null },
      address: null,
      facts: { upcoming: { trip: 0, event: 1, experience: 0 }, ended: { trip: 0, event: 0, experience: 0 }, next_offering: { event: EVENT }, bookable: { event: 1 }, public_ticket_tiers: 1, mingla_reviews: 0 },
    },
  };
}

let errors: string[];
let infos: string[];
const original = { ...composeDeps };
beforeEach(() => {
  errors = [];
  infos = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(" ")); });
  vi.spyOn(console, "info").mockImplementation((line: unknown) => { infos.push(String(line)); });
  let clock = 1_000_000;
  composeDeps.now = () => (clock += 250);
  composeDeps.schedule = () => undefined;
  composeDeps.libraryDeps = () => ({ fetchCover: async () => null, fetchStill: async () => null });
});
afterEach(() => {
  Object.assign(composeDeps, original);
  vi.restoreAllMocks();
});

async function compose(payload: ReturnType<typeof payloadWith>) {
  const raw = JSON.stringify(body());
  const req = { text: async () => raw, headers: new Headers(), payload, context: {}, user: null } as unknown as PayloadRequest;
  return composeEndpoints[0]!.handler(req);
}

const refusedLines = () => errors.filter((line) => line.startsWith("[compose] refused"));
const parsedLine = () => JSON.parse(refusedLines()[0]!.slice("[compose] refused ".length)) as Doc;

describe("#4607 SC-7 — a refused compose names itself, with no values", () => {
  it("a Payload ValidationError: its class, the step and the field paths, never its message", async () => {
    const error = new ValidationError({
      collection: "pages",
      errors: [
        { path: "blocks.0.slides.1.media", message: `Image ${SECRET_URL} is not READY` },
        { path: "blocks.2.heading", message: `Write to ${SECRET_EMAIL}` },
        { path: `bad path with ${SECRET_EMAIL}`, message: "x" },
        { path: "x".repeat(121), message: "x" },
      ],
    });
    const response = await compose(payloadWith({ on: "create", collection: "pages", error }));
    expect(response.status).toBe(503);
    expect(refusedLines()).toHaveLength(1);
    expect(parsedLine()).toEqual({
      stage: "write",
      error_class: "ValidationError",
      pg_code: null,
      field_paths: ["blocks.0.slides.1.media", "blocks.2.heading"],
      tree_problem: null,
      code: "SERVICE_TEMPORARILY_UNAVAILABLE",
    });
    for (const line of errors) {
      expect(line).not.toContain(SECRET_URL);
      expect(line).not.toContain(SECRET_EMAIL);
      expect(line).not.toContain("is not READY");
      expect(line).not.toContain(error.message);
    }
  });

  it("a Postgres error: its code (40P01), from the error or its cause", async () => {
    const deadlock = Object.assign(new Error(`deadlock detected on ${SECRET_EMAIL}`), { cause: { code: "40P01" } });
    const response = await compose(payloadWith({ on: "find", collection: "navigation", error: deadlock }));
    expect(response.status).toBe(503);
    const line = parsedLine();
    expect(line.pg_code).toBe("40P01");
    expect(line.error_class).toBe("Error");
    expect(line.stage).toBe("records");
    expect(refusedLines()[0]).not.toContain(SECRET_EMAIL);
  });

  it("the observation carries the site and the real latency", async () => {
    await compose(payloadWith({ on: "create", collection: "pages", error: new TypeError("x") }));
    const refused = infos.map((line) => { try { return JSON.parse(line) as Doc; } catch { return {}; } }).find((row) => row.metric === "cms.compose.refused");
    expect(refused).toMatchObject({ site_id: SITE, safe_error_code: "SERVICE_TEMPORARILY_UNAVAILABLE", status_code: 503 });
    expect(refused?.latency_ms).toBeGreaterThan(0);
  });

  it("a coded refusal is logged with its code too", async () => {
    await compose(payloadWith({ on: "create", collection: "pages", error: new Error("BOOKING_BLOCKS_OFF") }));
    expect(parsedLine()).toMatchObject({ stage: "write", code: "BOOKING_BLOCKS_OFF", error_class: "Error" });
  });

  it("the diagnosis filters odd values and caps field paths at 10", () => {
    const many = { data: { errors: Array.from({ length: 14 }, (_, i) => ({ path: `blocks.${i}.media` })) }, code: "not-a-pg-code" };
    const out = refusalDiagnosis("write", many, "SERVICE_TEMPORARILY_UNAVAILABLE");
    expect(out.field_paths).toHaveLength(10);
    expect(out.pg_code).toBeNull();
    expect(out.error_class).toBe("Object");
    expect(refusalDiagnosis("verify", "a string", "FORBIDDEN")).toEqual({ stage: "verify", error_class: null, pg_code: null, field_paths: [], tree_problem: null, code: "FORBIDDEN" });
    expect(refusalDiagnosis("verify", null, "FORBIDDEN").error_class).toBeNull();
  });
});
