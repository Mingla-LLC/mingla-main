/*
 * #4607 (addendum A1) — a deleted media row with nothing in storage (the
 * repeated upload existingReadyCopy tombstones: no kind, no manifest, no
 * approved key) is purged by the retention sweep without calling
 * mediaStorageObjects: nothing is deleted, only recovery_until is cleared, and
 * the rows after it are still purged. A real deleted photo is unchanged.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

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
  writeObject: async () => undefined,
  presignedQuarantinePut: async () => ({ url: "https://upload.invalid", headers: {} }),
  listObjects: async () => [],
}));

import { mediaStorageObjects, runRetentionSweep } from "./mediaPipeline";

const TENANT_ID = "00000000-0000-4000-8000-000000004607";
const SITE_ID = "00000000-0000-4000-8000-000000004608";
const DUPLICATE_ID = "00000000-0000-4000-8000-000000004609";
const PHOTO_ID = "00000000-0000-4000-8000-00000000460a";
const SOURCE_DIGEST = "a".repeat(64);
const DIGEST = "b".repeat(64);
const WIDTHS = [320, 640, 960, 1440, 1920] as const;
const EXPIRED = "2020-01-01T00:00:00.000Z";

/** existingReadyCopy's tombstone, once its recovery date has passed. */
const duplicateRow = (overrides: Record<string, unknown> = {}) => ({
  id: DUPLICATE_ID,
  tenant: TENANT_ID,
  state: "TOMBSTONED",
  kind: null,
  quarantine_key: null,
  quarantine_delete_by: null,
  approved_master_key: null,
  rendition_manifest: null,
  tombstoned_at: EXPIRED,
  recovery_until: EXPIRED,
  ...overrides,
});

/** A processed photo a host deleted whose 30 days have run out. */
function photoRow() {
  const base = `approved/${SITE_ID}/${PHOTO_ID}/${SOURCE_DIGEST}`;
  return {
    id: PHOTO_ID,
    tenant: TENANT_ID,
    state: "TOMBSTONED",
    kind: "image",
    quarantine_key: null,
    quarantine_delete_by: null,
    approved_master_key: `${base}/master.webp`,
    recovery_until: EXPIRED,
    rendition_manifest: {
      version: 1,
      master: { key: `${base}/master.webp`, digest: DIGEST, bytes: 10 },
      renditions: WIDTHS.map((width) => ({
        target_width: width,
        width,
        key: `${base}/${width}.webp`,
        digest: DIGEST,
        bytes: 10,
      })),
    },
  };
}

function requestFor(docs: Array<Record<string, unknown>>) {
  const updates: Array<{ id: unknown; data: Record<string, unknown> }> = [];
  const request = {
    payload: {
      find: async (input: { collection: string }) => {
        if (input.collection === "media") return { docs };
        if (input.collection === "publication-jobs") return { docs: [] };
        throw new Error("UNEXPECTED_COLLECTION");
      },
      update: async (input: { id: unknown; data: Record<string, unknown> }) => {
        updates.push({ id: input.id, data: input.data });
        return input;
      },
    },
  };
  return { request, updates };
}

const PURGE_WRITE = {
  approved_master_key: null,
  rendition_manifest: null,
  recovery_until: null,
};

beforeEach(() => {
  storage.objects.clear();
  storage.deletes = [];
});

describe("#4607 retention sweep over a deleted row with nothing stored", () => {
  it("the duplicate-upload row would make mediaStorageObjects throw (the A1 failure)", () => {
    expect(() => mediaStorageObjects(duplicateRow(), TENANT_ID, SITE_ID, DUPLICATE_ID))
      .toThrow("VALIDATION_FAILED");
  });

  it("does not throw, deletes nothing and only clears recovery_until", async () => {
    const { request, updates } = requestFor([duplicateRow()]);
    const result = await runRetentionSweep(request as never, SITE_ID, TENANT_ID, []);
    expect(storage.deletes).toEqual([]);
    expect(updates).toEqual([{ id: DUPLICATE_ID, data: PURGE_WRITE }]);
    expect(result.purged_media).toBe(1);
  });

  it("an empty-string approved key is the same nothing-stored row", async () => {
    const { request, updates } = requestFor([duplicateRow({ approved_master_key: "" })]);
    await runRetentionSweep(request as never, SITE_ID, TENANT_ID, []);
    expect(storage.deletes).toEqual([]);
    expect(updates).toEqual([{ id: DUPLICATE_ID, data: PURGE_WRITE }]);
  });

  it("a duplicate still inside its recovery window is left alone", async () => {
    const { request, updates } = requestFor([duplicateRow({ recovery_until: "2099-01-01T00:00:00.000Z" })]);
    await runRetentionSweep(request as never, SITE_ID, TENANT_ID, []);
    expect(storage.deletes).toEqual([]);
    expect(updates).toEqual([]);
  });

  it("a real deleted photo is purged exactly as before, and a duplicate ahead of it no longer stops it", async () => {
    const photo = photoRow();
    const objects = mediaStorageObjects(photo, TENANT_ID, SITE_ID, PHOTO_ID);
    expect(objects).toHaveLength(1 + WIDTHS.length);
    const { request, updates } = requestFor([duplicateRow(), photo]);
    const result = await runRetentionSweep(request as never, SITE_ID, TENANT_ID, []);
    expect(storage.deletes).toEqual(
      objects.flatMap((object) => [
        `approved-bucket:${object.approvedKey}`,
        `recovery-bucket:${object.recoveryKey}`,
      ]),
    );
    expect(updates).toEqual([
      { id: DUPLICATE_ID, data: PURGE_WRITE },
      { id: PHOTO_ID, data: PURGE_WRITE },
    ]);
    expect(result.purged_media).toBe(2);
  });

  it("a deleted photo that lost only its manifest still fails closed (approved key left)", async () => {
    const { request, updates } = requestFor([{ ...photoRow(), rendition_manifest: null }]);
    await expect(runRetentionSweep(request as never, SITE_ID, TENANT_ID, []))
      .rejects.toThrow("VALIDATION_FAILED");
    expect(storage.deletes).toEqual([]);
    expect(updates).toEqual([]);
  });
});
