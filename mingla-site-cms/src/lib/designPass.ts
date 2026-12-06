/**
 * #4453 milestone 7 (spec v2 §6.2-§6.6) — Ari's design pass, the Studio side.
 *
 * Core reaches these only while SITES_ARI_DESIGN_PASS covers the brand (it
 * checks the flag and signs `design_pass` in; with no signed inputs every
 * action refuses DESIGN_PASS_OFF).
 *
 *   get_site_design_brief     the format, the ten styles with their fixed fit
 *                             and reason and whether a live site already looks
 *                             like it, the recipe and page set with what is
 *                             eligible, every layout per block type, and the
 *                             Mingla actions that exist. Read-only.
 *   propose_site_design_pass  ONE automatic pass per draft: the chosen style,
 *                             composed by composer v2 from Mingla's facts and
 *                             the owner's own answers (Ari writes no section
 *                             text), into the DRAFT, every block Draft. A style
 *                             the fit table marks "avoid" is refused from Ari
 *                             (STYLE_DOES_NOT_FIT); a look within distance 1 of
 *                             a live site only warns (SIMILAR_TO_LIVE_SITE).
 *   propose_site_chrome       the header and footer layouts (ones the design
 *                             offers), the phone booking bar, and the header
 *                             button (the format's own short label to its
 *                             booking page).
 */
import {
  FORMAT_PAGE_SETS, FORMAT_PRIMARY_ACTION, SIMILAR_TO_LIVE_SITE, SIMILAR_TO_LIVE_SITE_MESSAGE, STYLE_KEYS, formatRecipe,
  UNIQUE_MIN_DISTANCE, isStyleKey, similarLiveSites, skippedLine, styleFit, styleFitLevel, type FormatKey,
} from "../contracts/generated/formats.ts";
import { ARI_DESIGN_KEYS, DESIGNS, FOOTER_VARIANTS, HEADER_VARIANTS, type DesignKey } from "../contracts/generated/designs.ts";
import { BLOCK_TYPES } from "../contracts/generated/blocks.ts";
import { ARI_SECTION_SOURCES, SECTION_REASON_FIX, sectionEligibility, type SectionReason } from "../contracts/generated/sectionSources.ts";
import { composeFormatSite, type ComposeV2Input, type ComposeV2Result } from "./composeFormat";
import { inventoryAndSources, loadStudioRecords, type SignedDesignPass } from "./designPassInputs";
import { blockTypesOf, pageAllDraft, writeComposition } from "./designPassWrite";
import { findAllTenantPages } from "./tenantPages";
import { AriRefusal, type AriActionContext } from "./ariSiteActions";
import type { WorkLogCite } from "../contracts/generated/ariToolSchemas.ts";
import type { PayloadRequest } from "payload";
import { createHash } from "node:crypto";
import { LOOK_KEYS, PAGE_ABSENT, latestToolGroup, pageSnapshot, pickSnapshot, recordChanges, type ChangeRow } from "./draftHistory";

type AnyDoc = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const DESIGN_PASS_ACTIONS: ReadonlySet<string> = new Set(["get_site_design_brief", "propose_site_design_pass", "propose_site_chrome"]);

/** The designs Ari may name on the design pass: the ten styles with the style library on, else Atelier and Voyage. */
export function designPassStyles(styleLibrary: boolean): readonly DesignKey[] {
  return styleLibrary ? STYLE_KEYS : ARI_DESIGN_KEYS.filter((key) => key !== "atelier");
}

type Deps = {
  currentSettings: (ctx: AriActionContext, req?: PayloadRequest) => Promise<AnyDoc>;
  writeWorkLog: (ctx: AriActionContext, entry: { part: string; decision: string; cites: readonly WorkLogCite[]; tool: string; target: string | null; revision: string | null }) => Promise<string>;
  assertCites: (ctx: AriActionContext, cites: unknown) => Promise<WorkLogCite[]>;
  decisionOf: (value: unknown) => string;
  /**
   * #4453 booking-first Home — the hero's picture from the brand's own Mingla
   * offerings (heroPictureImport.ts), asked only by the writing pass and only
   * when the site has no hero picture and no photo. Absent: no import.
   */
  heroPicture?: (ctx: AriActionContext, next: SignedDesignPass["facts"]["next_offering"]) => Promise<string | null>;
};

function refuse(code: string, extra: Record<string, unknown> = {}): never {
  throw new AriRefusal(code, extra);
}

/**
 * When the current draft began: the site's last successful publish (null =
 * never published, so the whole history is one draft). The publish snapshots
 * the draft when its job is CREATED, so that is the boundary (retest P3-3):
 * a pass made while a publish is in flight is not in it, and a replay that
 * touches the job (`updatedAt`) never moves the boundary.
 */
async function currentDraftSince(ctx: AriActionContext): Promise<string | null> {
  const last = await ctx.req.payload.find({
    collection: "publication-jobs", overrideAccess: true, depth: 0, limit: 1, sort: "-createdAt",
    where: { and: [{ tenant: { equals: ctx.tenantId } }, { status: { equals: "published" } }] },
  });
  const at = (last.docs[0] as AnyDoc | undefined)?.createdAt;
  return typeof at === "string" && at.length > 0 ? at : null;
}

/**
 * Retest P3-2 — the atomic half of "one pass per draft". Two passes racing on
 * one draft both pass the work-log read; only one can create this claim,
 * because `gateway-nonces.nonce` is UNIQUE in the database (the same ledger
 * that refuses replayed Core calls). The key is the tenant plus the draft's
 * start, so a publish (a new draft) opens exactly one new claim.
 */
export function designPassClaimKey(tenantId: string, draftSince: string | null): string {
  return `design-pass:${createHash("sha256").update(`${tenantId}|${draftSince ?? "never"}`).digest("hex").slice(0, 48)}`;
}

/**
 * Milestone 7c (tester P2-2) — only a UNIQUE violation on the claim's nonce
 * means "another pass on this draft won". Payload turns Postgres 23505 into a
 * ValidationError naming the field; the raw driver error carries the code.
 */
export function isClaimDuplicate(error: unknown): boolean {
  const record = (error ?? {}) as { code?: unknown; cause?: { code?: unknown }; data?: { errors?: Array<{ path?: unknown; message?: unknown }> } };
  if (record.code === "23505" || record.cause?.code === "23505") return true;
  return (record.data?.errors ?? []).some((row) => row?.path === "nonce");
}

/**
 * Milestone 7c rework (tester P3-2) — a claim only guards a pass in flight; the
 * work log is what says "already run" once a pass has finished. So a claim
 * expires after DESIGN_PASS_CLAIM_TTL_MS, and a claim left behind by a crash,
 * a failed release or an ambiguous write blocks the draft for ten minutes at
 * most, not until the next publish.
 */
export const DESIGN_PASS_CLAIM_TTL_MS = 10 * 60 * 1000;

/** The claim this pass made: its key and the exact expiry it wrote (so it releases only its own row). */
type DesignPassClaim = { nonce: string; expiresAt: string };

async function claimDesignPass(ctx: AriActionContext, draftSince: string | null): Promise<DesignPassClaim> {
  const nonce = designPassClaimKey(ctx.tenantId, draftSince);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const expiresAt = new Date(Date.now() + DESIGN_PASS_CLAIM_TTL_MS).toISOString();
    try {
      await ctx.req.payload.create({
        collection: "gateway-nonces",
        overrideAccess: true,
        data: {
          nonce,
          direction: "core_to_cms",
          site_id: ctx.siteId,
          operation_id: "propose_site_design_pass",
          expires_at: expiresAt,
        } as never,
      });
      return { nonce, expiresAt };
    } catch (error) {
      if (!isClaimDuplicate(error)) {
        // Anything else (database unavailable, validation) is not "already run": the owner may simply try again.
        console.error("[design-pass] claim failed", error);
        refuse("DESIGN_PASS_TRY_AGAIN", { retryable: true });
      }
    }
    // The claim already exists. A live one means another pass on this draft is running; an expired one was
    // left behind, so it is cleared once and the claim retried.
    let cleared = false;
    try {
      cleared = attempt === 0 && (await clearExpiredClaim(ctx, nonce));
    } catch (error) {
      console.error("[design-pass] could not clear an expired claim", nonce, error);
      refuse("DESIGN_PASS_TRY_AGAIN", { retryable: true });
    }
    if (!cleared) break;
  }
  refuse("DESIGN_PASS_ALREADY_RUN");
}

/** Deletes the claim only if it has expired (the delete re-checks the expiry, so a fresh claim made meanwhile survives). */
async function clearExpiredClaim(ctx: AriActionContext, nonce: string): Promise<boolean> {
  const now = new Date().toISOString();
  const found = await ctx.req.payload.find({ collection: "gateway-nonces", overrideAccess: true, depth: 0, limit: 1, pagination: false, where: { nonce: { equals: nonce } } });
  const expires = Date.parse(String((found.docs[0] as { expires_at?: unknown } | undefined)?.expires_at ?? ""));
  if (!Number.isFinite(expires) || expires > Date.now()) return false;
  await ctx.req.payload.delete({ collection: "gateway-nonces", overrideAccess: true, where: { nonce: { equals: nonce }, expires_at: { less_than: now } } });
  return true;
}

/**
 * Milestone 7c (tester P2-2) — a pass that fails after claiming gives the claim back, so Ari may try again on this draft.
 * #4453 final pass (tester P3, comment 6939904180): only its OWN claim. A pass that ran past the TTL may find its expired
 * claim cleared and re-taken by a newer pass; the delete matches the expiry this pass wrote, so the newer claim survives.
 */
async function releaseDesignPass(ctx: AriActionContext, claim: DesignPassClaim): Promise<void> {
  const { nonce, expiresAt } = claim;
  try {
    await ctx.req.payload.delete({ collection: "gateway-nonces", overrideAccess: true, where: { nonce: { equals: nonce }, expires_at: { equals: expiresAt } } });
  } catch (error) {
    // Not swallowed: logged, and the pass's own error still reaches the caller.
    console.error("[design-pass] could not release the claim", nonce, error);
  }
}

async function composeInput(ctx: AriActionContext, signed: SignedDesignPass, design: DesignKey, settings: AnyDoc, canMoveBases = false, heroPicture?: Deps["heroPicture"]): Promise<ComposeV2Input> {
  if (!signed.plan) refuse("VALIDATION_FAILED", { problems: ["the website plan is not set up yet"] });
  const brand = ctx.evidence?.brand;
  const description = (brand?.description ?? "").trim();
  const [tagline, ...rest] = description.split(/\n\s*\n/);
  const records = await loadStudioRecords(ctx.req, ctx.tenantId);
  const pages = await findAllTenantPages(ctx.scoped, ctx.tenantId, { overrideAccess: true });
  const composeBrand = {
    name: brand?.name ?? "",
    tagline: tagline?.trim() ? tagline.trim().slice(0, 300) : null,
    bio: rest.join("\n\n").trim() || null,
    contact_email: brand?.contact_email ?? null,
    city: brand?.city ?? null,
  };
  const home = pages.find((page) => !page.parent && (page.slug ?? "") === "");
  const heroMedia = (Array.isArray(home?.blocks) ? home!.blocks as AnyDoc[] : []).find((block) => block.blockType === "hero")?.media;
  let coverId = heroMedia ? String(typeof heroMedia === "object" ? heroMedia.id : heroMedia) : null;
  if (!coverId && records.photos.length === 0 && heroPicture) coverId = await heroPicture(ctx, signed.facts.next_offering);
  const { inventory, sources } = inventoryAndSources({ signed, records, offerings_selected: signed.plan.offerings_selected, brand: composeBrand, cover_media_id: coverId });
  return {
    plan: signed.plan,
    answers: signed.answers,
    brand: composeBrand,
    design,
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
    currentWordmark: null,
    replaceDrafts: true,
    colors: { primary: settings?.tokens?.colors?.primary ?? null, accent: settings?.tokens?.colors?.accent ?? null },
    // #4453 milestone 7b — the detail bases as stored (empty = the default); moved only on a never-published site.
    routes: {
      stored: {
        trips: typeof settings?.routes?.trips === "string" ? settings.routes.trips : null,
        events: typeof settings?.routes?.events === "string" ? settings.routes.events : null,
        experiences: typeof settings?.routes?.experiences === "string" ? settings.routes.experiences : null,
      },
      canMove: canMoveBases,
    },
  };
}

/** Per style: is every candidate look within distance 1 of a live site of this format? */
function takenStyles(base: ComposeV2Input, styles: readonly DesignKey[], live: SignedDesignPass["live_fingerprints"]): Set<DesignKey> {
  const taken = new Set<DesignKey>();
  if (!live.length) return taken;
  for (const style of styles) {
    const result = composeFormatSite({ ...base, design: style });
    if (result && similarLiveSites(result.fingerprint, live) > 0) taken.add(style);
  }
  return taken;
}

/** The menu fields a design pass may write. */
const PASS_MENU_KEYS = ["items", "header_cta", "wordmark", "header_variant"] as const;
/** The look, plus the listing addresses a pass may move on a never-published site. */
const PASS_LOOK_KEYS = [...LOOK_KEYS, "routes"] as const;

type PassSnapshot = { pages: AnyDoc[]; settings: AnyDoc | null; navigation: AnyDoc | null };

async function designPassSnapshot(ctx: AriActionContext): Promise<PassSnapshot> {
  const one = async (collection: "site-settings" | "navigation") =>
    ((await ctx.req.payload.find({ collection, overrideAccess: true, draft: true, depth: 0, limit: 1, where: { tenant: { equals: ctx.tenantId } } })).docs[0] as AnyDoc | undefined) ?? null;
  const [pages, settings, navigation] = await Promise.all([
    findAllTenantPages(ctx.scoped, ctx.tenantId, { overrideAccess: true }),
    one("site-settings"),
    one("navigation"),
  ]);
  return { pages: pages as unknown as AnyDoc[], settings, navigation };
}

/** What a pass changed, one row per page, the look and the menu (a page it created was "absent" before). */
function designPassRows(before: PassSnapshot, after: PassSnapshot): ChangeRow[] {
  const was = new Map(before.pages.map((page) => [String(page.id), page]));
  const rows: ChangeRow[] = after.pages.map((page) => {
    const old = was.get(String(page.id));
    return {
      target: "page" as const,
      targetId: String(page.id),
      label: `${old ? "Redesign" : "Add"} ${String(page.title ?? "a page")}`,
      before: old ? pageSnapshot(old) : { ...PAGE_ABSENT },
      after: pageSnapshot(page),
    };
  });
  if (before.settings && after.settings) {
    rows.push({ target: "look", targetId: null, label: "Change the style", before: pickSnapshot(before.settings, PASS_LOOK_KEYS), after: pickSnapshot(after.settings, PASS_LOOK_KEYS) });
  }
  if (before.navigation && after.navigation) {
    rows.push({ target: "menu", targetId: null, label: "Change the menu", before: pickSnapshot(before.navigation, PASS_MENU_KEYS), after: pickSnapshot(after.navigation, PASS_MENU_KEYS) });
  }
  return rows;
}

/**
 * Deletes a design-pass claim made before `finishedAt` (the moment the pass it guarded was undone). The
 * claim's expiry says when it was made, so a claim made later (another pass, now running) survives.
 */
async function clearFinishedClaim(ctx: AriActionContext, nonce: string, finishedAt: string): Promise<void> {
  const finished = Date.parse(finishedAt);
  if (!Number.isFinite(finished)) return;
  try {
    await ctx.req.payload.delete({
      collection: "gateway-nonces",
      overrideAccess: true,
      where: { nonce: { equals: nonce }, expires_at: { less_than: new Date(finished + DESIGN_PASS_CLAIM_TTL_MS).toISOString() } },
    });
  } catch (error) {
    // Not swallowed: logged; the claim then refuses the pass until it expires on its own.
    console.error("[design-pass] could not clear a finished claim", nonce, error);
  }
}

export async function runDesignPassAction(action: string, args: AnyDoc, ctx: AriActionContext, deps: Deps): Promise<Record<string, unknown>> {
  const signed = ctx.designPass ?? null;
  if (!signed) refuse("DESIGN_PASS_OFF");
  const settings = await deps.currentSettings(ctx);
  const currentDesign = (typeof settings?.design === "string" && settings.design in DESIGNS ? settings.design : "atelier") as DesignKey;
  const styles = designPassStyles(signed.style_library);

  if (action === "get_site_design_brief") {
    const base = await composeInput(ctx, signed, styles.includes(currentDesign) ? currentDesign : styles[0]!, settings);
    const composed = composeFormatSite(base);
    if (!composed) refuse("VALIDATION_FAILED", { problems: ["tick what the brand offers in the website plan first"] });
    const format: FormatKey = composed.format;
    const taken = takenStyles(base, styles, signed.live_fingerprints);
    // #4607 C.2.4 — the verified venue's category (a bar or club) puts Speakeasy first.
    const fit = styleFit(format, { venue_descriptor: signed.plan?.venue_descriptor ?? null, taken, venue_categories: signed.facts.venue_categories }).filter((entry) => styles.includes(entry.style));
    const verdict = (type: string, options: AnyDoc = {}) => sectionEligibility(type, base.inventory, options);
    return {
      format,
      secondary_formats: composed.secondary,
      primary_action: FORMAT_PRIMARY_ACTION[format],
      styles: fit.map((entry) => ({ ...entry, pickable_by_ari: entry.fit !== "avoid" })),
      skipped_line: skippedLine(format),
      current_design: currentDesign,
      recipe: formatRecipe(format, base.design).map((section) => ({ type: section.type, ...(section.role ? { role: section.role } : {}), ...verdictOf(verdict(section.type, section.options ?? {}), section.type) })),
      page_set: FORMAT_PAGE_SETS[format].map((entry) => ({
        slug: entry.slug,
        label: entry.label,
        placed: composed.pages.some((page) => page.slug === entry.slug),
      })),
      variants_by_type: Object.fromEntries(BLOCK_TYPES.map((type) => [type, [...DESIGNS[base.design].variants[type]]])),
      header_variants: [...DESIGNS[base.design].chrome.header],
      footer_variants: [...DESIGNS[base.design].chrome.footer],
      booking: {
        venue: Object.keys(signed.facts.venue_id),
        upcoming: signed.facts.upcoming,
        stays: signed.facts.live_stay_offerings > 0,
        ticket_tiers: signed.facts.public_ticket_tiers > 0,
      },
      rules: "Pick a style whose fit is pick or fits (never avoid); prefer a style that is not taken. The pass composes every section itself from Mingla's data and the owner's answers; you write no section text.",
    };
  }

  if (action === "propose_site_design_pass") {
    const decision = deps.decisionOf(args.why);
    const cites = await deps.assertCites(ctx, args.cites);
    const design = args.design_key;
    if (!isStyleKey(design) || !styles.includes(design)) refuse("VALIDATION_FAILED", { problems: ["design_key is not one of the styles Ari may use"] });
    // The current draft starts at the site's last publish (null: never published, so detail bases may move).
    const draftSince = await currentDraftSince(ctx);
    const base = await composeInput(ctx, signed, design, settings, draftSince === null, deps.heroPicture);
    const composed: ComposeV2Result | null = composeFormatSite(base);
    if (!composed) refuse("VALIDATION_FAILED", { problems: ["tick what the brand offers in the website plan first"] });
    // I-SITES-ARI-NEVER-PICKS-AVOID — Ari never proposes an avoid style; owners may (Your look, with a warning).
    if (styleFitLevel(composed.format, design) === "avoid") refuse("STYLE_DOES_NOT_FIT", { problems: [skippedLine(composed.format)] });
    // At most one automatic pass per DRAFT (Seth's decision): a second needs the owner, section by section.
    // The current draft starts at the site's last publish, so a new draft after a publish gets one fresh pass.
    const earlier = await ctx.req.payload.find({
      collection: "work-log", overrideAccess: true, depth: 0, limit: 1,
      where: { and: [
        { tenant: { equals: ctx.tenantId } },
        { tool: { equals: "propose_site_design_pass" } },
        ...(draftSince ? [{ createdAt: { greater_than: draftSince } }] : []),
      ] },
    });
    if (earlier.docs.length > 0) {
      /*
       * #4453 website workspace (build contract B) — the pass may run again once the previous one was
       * PUBLISHED (a new draft: no row after `draftSince`) or UNDONE, never twice on the same live draft
       * state. "Undone" is the undo history's word for it: the last pass's change set is no longer applied.
       * A pass from before the history existed has no change set, so it still counts as run.
       */
      const last = await latestToolGroup(ctx, "propose_site_design_pass", draftSince);
      if (!last || last.state === "applied") refuse("DESIGN_PASS_ALREADY_RUN");
      // That pass finished (it was undone after), so a claim it left behind guards nothing. A claim made
      // AFTER the undo belongs to another pass now in flight and is kept.
      await clearFinishedClaim(ctx, designPassClaimKey(ctx.tenantId, draftSince), last.changed_at);
    }
    const claim = await claimDesignPass(ctx, draftSince);
    try {
      const before = await designPassSnapshot(ctx);
      const similar = similarLiveSites(composed.fingerprint, signed.live_fingerprints);
      // The design and (v2.1 §1.2) the detail bases the listing pages need, written before the pages.
      const settingsChange: AnyDoc = {
        ...(design !== currentDesign ? { design } : {}),
        ...(Object.keys(composed.routes).length ? { routes: { ...(settings?.routes ?? {}), ...composed.routes } } : {}),
      };
      if (Object.keys(settingsChange).length) {
        await ctx.req.payload.update({ collection: "site-settings", id: settings.id, req: ctx.scoped, overrideAccess: false, draft: true, depth: 0, data: settingsChange as never });
      }
      const written = await writeComposition(ctx.req, ctx.scoped, ctx.tenantId, composed);
      const id = await deps.writeWorkLog(ctx, { part: "composition", decision, cites, tool: "propose_site_design_pass", target: `design:${design}`, revision: null });
      // #4453 website workspace — the whole pass is one undoable change set.
      await recordChanges(
        { req: ctx.req, scoped: ctx.scoped, tenantId: ctx.tenantId, userId: ctx.userId.toLowerCase() },
        "ari",
        designPassRows(before, await designPassSnapshot(ctx)),
        { groupId: null, groupLabel: "Ari designed your website" },
        "propose_site_design_pass",
      );
      return {
        design,
        format: composed.format,
        pages: composed.pages.map((page) => page.slug),
        created: written.created,
        replaced: written.replaced,
        kept: composed.pages.filter((page) => !composed.create.includes(page) && !composed.replace.some((entry) => entry.page === page) && composed.fillHome !== page).map((page) => page.slug),
        left_out: composed.left_out_pages,
        ...(Object.keys(composed.routes).length ? { detail_bases: composed.routes } : {}),
        // #4607 C.1.4 — each left-out section names its reason and the fix, in the owner's words.
        skipped: composed.skipped.map((row) => (SECTION_REASON_FIX[row.reason as SectionReason] ? { ...row, why: SECTION_REASON_FIX[row.reason as SectionReason] } : row)),
        ...(similar > 0 ? { warnings: [{ code: SIMILAR_TO_LIVE_SITE, message: SIMILAR_TO_LIVE_SITE_MESSAGE, min_distance: UNIQUE_MIN_DISTANCE }] } : {}),
        fingerprint: composed.fingerprint,
        work_log_id: id,
        draft_only: true,
        review_required: true,
      };
    } catch (error) {
      await releaseDesignPass(ctx, claim);
      throw error;
    }
  }

  // propose_site_chrome
  const decision = deps.decisionOf(args.why);
  const cites = await deps.assertCites(ctx, args.cites);
  const offered = DESIGNS[currentDesign].chrome.header;
  const changes: AnyDoc = {};
  if (args.header_variant !== undefined) {
    if (!(HEADER_VARIANTS as readonly string[]).includes(String(args.header_variant)) || !offered.includes(args.header_variant)) {
      refuse("VARIANT_NOT_IN_DESIGN", { variants: [...offered] });
    }
    changes.header_variant = args.header_variant;
  }
  // #4453 milestone 7b — the footer layout (one the design offers), on the footer.
  let footerVariant: string | null = null;
  if (args.footer_variant !== undefined) {
    const footers = DESIGNS[currentDesign].chrome.footer;
    if (!(FOOTER_VARIANTS as readonly string[]).includes(String(args.footer_variant)) || !footers.includes(args.footer_variant)) {
      refuse("VARIANT_NOT_IN_DESIGN", { variants: [...footers] });
    }
    footerVariant = String(args.footer_variant);
  }
  if (args.sticky_booking !== undefined) {
    if (typeof args.sticky_booking !== "boolean") refuse("VALIDATION_FAILED", { problems: ["sticky_booking"] });
    changes.sticky_booking = args.sticky_booking;
  }
  if (args.header_button === true) {
    const base = await composeInput(ctx, signed, currentDesign, settings);
    const composed = composeFormatSite(base);
    const pages = await findAllTenantPages(ctx.scoped, ctx.tenantId, { overrideAccess: true });
    const target = composed?.header_cta ? pages.find((page) => !page.parent && page.slug === composed.header_cta!.slug) : undefined;
    if (!composed?.header_cta || !target) refuse("PAGE_NOT_FOUND", { problems: ["the booking page is not on this website yet"] });
    changes.header_cta = { label: composed.header_cta.label, target_type: "page", page: String(target.id) };
  }
  if (!Object.keys(changes).length && footerVariant === null) refuse("VALIDATION_FAILED", { problems: ["nothing to change"] });
  if (Object.keys(changes).length) {
    const navigation = (await ctx.req.payload.find({
      collection: "navigation", overrideAccess: true, draft: true, depth: 0, limit: 1, where: { tenant: { equals: ctx.tenantId } },
    })).docs[0] as AnyDoc | undefined;
    if (!navigation) refuse("NOT_FOUND");
    await ctx.req.payload.update({ collection: "navigation", id: navigation.id, overrideAccess: true, req: ctx.scoped, draft: true, data: changes as never });
  }
  if (footerVariant !== null) {
    const footer = (await ctx.req.payload.find({
      collection: "footer", overrideAccess: true, draft: true, depth: 0, limit: 1, where: { tenant: { equals: ctx.tenantId } },
    })).docs[0] as AnyDoc | undefined;
    if (footer) {
      await ctx.req.payload.update({ collection: "footer", id: footer.id, overrideAccess: true, req: ctx.scoped, draft: true, data: { footer_variant: footerVariant } as never });
    } else {
      await ctx.req.payload.create({ collection: "footer", overrideAccess: true, req: ctx.scoped, draft: true, data: { tenant: ctx.tenantId, footer_variant: footerVariant } as never });
    }
    changes.footer_variant = footerVariant;
  }
  const id = await deps.writeWorkLog(ctx, { part: "variant", decision, cites, tool: "propose_site_chrome", target: "chrome", revision: null });
  return { changed: Object.keys(changes), work_log_id: id, draft_only: true };
}

/**
 * #4607 C.1.4 — an unavailable section says why and what fixes it, in the
 * owner's words (fixed Mingla text), and where its content comes from, so
 * Ari never tells an owner a section is "not supported".
 */
function verdictOf(verdict: { eligible: boolean; reason: string | null }, type?: string): { eligible: boolean; reason?: string; why?: string; source?: string } {
  if (verdict.eligible) return { eligible: true };
  const reason = verdict.reason ?? "NO_SOURCE";
  const why = SECTION_REASON_FIX[reason as SectionReason];
  const source = type ? ARI_SECTION_SOURCES[type] : undefined;
  return { eligible: false, reason, ...(why ? { why } : {}), ...(source ? { source } : {}) };
}
