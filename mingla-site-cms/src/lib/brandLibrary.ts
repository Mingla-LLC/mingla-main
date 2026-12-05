import type { PayloadRequest } from "payload";
import { cmsConfig } from "./config";
import { sha256 } from "./crypto";
import { completeUpload, createUploadGrant } from "./mediaPipeline";
import { writeObject } from "./objectStore";
import { emitCmsObservation } from "./observability";
import { MAX_COVER_SOURCE_BYTES, type CoverRenditionDeps } from "./offeringCoverRenditions";
import type { SiteClaim } from "./siteClaims";

/*
 * #4572 item 3 (D3) — "Choose a photo" starts with the brand's own pictures.
 *
 * Core sends the brand's logo, its cover (the still when it is a video) and
 * up to 11 event flyers (their stills) as `library_sources` with Build, and
 * again from "Bring in my brand photos" (POST /api/internal/library-import).
 * Each comes in as ordinary site media through the SAME pipeline an owner's
 * upload takes (quarantine copy, checks, WebP re-encode, stripped metadata),
 * ONCE: a READY picture of this site with the same SHA-256 is reused.
 *
 * Where a picture may come from: Mingla's public storage on the configured
 * Core origin (`brand_avatars|brand_covers|event_covers`), or a still on a
 * stream CDN host listed in SITES_VIDEO_CDN_HOSTS (the name the renderer
 * reads). No redirects, at most 15 MB, JPEG/PNG/WebP only. Anything else is
 * skipped and observed, never a failed draft.
 *
 * The source is named in the media's file name ("Logo - …", "Cover - …",
 * "Flyer - …"), which the chooser shows; no new Studio field.
 */
/*
 * #4607 C.1.5 — `venue_photo`: the brand's verified venues' gallery photos
 * (`brand_covers/<brand_id>/…`, labelled "Venue - <venue> <n>"), up to 20,
 * through the same pipeline. Core sends them only while SITES_VENUE_PHOTOS
 * covers the brand, already checked to the brand's own prefix.
 */
export type LibrarySourceKind = "brand_logo" | "brand_cover" | "event_flyer" | "venue_photo";
export type LibrarySource = {
  kind: LibrarySourceKind;
  label: string;
  path?: string;
  stream_poster?: { host: string; video_id: string; file: string };
};
export type ImportedLibraryItem = { kind: LibrarySourceKind; mediaId: string };

// #4607 — logo + cover + up to 20 venue photos + up to 11 flyers.
export const MAX_LIBRARY_SOURCES = 36;
const KINDS: readonly LibrarySourceKind[] = ["brand_logo", "brand_cover", "event_flyer", "venue_photo"];
const PATH_RE = /^(?:brand_avatars|brand_covers|event_covers)\/[A-Za-z0-9._/-]{1,400}$/;
const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const VIDEO_ID_RE = /^[0-9a-f-]{36}$/;
const FILE_RE = /^thumbnail(?:_[A-Za-z0-9]{1,16})?\.jpg$/;
const PICTURE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function plain(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function pathOk(value: unknown): value is string {
  return typeof value === "string" && PATH_RE.test(value) &&
    !value.split("/").some((part) => part === "" || part === "." || part === "..");
}

/**
 * Core's list, checked whole: a single bad entry refuses the envelope (null),
 * exactly as a bad `cover_photo_path` does. Absent = an empty list.
 */
export function parseLibrarySources(value: unknown): LibrarySource[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_LIBRARY_SOURCES) return null;
  const out: LibrarySource[] = [];
  for (const row of value) {
    if (!plain(row) || !KINDS.includes(row.kind as LibrarySourceKind)) return null;
    if (Object.keys(row).some((key) => !["kind", "label", "path", "stream_poster"].includes(key))) return null;
    if (typeof row.label !== "string" || !row.label.trim() || row.label.length > 160 || /[<>]/.test(row.label)) return null;
    const hasPath = row.path !== undefined;
    const hasStill = row.stream_poster !== undefined;
    if (hasPath === hasStill) return null;
    if (hasPath) {
      if (!pathOk(row.path)) return null;
      // #4607 — a venue photo is only ever a file in brand_covers (never a stream still).
      if (row.kind === "venue_photo" && !(row.path as string).startsWith("brand_covers/")) return null;
      out.push({ kind: row.kind as LibrarySourceKind, label: row.label.trim(), path: row.path });
      continue;
    }
    const still = row.stream_poster;
    if (row.kind === "venue_photo") return null;
    if (!plain(still) || Object.keys(still).length !== 3 ||
      typeof still.host !== "string" || !HOST_RE.test(still.host) ||
      typeof still.video_id !== "string" || !VIDEO_ID_RE.test(still.video_id) ||
      typeof still.file !== "string" || !FILE_RE.test(still.file)) return null;
    out.push({ kind: row.kind as LibrarySourceKind, label: row.label.trim(), stream_poster: { host: still.host, video_id: still.video_id, file: still.file } });
  }
  return out;
}

/** SITES_VIDEO_CDN_HOSTS as a list of hostnames (the renderer's rule: comma separated, lowercase). */
export function videoCdnHosts(value: string | undefined = process.env.SITES_VIDEO_CDN_HOSTS): readonly string[] {
  return (value ?? "").split(",").map((host) => host.trim().toLowerCase()).filter((host) => HOST_RE.test(host));
}

export type LibraryFetch = (url: string, init: RequestInit) => Promise<Response>;

export type BrandLibraryDeps = {
  /** A picture in Mingla's public storage (the publish's own reader). */
  fetchCover: CoverRenditionDeps["fetchCover"];
  /** A stream still: only https, only an allowed host, no redirects. */
  fetchStill(still: NonNullable<LibrarySource["stream_poster"]>): Promise<{ bytes: Uint8Array; contentType: string } | null>;
};

export function streamStillFetcher(hosts: readonly string[], fetcher: LibraryFetch = fetch): BrandLibraryDeps["fetchStill"] {
  return async (still) => {
    if (!hosts.includes(still.host)) return null;
    const response = await fetcher(`https://${still.host}/${still.video_id}/${still.file}`, { redirect: "manual", cache: "no-store" });
    if (response.status !== 200) return null;
    if (Number(response.headers.get("content-length") ?? "0") > MAX_COVER_SOURCE_BYTES) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_COVER_SOURCE_BYTES) return null;
    return { bytes, contentType: response.headers.get("content-type") ?? "" };
  };
}

function fileName(label: string, type: string): string {
  const base = label.replace(/[^A-Za-z0-9._ -]/g, " ").replace(/\s+/g, " ").trim().slice(0, 140) || "Brand photo";
  return `${base}.${type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg"}`;
}

/** One source read may not hold a run past its budget (#4607 D2): a hung read counts as a failed copy. */
export const LIBRARY_READ_TIMEOUT_MS = 20_000;

function withReadTimeout<T>(read: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("READ_TIMEOUT")), LIBRARY_READ_TIMEOUT_MS); });
  read.catch(() => undefined);
  return Promise.race([read, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

/**
 * #4607 D3 — copies in flight in THIS process, by tenant and checksum, shared by
 * every run: compose's hero copy and a photo-import run over the same list wait
 * for one copy instead of each making a row. An entry leaves when its copy ends.
 * (A second server instance can't see this map; the READY lookup covers copies that finished.)
 */
const inFlightCopies = new Map<string, Promise<string | null>>();

async function importOne(scoped: PayloadRequest, tenantId: string, source: LibrarySource, deps: BrandLibraryDeps, inRun: Map<string, Promise<string | null>>): Promise<{ id: string | null; unreadable: boolean }> {
  const fetched = source.path
    ? await withReadTimeout(deps.fetchCover(source.path))
    : source.stream_poster ? await withReadTimeout(deps.fetchStill(source.stream_poster)) : null;
  const type = fetched?.contentType.split(";")[0]!.trim().toLowerCase() ?? "";
  if (!fetched || fetched.bytes.byteLength === 0 || !PICTURE_TYPES.has(type)) {
    observe("library_read->skipped", "VALIDATION_FAILED");
    return { id: null, unreadable: true };
  }
  if (fetched.bytes.byteLength > MAX_COVER_SOURCE_BYTES) {
    observe("library_read->too_large", "MEDIA_REJECTED");
    return { id: null, unreadable: true };
  }
  const digest = await sha256(fetched.bytes);
  // #4607 — the pool runs several sources at once: the same picture under two
  // names waits for the first copy instead of making a second row.
  // This run's own copies stay for the whole run; copies of other runs are shared while in flight.
  const key = `${tenantId}:${digest}`;
  const running = inRun.get(digest) ?? inFlightCopies.get(key);
  if (running) return { id: await running, unreadable: false };
  const copied = copyOnce(scoped, tenantId, source, type, fetched.bytes, digest);
  inRun.set(digest, copied);
  inFlightCopies.set(key, copied);
  const leave = (): void => { if (inFlightCopies.get(key) === copied) inFlightCopies.delete(key); };
  copied.then(leave, leave);
  return { id: await copied, unreadable: false };
}

async function copyOnce(scoped: PayloadRequest, tenantId: string, source: LibrarySource, type: string, bytes: Uint8Array, digest: string): Promise<string | null> {
  const existing = await scoped.payload.find({
    collection: "media",
    overrideAccess: true,
    depth: 0,
    limit: 1,
    where: { and: [
      { tenant: { equals: tenantId } },
      { state: { equals: "READY" } },
      { checksum: { equals: digest } },
    ] },
  });
  if (existing.docs[0]) return String(existing.docs[0].id);
  const grant = await createUploadGrant(scoped, { filename: fileName(source.label, type), content_type: type, bytes: bytes.byteLength });
  const media = await scoped.payload.findByID({ collection: "media", id: grant.media_id, overrideAccess: true, depth: 0, showHiddenFields: true }) as { quarantine_key?: unknown };
  if (typeof media.quarantine_key !== "string") throw new Error("INVALID_STATE");
  await writeObject(cmsConfig().quarantineBucket, media.quarantine_key, bytes, type);
  const done = await completeUpload(scoped, String(grant.media_id), digest, bytes.byteLength) as { id?: unknown; state?: unknown } | null;
  if (done?.state !== "READY") {
    observe("library_import->refused", "MEDIA_REJECTED");
    return null;
  }
  return String(done.id ?? grant.media_id);
}

const SETTLED_LONG_MS = 30 * 24 * 60 * 60_000;
/** An unreadable source is retried by a later Rebuild once this has passed (it is retried at every Rebuild anyway; this only ends the "settled" count). */
const SETTLED_UNREADABLE_MS = 60 * 60_000;

const namesOf = (label: string): string[] => ["image/jpeg", "image/png", "image/webp"].map((type) => fileName(label, type));

/** The sources with no READY picture under their own label in the tenant's Media: one query, no downloads. */
async function sourcesWithoutOwnPicture(scoped: PayloadRequest, tenantId: string, sources: readonly LibrarySource[]): Promise<LibrarySource[]> {
  if (sources.length === 0) return [];
  const wanted = [...new Set(sources.flatMap((source) => namesOf(source.label)))];
  const found = await scoped.payload.find({
    collection: "media",
    overrideAccess: true,
    depth: 0,
    pagination: false,
    limit: wanted.length,
    where: { and: [
      { tenant: { equals: tenantId } },
      { state: { equals: "READY" } },
      { original_filename_safe: { in: wanted } },
    ] },
  });
  const present = new Set(found.docs.map((doc) => (doc as { original_filename_safe?: unknown }).original_filename_safe).filter((name): name is string => typeof name === "string"));
  return sources.filter((source) => !namesOf(source.label).some((name) => present.has(name)));
}

/**
 * #4607 — "settled" labels. A source whose picture matched one already in is
 * de-duplicated (no row under its own label), and one that can't be read never
 * gets a row, so by file name alone they look missing forever. When a run ends
 * with every still-label-less source accounted for (copied, de-duplicated, or
 * unreadable), it records ONE row in the existing claim ledger
 * (`gateway-nonces`, no migration): `library-settled:<tenant>:<8 hex of the
 * label set's hash>`. Compose counts a missing set as pending unless that exact
 * set has a live row. De-duplicated rows last 30 days; if any source was
 * unreadable the row lasts 1 hour, so an unreadable source is "still coming in"
 * again after that (it is also retried by every Rebuild, which schedules the
 * whole list). Chosen over a new column or table (migration) and over per-label
 * rows (up to 33 per site).
 */
async function settledKey(tenantId: string, missing: readonly LibrarySource[]): Promise<string> {
  const labels = [...new Set(missing.map((source) => source.label))].sort();
  return `library-settled:${tenantId}:${(await sha256(labels.join("\n"))).slice(0, 8)}`;
}

async function recordSettled(scoped: PayloadRequest, tenantId: string, list: readonly LibrarySource[], settled: ReadonlyMap<string, "dedup" | "unreadable">, now: () => number): Promise<void> {
  try {
    const siteId = (scoped.user as { siteId?: unknown } | null | undefined)?.siteId;
    if (typeof siteId !== "string" || settled.size === 0) return;
    const missing = await sourcesWithoutOwnPicture(scoped, tenantId, list);
    if (missing.length === 0 || !missing.every((source) => settled.has(source.label))) return;
    const unreadable = missing.some((source) => settled.get(source.label) === "unreadable");
    const nonce = await settledKey(tenantId, missing);
    const data = { nonce, direction: "core_to_cms", site_id: siteId, operation_id: "library_settled", expires_at: new Date(now() + (unreadable ? SETTLED_UNREADABLE_MS : SETTLED_LONG_MS)).toISOString() } as never;
    try {
      await scoped.payload.create({ collection: "gateway-nonces", overrideAccess: true, data });
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== "23505") throw error;
      // The same set was recorded before. A live row stands; an expired one is cleared (matched by nonce AND
      // expiry, so a fresh row survives) and the insert retried, as claimSiteWork does (#4607 R2-1).
      const found = await scoped.payload.find({ collection: "gateway-nonces", overrideAccess: true, depth: 0, limit: 1, pagination: false, where: { nonce: { equals: nonce } } });
      const expiresAt = (found.docs[0] as { expires_at?: unknown } | undefined)?.expires_at;
      if (typeof expiresAt !== "string" || !(Date.parse(expiresAt) <= now())) return;
      await scoped.payload.delete({ collection: "gateway-nonces", overrideAccess: true, where: { nonce: { equals: nonce }, expires_at: { equals: expiresAt } } });
      await scoped.payload.create({ collection: "gateway-nonces", overrideAccess: true, data });
    }
  } catch (error) {
    // A lost race (another run wrote it first) is fine; anything else only costs an honest "still coming in", and is logged by class.
    if ((error as { code?: unknown } | null)?.code !== "23505") console.error("[library-import] could not record settled", JSON.stringify(copyFailureClass(error)));
  }
}

/**
 * #4607 D1 — how many of these sources are still to come in: those with no
 * READY picture under their own label, unless that exact set was recorded as
 * settled by a finished run.
 */
export async function countMissingLibrarySources(scoped: PayloadRequest, tenantId: string, sources: readonly LibrarySource[], now: () => number = Date.now): Promise<number> {
  const missing = await sourcesWithoutOwnPicture(scoped, tenantId, sources);
  if (missing.length === 0) return 0;
  const key = await settledKey(tenantId, missing);
  const row = (await scoped.payload.find({ collection: "gateway-nonces", overrideAccess: true, depth: 0, limit: 1, pagination: false, where: { nonce: { equals: key } } })).docs[0] as { expires_at?: unknown } | undefined;
  if (row && Date.parse(String(row.expires_at ?? "")) > now()) return 0;
  return new Set(missing.map((source) => source.label)).size;
}

export type LibraryImportOptions = {
  /** At most this many pictures in flight (default 3). */
  concurrency?: number;
  /** No new picture starts once this much time has passed (default 150 s); pictures already in flight finish. */
  budgetMs?: number;
  now?: () => number;
  /**
   * #4607 D2 — a HARD answer deadline: at `budgetMs` the call answers with what is
   * done, while copies already running carry on (see `finished`); none start after it.
   */
  hardDeadline?: boolean;
};
export type LibraryImportResult = {
  items: ImportedLibraryItem[];
  not_started: number;
  /** Copies still running when the answer was given (hard deadline only). */
  in_flight: number;
  /** Resolves (never rejects) when every started copy has ended. */
  finished: Promise<void>;
};

export const LIBRARY_IMPORT_CONCURRENCY = 3;
export const LIBRARY_IMPORT_BUDGET_MS = 150_000;

/**
 * Every source, each once, at most `concurrency` at a time, until the time
 * budget runs out (#4607). The answer follows Core's order, not the order the
 * copies finished in, so the hero pick stays the same. A picture that can't
 * come in is skipped (observed), never thrown; sources the budget left out are
 * counted in `not_started` (always the tail of the list: sources start in order).
 */
export async function importBrandLibrary(
  scoped: PayloadRequest,
  tenantId: string,
  sources: readonly LibrarySource[],
  deps: BrandLibraryDeps,
  opts: LibraryImportOptions = {},
): Promise<LibraryImportResult> {
  const list = sources.slice(0, MAX_LIBRARY_SOURCES);
  const concurrency = Math.max(1, Math.floor(opts.concurrency ?? LIBRARY_IMPORT_CONCURRENCY));
  const budgetMs = opts.budgetMs ?? LIBRARY_IMPORT_BUDGET_MS;
  const now = opts.now ?? Date.now;
  const start = now();
  const results: (string | null)[] = new Array(list.length).fill(null);
  const inRun = new Map<string, Promise<string | null>>();
  const settled = new Map<string, "dedup" | "unreadable">();
  let next = 0;
  let stopped = false;
  const worker = async (): Promise<void> => {
    while (!stopped && next < list.length && now() - start < budgetMs) {
      const index = next;
      next += 1;
      try {
        // Each copy gets its own request: the media pipeline sets flags on the
        // request's context (and Payload a transaction id on the request) for
        // the length of one copy, so copies in flight together never share them.
        const one = await importOne(ownRequest(scoped), tenantId, list[index]!, deps, inRun);
        results[index] = one.id;
        if (one.unreadable) settled.set(list[index]!.label, "unreadable");
        else if (one.id) settled.set(list[index]!.label, "dedup");
      } catch (error) {
        observe("library_import->failed", "SERVICE_TEMPORARILY_UNAVAILABLE");
        // #4607 D4 — the class only (never a message, path or id), so a background failure can be diagnosed.
        console.error("[library-import] copy failed", JSON.stringify(copyFailureClass(error)));
      }
      finishedCount += 1;
    }
  };
  let finishedCount = 0;
  const workers = Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, worker)).then(() => recordSettled(scoped, tenantId, list, settled, now));
  let answeredEarly = false;
  if (opts.hardDeadline) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<"deadline">((resolve) => { timer = setTimeout(() => resolve("deadline"), Math.max(0, budgetMs)); });
    answeredEarly = (await Promise.race([workers.then(() => "done" as const), deadline])) === "deadline";
    if (timer) clearTimeout(timer);
    // Nothing starts after the deadline; copies already running finish on their own.
    if (answeredEarly) stopped = true;
  } else {
    await workers;
  }
  const notStarted = list.length - next;
  const inFlight = next - finishedCount;
  if (notStarted > 0) observe("library_import->budget_reached", "SERVICE_TEMPORARILY_UNAVAILABLE", "compose.brand_library_budget");
  const items: ImportedLibraryItem[] = [];
  results.forEach((mediaId, index) => {
    if (mediaId && !items.some((item) => item.mediaId === mediaId)) items.push({ kind: list[index]!.kind, mediaId });
  });
  return { items, not_started: notStarted, in_flight: answeredEarly ? inFlight : 0, finished: workers };
}

/** The error's class name and (Postgres-shaped) code only: no message, path, id or other value. */
function copyFailureClass(error: unknown): { error_class: string; pg_code: string | null } {
  const name = (error as { constructor?: { name?: unknown } } | null)?.constructor?.name;
  const code = (error as { code?: unknown } | null)?.code;
  return {
    error_class: typeof name === "string" && /^[A-Za-z0-9_]{1,60}$/.test(name) ? name : "unknown",
    pg_code: typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : null,
  };
}

function ownRequest(req: PayloadRequest): PayloadRequest {
  return { ...req, transactionID: undefined, context: { ...req.context } } as PayloadRequest;
}

/**
 * #4607 — what compose copies before answering: at most ONE source, the one
 * the hero would take (the first brand cover, else the first flyer, the same
 * order as libraryHeroPicture). Everything else comes in after the answer.
 */
export function splitLibrarySources(sources: readonly LibrarySource[]): { now: LibrarySource[]; later: LibrarySource[] } {
  const list = sources.slice(0, MAX_LIBRARY_SOURCES);
  const heroIndex = list.findIndex((source) => source.kind === "brand_cover") >= 0
    ? list.findIndex((source) => source.kind === "brand_cover")
    : list.findIndex((source) => source.kind === "event_flyer");
  if (heroIndex < 0) return { now: [], later: list };
  return { now: [list[heroIndex]!], later: list.filter((_, index) => index !== heroIndex) };
}

/** Runs a task after the response has gone (Next's `after()` in the endpoint; a recorder in tests). */
export type ScheduleAfterResponse = (task: () => Promise<void>) => void;

export type BackgroundLibraryDeps = {
  library: BrandLibraryDeps;
  schedule: ScheduleAfterResponse;
  now?: () => number;
  /** A library-import claim this request already holds and hands over (the photo import endpoint). */
  heldClaim?: SiteClaim;
  budgetMs?: number;
  /** Copies the answered request left running: the task waits for them first, so the claim covers them too (#4607 D2). */
  waitFor?: Promise<void>;
};

/**
 * #4607 — the library import, after the response. One per site at a time:
 * the `library-import:<tenant>` claim is taken first (or handed over), and a
 * live claim means an import is already running, so nothing is scheduled. The
 * task runs on its own request (no transaction of the answered request) with
 * the same signed authority, and gives the claim back when it ends. Never
 * throws to the caller.
 */
export async function startLibraryImportInBackground(
  scoped: PayloadRequest,
  tenantId: string,
  siteId: string,
  sources: readonly LibrarySource[],
  deps: BackgroundLibraryDeps,
): Promise<{ scheduled: boolean }> {
  let claim: SiteClaim | null = deps.heldClaim ?? null;
  let releaseSiteWork: ((req: PayloadRequest, held: SiteClaim) => Promise<void>) | null = null;
  try {
    // Loaded on use, like the cover reader below: the claim ledger pulls in the design-pass module.
    const claims = await import("./siteClaims");
    releaseSiteWork = claims.releaseSiteWork;
    const { claimSiteWork, libraryImportClaimKey, LIBRARY_IMPORT_CLAIM_TTL_MS } = claims;
    if (sources.length === 0 && !deps.waitFor) {
      if (claim) await releaseSiteWork(scoped, claim);
      return { scheduled: false };
    }
    if (!claim) claim = await claimSiteWork(scoped, libraryImportClaimKey(tenantId), LIBRARY_IMPORT_CLAIM_TTL_MS, "library_import", siteId, deps.now);
    if (!claim) {
      observe("library_import->already_running", "OPERATION_IN_PROGRESS", "compose.brand_library_background");
      return { scheduled: false };
    }
    const held = claim;
    const background = backgroundRequest(scoped, tenantId);
    const list = [...sources];
    deps.schedule(async () => {
      try {
        if (deps.waitFor) await deps.waitFor;
        if (list.length > 0) await importBrandLibrary(background, tenantId, list, deps.library, { concurrency: LIBRARY_IMPORT_CONCURRENCY, budgetMs: deps.budgetMs ?? LIBRARY_IMPORT_BUDGET_MS, now: deps.now });
        observe("library_import->background_done", null, "compose.brand_library_background");
      } catch {
        observe("library_import->background_failed", "SERVICE_TEMPORARILY_UNAVAILABLE", "compose.brand_library_background");
      } finally {
        await claims.releaseSiteWork(background, held);
      }
    });
    return { scheduled: true };
  } catch {
    // Claiming or scheduling failed: nothing runs in the background, so the claim goes back now.
    // #4607 — copies the answered request left running still hold the site: the claim goes back when they end (or expires).
    if (claim && releaseSiteWork) {
      const give = releaseSiteWork;
      const held = claim;
      if (deps.waitFor) void deps.waitFor.then(() => give(scoped, held), () => give(scoped, held));
      else await give(scoped, held);
    }
    observe("library_import->not_scheduled", "SERVICE_TEMPORARILY_UNAVAILABLE", "compose.brand_library_background");
    return { scheduled: false };
  }
}

/** A fresh local request for work after the response: the same signed authority, no transaction of the answered request. */
function backgroundRequest(scoped: PayloadRequest, tenantId: string): PayloadRequest {
  return {
    ...scoped,
    transactionID: undefined,
    context: { ...scoped.context, minglaSignedCore: true, minglaInternalTenantId: tenantId },
  } as PayloadRequest;
}

/** The hero's picture from the library: the brand cover still, else the first flyer still. */
export function libraryHeroPicture(items: readonly ImportedLibraryItem[]): string | null {
  return items.find((item) => item.kind === "brand_cover")?.mediaId ?? items.find((item) => item.kind === "event_flyer")?.mediaId ?? null;
}

export function defaultBrandLibraryDeps(): BrandLibraryDeps {
  return {
    async fetchCover(path) {
      const { storageCoverRenditionDeps } = await import("./artifactBuilder");
      return storageCoverRenditionDeps().fetchCover(path);
    },
    fetchStill: streamStillFetcher(videoCdnHosts()),
  };
}

function observe(transition: string, code: string | null, metric = "compose.brand_library_skipped"): void {
  emitCmsObservation({
    event: "mingla_sites_state",
    metric,
    request_id: crypto.randomUUID(),
    operation_id: null,
    site_id: null,
    publication_id: null,
    direction: "core_to_cms",
    route: "/api/internal/library-import",
    state_transition: transition,
    latency_ms: 0,
    retry_count: 0,
    safe_error_code: code,
    status_code: null,
    version: "sites-v1",
  });
}
