// #4607 tester (L3): the duplicate-upload skip must never swallow a row that
// owns storage objects, must never bypass the tenant/site scope checks, and the
// printed failure line must never carry a key, digest or payload.
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildReferenceMap,
  isTombstoneWithNothingStored,
} from "../backup-sites-cms.mjs";
import { SitesOpsError, safeCliFailureLine } from "../lib/sites-ops.mjs";

const TENANT = "10000000-0000-4000-8000-00000000a607";
const SITE = "20000000-0000-4000-8000-00000000a607";
const OTHER_TENANT = "10000000-0000-4000-8000-00000000b607";
const MEDIA = "30000000-0000-4000-8000-00000000a607";
const HASH = "c".repeat(64);
const DIGEST = "d".repeat(64);
const approved = (name) => `approved/${SITE}/${MEDIA}/${HASH}/${name}`;
const recovery = (name) => `recovery/${TENANT}/${SITE}/${MEDIA}/${HASH}/${name}`;
const MASTER = approved("master.webp");

const inventory = (media) => ({
  tenants: [{ tenant_id: TENANT, site_id: SITE, documents: 1 }],
  media,
  publications: [],
});
const imageManifest = () => ({
  version: 1,
  master: { key: MASTER, digest: DIGEST, bytes: 100 },
  renditions: [320, 640].map((width) => ({
    key: approved(`${width}.webp`),
    digest: DIGEST,
    bytes: width,
    target_width: width,
  })),
});
const duplicate = (overrides = {}) => ({
  tenant_id: TENANT,
  media_id: MEDIA,
  state: "TOMBSTONED",
  kind: null,
  quarantine_key: null,
  approved_master_key: null,
  rendition_manifest: null,
  // existingReadyCopy stamps the recovery date "now" (#4607 addendum).
  recovery_until: "2026-12-05T01:12:58.000Z",
  ...overrides,
});
const refKeys = (result) => [...result.references.keys()].sort();

test("#4607 tester: a legacy (pre-kind column) deleted photo with objects is still fully backed up", () => {
  // The kind column was added without a backfill (#2829 W6), so photos
  // processed before 2026-10-25 carry kind=null. A deleted one keeps its
  // manifest and approved key; it must never match the duplicate skip.
  for (const kind of [null, undefined]) {
    const row = duplicate({
      kind,
      approved_master_key: MASTER,
      rendition_manifest: imageManifest(),
    });
    if (kind === undefined) delete row.kind;
    assert.equal(isTombstoneWithNothingStored(row), false);
    const result = buildReferenceMap(inventory([row]), SITE);
    assert.deepEqual(refKeys(result), [
      `sites-media-approved/${approved("320.webp")}`,
      `sites-media-approved/${approved("640.webp")}`,
      `sites-media-approved/${MASTER}`,
      `sites-media-recovery/${recovery("320.webp")}`,
      `sites-media-recovery/${recovery("640.webp")}`,
      `sites-media-recovery/${recovery("master.webp")}`,
    ]);
    for (const reference of result.references.values()) {
      assert.equal(reference.state, "media:TOMBSTONED");
      assert.equal(reference.optional_presence, false);
    }
  }
});

test("#4607 tester: a tombstone that still holds a quarantine object keeps its (required) reference path", () => {
  const row = duplicate({ quarantine_key: `quarantine/${SITE}/${MEDIA}/x` });
  assert.equal(isTombstoneWithNothingStored(row), false);
  assert.throws(() => buildReferenceMap(inventory([row]), SITE), (error) =>
    error instanceof SitesOpsError && error.code === "DATABASE_INVENTORY_INVALID" &&
    error.details.rule === "READY_WITHOUT_MANIFEST");
});

test("#4607 tester: falsy-but-present values never count as empty (fail closed)", () => {
  const cases = [
    { kind: "" },
    { kind: 0 },
    { kind: false },
    { kind: "image" },
    { kind: "file_video" },
    { rendition_manifest: false },
    { rendition_manifest: 0 },
    { rendition_manifest: "" },
    { rendition_manifest: {} },
    { rendition_manifest: [] },
    { approved_master_key: " " },
    { approved_master_key: 0 },
    { approved_master_key: false },
    { quarantine_key: " " },
    { quarantine_key: 0 },
    { quarantine_key: false },
    // A processed row is only the purged shape when its recovery date is null.
    { kind: "image", recovery_until: "" },
    { kind: "image", recovery_until: 0 },
    { kind: "image", recovery_until: false },
  ];
  for (const change of cases) {
    const row = duplicate(change);
    assert.equal(isTombstoneWithNothingStored(row), false, JSON.stringify(change));
    assert.throws(() => buildReferenceMap(inventory([row]), SITE), SitesOpsError, JSON.stringify(change));
  }
  // The state enum is exact; a mis-cased state is never the duplicate shape.
  for (const state of ["tombstoned", " TOMBSTONED", "READY", "UPLOADING"]) {
    assert.equal(isTombstoneWithNothingStored(duplicate({ state })), false, state);
  }
  assert.equal(isTombstoneWithNothingStored(null), false);
  assert.equal(isTombstoneWithNothingStored(undefined), false);
});

test("#4607 tester: the skip never bypasses tenant scope or the media id check", () => {
  // A duplicate tombstone in a tenant the inventory does not know still fails.
  assert.throws(
    () => buildReferenceMap(inventory([duplicate({ tenant_id: OTHER_TENANT })]), SITE),
    (error) => error instanceof SitesOpsError && error.code === "DATABASE_SITE_SCOPE_MISMATCH",
  );
  // A duplicate tombstone with a malformed id still fails, named by rule.
  assert.throws(
    () => buildReferenceMap(inventory([duplicate({ media_id: "../../etc" })]), SITE),
    (error) => {
      assert.equal(error.code, "DATABASE_INVENTORY_INVALID");
      assert.deepEqual(error.details, { rule: "MEDIA_ID_NOT_UUID", row: "media", id: null, field: null });
      assert.equal(
        safeCliFailureLine(error),
        "SITES_OPS_ERROR code=DATABASE_INVENTORY_INVALID rule=MEDIA_ID_NOT_UUID row=media\n",
      );
      return true;
    },
  );
});

test("#4607 tester: a duplicate tombstone does not hide a later bad row", () => {
  const bad = duplicate({
    media_id: "30000000-0000-4000-8000-00000000c607",
    state: "READY",
    kind: "image",
  });
  assert.throws(
    () => buildReferenceMap(inventory([duplicate(), bad]), SITE),
    (error) => {
      assert.deepEqual(error.details, {
        rule: "READY_WITHOUT_MANIFEST",
        row: "media",
        id: "30000000-0000-4000-8000-00000000c607",
        field: null,
      });
      return true;
    },
  );
});

test("#4607 tester: a rejection from a real conflicting row prints no key, digest or byte count", () => {
  const first = duplicate({
    media_id: "30000000-0000-4000-8000-00000000d607",
    state: "READY",
    kind: "image",
    approved_master_key: MASTER,
    rendition_manifest: imageManifest(),
  });
  const conflicting = duplicate({
    state: "READY",
    kind: "image",
    approved_master_key: MASTER,
    rendition_manifest: { ...imageManifest(), master: { key: MASTER, digest: "e".repeat(64), bytes: 100 } },
  });
  let caught;
  try {
    buildReferenceMap(inventory([first, conflicting]), SITE);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof SitesOpsError);
  const line = safeCliFailureLine(caught);
  assert.equal(
    line,
    `SITES_OPS_ERROR code=DATABASE_INVENTORY_CONFLICT rule=REF_CONFLICT row=media id=${MEDIA} field=master\n`,
  );
  for (const secret of [MASTER, DIGEST, "e".repeat(64), "approved/", "100"]) {
    assert.ok(!line.includes(secret), secret);
  }
});
