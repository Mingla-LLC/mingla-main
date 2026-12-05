// MINGLA-INVARIANT: I-SITES-BACKUP-KNOWS-DUPLICATE-TOMBSTONE | issue #4607 | The Sites backup accepts exactly the two media row shapes with nothing left in storage (tombstoned, no manifest, no approved or quarantine key, and either no kind as existingReadyCopy writes for a repeated upload or no recovery date as runRetentionSweep writes when it purges) and adds no reference for them; both writers are pinned here and every wider tombstone without a manifest still fails closed.
// MINGLA-INVARIANT: I-SITES-BACKUP-INVENTORY-FAILURE-NAMES-RULE | issue #4607 | Every Sites backup inventory rejection names its rule, row kind and row UUID through an allowlisted log line; no object key, digest, byte count, URL or payload is ever printed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  INVENTORY_INVALID_RULES,
  buildReferenceMap,
  isTombstoneWithNothingStored,
  readDatabaseInventory,
} from "../backup-sites-cms.mjs";
import {
  INVENTORY_INVALID_RULES as OPS_RULES,
  SitesOpsError,
  classifyRecoveryFailure,
  safeCliFailureLine,
} from "../lib/sites-ops.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..");
const PIPELINE = join(REPO, "mingla-site-cms", "src", "lib", "mediaPipeline.ts");

const TENANT = "10000000-0000-4000-8000-000000004607";
const SITE = "20000000-0000-4000-8000-000000004607";
const MEDIA = "30000000-0000-4000-8000-000000004607";
const OTHER_MEDIA = "30000000-0000-4000-8000-000000004608";
const MEDIA_PURGED = "30000000-0000-4000-8000-000000004609";
const PUBLICATION = "40000000-0000-4000-8000-000000004607";
const HASH = "a".repeat(64);
const DIGEST = "b".repeat(64);
const MASTER = `approved/${SITE}/${MEDIA}/${HASH}/master.webp`;
const QUARANTINE = `quarantine/${SITE}/${MEDIA}/pending-upload`;
const FIXED_NOW = "2026-12-05T01:12:58.000Z";

const tenants = () => [{ tenant_id: TENANT, site_id: SITE, documents: 3 }];
const inventory = (media = [], publications = []) => ({
  tenants: tenants(),
  media,
  publications,
});
const manifest = (overrides = {}) => ({
  version: 1,
  master: { key: MASTER, digest: DIGEST, bytes: 10 },
  renditions: [],
  ...overrides,
});
const readyRow = (overrides = {}) => ({
  tenant_id: TENANT,
  media_id: MEDIA,
  state: "READY",
  kind: "image",
  quarantine_key: null,
  approved_master_key: MASTER,
  rendition_manifest: manifest(),
  ...overrides,
});

// ---------------------------------------------------------------------------
// One owner per truth: both "nothing stored" shapes come from mediaPipeline.ts.
// ---------------------------------------------------------------------------

const PINNED_TOMBSTONE_WRITE = [
  'state: "TOMBSTONED",',
  "quarantine_key: null,",
  "quarantine_delete_by: null,",
  "tombstoned_at: new Date().toISOString(),",
  "recovery_until: new Date().toISOString(),",
];

const PINNED_PURGE_WRITE = [
  "approved_master_key: null,",
  "rendition_manifest: null,",
  "recovery_until: null,",
];

/** The columns of a media row the backup inventory reads. */
const INVENTORY_MEDIA_COLUMNS = [
  "tenant_id",
  "media_id",
  "state",
  "kind",
  "quarantine_key",
  "approved_master_key",
  "rendition_manifest",
  "recovery_until",
];

function functionSource(signature) {
  const source = readFileSync(PIPELINE, "utf8");
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `${signature} must exist in mediaPipeline.ts`);
  const end = source.indexOf("\n}\n", start);
  assert.notEqual(end, -1, `${signature} must close`);
  return { source, body: source.slice(start, end) };
}

const existingReadyCopySource = () => functionSource("export async function existingReadyCopy(");
const retentionSweepSource = () => functionSource("export async function runRetentionSweep(");

const dataBlocks = (text) => [...text.matchAll(/data: \{\n([\s\S]*?)\n\s*\},/g)]
  .map((block) => block[1].split("\n").map((line) => line.trim()).filter(Boolean));

/** The `data` object existingReadyCopy writes, as written in the source. */
function pinnedTombstoneWrite() {
  const blocks = dataBlocks(existingReadyCopySource().body);
  assert.equal(blocks.length, 1, "existingReadyCopy writes exactly one data object");
  return blocks[0];
}

/** The `data` object runRetentionSweep writes when a deleted row's time is up. */
function pinnedPurgeWrite() {
  const { body } = retentionSweepSource();
  const eligible = body.indexOf("!mediaMayBePurged({");
  assert.notEqual(eligible, -1, "runRetentionSweep must gate the purge on mediaMayBePurged");
  const counted = body.indexOf("purgedMedia += 1;", eligible);
  assert.notEqual(counted, -1, "runRetentionSweep must count the purge");
  const blocks = dataBlocks(body.slice(eligible, counted));
  assert.equal(blocks.length, 1, "the purge writes exactly one data object");
  return blocks[0];
}

/** A pinned write applied to a row, keeping only the inventory columns. */
function applyWrite(before, lines) {
  const written = {};
  for (const line of lines) {
    const match = /^([a-z_]+): (.+),$/.exec(line);
    assert.ok(match, `unparseable write field: ${line}`);
    written[match[1]] = match[2] === "new Date().toISOString()"
      ? FIXED_NOW
      : JSON.parse(match[2]);
  }
  const row = {};
  for (const column of INVENTORY_MEDIA_COLUMNS) {
    row[column] = Object.hasOwn(written, column) ? written[column] : before[column];
  }
  return row;
}

/** existingReadyCopy's write on the row it replaces: a never-processed upload. */
function duplicateTombstoneRow() {
  return applyWrite({
    tenant_id: TENANT,
    media_id: MEDIA,
    state: "UPLOADING",
    kind: null,
    quarantine_key: QUARANTINE,
    approved_master_key: null,
    rendition_manifest: null,
    recovery_until: null,
  }, pinnedTombstoneWrite());
}

/** runRetentionSweep's purge on a deleted, processed photo whose 30 days ran out. */
function purgedPhotoRow() {
  return applyWrite(readyRow({
    state: "TOMBSTONED",
    recovery_until: "2026-11-01T00:00:00.000Z",
  }), pinnedPurgeWrite());
}

test("#4607 pin: existingReadyCopy's tombstone write keeps the exact shape the backup accepts", () => {
  assert.deepEqual(pinnedTombstoneWrite(), PINNED_TOMBSTONE_WRITE);
  const { source, body } = existingReadyCopySource();
  // It runs on a never-processed UPLOADING row: inside processUpload, before
  // either path that sets a kind (the image write, or the video hand-off).
  const upload = source.indexOf("async function processUpload(");
  assert.notEqual(upload, -1);
  const call = source.indexOf("await existingReadyCopy(req, media, checksum)", upload);
  assert.notEqual(call, -1, "processUpload must call existingReadyCopy");
  for (const marker of ['kind: "image"', "return processApprovedVideo("]) {
    const at = source.indexOf(marker, upload);
    assert.notEqual(at, -1, `${marker} must still follow in processUpload`);
    assert.ok(call < at, `${marker} must come after the duplicate check`);
  }
  const video = source.indexOf("async function processApprovedVideo(");
  assert.ok(video !== -1 && source.indexOf('kind: "file_video"', video) > video);
  assert.match(body, /if \(key\) await deleteObject\(cmsConfig\(\)\.quarantineBucket, key\);/);
  assert.doesNotMatch(body, /approved_master_key|rendition_manifest|kind:/);
});

test("#4607 pin: runRetentionSweep's purge write keeps the exact shape the backup accepts", () => {
  assert.deepEqual(pinnedPurgeWrite(), PINNED_PURGE_WRITE);
  const { body } = retentionSweepSource();
  const eligible = body.indexOf("!mediaMayBePurged({");
  const purge = body.slice(eligible, body.indexOf("purgedMedia += 1;", eligible));
  // A row with nothing stored never reaches mediaStorageObjects (#4607 A1).
  assert.match(purge, /const objects = nothingStored\s*\?\s*\[\]\s*:\s*mediaStorageObjects\(/);
});

test("#4607 both nothing-stored shapes pass and add no reference", () => {
  const duplicate = duplicateTombstoneRow();
  assert.deepEqual(duplicate, {
    tenant_id: TENANT,
    media_id: MEDIA,
    state: "TOMBSTONED",
    kind: null,
    quarantine_key: null,
    approved_master_key: null,
    rendition_manifest: null,
    recovery_until: FIXED_NOW,
  });
  const purged = purgedPhotoRow();
  assert.deepEqual(purged, {
    tenant_id: TENANT,
    media_id: MEDIA,
    state: "TOMBSTONED",
    kind: "image",
    quarantine_key: null,
    approved_master_key: null,
    rendition_manifest: null,
    recovery_until: null,
  });
  // The sweep then purges the duplicate too: it stays a nothing-stored row.
  const sweptDuplicate = applyWrite(duplicate, pinnedPurgeWrite());
  assert.equal(sweptDuplicate.recovery_until, null);

  for (const [label, row] of [["duplicate", duplicate], ["purged", purged], ["swept duplicate", sweptDuplicate]]) {
    assert.equal(isTombstoneWithNothingStored(row), true, label);
    assert.equal(buildReferenceMap(inventory([row]), SITE).references.size, 0, label);
  }

  // Absent and empty-string columns are the same shape.
  const sparse = { tenant_id: TENANT, media_id: MEDIA, state: "TOMBSTONED", approved_master_key: "", quarantine_key: "" };
  assert.equal(buildReferenceMap(inventory([sparse]), SITE).references.size, 0);
  const sparsePurged = { tenant_id: TENANT, media_id: MEDIA, state: "TOMBSTONED", kind: "file_video" };
  assert.equal(buildReferenceMap(inventory([sparsePurged]), SITE).references.size, 0);

  // Beside a valid row they change nothing about that row's references.
  const alone = buildReferenceMap(inventory([readyRow({ media_id: OTHER_MEDIA })]), SITE);
  const together = buildReferenceMap(
    inventory([readyRow({ media_id: OTHER_MEDIA }), duplicate, { ...purged, media_id: MEDIA_PURGED }]),
    SITE,
  );
  assert.deepEqual([...together.references], [...alone.references]);
});

test("#4607 every near miss of the nothing-stored shapes still fails with its rule", () => {
  const duplicate = duplicateTombstoneRow();
  const purged = purgedPhotoRow();
  const nearMisses = [
    // Processed and still inside its recovery window, but its manifest is gone.
    ["kind set, recovery date set, no manifest", duplicate, { kind: "image" }],
    ["duplicate with an approved key", duplicate, { approved_master_key: MASTER }],
    ["duplicate with a quarantine key", duplicate, { quarantine_key: QUARANTINE }],
    ["duplicate READY instead of TOMBSTONED", duplicate, { state: "READY" }],
    ["purged with a leftover approved key", purged, { approved_master_key: MASTER }],
    ["purged with a quarantine key", purged, { quarantine_key: QUARANTINE }],
    ["purged READY instead of TOMBSTONED", purged, { state: "READY" }],
    ["READY with nothing", purged, { state: "READY", kind: null }],
  ];
  for (const [label, base, change] of nearMisses) {
    const row = { ...base, ...change };
    assert.equal(isTombstoneWithNothingStored(row), false, label);
    assert.throws(
      () => buildReferenceMap(inventory([row]), SITE),
      (error) => {
        assert.ok(error instanceof SitesOpsError, label);
        assert.equal(error.code, "DATABASE_INVENTORY_INVALID", label);
        assert.deepEqual(error.details, {
          rule: "READY_WITHOUT_MANIFEST",
          row: "media",
          id: MEDIA,
          field: null,
        }, label);
        return true;
      },
      label,
    );
  }
  // A manifest present means it is not a nothing-stored shape: it is handled
  // (and backed up) as an ordinary tombstone.
  assert.equal(isTombstoneWithNothingStored({ ...duplicate, rendition_manifest: manifest() }), false);
  assert.equal(isTombstoneWithNothingStored({ ...purged, rendition_manifest: manifest() }), false);
  assert.equal(isTombstoneWithNothingStored({ ...duplicate, state: "tombstoned" }), false);
  assert.equal(isTombstoneWithNothingStored({ ...purged, state: "tombstoned" }), false);
});

// ---------------------------------------------------------------------------
// Named rejections: one fixture per rule, exact details, exact printed line.
// ---------------------------------------------------------------------------

const DB_ENV = {
  SITES_CMS_DATABASE_URL: "postgresql://sites_cms_migrator@db.example.test:5432/postgres?sslmode=require",
};
const fromPsql = (stdout) => readDatabaseInventory(DB_ENV, () => ({ status: 0, stdout }));
const fromMap = (media = [], publications = []) => () =>
  buildReferenceMap(inventory(media, publications), SITE);

const RULE_FIXTURES = [
  {
    rule: "INVENTORY_JSON_UNPARSEABLE",
    run: () => fromPsql("not json"),
    details: { rule: "INVENTORY_JSON_UNPARSEABLE", row: "inventory", id: null, field: null },
  },
  {
    rule: "INVENTORY_SHAPE",
    run: () => fromPsql(JSON.stringify({ tenants: [], media: [] })),
    details: { rule: "INVENTORY_SHAPE", row: "inventory", id: null, field: null },
  },
  {
    rule: "TENANT_DOCUMENTS_NOT_COUNT",
    run: () => fromPsql(JSON.stringify({
      tenants: [{ tenant_id: TENANT, site_id: SITE, documents: "many" }],
      media: [],
      publications: [],
      counts: { tenants: 1, documents: 0 },
    })),
    details: { rule: "TENANT_DOCUMENTS_NOT_COUNT", row: "tenant", id: TENANT, field: null },
  },
  {
    rule: "MEDIA_ID_NOT_UUID",
    run: fromMap([readyRow({ media_id: "not-a-uuid" })]),
    details: { rule: "MEDIA_ID_NOT_UUID", row: "media", id: null, field: null },
  },
  {
    rule: "STREAM_VIDEO_HOLDS_OBJECT",
    run: fromMap([readyRow({ kind: "stream_video", rendition_manifest: null })]),
    details: { rule: "STREAM_VIDEO_HOLDS_OBJECT", row: "media", id: MEDIA, field: null },
  },
  {
    rule: "READY_WITHOUT_MANIFEST",
    run: fromMap([readyRow({ rendition_manifest: null })]),
    details: { rule: "READY_WITHOUT_MANIFEST", row: "media", id: MEDIA, field: null },
  },
  {
    rule: "MANIFEST_NOT_OBJECT",
    run: fromMap([readyRow({ state: "UPLOADING", rendition_manifest: [] })]),
    details: { rule: "MANIFEST_NOT_OBJECT", row: "media", id: MEDIA, field: null },
  },
  {
    rule: "MASTER_KEY_MISMATCH",
    run: fromMap([readyRow({ approved_master_key: `${MASTER}.other` })]),
    details: { rule: "MASTER_KEY_MISMATCH", row: "media", id: MEDIA, field: "master" },
  },
  {
    rule: "RENDITIONS_NOT_LIST",
    run: fromMap([readyRow({ rendition_manifest: manifest({ renditions: {} }) })]),
    details: { rule: "RENDITIONS_NOT_LIST", row: "media", id: MEDIA, field: null },
  },
  {
    rule: "APPROVED_KEY_WITHOUT_MANIFEST",
    run: fromMap([readyRow({ state: "UPLOADING", rendition_manifest: null })]),
    details: { rule: "APPROVED_KEY_WITHOUT_MANIFEST", row: "media", id: MEDIA, field: null },
  },
  {
    rule: "REF_KEY_NOT_STRING",
    run: fromMap([readyRow({
      rendition_manifest: manifest({ renditions: [{ key: 42, digest: DIGEST, bytes: 1 }] }),
    })]),
    details: { rule: "REF_KEY_NOT_STRING", row: "media", id: MEDIA, field: "rendition[0]" },
  },
  {
    rule: "REF_DIGEST_INVALID",
    run: fromMap([readyRow({
      rendition_manifest: manifest({ master: { key: MASTER, digest: "zz", bytes: 10 } }),
    })]),
    details: { rule: "REF_DIGEST_INVALID", row: "media", id: MEDIA, field: "master" },
  },
  {
    rule: "REF_BYTES_INVALID",
    run: fromMap([readyRow({
      rendition_manifest: manifest({
        renditions: [
          { key: `approved/${SITE}/${MEDIA}/${HASH}/320.webp`, digest: DIGEST, bytes: 1 },
          { key: `approved/${SITE}/${MEDIA}/${HASH}/640.webp`, digest: DIGEST, bytes: 0 },
        ],
      }),
    })]),
    details: { rule: "REF_BYTES_INVALID", row: "media", id: MEDIA, field: "rendition[1]" },
  },
  {
    rule: "PUBLISHED_WITHOUT_ARTIFACT",
    run: fromMap([], [{
      tenant_id: TENANT,
      id: PUBLICATION,
      status: "published",
      artifact_key: null,
      artifact_digest: null,
    }]),
    details: { rule: "PUBLISHED_WITHOUT_ARTIFACT", row: "publication", id: PUBLICATION, field: null },
  },
  {
    rule: "REF_CONFLICT",
    code: "DATABASE_INVENTORY_CONFLICT",
    run: fromMap([
      readyRow({ media_id: OTHER_MEDIA }),
      readyRow({ rendition_manifest: manifest({ master: { key: MASTER, digest: DIGEST, bytes: 11 } }) }),
    ]),
    details: { rule: "REF_CONFLICT", row: "media", id: MEDIA, field: "master" },
  },
];

test("#4607 the rule set is frozen, shared, and every rule has a fixture", () => {
  assert.equal(INVENTORY_INVALID_RULES, OPS_RULES);
  assert.ok(Object.isFrozen(INVENTORY_INVALID_RULES));
  assert.deepEqual(
    [...INVENTORY_INVALID_RULES].sort(),
    RULE_FIXTURES.map((fixture) => fixture.rule).sort(),
  );
});

for (const fixture of RULE_FIXTURES) {
  test(`#4607 ${fixture.rule}: exact details, allowlisted line, unchanged classification`, () => {
    const code = fixture.code || "DATABASE_INVENTORY_INVALID";
    let caught;
    try {
      fixture.run();
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof SitesOpsError, `${fixture.rule} must throw SitesOpsError`);
    assert.equal(caught.code, code);
    assert.deepEqual(caught.details, fixture.details);
    const d = fixture.details;
    const expected = [
      `SITES_OPS_ERROR code=${code}`,
      `rule=${d.rule}`,
      `row=${d.row}`,
      ...(d.id ? [`id=${d.id}`] : []),
      ...(d.field ? [`field=${d.field}`] : []),
    ].join(" ") + "\n";
    assert.equal(safeCliFailureLine(caught), expected);
    assert.deepEqual(classifyRecoveryFailure(caught.code), { code, deactivating: false });
  });
}

test("#4607 a publication without a UUID id is named by rule and row only", () => {
  assert.throws(
    fromMap([], [{ tenant_id: TENANT, id: "job-7", status: "published", artifact_key: "", artifact_digest: "" }]),
    (error) => {
      assert.deepEqual(error.details, {
        rule: "PUBLISHED_WITHOUT_ARTIFACT",
        row: "publication",
        id: null,
        field: null,
      });
      assert.equal(
        safeCliFailureLine(error),
        "SITES_OPS_ERROR code=DATABASE_INVENTORY_INVALID rule=PUBLISHED_WITHOUT_ARTIFACT row=publication\n",
      );
      return true;
    },
  );
});

test("#4607 adversarial details print nothing beyond the bare code", () => {
  const hostile = [
    { rule: MASTER },
    { rule: "READY_WITHOUT_MANIFEST\nid=x" },
    { rule: "UNKNOWN_RULE" },
    { rule: "ready_without_manifest" },
    { row: "media\nkey=secret" },
    { row: "objects" },
    { id: `${MEDIA}\n` },
    { id: `${MEDIA}${"0".repeat(4096)}` },
    { id: DIGEST },
    { id: 42 },
    { field: MASTER },
    { field: "rendition[1000]" },
    { field: "master\n" },
    { field: "https://example.test/approved/x" },
    { key: MASTER, digest: DIGEST, bytes: 10, url: "https://example.test/x", payload: { a: 1 } },
  ];
  for (const code of ["DATABASE_INVENTORY_INVALID", "DATABASE_INVENTORY_CONFLICT"]) {
    for (const details of hostile) {
      const line = safeCliFailureLine(new SitesOpsError(code, details));
      assert.equal(line, `SITES_OPS_ERROR code=${code}\n`, JSON.stringify(details));
    }
    assert.equal(safeCliFailureLine(new SitesOpsError(code)), `SITES_OPS_ERROR code=${code}\n`);
  }
  // Inventory fields are never printed for any other code.
  assert.equal(
    safeCliFailureLine(new SitesOpsError("DATABASE_SITE_SCOPE_MISMATCH", {
      rule: "READY_WITHOUT_MANIFEST",
      row: "media",
      id: MEDIA,
    })),
    "SITES_OPS_ERROR code=DATABASE_SITE_SCOPE_MISMATCH\n",
  );
  // A mixed-up object keeps only its allowlisted fields.
  assert.equal(
    safeCliFailureLine(new SitesOpsError("DATABASE_INVENTORY_INVALID", {
      rule: "MASTER_KEY_MISMATCH",
      row: "media",
      id: MEDIA.toUpperCase(),
      field: "master",
      key: MASTER,
      digest: DIGEST,
    })),
    `SITES_OPS_ERROR code=DATABASE_INVENTORY_INVALID rule=MASTER_KEY_MISMATCH row=media id=${MEDIA} field=master\n`,
  );
});
