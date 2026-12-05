/*
 * #4607 addendum — tester chain test. The rows are never hand-built: each one
 * is produced by the real writers (existingReadyCopy, tombstoneMedia,
 * runRetentionSweep) against a stateful fake database, then fed, in the
 * inventory shape INVENTORY_SQL selects, to the backup's real buildReferenceMap.
 *   A1: the duplicate tombstone is swept without a throw or a delete, the rows
 *       after it are still purged, and the backup accepts the result.
 *   A2: a deleted photo purged after 30 days is accepted by the backup; a
 *       second sweep over it is a no-op.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileURLToPath } from "node:url";
import { sha256 } from "./crypto";

const storage = {
  objects: new Map<string, Uint8Array>(),
  deletes: [] as string[],
};

vi.mock("./config", () => ({
  cmsConfig: () => ({
    approvedBucket: "approved-bucket",
    recoveryBucket: "recovery-bucket",
    quarantineBucket: "quarantine-bucket",
    artifactBucket: "artifact-bucket",
  }),
}));
vi.mock("./gateway", () => ({
  readCoreRetentionProjection: async () => ({ protected_artifact_keys: [] }),
}));
vi.mock("./objectStore", () => ({
  deleteObject: async (bucket: string, key: string) => {
    storage.deletes.push(`${bucket}:${key}`);
    storage.objects.delete(`${bucket}:${key}`);
  },
  readObject: async (bucket: string, key: string) => {
    const value = storage.objects.get(`${bucket}:${key}`);
    if (!value) throw new Error("STORAGE_UNAVAILABLE");
    return value;
  },
  writeObject: async (bucket: string, key: string, bytes: Uint8Array) => {
    storage.objects.set(`${bucket}:${key}`, bytes);
  },
  presignedQuarantinePut: async () => ({ url: "https://upload.invalid", headers: {} }),
  listObjects: async () => [],
}));

import { existingReadyCopy, runRetentionSweep, tombstoneMedia } from "./mediaPipeline";

const TENANT_ID = "00000000-0000-4000-8000-0000000046a1";
const SITE_ID = "00000000-0000-4000-8000-0000000046a2";
const KEEP_ID = "00000000-0000-4000-8000-0000000046a3"; // the READY original
const DUP_ID = "00000000-0000-4000-8000-0000000046a4"; // the repeated upload
const PHOTO_ID = "00000000-0000-4000-8000-0000000046a5"; // a photo the host deletes
const LATER_ID = "00000000-0000-4000-8000-0000000046a6"; // expired photo after the dup
const SOURCE_DIGEST = "c".repeat(64);
const WIDTHS = [320, 640, 960, 1440, 1920] as const;
const BYTES = new TextEncoder().encode("tester-4607-object");
const DAY = 24 * 60 * 60_000;
const T0 = Date.parse("2026-12-05T12:00:00.000Z");

const backupPath = fileURLToPath(
  new URL("../../../scripts/sites/backup-sites-cms.mjs", import.meta.url),
);
type Backup = {
  buildReferenceMap: (
    inventory: unknown,
    siteId: string,
  ) => { references: Map<string, unknown> };
};
const loadBackup = () => import(/* @vite-ignore */ backupPath) as Promise<Backup>;

async function readyPhoto(id: string, kind: string | null = "image") {
  const digest = await sha256(BYTES);
  const base = `approved/${SITE_ID}/${id}/${SOURCE_DIGEST}`;
  const manifest = {
    version: 1,
    master: { key: `${base}/master.webp`, digest, bytes: BYTES.byteLength },
    renditions: WIDTHS.map((width) => ({
      target_width: width,
      width,
      key: `${base}/${width}.webp`,
      digest,
      bytes: BYTES.byteLength,
    })),
  };
  storage.objects.set(`approved-bucket:${manifest.master.key}`, BYTES);
  for (const r of manifest.renditions) storage.objects.set(`approved-bucket:${r.key}`, BYTES);
  return {
    id,
    tenant: TENANT_ID,
    state: "READY",
    kind,
    declared_mime: "image/jpeg",
    checksum: SOURCE_DIGEST,
    quarantine_key: null,
    quarantine_delete_by: null,
    approved_master_key: manifest.master.key,
    rendition_manifest: manifest,
    recovery_until: new Date(T0 + 30 * DAY).toISOString(),
    tombstoned_at: null,
  } as Record<string, unknown>;
}

/** A stateful stand-in for Payload: updates merge into the stored row. */
function database(rows: Array<Record<string, unknown>>) {
  const table = new Map(rows.map((row) => [String(row.id), { ...row }]));
  const updates: Array<{ id: string; data: Record<string, unknown> }> = [];
  const payload = {
    findByID: async (input: { id: string }) => ({ ...table.get(String(input.id)) }),
    find: async (input: { collection: string; where?: unknown }) => {
      if (input.collection === "media") {
        const where = JSON.stringify(input.where ?? {});
        // existingReadyCopy asks for a READY copy that is not this row.
        if (where.includes('"checksum"')) {
          return {
            docs: [...table.values()].filter((row) =>
              row.state === "READY" && row.checksum === SOURCE_DIGEST && row.id === KEEP_ID
            ),
          };
        }
        return { docs: [...table.values()].map((row) => ({ ...row })) };
      }
      return { docs: [] };
    },
    update: async (input: { id: string; data: Record<string, unknown> }) => {
      updates.push({ id: String(input.id), data: input.data });
      const next = { ...table.get(String(input.id)), ...input.data };
      table.set(String(input.id), next);
      return next;
    },
  };
  const request = {
    context: {},
    user: { id: "studio-user", tenantId: TENANT_ID, siteId: SITE_ID },
    payload,
  } as never;
  return { table, updates, request };
}

/** The row exactly as INVENTORY_SQL's json_build_object selects it. */
function inventoryRow(row: Record<string, unknown>) {
  return {
    tenant_id: TENANT_ID,
    media_id: String(row.id),
    state: row.state,
    kind: row.kind ?? null,
    quarantine_key: row.quarantine_key ?? null,
    approved_master_key: row.approved_master_key ?? null,
    rendition_manifest: row.rendition_manifest ?? null,
    recovery_until: row.recovery_until ?? null,
  };
}

function inventory(rows: Array<Record<string, unknown>>) {
  return {
    tenants: [{ tenant_id: TENANT_ID, site_id: SITE_ID, documents: rows.length }],
    media: rows.map(inventoryRow),
    publications: [],
    counts: { tenants: 1, documents: rows.length },
  };
}

const refsFor = (references: Map<string, unknown>, id: string) =>
  [...references.keys()].filter((key) => key.includes(id));

beforeEach(() => {
  storage.objects.clear();
  storage.deletes = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("#4607 tester: writer -> sweep -> backup chain", () => {
  it("A1: the real duplicate tombstone sweeps without a throw or a delete, later rows still purge, backup accepts it", async () => {
    const keep = await readyPhoto(KEEP_ID);
    const later = await readyPhoto(LATER_ID);
    const dup = {
      id: DUP_ID,
      tenant: TENANT_ID,
      state: "UPLOADING",
      kind: null,
      declared_mime: "image/jpeg",
      quarantine_key: `quarantine/${SITE_ID}/${DUP_ID}`,
      approved_master_key: null,
      rendition_manifest: null,
      recovery_until: null,
    };
    storage.objects.set(`quarantine-bucket:${dup.quarantine_key}`, BYTES);
    // Sweep order is createdAt: keep, dup, then a later photo that must still purge.
    const db = database([keep, dup, later]);

    // Real writer 1: the host deletes LATER (tombstoneMedia copies to recovery).
    await tombstoneMedia(db.request, LATER_ID);
    // Real writer 2: the repeated upload is tombstoned by existingReadyCopy.
    const existing = await existingReadyCopy(db.request, dup, SOURCE_DIGEST);
    expect(existing?.id).toBe(KEEP_ID);
    const dupRow = db.table.get(DUP_ID)!;
    expect(dupRow).toMatchObject({
      state: "TOMBSTONED",
      kind: null,
      quarantine_key: null,
      approved_master_key: null,
      rendition_manifest: null,
    });
    expect(typeof dupRow.recovery_until).toBe("string");

    // Backup before the sweep accepts the duplicate as written.
    const { buildReferenceMap } = await loadBackup();
    const before = buildReferenceMap(inventory([...db.table.values()]), SITE_ID);
    expect(refsFor(before.references, DUP_ID)).toEqual([]);

    // 31 days later both are past recovery_until.
    vi.setSystemTime(T0 + 31 * DAY);
    storage.deletes = [];
    db.updates.length = 0;
    const result = await runRetentionSweep(db.request, SITE_ID, TENANT_ID, []);

    // Duplicate: no delete names it, exactly one write, the purge write.
    expect(storage.deletes.filter((d) => d.includes(DUP_ID))).toEqual([]);
    expect(db.updates.filter((u) => u.id === DUP_ID).map((u) => u.data)).toEqual([
      { approved_master_key: null, rendition_manifest: null, recovery_until: null },
    ]);
    // LATER (after the duplicate) is still purged: 6 approved + 6 recovery.
    expect(storage.deletes.filter((d) => d.includes(LATER_ID))).toHaveLength(12);
    expect([...storage.objects.keys()].filter((k) => k.includes(LATER_ID))).toEqual([]);
    expect(db.table.get(LATER_ID)).toMatchObject({ rendition_manifest: null, recovery_until: null });
    // KEEP (READY) untouched.
    expect(storage.deletes.filter((d) => d.includes(KEEP_ID))).toEqual([]);
    expect(result).toMatchObject({ purged_media: 2 });

    // The next backup accepts every resulting row; KEEP still fully referenced.
    const after = buildReferenceMap(inventory([...db.table.values()]), SITE_ID);
    expect(refsFor(after.references, DUP_ID)).toEqual([]);
    expect(refsFor(after.references, LATER_ID)).toEqual([]);
    expect(refsFor(after.references, KEEP_ID)).toHaveLength(6);
  });

  it("A2: a real deleted photo purged after 30 days is accepted by the backup; a second sweep is a no-op", async () => {
    const photo = await readyPhoto(PHOTO_ID);
    const db = database([photo]);
    await tombstoneMedia(db.request, PHOTO_ID);
    const { buildReferenceMap } = await loadBackup();

    // Inside the 30 days: the sweep leaves it alone, the backup keeps all 12 references.
    vi.setSystemTime(T0 + 29 * DAY);
    await runRetentionSweep(db.request, SITE_ID, TENANT_ID, []);
    expect(storage.deletes).toEqual([]);
    const inWindow = buildReferenceMap(inventory([...db.table.values()]), SITE_ID);
    expect(refsFor(inWindow.references, PHOTO_ID)).toHaveLength(12);

    // After the 30 days: purge.
    vi.setSystemTime(T0 + 31 * DAY);
    db.updates.length = 0;
    await runRetentionSweep(db.request, SITE_ID, TENANT_ID, []);
    expect(storage.deletes).toHaveLength(12);
    const purged = db.table.get(PHOTO_ID)!;
    expect(purged).toMatchObject({
      state: "TOMBSTONED",
      kind: "image",
      approved_master_key: null,
      rendition_manifest: null,
      recovery_until: null,
    });
    const accepted = buildReferenceMap(inventory([...db.table.values()]), SITE_ID);
    expect(refsFor(accepted.references, PHOTO_ID)).toEqual([]);

    // Second sweep: mediaMayBePurged is false (recovery_until null): no throw, no write, no delete.
    storage.deletes = [];
    db.updates.length = 0;
    vi.setSystemTime(T0 + 400 * DAY);
    const second = await runRetentionSweep(db.request, SITE_ID, TENANT_ID, []);
    expect(storage.deletes).toEqual([]);
    expect(db.updates).toEqual([]);
    expect(second).toMatchObject({ purged_media: 0 });
  });

  it("narrowness: a deleted photo whose manifest is gone but recovery date is set still fails the backup (kind set)", async () => {
    const { buildReferenceMap } = await loadBackup();
    const row = {
      id: PHOTO_ID,
      state: "TOMBSTONED",
      kind: "image",
      quarantine_key: null,
      approved_master_key: null,
      rendition_manifest: null,
      recovery_until: new Date(T0 + 10 * DAY).toISOString(),
    };
    expect(() => buildReferenceMap(inventory([row]), SITE_ID)).toThrow(/DATABASE_INVENTORY/);
  });
});
