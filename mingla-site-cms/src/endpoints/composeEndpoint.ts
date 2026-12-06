import type { Endpoint, PayloadRequest } from "payload";
import { after } from "next/server";
import { composeFromPlan, type ComposeBrand, type ComposePlan, type ComposedPage } from "../lib/composeFromPlan";
import { findAllTenantPages } from "../lib/tenantPages";
import { sitesJsonResponse } from "../lib/http";
import { observeCmsEndpoint } from "../lib/observability";
import { verifyCoreRequest } from "../lib/gateway";
import { PLAN_OFFERING_KEYS } from "../contracts/generated/sitePlan.ts";
import { scopedRequest } from "./contentEndpoint";
import { importBrandCover } from "../lib/brandCoverImport";
import {
  countMissingLibrarySources, defaultBrandLibraryDeps, importBrandLibrary, MAX_LIBRARY_SOURCES, libraryHeroPicture, parseLibrarySources, splitLibrarySources, startLibraryImportInBackground,
  type BrandLibraryDeps, type LibrarySource, type ScheduleAfterResponse,
} from "../lib/brandLibrary";
import { claimSiteWork, composeClaimKey, COMPOSE_CLAIM_TTL_MS, libraryImportClaimKey, LIBRARY_IMPORT_CLAIM_TTL_MS, releaseSiteWork, type SiteClaim } from "../lib/siteClaims";
import { defaultHeroPictureDeps, heroPictureFromOfferings } from "../lib/heroPictureImport";
import { storageCoverRenditionDeps } from "../lib/artifactBuilder";
import { materializeSetupContent, parseStagedRows, type StagedSetupRow } from "../lib/setupContent";
import { composeFormatSite, plannedKeysOf } from "../lib/composeFormat";
import { inventoryAndSources, loadStudioRecords, parseSignedDesignPass, type SignedDesignPass } from "../lib/designPassInputs";
import { blockTypesOf, pageAllDraft, sameMenu, writeComposition } from "../lib/designPassWrite";
import { isDesignKey, type DesignKey } from "../contracts/generated/designs.ts";
import { emitCmsObservation } from "../lib/observability";

/*
 * #2829 W9a — "Create website draft": Core's signed call (brand-site-control
 * POST /v1/brands/<id>/site/compose-from-plan, rank 50, approved plan) asks
 * Studio to build the draft pages from the plan. Studio writes ONLY:
 * pages that do not exist yet at their address, Home if it is still empty
 * from setup, and the header menu in M1 order (keeping any other menu items
 * the owner added). It answers with every page the plan asked for that now
 * exists — Core ticks "Build your pages" from that answer, never before.
 * Drafts only: nothing here publishes.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type AnyDoc = Record<string, unknown>;

function failure(code: string, status: number): Response {
  return sitesJsonResponse({ ok: false, error: { code } }, status);
}

/*
 * #4607 (spec comment 7429263691 §4.2) — what compose and the photo import
 * reach for outside the request: the library's readers, the after-response
 * scheduler (Next's `after()`, proven to run inside a Payload endpoint on
 * `next start`) and the clock. Tests swap these for a slow reader, a recorder
 * and a test clock; nothing else in the endpoint moves.
 */
export const composeDeps: {
  libraryDeps: () => BrandLibraryDeps;
  schedule: ScheduleAfterResponse;
  now: () => number;
} = {
  libraryDeps: defaultBrandLibraryDeps,
  schedule: (task) => after(task),
  now: () => Date.now(),
};

/** "Bring in my brand and venue photos" copies for this long before answering; the rest comes in after the answer. */
export const LIBRARY_IMPORT_SYNC_BUDGET_MS = 8_000;

export type ComposeStage =
  | "verify" | "parse" | "tenant" | "claim" | "setup_content" | "records" | "library_hero" | "library_schedule" | "compose" | "write" | "menu"
  | "import" | "schedule";

const FIELD_PATH = /^[A-Za-z0-9_.\[\]-]{1,120}$/;
const PG_CODE = /^[0-9A-Z]{5}$/;
const TREE_PROBLEM = /^[A-Z_]{1,40}$/;

/**
 * #4607 §4.2 — a value-free diagnosis of a refused compose or photo import:
 * the step it stopped at, the error's class, a Postgres code and Payload's
 * field paths. Never the message, values, ids, names or URLs.
 * #4607 page-tree lock spec §3.4 — plus the page-tree rule that refused
 * (`tree_problem`, a fixed code the Pages hook puts on the error's cause).
 */
export function refusalDiagnosis(stage: ComposeStage, error: unknown, code: string): {
  stage: ComposeStage; error_class: string | null; pg_code: string | null; field_paths: string[]; tree_problem: string | null; code: string;
} {
  const record = (error ?? {}) as { constructor?: { name?: unknown }; code?: unknown; cause?: { code?: unknown; tree_problem?: unknown }; data?: { errors?: unknown } };
  const name = error !== null && typeof error === "object" ? record.constructor?.name : null;
  const pg = [record.code, record.cause?.code].find((value) => typeof value === "string" && PG_CODE.test(value));
  const rows = Array.isArray(record.data?.errors) ? record.data.errors as unknown[] : [];
  const fieldPaths = rows
    .map((row) => (row && typeof row === "object" ? (row as { path?: unknown }).path : null))
    .filter((path): path is string => typeof path === "string" && FIELD_PATH.test(path))
    .slice(0, 10);
  return {
    stage,
    error_class: typeof name === "string" && name ? name.slice(0, 60) : null,
    pg_code: typeof pg === "string" ? pg : null,
    field_paths: fieldPaths,
    tree_problem: typeof record.cause?.tree_problem === "string" && TREE_PROBLEM.test(record.cause.tree_problem)
      ? record.cause.tree_problem
      : null,
    code,
  };
}

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

/** The signed body, checked key by key (anything unexpected is refused). */
export function parseComposeBody(
  body: unknown,
  envelopeSiteId: string,
): { siteId: string; brandId: string; plan: ComposePlan; brand: ComposeBrand; coverPhotoPath: string | null; librarySources: LibrarySource[]; userId: string; reviewDrafts: boolean; setupContent: StagedSetupRow[]; designPass: SignedDesignPass | null; bookingBlocks: boolean } | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const value = body as AnyDoc;
  // #4453 — `review_drafts` (SITES_PROOF_PART on: composed sections start Draft)
  // and `setup_content` (the owner's staged Website-setup entries).
  // #4453 milestone 7 — `design_pass` (SITES_ARI_DESIGN_PASS on for this brand: composer v2).
  // #4453 — `booking_blocks` (SITES_BOOKING_BLOCKS, signed in by Core; absent = off).
  const allowed = new Set(["kind", "site_id", "brand_id", "user_id", "plan", "brand", "review_drafts", "setup_content", "design_pass", "booking_blocks"]);
  if (Object.keys(value).some((key) => !allowed.has(key))) return null;
  if (value.kind !== "compose_from_plan" || value.site_id !== envelopeSiteId) return null;
  if (typeof value.brand_id !== "string" || !UUID.test(value.brand_id)) return null;
  if (typeof value.user_id !== "string" || !UUID.test(value.user_id)) return null;
  const plan = value.plan as AnyDoc | undefined;
  const brand = value.brand as AnyDoc | undefined;
  if (!plan || typeof plan !== "object" || !brand || typeof brand !== "object") return null;
  const offerings = Array.isArray(plan.offerings_selected)
    ? plan.offerings_selected.filter((key): key is string => typeof key === "string" && (PLAN_OFFERING_KEYS as readonly string[]).includes(key))
    : null;
  if (offerings === null) return null;
  if (value.review_drafts !== undefined && typeof value.review_drafts !== "boolean") return null;
  if (value.booking_blocks !== undefined && typeof value.booking_blocks !== "boolean") return null;
  const designPass = value.design_pass === undefined ? null : parseSignedDesignPass(value.design_pass);
  if (value.design_pass !== undefined && !designPass) return null;
  let setupContent: StagedSetupRow[];
  try {
    setupContent = parseStagedRows(value.setup_content);
  } catch {
    return null;
  }
  const story = plan.story && typeof plan.story === "object" && !Array.isArray(plan.story)
    ? {
      who: text((plan.story as AnyDoc).who, 300) ?? undefined,
      why: text((plan.story as AnyDoc).why, 300) ?? undefined,
      main_action: text((plan.story as AnyDoc).main_action, 300) ?? undefined,
    }
    : null;
  const name = text(brand.name, 120);
  if (!name) return null;
  // #2829 W11 (A17) — only a path in Mingla's public brand-cover storage.
  const coverPhotoPath = brand.cover_photo_path === undefined ? null : brand.cover_photo_path;
  if (coverPhotoPath !== null && !isBrandCoverPath(coverPhotoPath)) return null;
  // #4572 item 3 — the brand's logo, cover still and flyers (one bad entry refuses the envelope).
  const librarySources = parseLibrarySources(brand.library_sources);
  if (librarySources === null) return null;
  return {
    siteId: envelopeSiteId,
    brandId: value.brand_id,
    plan: { offerings_selected: offerings, venue_descriptor: text(plan.venue_descriptor, 60), story },
    brand: {
      name,
      tagline: text(brand.tagline, 300),
      bio: typeof brand.bio === "string" && brand.bio.trim() ? brand.bio.slice(0, 5000) : null,
      contact_email: text(brand.contact_email, 254),
      city: text(brand.city, 120),
    },
    coverPhotoPath: coverPhotoPath as string | null,
    librarySources,
    userId: value.user_id,
    reviewDrafts: value.review_drafts === true || designPass !== null,
    setupContent,
    designPass,
    bookingBlocks: value.booking_blocks === true,
  };
}

export function isBrandCoverPath(value: unknown): value is string {
  return typeof value === "string" &&
    /^brand_covers\/[A-Za-z0-9._/-]{1,400}$/.test(value) &&
    !value.split("/").some((part) => part === "" || part === "." || part === "..");
}

function pageData(page: ComposedPage, tenantId: string): AnyDoc {
  return {
    tenant: tenantId,
    slug: page.slug,
    title: page.title,
    kind: page.kind,
    ...(page.collection_kind ? { collection_kind: page.collection_kind } : {}),
    ...(page.planned_offering ? { planned_offering: page.planned_offering } : {}),
    enabled: true,
    revision: 1,
    blocks: page.blocks,
  };
}

async function composeDraft(req: PayloadRequest): Promise<Response> {
  const startedAt = composeDeps.now();
  let raw = "";
  let stage: ComposeStage = "verify";
  let siteId: string | null = null;
  let claim: SiteClaim | null = null;
  try {
    raw = (await req.text?.()) || "";
    const envelope = await verifyCoreRequest(req, raw, "/api/internal/compose-from-plan");
    siteId = envelope.site_id;
    stage = "parse";
    const parsed = parseComposeBody(JSON.parse(raw), envelope.site_id);
    if (!parsed) return failure("VALIDATION_FAILED", 400);
    stage = "tenant";
    const tenant = (await req.payload.find({
      collection: "tenants",
      overrideAccess: true,
      depth: 0,
      limit: 1,
      where: { core_site_id: { equals: envelope.site_id } },
    })).docs[0];
    if (!tenant || tenant.core_brand_id !== parsed.brandId) return failure("FORBIDDEN", 403);
    const tenantId = String(tenant.id);
    // #4607 — one compose per site at a time: a second Rebuild while one runs
    // (an owner retrying after Core stopped waiting) is turned away, never run
    // over the first. Given back in `finally` on every path.
    stage = "claim";
    claim = await claimSiteWork(req, composeClaimKey(tenantId), COMPOSE_CLAIM_TTL_MS, "compose_from_plan", envelope.site_id, composeDeps.now);
    if (!claim) throw new Error("OPERATION_IN_PROGRESS");
    // Server-side work under Core's signed authority, bound to THIS tenant
    // (the same shape as Core's provisioning call).
    const internal = {
      ...req,
      payloadAPI: "local",
      context: {
        ...req.context,
        minglaSignedCore: true,
        minglaInternalTenantId: tenantId,
        // #4453 — composed sections are Draft until the owner reviews them.
        ...(parsed.reviewDrafts ? { minglaReviewSource: "composer" } : {}),
        // #4453 — Core signed SITES_BOOKING_BLOCKS in as on: the composed
        // booking blocks may be added (the Pages booking-blocks gate).
        ...(parsed.bookingBlocks ? { minglaBookingBlocks: true } : {}),
      },
    } as PayloadRequest;

    // #4453 — the owner's setup entries exist in Studio before composing
    // (each once: a rerun finds it by its setup_ref).
    stage = "setup_content";
    const materialized = await materializeSetupContent(req, {
      tenantId,
      siteId: envelope.site_id,
      brandId: parsed.brandId,
      userId: parsed.userId,
      rows: parsed.setupContent,
    });

    stage = "records";
    const pages = await findAllTenantPages(internal, tenant.id, { overrideAccess: true });
    // #4453 milestone 7 — composer v2: the brand's format in its chosen style,
    // only from Mingla's facts and the owner's own answers; every section Draft.
    if (parsed.designPass && isDesignKey(parsed.designPass.design_key)) {
      const navigationDoc = (await req.payload.find({
        collection: "navigation", overrideAccess: true, draft: true, depth: 0, limit: 1, where: { tenant: { equals: tenant.id } },
      })).docs[0] as unknown as AnyDoc | undefined;
      // #4453 — Build composes in the design the site is drawn in (Studio's
      // own setting), never only the plan's first pick: on Gameland Lagos the
      // plan still named Voyage while the site was Pop, so Build wrote Voyage's
      // over-the-picture hero and poster cards onto a Pop site.
      const settingsDoc = (await req.payload.find({
        collection: "site-settings", overrideAccess: true, draft: true, depth: 0, limit: 1, where: { tenant: { equals: tenant.id } },
      })).docs[0] as unknown as AnyDoc | undefined;
      const design = siteDesignKey(settingsDoc, parsed.designPass.design_key);
      const scoped = scopedRequest(req, { action: "compose_from_plan", userId: parsed.userId, siteId: envelope.site_id, brandId: parsed.brandId, rank: 50, args: {} }, tenantId);
      // #4572 item 3 — the brand's own pictures into the library; the hero
      // takes the cover still, then the first flyer still.
      // #4607 I-SITES-COMPOSE-NO-SYNC-LIBRARY — only the hero's ONE picture is
      // copied before answering. The logo, the venue photos and the other
      // flyers come in after the answer (Core stops waiting at 15 s; 17 venue
      // photos took 40-97 s), and the next Rebuild puts them in the rooms.
      stage = "library_hero";
      const libraryDeps = composeDeps.libraryDeps();
      const { now: heroSource, later: laterSources } = splitLibrarySources(parsed.librarySources);
      // The hero read is capped (answer by 8 s, well inside Core's 15 s): a slow read moves the
      // hero to the background list, and the answer carries on without it.
      const heroRun = await importBrandLibrary(scoped, tenantId, heroSource, libraryDeps, { concurrency: 1, now: composeDeps.now, budgetMs: LIBRARY_IMPORT_SYNC_BUDGET_MS, hardDeadline: true });
      const heroSlow = heroRun.in_flight > 0 || heroRun.not_started > 0;
      const later = heroSlow ? [...heroSource, ...laterSources] : laterSources;
      const library = heroRun.items;
      let coverMediaId = libraryHeroPicture(library) ??
        (parsed.coverPhotoPath && !heroSlow ? await importBrandCover(scoped, tenantId, parsed.coverPhotoPath, storageCoverRenditionDeps()) : null);
      stage = "library_schedule";
      const background = await startLibraryImportInBackground(scoped, tenantId, envelope.site_id, later, {
        library: libraryDeps,
        schedule: composeDeps.schedule,
        now: composeDeps.now,
        waitFor: heroRun.in_flight > 0 ? heroRun.finished : undefined,
      });
      // #4607 D1 — "still coming in" counts only what Studio does not have yet (one query,
      // no downloads), so once every photo is in a Rebuild reports 0.
      const libraryPending = background.scheduled ? await countMissingLibrarySources(scoped, tenantId, later) : 0;
      stage = "records";
      const records = await loadStudioRecords(req, tenant.id);
      // #4453 booking-first Home — no brand cover and no photo in Media: the
      // hero takes the next offering's own Mingla picture (imported once).
      if (!coverMediaId && records.photos.length === 0 && !heroSlow) {
        coverMediaId = await heroPictureFromOfferings(scoped, { tenantId, next: parsed.designPass.facts.next_offering }, defaultHeroPictureDeps(envelope.site_id));
      }
      stage = "compose";
      const { inventory, sources } = inventoryAndSources({
        signed: parsed.designPass,
        records,
        offerings_selected: parsed.plan.offerings_selected,
        brand: parsed.brand,
        cover_media_id: coverMediaId,
      });
      const composed = composeFormatSite({
        plan: parsed.plan,
        answers: parsed.designPass.answers,
        brand: parsed.brand,
        design,
        // #4453 — with the flag off, no booking block is composed (never a failed draft).
        bookingBlocks: parsed.bookingBlocks,
        inventory,
        sources,
        existing: pages.map((page) => ({
          id: String(page.id),
          slug: typeof page.slug === "string" ? page.slug : "",
          topLevel: !page.parent,
          blockCount: Array.isArray(page.blocks) ? page.blocks.length : 0,
          allDraft: pageAllDraft(page as unknown as AnyDoc),
          // #4607 — which sections a kept page holds (Build adds the Mingla-sourced ones it lacks).
          blockTypes: blockTypesOf(page as unknown as AnyDoc),
        })),
        currentWordmark: typeof navigationDoc?.wordmark === "string" ? navigationDoc.wordmark : null,
        // #4453 — "Rebuild my pages" builds again: a page whose every section
        // is still an unreviewed Draft (or that is empty) is replaced, exactly
        // like Ari's design pass; a page with any section the owner reviewed,
        // edited or added is kept.
        replaceDrafts: true,
      });
      if (composed) {
        stage = "write";
        const written = await writeComposition(req, internal, tenantId, composed);
        const present = new Set(written.idBySlug.keys());
        return sitesJsonResponse({
          ok: true,
          data: {
            site_id: envelope.site_id,
            pages: plannedKeysOf(composed).filter((key) => key === "home" || composed.pages.some((page) => (page.planned === key || page.key === key) && present.has(page.slug))),
            created: written.created,
            // #4453 — pages Build replaced (every section was still a Draft).
            replaced: written.replaced,
            // #4607 — kept pages that gained a Mingla-sourced section (menu, reservation, rooms, availability).
            added: written.added,
            composer: "v2",
            format: composed.format,
            left_out: composed.left_out_pages,
            skipped: composed.skipped,
            materialized: materialized.map((row) => ({ id: row.id, entry_id: row.entry_id })),
            draft_only: true,
            // #4607 — photos still coming in after this answer (Host says "Rebuild again in a minute").
            library_pending: libraryPending,
          },
        }, 200);
      }
    }
    const testimonials = await req.payload.count({
      collection: "testimonials",
      overrideAccess: true,
      where: { and: [
        { tenant: { equals: tenant.id } },
        { confirmed_real: { equals: true } },
        { enabled: { not_equals: false } },
      ] },
    });
    const navigation = (await req.payload.find({
      collection: "navigation",
      overrideAccess: true,
      draft: true,
      depth: 0,
      limit: 1,
      where: { tenant: { equals: tenant.id } },
    })).docs[0] as unknown as AnyDoc | undefined;

    const compose = (coverMediaId: string | null) => composeFromPlan({
      plan: parsed.plan,
      brand: parsed.brand,
      hasConfirmedTestimonials: testimonials.totalDocs > 0,
      existing: pages.map((page) => ({
        id: String(page.id),
        slug: typeof page.slug === "string" ? page.slug : "",
        topLevel: !page.parent,
        blockCount: Array.isArray(page.blocks) ? page.blocks.length : 0,
      })),
      currentWordmark: typeof navigation?.wordmark === "string" ? navigation.wordmark : null,
      coverMediaId,
    });
    stage = "compose";
    let result = compose(null);
    // #2829 W11 (A17) — Home opens with the brand's cover photo when Studio is
    // about to write Home and the brand has one: imported once through the
    // site media pipeline (stored, re-encoded, metadata stripped). A cover
    // that can't be read or is refused leaves the colour panel; never a
    // failed draft.
    const writesHome = Boolean(result.fillHome) || result.create.some((page) => page.key === "home");
    if (parsed.coverPhotoPath && writesHome) {
      stage = "library_hero";
      // Core authorized this compose for a brand admin or owner (rank 50).
      const scoped = scopedRequest(req, {
        action: "compose_from_plan",
        userId: parsed.userId,
        siteId: envelope.site_id,
        brandId: parsed.brandId,
        rank: 50,
        args: {},
      }, tenantId);
      const coverMediaId = await importBrandCover(scoped, tenantId, parsed.coverPhotoPath, storageCoverRenditionDeps());
      if (coverMediaId) result = compose(coverMediaId);
    }

    stage = "write";
    const idBySlug = new Map<string, string>();
    for (const page of pages) if (!page.parent) idBySlug.set(typeof page.slug === "string" ? page.slug : "", String(page.id));
    const created: string[] = [];
    for (const page of result.create) {
      const doc = await req.payload.create({
        collection: "pages",
        overrideAccess: true,
        req: internal,
        draft: true,
        data: pageData(page, tenantId) as never,
      });
      idBySlug.set(page.slug, String(doc.id));
      created.push(page.key);
    }
    if (result.fillHome) {
      const home = pages.find((page) => !page.parent && (page.slug ?? "") === "");
      if (home) {
        await req.payload.update({
          collection: "pages",
          id: home.id,
          overrideAccess: true,
          req: internal,
          draft: true,
          data: { blocks: result.fillHome.blocks, revision: home.revision } as never,
        });
        created.push("home");
      }
    }

    // The menu in M1 order (Home is the logo), then any other item the owner
    // already had, up to the menu's limit.
    stage = "menu";
    const target = (slug: string) => idBySlug.get(slug);
    const planned = new Set([...result.menu.items, ...result.menu.more].map((entry) => target(entry.slug)));
    const items: AnyDoc[] = result.menu.items
      .filter((entry) => target(entry.slug))
      .map((entry) => ({ label: entry.label, target_type: "page", page: target(entry.slug) }));
    const more = result.menu.more.filter((entry) => target(entry.slug));
    if (more.length) {
      items.push({
        label: "More",
        target_type: "page",
        page: target(more[0]!.slug),
        children: more.map((entry) => ({ label: entry.label, target_type: "page", page: target(entry.slug) })),
      });
    }
    const homeId = target("");
    for (const row of (Array.isArray(navigation?.items) ? navigation.items : []) as AnyDoc[]) {
      const page = row.page && typeof row.page === "object" ? (row.page as AnyDoc).id : row.page;
      const pageId = page === undefined || page === null ? null : String(page);
      if (row.target_type !== "url" && (pageId === homeId || planned.has(pageId ?? undefined))) continue;
      if (items.length >= 8) break;
      const { id: _id, ...rest } = row;
      items.push(rest);
    }
    const navData = { items, wordmark: result.wordmark };
    // #4453 — a rebuild that lands on the menu already there writes nothing:
    // a new menu version with the same items reads in Host as "1 change"
    // that publishing would not change (Gameland Lagos, 2026-11-19).
    if (navigation) {
      if (!sameMenu(navigation, navData)) await req.payload.update({
        collection: "navigation",
        id: navigation.id as string,
        overrideAccess: true,
        req: internal,
        draft: true,
        data: navData as never,
      });
    } else {
      await req.payload.create({
        collection: "navigation",
        overrideAccess: true,
        req: internal,
        draft: true,
        data: { tenant: tenantId, label: "Main navigation", ...navData } as never,
      });
    }

    return sitesJsonResponse({
      ok: true,
      data: {
        site_id: envelope.site_id,
        // Only pages that now exist at their address (what Core may tick).
        pages: result.pages.filter((key) => idBySlug.has(slugOf(key))),
        created,
        // #4453 PR 2 — planned pages left out and why (the plan tells the owner).
        left_out: result.left_out,
        // #4453 — the setup entries now in Studio (Core stamps them materialised).
        materialized: materialized.map((row) => ({ id: row.id, entry_id: row.entry_id })),
        draft_only: true,
      },
    }, 200);
  } catch (error) {
    const code = error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : "SERVICE_TEMPORARILY_UNAVAILABLE";
    // #4607 — what kind of failure it was, with no values (spec §4.2).
    console.error("[compose] refused", JSON.stringify(refusalDiagnosis(stage, error, code)));
    // #4453 — the refusal's own code (a fixed upper-case word, never a
    // message), so a failed compose is visible in the logs, not null.
    emitCmsObservation({
      event: "mingla_sites_state",
      metric: "cms.compose.refused",
      request_id: crypto.randomUUID(),
      operation_id: null,
      site_id: siteId,
      publication_id: null,
      direction: "core_to_cms",
      route: "/internal/compose-from-plan",
      state_transition: "compose_started->compose_refused",
      latency_ms: Math.max(0, Math.round(composeDeps.now() - startedAt)),
      retry_count: 0,
      safe_error_code: code,
      status_code: code === "SERVICE_TEMPORARILY_UNAVAILABLE" ? 503 : code === "FORBIDDEN" ? 403 : 409,
      version: "sites-v1",
    });
    return failure(code, code === "SERVICE_TEMPORARILY_UNAVAILABLE" ? 503 : code === "FORBIDDEN" ? 403 : 409);
  } finally {
    if (claim) await releaseSiteWork(req, claim);
  }
}

/** The design the site is drawn in (Studio's setting), else the plan's design. */
export function siteDesignKey(settings: AnyDoc | undefined, planDesign: string | null): DesignKey {
  if (isDesignKey(settings?.design)) return settings.design;
  return planDesign as DesignKey;
}

function slugOf(key: string): string {
  return key === "home" ? "" : key;
}

/**
 * #4572 item 3 — "Bring in my brand photos": the same library import Build
 * runs, for a draft built before it (signed by Core, which checked the
 * caller's rank). Idempotent by checksum: a second run adds nothing.
 */
export function parseLibraryImportBody(value: unknown, envelopeSiteId: string): { brandId: string; userId: string; sources: LibrarySource[] } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  if (body.kind !== "library_import" || body.site_id !== envelopeSiteId) return null;
  if (typeof body.brand_id !== "string" || typeof body.user_id !== "string") return null;
  const sources = parseLibrarySources(body.sources);
  return sources ? { brandId: body.brand_id, userId: body.user_id, sources } : null;
}

async function libraryImport(req: PayloadRequest): Promise<Response> {
  let stage: ComposeStage = "verify";
  let claim: SiteClaim | null = null;
  let handedOver = false;
  try {
    const raw = (await req.text?.()) || "";
    const envelope = await verifyCoreRequest(req, raw, "/api/internal/library-import");
    stage = "parse";
    const parsed = parseLibraryImportBody(JSON.parse(raw), envelope.site_id);
    if (!parsed) return failure("VALIDATION_FAILED", 400);
    stage = "tenant";
    const tenant = (await req.payload.find({
      collection: "tenants", overrideAccess: true, depth: 0, limit: 1, where: { core_site_id: { equals: envelope.site_id } },
    })).docs[0];
    if (!tenant || tenant.core_brand_id !== parsed.brandId) return failure("FORBIDDEN", 403);
    const tenantId = String(tenant.id);
    // #4607 — one photo import per site: a run already filling the library is
    // not an error, the photos are on their way.
    stage = "claim";
    claim = await claimSiteWork(req, libraryImportClaimKey(tenantId), LIBRARY_IMPORT_CLAIM_TTL_MS, "library_import", envelope.site_id, composeDeps.now);
    if (!claim) {
      return sitesJsonResponse({ ok: true, data: { imported: 0, offered: parsed.sources.length, pending: true, already_running: true } }, 200);
    }
    const scoped = scopedRequest(req, { action: "library_import", userId: parsed.userId, siteId: envelope.site_id, brandId: parsed.brandId, rank: 20, args: {} }, tenantId);
    // #4607 — copy for up to 8 s (Core stops waiting at 15 s), then answer and
    // finish the rest after the answer, under the SAME claim (handed over, so
    // no second import can start in between).
    stage = "import";
    const libraryDeps = composeDeps.libraryDeps();
    const sources = parsed.sources.slice(0, MAX_LIBRARY_SOURCES);
    const slice = await importBrandLibrary(scoped, tenantId, sources, libraryDeps, { concurrency: 3, budgetMs: LIBRARY_IMPORT_SYNC_BUDGET_MS, now: composeDeps.now, hardDeadline: true });
    stage = "schedule";
    const rest = slice.not_started > 0 ? sources.slice(sources.length - slice.not_started) : [];
    handedOver = true;
    const background = await startLibraryImportInBackground(scoped, tenantId, envelope.site_id, rest, {
      library: libraryDeps,
      schedule: composeDeps.schedule,
      now: composeDeps.now,
      heldClaim: claim,
      // Copies still running at the deadline carry on under this same claim.
      waitFor: slice.in_flight > 0 ? slice.finished : undefined,
    });
    return sitesJsonResponse({ ok: true, data: { imported: slice.items.length, offered: parsed.sources.length, pending: background.scheduled } }, 200);
  } catch (error) {
    const known = error instanceof Error && ["FORBIDDEN", "SESSION_EXPIRED"].includes(error.message) ? error.message : null;
    const code = known ?? "SERVICE_TEMPORARILY_UNAVAILABLE";
    console.error("[library-import] refused", JSON.stringify(refusalDiagnosis(stage, error, code)));
    return known ? failure(known, 403) : failure("SERVICE_TEMPORARILY_UNAVAILABLE", 503);
  } finally {
    // Handed over: the background task (or the hand-over itself) gives the claim back.
    if (claim && !handedOver) await releaseSiteWork(req, claim);
  }
}

export const composeEndpoints: Endpoint[] = [
  {
    path: "/internal/compose-from-plan",
    method: "post",
    handler: observeCmsEndpoint("/internal/compose-from-plan", "core_to_cms", composeDraft),
  },
  // #4572 item 3 — kept after compose: callers and suites read compose first.
  {
    path: "/internal/library-import",
    method: "post",
    handler: observeCmsEndpoint("/internal/library-import", "core_to_cms", libraryImport),
  },
];
