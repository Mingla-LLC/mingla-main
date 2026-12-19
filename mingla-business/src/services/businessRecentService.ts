import { deriveLiveStatusFromWindow } from "../utils/eventLifecycle";
import { newUuid } from "../lib/secureId";
import { businessRecentDestination } from "../utils/routeForEventRow";
import {
  mergeRecentPointers,
  promoteBusinessRecentPointers,
} from "../utils/businessRecentPointerMerge";
import recentStorage from "./businessRecentStorage";
import { enqueueBusinessRecentCacheMutation } from "./businessRecentCacheQueue";
import type {
  BusinessRecentEntityType,
  BusinessRecentMetrics,
  BusinessRecentPointer,
} from "../store/businessRecentStore";
import {
  emitBusinessRecentPresentation,
  subscribeBusinessRecentPresentation,
  type BusinessRecentPresentationMutation,
} from "./businessRecentPresentationBus";

export { clearBusinessRecentCachedUser } from "./businessRecentCacheAdmin";
export {
  subscribeBusinessRecentPresentation,
  type BusinessRecentPresentationMutation,
};

const recentSupabase = (): typeof import("./supabase").supabase => {
  // Detail routes may register their Recent writer without instantiating the
  // auth client; the client is needed only when a Recent RPC actually runs.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { supabase } = require("./supabase") as typeof import("./supabase");
  return supabase;
};

export interface BusinessRecentIndexRow {
  pointerId: string;
  entityType: BusinessRecentEntityType;
  entityId: string;
  lastOpenedAt: string;
  lifecycleStatus: string | null;
  rawStatus: string | null;
  startsAt: string | null;
  endsAt: string | null;
  endedAt: string | null;
}

export const canonicalBusinessRecentLifecycle = (
  row: Omit<BusinessRecentIndexRow, "lifecycleStatus">,
): string | null => {
  if (row.entityType === "venue") return row.rawStatus;
  if (row.entityType === "trip") return row.rawStatus;
  // issue #4677 C — reads the END (endsAt), not a start+24h window.
  return deriveLiveStatusFromWindow({
    status: row.rawStatus,
    endedAt: row.endedAt,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
  });
};

const isLiveIndex = (row: BusinessRecentIndexRow): boolean =>
  row.lifecycleStatus === "live";
export const orderBusinessRecentIndex = (
  rows: BusinessRecentIndexRow[],
): BusinessRecentIndexRow[] =>
  [...rows].sort((a, b) => {
    const live = Number(isLiveIndex(b)) - Number(isLiveIndex(a));
    if (live !== 0) return live;
    const opened = Date.parse(b.lastOpenedAt) - Date.parse(a.lastOpenedAt);
    return opened !== 0 ? opened : b.pointerId.localeCompare(a.pointerId);
  });
export const orderBusinessRecentPointers = (
  pointers: BusinessRecentPointer[],
  indexRows: BusinessRecentIndexRow[],
): BusinessRecentPointer[] => {
  const index = new Map(
    indexRows.map((row) => [`${row.entityType}:${row.entityId}`, row]),
  );
  return [...pointers].sort((a, b) => {
    const ai = index.get(`${a.entityType}:${a.entityId}`);
    const bi = index.get(`${b.entityType}:${b.entityId}`);
    const live =
      Number(bi !== undefined && isLiveIndex(bi)) -
      Number(ai !== undefined && isLiveIndex(ai));
    if (live !== 0) return live;
    const opened = Date.parse(b.lastOpenedAt) - Date.parse(a.lastOpenedAt);
    if (opened !== 0) return opened;
    return (bi?.pointerId ?? `${b.entityType}:${b.entityId}`).localeCompare(
      ai?.pointerId ?? `${a.entityType}:${a.entityId}`,
    );
  });
};

export const retainAuthoritativeBusinessRecentPointers = (
  pointers: BusinessRecentPointer[],
  indexRows: BusinessRecentIndexRow[],
  restorableLocalDraftKeys?: ReadonlySet<string> | null,
): BusinessRecentPointer[] => {
  const authoritative = new Set(
    indexRows.map((row) => `${row.entityType}:${row.entityId}`),
  );
  return pointers.filter((pointer) => {
    const key = `${pointer.entityType}:${pointer.entityId}`;
    if (authoritative.has(key) || pointer.pendingSync) return true;
    if (!pointer.localDraft) return false;
    // Existing callers that do not own local-draft truth retain the legacy
    // behavior. Home passes null while the draft store is hydrating (hide all
    // client-only pointers) and an authoritative key set afterwards.
    return (
      restorableLocalDraftKeys === undefined ||
      restorableLocalDraftKeys?.has(key) === true
    );
  });
};

interface IndexRpcRow {
  pointer_id: string;
  entity_type: BusinessRecentEntityType;
  entity_id: string;
  last_opened_at: string;
  raw_status: string | null;
  starts_at: string | null;
  ends_at: string | null;
  ended_at: string | null;
}

interface HydrateResponse {
  items: {
    entityType: BusinessRecentEntityType;
    entityId: string;
    lastOpenedAt: string;
    title: string;
    coverUrl: string | null;
    coverPosterUrl: string | null;
    coverType: "image" | "video" | "gif" | null;
    status: string | null;
    startsAt: string | null;
    endsAt: string | null;
    metrics?: unknown;
  }[];
  omitted: { entityType: BusinessRecentEntityType; entityId: string }[];
}

// Issue #3827 — the key factory lives in a keyless module so trip mutations can
// invalidate Recent without importing this service graph.
export { businessRecentKeys } from "./businessRecentKeys";

const CACHE_MANIFEST_KEY = "business-recent-cache-manifest-v1";
const cacheKey = (scope: string): string => `business-recent-cache-v1:${scope}`;
const writeBusinessRecentCache = async (
  scope: string,
  pointers: BusinessRecentPointer[],
): Promise<void> => {
  const storage = recentStorage();
  const manifestRaw = await storage.getItem(CACHE_MANIFEST_KEY);
  const manifest: string[] =
    manifestRaw === null ? [] : JSON.parse(manifestRaw);
  const nextManifest = Array.from(new Set([...manifest, scope]));
  await storage.multiSet([
    [cacheKey(scope), JSON.stringify(pointers.slice(0, 200))],
    [CACHE_MANIFEST_KEY, JSON.stringify(nextManifest)],
  ]);
};

export async function loadBusinessRecentCache(
  scope: string,
): Promise<BusinessRecentPointer[]> {
  const raw = await recentStorage().getItem(cacheKey(scope));
  if (raw === null) return [];
  const parsed: unknown = JSON.parse(raw);
  return Array.isArray(parsed)
    ? (parsed as BusinessRecentPointer[]).slice(0, 200)
    : [];
}

export async function saveBusinessRecentCache(
  scope: string,
  pointers: BusinessRecentPointer[],
): Promise<void> {
  await enqueueBusinessRecentCacheMutation(() =>
    writeBusinessRecentCache(scope, pointers),
  );
}

export async function upsertBusinessRecentPresentationCache(
  scope: string,
  pointer: BusinessRecentPointer,
): Promise<void> {
  emitBusinessRecentPresentation({ kind: "upsert", scope, pointer });
  await enqueueBusinessRecentCacheMutation(async () => {
    const existing = await loadBusinessRecentCache(scope);
    await writeBusinessRecentCache(
      scope,
      mergeRecentPointers(existing, [pointer]),
    );
  });
}

export async function removeBusinessRecentPresentationCache(
  scope: string,
  entityType: BusinessRecentEntityType,
  entityId: string,
): Promise<void> {
  emitBusinessRecentPresentation({
    kind: "remove",
    scope,
    entityType,
    entityId,
  });
  await enqueueBusinessRecentCacheMutation(async () => {
    const existing = await loadBusinessRecentCache(scope);
    await writeBusinessRecentCache(
      scope,
      existing.filter(
        (pointer) =>
          pointer.entityType !== entityType || pointer.entityId !== entityId,
      ),
    );
  });
}

export async function promoteBusinessRecentPresentationCache(input: {
  scope: string;
  entityType: BusinessRecentEntityType;
  localId: string;
  serverId: string;
  operationId: string;
}): Promise<void> {
  emitBusinessRecentPresentation({ kind: "promote", ...input });
  await enqueueBusinessRecentCacheMutation(async () => {
    const existing = await loadBusinessRecentCache(input.scope);
    const promoted = promoteBusinessRecentPointers(existing, input);
    if (promoted === existing) return;
    await writeBusinessRecentCache(input.scope, promoted);
  });
}

export async function clearBusinessRecentCachedScope(
  scope: string,
): Promise<void> {
  emitBusinessRecentPresentation({ kind: "clear", scope });
  await enqueueBusinessRecentCacheMutation(async () => {
    const storage = recentStorage();
    const manifestRaw = await storage.getItem(CACHE_MANIFEST_KEY);
    const manifest: string[] =
      manifestRaw === null ? [] : JSON.parse(manifestRaw);
    await storage.multiRemove([cacheKey(scope)]);
    await storage.setItem(
      CACHE_MANIFEST_KEY,
      JSON.stringify(manifest.filter((entry) => entry !== scope)),
    );
  });
}

let fallbackOperationSequence = 0;

export function newRecentOperationId(): string {
  // #4656 — the secure id comes from the one owner. A Recent write is a
  // best-effort pointer, so with no secure source it keeps its existing
  // collision-bounded clock + sequence id (never Math.random).
  try {
    return newUuid();
  } catch {
    // fall through to the bounded local id below
  }
  fallbackOperationSequence = (fallbackOperationSequence + 1) & 0xffff;
  const clock = Date.now().toString(16).padStart(12, "0").slice(-12);
  const sequence = fallbackOperationSequence.toString(16).padStart(4, "0");
  console.warn(
    "[Recent] secure random unavailable; using a collision-bounded local UUID fallback.",
  );
  return `${clock.slice(0, 8)}-${clock.slice(8)}-4${sequence.slice(1)}-8${sequence.slice(1)}-${clock}${sequence}`.slice(
    0,
    36,
  );
}

export async function recordBusinessRecentOpen(input: {
  brandId: string;
  entityType: BusinessRecentEntityType;
  entityId: string;
  openedAt: string;
  operationId: string;
}): Promise<{ acceptedOpenedAt: string; retained: boolean }> {
  const { data, error } = await recentSupabase().rpc("biz_record_recent_entity_open", {
    p_brand_id: input.brandId,
    p_entity_type: input.entityType,
    p_entity_id: input.entityId,
    p_opened_at: input.openedAt,
    p_operation_id: input.operationId,
  });
  if (error !== null) throw error;
  if (data === null || typeof data !== "object") {
    throw new Error("Recent open was not acknowledged.");
  }
  const result = data as { acceptedOpenedAt?: unknown; retained?: unknown };
  if (
    typeof result.acceptedOpenedAt !== "string" ||
    typeof result.retained !== "boolean"
  ) {
    throw new Error("Recent open returned an invalid acknowledgement.");
  }
  return {
    acceptedOpenedAt: result.acceptedOpenedAt,
    retained: result.retained,
  };
}

export async function listBusinessRecentIndex(
  brandId: string,
): Promise<BusinessRecentIndexRow[]> {
  const { data, error } = await recentSupabase().rpc("biz_list_recent_entity_index", {
    p_brand_id: brandId,
  });
  if (error !== null) throw error;
  return ((data ?? []) as IndexRpcRow[]).map((row) => {
    const raw = {
      pointerId: row.pointer_id,
      entityType: row.entity_type,
      entityId: row.entity_id,
      lastOpenedAt: row.last_opened_at,
      rawStatus: row.raw_status,
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      endedAt: row.ended_at,
    };
    return {
      ...raw,
      lifecycleStatus: canonicalBusinessRecentLifecycle(raw),
    };
  });
}

const finiteCount = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
const capacityOrNull = (value: unknown): number | null => {
  const n = finiteCount(value);
  return n !== null && n > 0 ? n : null;
};
const currencyOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

/**
 * #4928 — parses the server's `metrics` object tolerantly: anything missing,
 * of the wrong shape or for an item type that has none becomes null, so a bad
 * value shows no metric line instead of breaking the tile.
 */
export const parseBusinessRecentMetrics = (
  entityType: BusinessRecentEntityType,
  raw: unknown,
): BusinessRecentMetrics | null => {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const m = raw as Record<string, unknown>;
  if (entityType === "event") {
    const soldCount = finiteCount(m.soldCount);
    const revenueCents = finiteCount(m.revenueCents);
    if (soldCount === null || revenueCents === null) return null;
    return {
      kind: "event",
      soldCount,
      guestListCount: finiteCount(m.guestListCount) ?? 0,
      capacity: capacityOrNull(m.capacity),
      revenueCents,
      currency: currencyOrNull(m.currency),
    };
  }
  if (entityType === "rsvp") {
    const goingCount = finiteCount(m.goingCount);
    if (goingCount === null) return null;
    return {
      kind: "rsvp",
      goingCount,
      rsvpCapacity: capacityOrNull(m.rsvpCapacity),
    };
  }
  if (entityType === "experience") {
    const spotsSold = finiteCount(m.spotsSold);
    if (spotsSold === null) return null;
    return {
      kind: "experience",
      spotsSold,
      revenueCents: finiteCount(m.revenueCents) ?? 0,
      currency: currencyOrNull(m.currency),
    };
  }
  if (entityType === "trip") {
    const ticketsSoldCount = finiteCount(m.ticketsSoldCount);
    if (ticketsSoldCount === null) return null;
    return {
      kind: "trip",
      ticketsSoldCount,
      revenueCents: finiteCount(m.revenueCents) ?? 0,
      currency: currencyOrNull(m.currency),
    };
  }
  return null;
};

export async function hydrateBusinessRecent(
  brandId: string,
  refs: { entityType: BusinessRecentEntityType; entityId: string }[],
): Promise<{
  pointers: BusinessRecentPointer[];
  omitted: HydrateResponse["omitted"];
}> {
  if (refs.length > 25)
    throw new Error("Recent hydration is limited to 25 items.");
  const { data, error } = await recentSupabase().rpc("biz_hydrate_recent_entities", {
    p_brand_id: brandId,
    p_refs: refs,
  });
  if (error !== null) throw error;
  const payload = data as HydrateResponse | null;
  if (
    payload === null ||
    !Array.isArray(payload.items) ||
    !Array.isArray(payload.omitted)
  ) {
    throw new Error("Recent hydration returned an invalid response.");
  }
  return {
    pointers: payload.items.map(({ metrics, ...item }) => ({
      ...item,
      metrics: parseBusinessRecentMetrics(item.entityType, metrics),
      destination: businessRecentDestination(item.entityType, item.status),
      operationId: "server",
      pendingSync: false,
      localDraft: false,
    })),
    omitted: payload.omitted,
  };
}

export const recentErrorCategory = (
  error: unknown,
): "permission" | "entity-permission" | "network" | "unknown" => {
  const message = error instanceof Error ? error.message : String(error);
  if (/recent_entity_forbidden/i.test(message)) return "entity-permission";
  if (/recent_brand_forbidden|permission|row-level security/i.test(message))
    return "permission";
  if (/network|fetch|offline|timeout/i.test(message)) return "network";
  return "unknown";
};
