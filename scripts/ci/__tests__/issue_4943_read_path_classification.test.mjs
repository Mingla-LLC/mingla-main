// Issue #4943 gate G1 — read-path classification.
//
// MINGLA-INVARIANT: I-4943-G1-DISCOVER | issue #4943 | discover_v2_facets, discover_v2_items and discover_v2_city_context are called from discover-merged-events only as the legacy side of the Discover snapshot switch, and the Discover snapshot read only by its CDN route.
// MINGLA-INVARIANT: I-4943-G1 | issue #4943 | every Supabase read named in the Explorer app, the public web server and routes, discover-cards, discover-merged-events and the serving client is classified in docs/contracts/read-path-classification.json; a "shared" read is called only by its snapshot route or by the exact callers listed as pending for a named later step (a new caller fails, a removed caller must be removed from the list); the "near you" shared RPC is reachable only behind the snapshot cohort switch.
//
// FAILS-ON-REVERT: G1-3 fails on the pre-#4943 tree and on 33584188d1 (no per-chip fallback) (discover-cards called the shared
// RPC with no snapshot path); G1-1 fails when a new .rpc()/.from() appears unclassified;
// G1-6 fails if the pg17 G2 list and the contract drift apart.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT, inventory, loadContract, scanScope, violations } from "../issue-4943-read-paths.mjs";

const contract = loadContract();
const inv = inventory(contract);

test("G1-1..G1-2 every read is classified and every classification is live", () => {
  assert.deepEqual(violations(contract, inv), []);
});

test("G1-3 the near-you shared RPC is reachable only as the legacy path and per-chip fallback of the snapshot switch", () => {
  const entry = contract.reads.issue_1384_query_servable_places_by_signal;
  assert.equal(entry.class, "shared");
  assert.equal(entry.servedBy, "snapshot");
  assert.deepEqual(entry.pendingCallers, ["supabase/functions/discover-cards/index.ts"]);
  const src = readFileSync(join(REPO_ROOT, "supabase/functions/discover-cards/index.ts"), "utf8");
  assert.equal(src.split("'issue_1384_query_servable_places_by_signal'").length - 1, 1, "exactly one legacy call site");
  const def = src.indexOf("const legacyBase = (task: RpcTask) =>");
  const call = src.indexOf("supabaseAdmin.rpc('issue_1384_query_servable_places_by_signal'");
  const sw = src.indexOf("const baseCalls = useSnapshots");
  assert.ok(def > 0 && call > def && call - def < 300, "the one call site is the legacyBase function");
  assert.ok(sw > call, "the snapshot switch follows it");
  const switchBlock = src.slice(sw, sw + 900);
  assert.match(switchBlock, /servePlacesFromSnapshots\([\s\S]*legacyBase[\s\S]*\)\s*: Promise\.all\(rpcTasks\.map\(legacyBase\)\)/,
    "snapshot cohort with legacyBase as its fallback; otherwise legacyBase for every chip");
  const client = readFileSync(join(REPO_ROOT, "supabase/functions/_shared/servingClient.ts"), "utf8");
  assert.doesNotMatch(client, /issue_1384_query_servable_places_by_signal'/, "the serving client never calls the shared RPC");
});

test("G1-4 the snapshot read is called only by the CDN route", () => {
  const entry = contract.reads.issue_4943_serving_place_cell;
  assert.equal(entry.servedBy, "snapshot_read");
  assert.deepEqual(entry.allowedCallers, ["mingla-business/api/explore/v1/places.js"]);
});

test("G1-5 the gate catches a new shared caller, an unclassified read and a stale entry", () => {
  const root = mkdtempSync(join(tmpdir(), "g1-4943-"));
  mkdirSync(join(root, "app/src"), { recursive: true });
  writeFileSync(join(root, "app/src/a.ts"), "db.rpc('shared_fn', {}); db.from('mine').select(); // db.rpc('in_comment')\n");
  writeFileSync(join(root, "app/src/a.test.ts"), "db.rpc('only_in_test')\n");
  const mini = {
    scopes: [{ id: "app", path: "app/src" }],
    reads: {
      shared_fn: { kind: "rpc", class: "shared", servedBy: "snapshot", pendingCallers: [], pendingStep: "x" },
      gone_fn: { kind: "rpc", class: "per_user" },
    },
  };
  const found = scanScope(mini.scopes[0], root).map((h) => h.name).sort();
  assert.deepEqual(found, ["mine", "shared_fn"], "comments and test files are not reads");
  const v = violations(mini, inventory(mini, root));
  assert.ok(v.some((m) => m.includes("unclassified read mine")));
  assert.ok(v.some((m) => m.includes("shared_fn: shared read called on the request path from app/src/a.ts")));
  assert.ok(v.some((m) => m.includes("gone_fn: classified but no longer read")));
});

test("G1-6 the pg17 G2 grant test covers exactly the builder-only shared functions", () => {
  const sql = readFileSync(join(REPO_ROOT, "supabase/migrations/__tests__/issue_4943_serving_place_cells.implementor.pg17.test.sql"), "utf8");
  const line = /G2-SHARED-FUNCTIONS: (.+)$/m.exec(sql);
  assert.ok(line, "the pg17 test names its G2 list");
  const g2 = line[1].split(",").map((s) => s.trim()).sort();
  const builderOnly = Object.entries(contract.reads).filter(([, e]) => e.builderOnly).map(([n]) => n).sort();
  assert.deepEqual(g2, builderOnly);
  for (const name of g2) assert.ok(sql.includes(`'${name}'`), `${name} is asserted in the SQL`);
});

test("G1-7 the Discover shared RPCs are reachable only as the legacy side of the snapshot switch", () => {
  const src = readFileSync(join(REPO_ROOT, "supabase/functions/discover-merged-events/_v2_handler.ts"), "utf8");
  for (const name of ["discover_v2_facets", "discover_v2_items", "discover_v2_city_context"]) {
    assert.equal(contract.reads[name].servedBy, "snapshot", name);
    assert.equal(src.split(`client.rpc("${name}"`).length - 1, 1, `${name}: one call site`);
  }
  assert.match(src, /snap\s*\?\s*\{ data: discoverContext\(snap[\s\S]{0,80}?\}\s*\n?\s*:\s*await client\.rpc\("discover_v2_city_context"/,
    "city context: the snapshot when there is one, else the RPC");
  assert.match(src, /fromSnapshotOr<[^>]*>\(\s*"facets",[\s\S]*?async \(\) => await client\.rpc\("discover_v2_facets"/,
    "facets: the RPC only as the fallback of the snapshot");
  assert.match(src, /fromSnapshotOr<[^>]*>\(\s*"items",[\s\S]*?async \(\) => await client\.rpc\("discover_v2_items"/,
    "items: the RPC only as the fallback of the snapshot");
  assert.deepEqual(contract.reads.issue_4943_serving_discover.allowedCallers, ["mingla-business/api/explore/v1/discover.js"]);
});
