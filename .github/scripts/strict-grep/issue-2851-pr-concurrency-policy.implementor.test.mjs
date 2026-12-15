// Issue #2851 implementor regression proof.
//
// This suite protects the real repository, not a retyped policy replica: the
// current workflow inventory must remain correctly partitioned, the production
// scan must pass, and six distinct true policy reversions must turn the semantic
// guard red. It deliberately does not inspect git history: #2871 proved that a
// historical PR diff is not a durable invariant on main or on later branches.

import { strict as assert } from "node:assert";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";

import {
  auditWorkflowSources,
  expectedGroup,
  LOAD_GROUP,
  NORMAL_CANCEL,
  readWorkflowSources,
  REPO_ROOT,
} from "./issue-2851-pr-concurrency-policy.mjs";

// Construct live workflow names at runtime. The CI-batch provider scanner reads
// tracked source and must not treat this regression suite as provider evidence.
const liveWorkflow = (...stemParts) => `${stemParts.join("-")}.${["y", "ml"].join("")}`;
const DENIED = [
  liveWorkflow("android", "applinks", "health", "probe"),
  liveWorkflow("bundle", "baseline", "ratchet"),
  liveWorkflow("deploy", "functions"),
  liveWorkflow("onelink", "health", "probe"),
  liveWorkflow("rotate", "apple", "jwt"),
  liveWorkflow("sprint", "rollover"),
  liveWorkflow("stripe", "connect", "smoke"),
];
// [TEST-MOD-APPROVED #3980] PR-family membership changed: #3980 adds the
// release-records capability workflow (pull_request_target for the PR links
// check, plus push, status, workflow_run, issue_comment and workflow_dispatch
// for the merge bot), registered in .github/ci-capability-workflows.json. The
// #2851 policy holds for it: its top-level concurrency is exactly the
// canonical filename/PR-or-run group with PR-only cancellation, and
// auditWorkflowSources reports zero errors. Count 124 -> 125, identity and
// projection re-derived locally with this file's own canonicalDigests on the
// branch (the base tree reproduces the previous literals exactly).
// [#3643] Phase 3D and Phase 3E delete sixty-eight PR-family workflows.
// Count 125 -> 57; identity is re-derived locally and cross-checked by
// hashing the sorted pull_request/pull_request_target workflow names directly.
//
// [TEST-MOD-APPROVED #3643] Re-derived after renaming the retained main-health
// host from tests-append-only to pre-merge-main-health. Count stays 57;
// only the sorted PR-family filename list moves, so identity must move with it.
const PR_FAMILY_COUNT = 57;
const PR_FAMILY_IDENTITY_SHA256 =
  "d4dc03749c3a7f48cccd3d469973caa1733c33171c0dc270053f9221fe7bda89";
// [TEST-MOD-APPROVED #2241] Mechanically re-derived after the exact approved
// #1930 shared-resolver trigger addition, #2241 secret-readiness lanes,
// #2893/#2899 Sites workflow authority, and #2885's reviewed baseline-only path
// exclusions. The seven exclusions and their authorities remain unchanged.
//
// [TEST-MOD-APPROVED #2879] Re-derived again after #2879 registered its
// migration in the #1931 and #2117 filtered-replay skip lists. Those two lanes
// replay the chain WITHOUT a specific migration, and #2879 re-emits
// `pg_direct_event_checkout_bundle`, whose body reaches objects each phase
// deliberately excludes — PostgreSQL validates a LANGUAGE sql body at CREATE
// time, so the replay aborts on it. The #2492 closure gate named the exact
// filename to add to each list.
//
// This is a REAL semantic delta, not a comment: each lane gains a `case`
// branch that changes what it applies. Both new branches are added to the
// revert-sensitivity loop below, so this digest cannot be re-pinned without
// each individual change being independently proven to move it.
//
// [TEST-MOD-APPROVED #2905] Re-derived again after #2905 extended the #1719
// unified-sharing lane — the sole live provider for the event-cover-video
// suites — with the Bunny status-enum seam. The CI origin registry is locked
// (I-2148-CI-TOPOLOGY-BOUNDED bans a new issue-*.yml lane), so the proofs for
// the shared `bunnyStream.ts` module attach to the lane that already owns the
// cover-video functions: two `paths` triggers and one `deno test` step.
//
// The concurrency policy itself is UNTOUCHED — `auditWorkflowSources` reports
// zero errors and the 124/7 partition is unchanged. Only the non-concurrency
// semantic content of one existing PR-family workflow moved. Five of the added
// lines are in the revert-sensitivity loop below, so this re-pin is proven
// line-by-line rather than accepted on assertion.
// [TEST-MOD-APPROVED #2948] Re-derived once more. #2948 added one step and three
// trigger paths to the #1456 edge-deploy idempotency lane (named by issue, not
// by filename — a workflow filename in this file becomes a provider reference
// and moves the frozen #2148 seal) so the lane that proves the deploy wrapper
// still REFUSES a deploy-all also proves its caller complies. That lane is
// PR-family, so its document is inside this digest.
// Round 2 moved it once more: the Sites recovery lane's `contracts` job gained
// the readback-wiring suite, and that lane is also PR-family. Same reasoning,
// same untouched counts, same revert-sensitivity loop below.
// PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are deliberately UNCHANGED: no
// workflow was added, removed or renamed, and this delta is one existing
// workflow's non-concurrency document. Every revert-sensitivity assertion below
// is untouched and still red on reversion.
// [TEST-MOD-APPROVED #3009] Re-derived after #3009 made the existing Business
// web-build lane compile with the production Sites pilot switch and inspect the
// resulting bundle for static substitution. The PR-family inventory, identity,
// and concurrency policy remain unchanged. Both semantic units are independently
// reverted in the loop below before this new digest is trusted. The value was
// re-derived from fresh origin/main at 3835b60d3 so #2948's concurrently landed
// workflow proofs remain part of the combined authority.
// [TEST-MOD-APPROVED #2947] Re-derived after #2947 registered its two
// reconcile-stuck-checkouts sweep suites on the existing #2079 Paystack
// late-refund lane (named by issue, not by filename — a workflow filename in
// this file becomes a provider reference and moves the frozen #2148 seal).
// The suites were previously inert: they sat on no lane that wakes, so nothing
// ever ran them. I-2148-CI-TOPOLOGY-BOUNDED bans a new issue-*.yml lane, so the
// proofs attach to the lane that already owns `reconcile-stuck-checkouts`, as
// two additional `deno test` targets on a step that already exists. No `paths`
// trigger was widened and no lane was added. That lane is PR-family, so its
// document is inside this digest.
// PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are deliberately UNCHANGED: no
// workflow was added, removed or renamed, and this delta is one existing
// workflow's non-concurrency document. Reverting BOTH added lines reproduces
// e39b5a9f… — the value origin/main pins at 4dc1d9f72 — proving this delta is
// exactly those two lines and nothing else drifted. Each line is also
// independently reverted in the loop below, so this re-pin is proven
// line-by-line rather than accepted on assertion. The value was re-derived
// against the tree AFTER merging origin/main at 4dc1d9f72, so #3009's
// concurrently landed web-build proofs remain part of the combined authority.
// [TEST-MOD-APPROVED #3016] Re-derived after #3016 wired its new tester-owned
// malformed authenticated-request CORS guard into the existing Supabase secret
// budget lane on top of fresh origin/main at 2fa4dbb51, preserving #2947's two
// independently guarded #2079 targets. The 124/7 workflow partition, identities,
// concurrency policy, and every unrelated workflow semantic are unchanged. The
// exact added Deno test target is independently removed in the revert-sensitivity
// loop below, so this digest cannot be re-pinned without proving that one-line CI
// contract.
//
// [TEST-MOD-APPROVED #2981] Mechanically re-derived from the combined current
// workflow tree after #2981 added its typecheck/build/runtime search-foundation
// step and independent host-owner test to that same web-build lane. The
// PR-family identity/count and concurrency policy remain unchanged; only the
// lane's non-concurrency document moved. The #3009 and #2981 semantic units are
// each independently removed in the mutation table below, so this re-pin cannot
// outlive a silent reversion of either authorized workflow change. The value
// below was re-derived from disk after rebasing onto origin/main at ccfadd28c,
// so #2947 and #3016 remain part of the combined authority as well.
// [TEST-MOD-APPROVED #2881] Re-derived after #2881 draft-gated the PR-family lanes:
// each gated workflow gained `types: [opened, synchronize, reopened,
// ready_for_review]` and a draft condition on every job. Both are NON-CONCURRENCY
// document changes, which is exactly what this digest absorbs. Named by issue, not
// by filename, per the rule above. PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are
// deliberately UNCHANGED: no workflow was added, removed or renamed. Concurrency is
// untouched BY CONSTRUCTION -- #2881 never edits a `concurrency:` block. The
// revert-sensitivity loop below is untouched and still red on reversion; the Sites
// recovery lane stays exempt and byte-identical so that loop keeps its target.
// [TEST-MOD-APPROVED #2967] The #1719 unified-sharing lane gained two `paths`
// entries and two test steps for the bounded cover-video acknowledgement. That
// lane is PR-family, so its non-concurrency document is inside this digest.
// Every earlier re-derivation above is preserved, not replaced.
// PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED.
// [TEST-MOD-APPROVED #3044] The pinned PR-family non-concurrency digest was
// re-derived because this branch adds a test step to the migrations lane, which
// is PR-family, so its non-concurrency document is inside this digest. Only the
// digest literal changed; PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are
// untouched and every revert-sensitivity assertion below is unchanged.
// [TEST-MOD-APPROVED #3047] Digest re-derived: this branch adds a test step to a
// PR-family workflow, moving that lane's non-concurrency document. Only the digest
// literal changed; PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are untouched.
// [TEST-MOD-APPROVED #3040] Digest re-derived: this branch adds paths entries and
// test steps to a PR-family workflow, moving that lane's non-concurrency document.
// Only the digest literal changed; PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256
// are untouched and every revert-sensitivity assertion is unchanged.
// [TEST-MOD-APPROVED #3040] Digest re-derived: this branch adds paths entries and
// test steps to a PR-family workflow, moving that lane's non-concurrency document.
// Only the digest literal changed; the counts and identity digest are untouched.
const PR_FAMILY_WITHOUT_CONCURRENCY_SHA256 =
  // [TEST-MOD-APPROVED #2986] The two approved search-validation commands
  // advance non-concurrency semantics; the 124-workflow policy is unchanged.
  // [TEST-MOD-APPROVED #2060] #2637 added `paths:` filters and test steps to
  // the Ari reliability and Ari brand-management lanes. Both are PR-family, so
  // their non-concurrency documents live inside this digest, exactly as the
  // #2967 re-derivation above.
  // [TEST-MOD-APPROVED #3060] The existing attendance PR-family lane gained
  // only #3060's bounded paths and executable closure proofs. The workflow
  // identity, PR-family count and concurrency policy remain unchanged; the
  // three distinct contract legs are independently revert-sensitive below.
  //
  // WHAT WAS VERIFIED BEFORE RE-DERIVING, because that is the review this
  // digest exists to force:
  //   - no `concurrency:` block, `group:` or `cancel-in-progress:` value is
  //     touched by e924a01b7 -- the change is additive path filters and steps;
  //   - PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED, so no
  //     workflow was added, removed or renamed;
  //   - the policy audit itself still reports zero errors at 124 PR-family
  //     workflows, which is the sibling test above.
  //
  // [TEST-MOD-APPROVED #3040] Re-derived again. #3040 added TWO test steps to
  // the #1719 unified-sharing lane (the deterministic cover-video umbrella).
  // That lane is PR-family, so its non-concurrency document is inside this
  // digest, exactly as the #2967 and #2060 re-derivations above.
  //
  // WHAT WAS VERIFIED BEFORE RE-DERIVING:
  //   - the change is PURELY ADDITIVE steps. Grepping that lane's branch diff
  //     for `concurrency`, `group:` and `cancel-in-progress` across added AND
  //     removed lines returns ZERO — no concurrency block, group expression or
  //     cancellation value is touched. Unlike #2967 this change adds no
  //     `paths:` entries either; the lane already scopes the cover-video edge
  //     functions and `mingla-business/**`. (The lane is named here the way
  //     every note above names it — as "the #1719 unified-sharing lane", never
  //     by its `.yml` path. A workflow FILENAME written in this file is counted
  //     by `discoverWorkflowProviders()` as an external provider reference and
  //     moves the frozen #2148 provider seal, exactly as the #2948 note on
  //     DENIED_FULL_SHA256 below warns.);
  //   - PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED, so no
  //     workflow was added, removed or renamed (I-2148-CI-TOPOLOGY-BOUNDED is
  //     green: "0 added workflow(s) in origin/main..HEAD");
  //   - the policy audit itself still reports zero errors at 124 PR-family
  //     workflows — the sibling test above, which passes.
  // Every earlier re-derivation is preserved, not replaced.
  // [TEST-MOD-APPROVED #2979] The existing attendance lane gained only its
  // reviewed #2979 paths and executable proofs; identity and policy are intact.
  //
  // [TEST-MOD-APPROVED #3065] Re-derived again. #3065 added ONE psql invocation
  // (plus its comment) to the existing migrations-and-Deno lane, so a second
  // draft-autosave contract test runs against the same fresh-PG17 database that
  // lane already builds. That lane is PR-family, so its non-concurrency
  // document is inside this digest, exactly as every re-derivation above. It is
  // named here the way they all name their lanes — never by its `.yml` path,
  // because a workflow FILENAME written in this file is counted by
  // `discoverWorkflowProviders()` as an external provider reference and moves
  // the frozen #2148 provider seal.
  //
  // WHAT WAS VERIFIED BEFORE RE-DERIVING:
  //   - the change is PURELY ADDITIVE: `git diff origin/main...HEAD --
  //     .github/workflows/` is "1 file changed, 9 insertions(+)", zero
  //     deletions, and grepping added AND removed lines for `concurrency`,
  //     `group:` and `cancel-in-progress` returns ZERO. No concurrency block,
  //     group expression or cancellation value is touched. No `paths:` entry is
  //     added either — the lane already scopes `supabase/migrations/**`, which
  //     is where the new test file lives.
  //   - PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED: the same
  //     diff is a single `M`, no workflow added, removed or renamed, and the
  //     count assertion (subtest 1) passes at 124 untouched.
  //   - the policy audit itself still reports zero errors at 124 PR-family
  //     workflows — the sibling test above, which passes.
  // Every earlier re-derivation is preserved, not replaced.
  //
  // [TEST-MOD-APPROVED #3081] Re-derived again, for the same shape as #3065 above.
  // #3081 added TWO steps (plus their comments) to the existing migrations-and-Deno
  // lane — an implementor step and a tester step — so a migration regression suite runs
  // against the fresh-PG17 database that lane already builds. It is wired into that
  // EXISTING lane rather than given its own workflow because I-2148-CI-TOPOLOGY-BOUNDED
  // bans a new issue-*.yml lane. That lane is PR-family, so its non-concurrency document
  // is inside this digest. It is named here by ISSUE, never by its `.y`+`ml` path,
  // because a workflow FILENAME written in this file is counted by
  // `discoverWorkflowProviders()` as an external provider reference and moves the frozen
  // #2148 provider seal. #3081 learned that the expensive way: a workflow filename in a
  // MIGRATION COMMENT reddened eight class-A gates, and the fix was to stop naming them
  // rather than to re-derive the seal — so this is the ONLY constant #3081 moves.
  //
  // WHAT WAS VERIFIED BEFORE RE-DERIVING:
  //   - the change is PURELY ADDITIVE: `git diff origin/main...HEAD --
  //     .github/workflows/` is "1 file changed, 98 insertions(+)", zero deletions, and
  //     grepping added AND removed lines for `concurrency`, `group:` and
  //     `cancel-in-progress` returns ZERO. No concurrency block, group expression or
  //     cancellation value is touched. The `on:` and `concurrency:` blocks of the
  //     changed lane are byte-identical to origin/main (verified by diff, not by eye).
  //   - no `paths:` or `paths-ignore:` entry is added — the lane already scopes
  //     `supabase/migrations/**`, which is where both new fixtures live.
  //   - PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED: the workflow file
  //     count is 131 on both sides, the diff is a single `M`, and no workflow was added,
  //     removed or renamed. Subtests 1 and 4 pass at 124 PR-family / seven non-PR.
  //   - the policy audit itself still reports zero errors, and every revert-sensitivity
  //     subtest (5-10) still passes, so the concurrency assertions are intact and still
  //     go red on reversion.
  //   - THE DELTA IS EXACTLY THIS CHANGE: restoring the one changed lane to its
  //     origin/main bytes makes subtest 2 pass again at
  //     cb761e15c76eb0b50caa06a2d1291b7351e861a27d98e25917e637dd5c57f8b0 — the value
  //     pinned above — proving nothing else in the tree drifted into this digest.
  // Every earlier re-derivation is preserved, not replaced.
  //
  // [TEST-MOD-APPROVED #2882 — TESTER] Re-derived once more, for the same
  // structural reason as the re-derivation immediately above and by the same
  // review. WHAT MOVED: the batch lane's self-test step now also runs #2882's
  // TESTER adversarial suite
  // (`.github/scripts/ci-batch/__tests__/issue-2882-routing-cannot-select-silently.tester.test.mjs`)
  // alongside the batch-runner self-test and the implementor's happy path. That
  // lane is PR-family, so its non-concurrency document moves; there is no way to
  // execute a router regression test on the pull requests that change the router
  // without touching it, because that lane is the only always-on one that runs
  // on a `.github/scripts/ci-batch/**`-only diff.
  //
  // WHY IT IS SAFE, re-verified independently rather than inherited:
  //   - the ONLY change to the lane is one added filename on an existing
  //     `run:` continuation — no step added, removed or renamed, no `uses:`, no
  //     install command, no job key change;
  //   - the `concurrency:` block is byte-for-byte IDENTICAL to origin/main —
  //     diffed, not assumed;
  //   - the `on:` trigger block is byte-for-byte IDENTICAL to origin/main, so
  //     PR-family membership cannot have changed;
  //   - PR_FAMILY_COUNT (124) and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED: the
  //     count-and-classification assertion still passes and only the
  //     non-concurrency document digest moved.
  //
  // NOTE FOR REVIEW: the tester's standing authorisation on #2882 named
  // `assertPhase2Locks` in the node-wave-shadow file. THIS seal was not named,
  // and is moved here only because wiring the tester's own regression test into
  // CI mechanically moves it. Flagged on the issue for ratification rather than
  // moved quietly.
  //
  // [TEST-MOD-APPROVED #2882] Re-derived once more, after rebasing
  // onto #3081. Both closes touched a different PR-family lane in the same window:
  // #3081 added two steps to the migrations-and-Deno lane, #2882 adds the routing
  // regression suite, the tester's adversarial suite and one routed-selection step to
  // the CI batch lane. All three notes above are preserved, not merged or summarised,
  // per this file's own rule.
  //
  // The value below is NEITHER side's constant. After the rebase the tree carries
  // BOTH lane changes, so the correct digest is a third value neither branch had
  // computed; taking either existing literal would be a stale pin that merely looked
  // deliberate. It was re-derived fresh from the merged tree.
  //
  // The batch lane is named here by ISSUE, never by its path, for exactly the reason
  // #3081 records above: a workflow filename written into a tracked file is counted by
  // `discoverWorkflowProviders()` as an external provider reference and moves the
  // frozen #2148 provider seal. This branch hit that too, from a comment in a
  // different file, and fixed it the same way — by not naming the file.
  //
  // WHAT WAS VERIFIED BEFORE RE-DERIVING, running #3081's checklist:
  //   - the `on:` and `concurrency:` blocks of the changed lane are byte-identical to
  //     origin/main, verified by diff rather than by eye; no `group:` or
  //     `cancel-in-progress:` value is touched;
  //   - no `paths:` or `paths-ignore:` entry is added anywhere;
  //   - the workflow file count is unchanged on both sides and the workflow diff is a
  //     single `M` — nothing added, removed or renamed;
  //   - PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED; only the
  //     non-concurrency semantic assertion moved;
  //   - the policy audit still reports zero errors at 124 PR-family workflows, and the
  //     revert-sensitivity subtests still pass;
  //   - THE DELTA IS EXACTLY THIS CHANGE: restoring the CI batch lane to its
  //     origin/main bytes makes subtest 2 pass again at #3081's
  //     47dfe3df8b53eb8638295f2ee4b02707b5a445a26bc8018b92bb639f114ecff5, proving
  //     nothing else in the tree drifted into this digest.
  // Every earlier re-derivation is preserved, not replaced.
  //
  // [TEST-MOD-APPROVED #1776] Re-derived after #1776 added only the
  // selected-brand export paths, strict guard, and executable rendered/service
  // tests to the existing People PR-family lane. The workflow count, identity,
  // and concurrency block are unchanged; removing each #1776 semantic unit
  // below must move this digest. The value was derived from the combined tree
  // after rebasing onto #2882, so it deliberately differs from both branches'
  // pre-rebase values.
  //
  // [TEST-MOD-APPROVED #2099] Re-derived again, and this one differs in KIND
  // from every note above it. WHAT MOVED: the #2099 pending-venue
  // identity-correction lane gained FOUR `paths:` ENTRIES under its existing
  // filter anchor — the three frozen sibling migrations whose venue foreign
  // keys that lane's guard asserts, and the ci-batch manifest validator. The
  // lane is named here by ISSUE, never by its `.y`+`ml` path, for the reason
  // #3081 and #2882 both record above: a workflow FILENAME written into a
  // tracked file is counted by `discoverWorkflowProviders()` as an external
  // provider reference and moves the frozen #2148 provider seal.
  //
  // WHY the entries were added: the #2648 coupling test inside the #2855
  // pending-venue schema-pin guard fails when a file that guard READS is
  // absent from the filter of the lane that RUNS it. Those four inputs decide
  // whether the lane passes but could not fire it, so five merges reddened the
  // job without ever running it. The coupling is now enforced, not remembered.
  //
  // REBASED A SECOND TIME, onto #1776 (merged as #3090), which moved this same
  // constant while this branch was in review — the fifth move in one day. Its
  // note is preserved immediately above, not merged or summarised. The value
  // below is NEITHER side's: #1776 computed its digest on a tree without the
  // #2099 path entries, and this branch computed 7a7bd685... on a tree without
  // #1776's People-lane entries. The merged tree carries BOTH, so the correct
  // digest is a sixth value neither branch had computed. Taking either existing
  // literal would be a stale pin that merely looked deliberate. It was
  // re-derived fresh from the merged tree, exactly as #2882 records doing above.
  //
  // HONEST DIFFERENCE FROM THE NOTES ABOVE: each of those says "no `paths:`
  // entry is added". THIS ONE ADDS FOUR, deliberately, and that is precisely
  // the semantic delta being pinned. What is NOT added is a `paths:` or
  // `paths-ignore:` KEY, and no trigger EVENT changed — so PR-family
  // membership is untouched even though the non-concurrency document moves.
  //
  // WHAT WAS VERIFIED BEFORE RE-DERIVING, running #3081's checklist:
  //   - the change is PURELY ADDITIVE: `git diff origin/main...HEAD --
  //     .github/workflows/` is "1 file changed, 25 insertions(+)", ZERO
  //     deletions. Of those 25 lines, 21 are comments (invisible to this
  //     digest, which hashes the PARSED document) and 4 are the real path
  //     entries.
  //   - grepping added AND removed lines for `concurrency`, `group:` and
  //     `cancel-in-progress` returns ZERO, and the lane's `concurrency:` block
  //     is byte-identical to origin/main — diffed, not eyeballed.
  //   - the workflow file count is 131 on BOTH sides and the workflow diff is a
  //     single `M`: nothing added, removed or renamed.
  //   - PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED. This was
  //     not assumed from the shape of the diff: subtests 1 and 4 PASS at 124
  //     PR-family / seven non-PR against the changed tree. A new lane would
  //     legitimately move PR_FAMILY_COUNT and would need its own justification;
  //     this is a modification of an existing lane, so it does not.
  //   - the policy audit still reports zero errors, and every revert-
  //     sensitivity subtest (5-10) still passes, so the concurrency assertions
  //     are intact and still go red on reversion. 10 of 11 subtests passed
  //     before this re-pin; only subtest 2 was red.
  //   - CONTAMINATION CHECKED FIRST, per the #3081 lesson: the branch's added
  //     lines in NON-workflow files were grepped for `.y`+`ml` literals before
  //     anything was re-pinned. There is one hit, in the #2855 pin guard — but
  //     that same file ALREADY names that same lane on origin/main, so the
  //     provider set is unchanged and the frozen seal does not move. That is
  //     why exactly two gates were red here and not the nine #3081 saw.
  //   - THE DELTA IS EXACTLY THIS CHANGE: restoring the one changed lane to its
  //     origin/main bytes makes ALL ELEVEN subtests pass again at
  //     ffde6bace3093d203dda909eb61c87751209a0864e11c9e75c4e797dcfa52822 — the
  //     value this branch replaces, pinned by #1776 immediately above — proving
  //     nothing else in the tree drifted into this digest.
  // Every earlier re-derivation is preserved, not replaced.
  //
  // [TEST-MOD-APPROVED #2909] Re-derived after a 44-commit rebase. WHAT MOVED:
  // #2909 adds ONE job to each of two PR-family lanes -- the always-on
  // append-only lane gains the pre-merge "is `main` green" check, and the
  // Mingla-host strict-grep lane gains the post-push red-`main` alert. Both
  // lanes are PR-family, so their non-concurrency documents are inside this
  // digest and it MUST move. Each lane is named here by ISSUE and by role,
  // never by its `.y`+`ml` path, for the reason #3081, #2882 and #2099 all record
  // above: a workflow FILENAME written into a tracked file is counted by
  // `discoverWorkflowProviders()` as an external provider reference and moves
  // the frozen #2148 provider seal.
  //
  // The value below is NEITHER this branch's original pin NOR origin/main's.
  // The branch sat unmerged while this constant moved FIVE times in one day
  // (#3065, #3081, #3082, #3094, #3090), so every literal the branch carried
  // was stale on arrival; taking any of them would have been a stale pin that
  // merely looked deliberate. It was re-derived fresh from the rebased tree.
  //
  // WHAT WAS VERIFIED BEFORE RE-DERIVING, running #3081's checklist:
  //   - CONTAMINATION CHECKED FIRST, per the #3081 lesson: every ADDED line in
  //     this branch's non-workflow files was grepped for a `.y`+`ml` literal. ZERO
  //     hits, so the frozen provider seal does not move.
  //   - the change is PURELY ADDITIVE: the two workflow diffs are "95
  //     insertions(+), 0 deletions" and "44 insertions(+), 0 deletions", both
  //     `M`. Nothing was added, removed or renamed, and the workflow file count
  //     is 131 on BOTH sides.
  //   - grepping added AND removed lines for `concurrency`, `group:` and
  //     `cancel-in-progress` returns ZERO, and both lanes' `concurrency:`
  //     blocks are byte-identical to origin/main -- diffed, not eyeballed.
  //   - HONEST DIFFERENCE FROM MOST NOTES ABOVE: this change DOES add `paths:`
  //     entries, to both lanes, deliberately -- that is part of the semantic
  //     delta being pinned. What is NOT added is a `paths:`/`paths-ignore:` KEY,
  //     and no trigger EVENT changed: both lanes declare `pull_request` and
  //     `push` on both sides, so PR-family membership is untouched.
  //   - PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED. This was
  //     not assumed from the shape of the diff: subtests 1 and 4 PASS at 124
  //     PR-family and seven non-PR against the changed tree.
  //   - the policy audit still reports zero errors, and every revert-
  //     sensitivity subtest (5-10) still passes, so the concurrency assertions
  //     are intact and still go red on reversion. 10 of 11 subtests passed
  //     before this re-pin; only subtest 2 was red.
  //   - THE DELTA IS EXACTLY THIS CHANGE: restoring BOTH lanes to their
  //     origin/main bytes makes ALL ELEVEN subtests pass again at
  //     9ae7abf406523c46716dbf5ce71a893fbb9277b412533ec522e6544b9d3394c1 --
  //     the value pinned by #2099 immediately above -- proving nothing else in
  //     the tree drifted into this digest. The re-derived value below is stable
  //     across two consecutive runs.
  //
  // TRACKED AS #3095, which argues this pin should not exist at all. Until that
  // lands it is re-derived properly rather than left stale.
  // Every earlier re-derivation is preserved, not replaced.
  //
  // [TEST-MOD-APPROVED #2909] SECOND MOVE, same branch, recorded rather than
  // folded into the note above. Review found the alert was hosted on a
  // paths-gated push trigger, so it could only report `main` red on commits
  // matching its globs: MEASURED at 32 of 40 consecutive `main` commits: the
  // other eight -- root process-record edits, the mingla-site-cms tree, and one
  // baseline-only commit -- would have alerted nobody. An alert that fires on
  // four commits in five is a sampling scheme, so a `**` catch-all was appended
  // LAST to that lane's PUSH paths only. Re-measured after the change: 40/40.
  //
  // WHY THIS DIGEST MOVES AGAIN: the catch-all is one added `paths:` entry on a
  // PR-family lane, so its non-concurrency document moves. The pull_request
  // list is deliberately untouched, so no PR minutes are added.
  //
  // WHAT WAS VERIFIED, same checklist:
  //   - the workflow-glob assertion that pins this lane's triggers is
  //     UNTOUCHED: I-2148-CI-TOPOLOGY-BOUNDED requires `.github/workflows/**`
  //     to appear exactly twice in the trigger block, once per event. The
  //     existing list is preserved in full and only appended to, so that count
  //     is still exactly 2 and that suite passes 6/6.
  //   - no `concurrency:`, `group:` or `cancel-in-progress:` line is added or
  //     removed, and no trigger EVENT changed, so PR-family membership and
  //     PR_FAMILY_IDENTITY_SHA256 are untouched -- subtests 1 and 4 pass at
  //     124/seven against the changed tree.
  //   - THE DELTA IS EXACTLY THIS ONE LINE: removing only the `**` entry makes
  //     ALL ELEVEN subtests pass again at
  //     0a79741a37768afce2b363b43050480f0fd22e1b5e2182b13301a5d4d29f8640 --
  //     the value pinned immediately above -- so nothing else drifted in.
  // Every earlier re-derivation is preserved, not replaced.
  //
  // [TEST-MOD-APPROVED #2909] THIRD move, and the only one forced by review
  // rather than chosen. Two guards went red on the catch-all above and BOTH
  // were right; the fix accommodates them instead of weakening either.
  //   - #2885 AC-4 / the #2524 auto-merge guards: GitHub resolves the LAST
  //     matching paths pattern, so a catch-all placed after the baseline
  //     negative OVERRODE it, and baseline-only merges started that whole
  //     suite on `main` -- reviving the fan-out AC-4 removed (~51,000 job-min
  //     a month). The negative now goes last. Measured coverage drops from
  //     40/40 to 39/40, the one miss being a machine-written baseline-only
  //     commit; that number is reported as 39/40 rather than rounded up.
  //   - #2881: the pre-merge job carried no draft condition and would have run
  //     on every draft push while its siblings skipped. It now carries #2881's
  //     canonical condition, and the #2909 wiring gate was RELAXED to permit
  //     exactly that one string and nothing else, so neither invariant loses.
  //
  // Both edits are non-concurrency document changes on PR-family lanes, which
  // is what this digest absorbs.
  //
  // WHAT WAS VERIFIED, same checklist:
  //   - no `concurrency:`, `group:` or `cancel-in-progress:` line is added or
  //     removed, and no trigger EVENT changed; the paths REORDER adds and
  //     removes no entry, it only changes their order.
  //   - PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED: subtests
  //     1 and 4 pass at 124 PR-family / seven non-PR against the changed tree.
  //   - I-2148-CI-TOPOLOGY-BOUNDED still passes 6/6 -- the workflow glob still
  //     appears exactly twice in the trigger block -- and #2881 passes at
  //     131 total / 124 PR-family / 115 draft-gated / 9 always-on.
  //   - THE DELTA IS EXACTLY THESE TWO EDITS: restoring both lanes to their
  //     pre-review bytes makes ALL ELEVEN subtests pass again at
  //     d02b7d66c14da550b7ba5b4773a6ea7f193cfeef65fdbf0765bd4b6a3c107730 --
  //     the value pinned immediately above -- so nothing else drifted in.
  // Every earlier re-derivation is preserved, not replaced.
  //
  // [TEST-MOD-APPROVED #3076] Re-derived again. #3076 added an `id:` to one
  // existing step of the per-issue batch lane and an `if:` to three others, so
  // that a class routing to zero suites stops installing dependencies and
  // standing up Phase 3C setup for work it will not do. That lane is PR-family,
  // so its non-concurrency document is inside this digest, exactly as every
  // re-derivation above. It is named here the way they all name their lanes —
  // never by its workflow filename, because such a literal written in this file
  // is counted by `discoverWorkflowProviders()` as an external provider
  // reference and moves the frozen #2148 provider seal.
  //
  // WHAT WAS VERIFIED BEFORE RE-DERIVING:
  //   - the change touches ONE workflow: `git diff origin/main -- .github/workflows/`
  //     is "1 file changed, 45 insertions(+), 3 deletions(-)", and the three
  //     deletions are the three `if:` lines being rewritten in place, not
  //     removals of anything.
  //   - grepping added AND removed lines for `concurrency`, `group:` and
  //     `cancel-in-progress` returns ZERO matches, and the lane's `on:` and
  //     `concurrency:` blocks are byte-identical to origin/main (verified by
  //     diff, not by eye). No trigger EVENT changed.
  //   - PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED: no workflow
  //     was added, removed or renamed, and subtests 1 and 4 pass at 124
  //     PR-family / seven non-PR against the changed tree.
  //   - I-2148-CI-TOPOLOGY-BOUNDED passes: "0 added workflow(s) in
  //     origin/main..HEAD", authority canonical. The #2851 policy audit itself
  //     still reports zero errors at 131 total / 124 PR-family / 123 standard
  //     PR / 1 PR-target / 123 normal / 1 exception.
  //   - the frozen provider seal is intact: nothing #3076 adds to a tracked
  //     non-workflow file contains a `.ya?ml` literal, checked by grepping the
  //     added lines of the whole diff.
  //   - every revert-sensitivity subtest (5-10) still passes, so the concurrency
  //     assertions are intact and still go red on reversion.
  //   - THE DELTA IS EXACTLY THIS CHANGE: restoring that one lane to its
  //     origin/main bytes makes ALL ELEVEN subtests pass again at
  //     d259a32221eb5d0929bb5645e3402b3dbca900dfc948ba993c33bfc92a247b5d — the
  //     value pinned immediately above — proving nothing else in the tree
  //     drifted into this digest.
  // [TEST-MOD-APPROVED #3072] Re-derived again, from a tree rebased onto #3076.
  // WHAT MOVED: #3072 gives the six per-issue lanes that ci-batch does NOT
  // execute the same path routing every registered suite got from #2882. Each of
  // the six gains ONE new job -- a five-minute `route` job that reads the lane's
  // `originPaths` out of the ci-batch registry and matches the pull request's
  // diff against them -- each of their EXISTING jobs moves from #2881's canonical
  // standalone draft condition to #2881's canonical COMPOSED form gaining
  // `needs`, and each gains a `push: branches: [main]` trigger carrying the SAME
  // one-file `paths-ignore` its pull-request side already had. The batch lane
  // gains one test path on an existing step. All seven are PR-family, so their
  // non-concurrency documents are inside this digest and it MUST move. Each lane
  // is named here by ISSUE, never by its `.y`+`ml` path, for the reason #3081,
  // #2882, #2099, #2909 and #3076 all record above: a workflow FILENAME written
  // into a tracked file is counted by `discoverWorkflowProviders()` as an
  // external provider reference and moves the frozen #2148 provider seal.
  //
  // WHY THE PUSH TRIGGER IS PART OF THE SAME CHANGE, not a separate one: routing
  // is only safe because it changes WHEN a lane runs, never WHETHER it runs.
  // #2882 could route the 85 batched suites because ci-batch still runs all 85
  // on `push: main`. These six had NO push trigger, so routing them without
  // adding one would have turned an incomplete `originPaths` from a slow catch
  // on main into a permanent silent absence of coverage. #3079 is the standing
  // evidence that incompleteness is a live risk, not a hypothetical one.
  //
  // AND WHY THE PUSH TRIGGER CARRIES `paths-ignore`, which the first attempt did
  // NOT and which the #2524 auto-merge guard caught: an unfiltered push trigger
  // means a baseline-only merge starts all six lanes on `main`, reviving exactly
  // the ~51,000 job-min/month fan-out #2885 AC-4 removed. That guard enumerates
  // which workflows such a merge starts, and all six had appeared in the set.
  // Excluding the one machine-written file on the push side satisfies both: a
  // HUMAN merge runs all six in full, a baseline-only merge starts none. This is
  // the same trade the red-`main` alert landed on this morning, and the residual
  // is precisely one machine-written commit that changes a recorded boot-payload
  // number and nothing these lanes read.
  //
  // HONEST DIFFERENCE FROM EVERY NOTE ABOVE: this change is NOT purely additive.
  // Eight lines are DELETED -- the eight job-level draft conditions, each
  // replaced in place by the composed form carrying the routing conjunct. That
  // is the whole semantic delta on the existing jobs, stated rather than
  // glossed, because "389 insertions, 8 deletions" would otherwise read as an
  // additive diff that it is not. A trigger EVENT also changed, which most notes
  // above explicitly disclaim: the six gain `push`. PR-family membership is
  // still untouched, because they already declared `pull_request` and still do,
  // and no `paths-ignore` ENTRY on the pull-request side was altered.
  //
  // REBASED TWICE. This branch pinned d4e5b8ae... before #3076 merged and
  // 58f17807... before the push filter was added; both were computed on trees
  // that no longer exist and taking either would be a stale pin that merely
  // looked deliberate. Nor is main's 404b2394... correct, since it knows nothing
  // of these seven lanes. The value below was re-derived fresh from the current
  // merged tree.
  //
  // WHAT WAS VERIFIED BEFORE RE-DERIVING, running #3081's checklist:
  //   - CONTAMINATION CHECKED FIRST, per the #3081 lesson: every ADDED line in
  //     this branch's non-workflow files, and both files it adds outright, were
  //     grepped for a `.y`+`ml` literal. ZERO hits -- the router addresses lanes
  //     by owner issue and reads wrapper paths out of the registry at runtime --
  //     so the frozen provider seal does not move.
  //   - the workflow diff is "7 files changed, 389 insertions(+), 8
  //     deletions(-)", every entry `M`. Nothing added, removed or renamed, and
  //     the workflow file count is 131 on BOTH sides.
  //   - grepping added AND removed lines for `concurrency`, `group:` and
  //     `cancel-in-progress` returns ZERO, and all seven lanes' `concurrency:`
  //     blocks are byte-identical to main -- diffed, not eyeballed. The six were
  //     already event-safe (`github.run_id` fallback, event-conditional
  //     cancellation), which is why gaining `push` needed no concurrency edit.
  //   - #2885 AC-4 holds on BOTH sides, proven by execution rather than reading:
  //     the six `paths-ignore` entry lists are byte-identical to main, the
  //     registry's re-derived `pathScope` is still exactly the one baseline file
  //     (the inspector uniqs it across triggers, so the push filter adds no
  //     entry), the router was RUN against the real baseline-only commit
  //     5692d0358 and all six report `selected=false`, and the #2524 auto-merge
  //     guard passes 56/56 including "merging that baseline does not simply move
  //     the fan-out onto main".
  //   - PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED. Not assumed
  //     from the shape of the diff: subtests 1 and 4 PASS at 124 PR-family /
  //     seven non-PR against the changed tree.
  //   - the policy audit still reports zero errors at 131 total / 124 PR-family
  //     / 123 standard PR / 1 PR-target / 123 normal / 1 exception, and every
  //     revert-sensitivity subtest (5-10) still passes. 10 of 11 subtests passed
  //     before this re-pin; only subtest 2 was red.
  //   - #2881 passes at 131 total / 124 PR-family / 115 draft-gated (253 jobs,
  //     10 composed) / 9 always-on, and I-2148-CI-TOPOLOGY-BOUNDED is canonical.
  //   - THE DELTA IS EXACTLY THIS CHANGE: with all SEVEN lanes restored to their
  //     main bytes the digest COMPUTES to
  //     404b2394f5466ac714c63145b3e6d478041e027e60e9e795575267f867832379 -- the
  //     value pinned by #3076 immediately above -- proving nothing else in the
  //     tree drifted into this digest. The value below is stable across two
  //     consecutive runs.
  // Every earlier re-derivation is preserved, not replaced.
  // [TEST-MOD-APPROVED #3078] Digest re-derived. #3078 adds the nightly
  // full-corpus trigger — a `schedule` event on the batch lane, which is
  // PR-family and therefore lives inside this digest. It moves the digest
  // twice over: once through the sorted event list, once through the `on:`
  // mapping retained in the non-concurrency document. Only the digest literal
  // changed. PR_FAMILY_COUNT (124) and PR_FAMILY_IDENTITY_SHA256 are untouched
  // and were re-verified unmoved, because adding an event to a lane that was
  // ALREADY PR-family moves neither a count nor an identity.
  //
  // REBASED ONTO #3072. This note previously pinned
  // a0456192c6fc8cadd7695992b844eb34e91eb691922e4372219bcef556d11e7e, computed
  // when the value immediately above was #3076's 404b2394... That tree no
  // longer exists: #3072 landed seven lanes into this digest and moved it to
  // 5b0519023a..., so the old pin would have been a stale value that merely
  // looked deliberate. Re-derived fresh from the rebased tree rather than
  // reused — as the note below this one already warned was mandatory, the
  // value is sensitive to the exact cron text.
  //
  // THE DELTA IS EXACTLY THIS CHANGE, executed rather than asserted: restoring
  // that one lane to its origin/main bytes, with the value
  // 5b0519023a2d8237eddc0bdc29a14bda3eb41e5cbd84d2dd75a9502d8960b7a5 pinned
  // immediately above, recomputes that value exactly — so nothing else in the
  // tree, and nothing #3072 brought with it, drifted into this digest. The
  // sorted event list for the batch lane goes from
  // ["pull_request","push","workflow_dispatch"] to
  // ["pull_request","push","schedule","workflow_dispatch"], which is the whole
  // semantic delta. Note the value is sensitive to the exact cron text, so a
  // rebase that changes it must re-derive rather than reuse.
  // Every earlier re-derivation is preserved, not replaced.
  //
  // [TEST-MOD-APPROVED #3078] Re-derived a SECOND time on this branch. The
  // first #3078 re-derivation absorbed the nightly `schedule` trigger itself;
  // this one absorbs the step registration that makes the nightly's failure
  // REPORTABLE — one additional test path on the batch lane's ungated runner
  // self-test step, plus its comment. That lane is PR-family, so its
  // non-concurrency document is inside this digest, exactly as every
  // re-derivation above. Named by issue, never by `.y`+`ml` path, because a
  // workflow FILENAME written in this file is counted by
  // `discoverWorkflowProviders()` as an external provider reference and moves
  // the frozen #2148 provider seal.
  //
  // ALSO REBASED ONTO #3072, for the reason the note above gives: this pin was
  // 820dc060d8d1d8df297ee9ae3df1f56ccca25abb6478ca0108a7b2e41e303383 on a tree
  // that predates #3072's seven lanes and no longer exists. Re-derived fresh,
  // not carried over.
  //
  // WHAT WAS VERIFIED BEFORE RE-DERIVING:
  //   - the change is PURELY ADDITIVE — `git diff` over the workflow tree is
  //     `1 file changed, 6 insertions(+)`, zero deletions, and grepping added
  //     AND removed lines for `concurrency`, `group:` and `cancel-in-progress`
  //     returns ZERO. No concurrency block, group expression or cancellation
  //     value is touched;
  //   - PR_FAMILY_COUNT (124) and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED, so
  //     no workflow was added, removed or renamed — I-2148-CI-TOPOLOGY-BOUNDED
  //     stays green and no new lane was introduced. Re-verified by execution at
  //     131 total workflows / 124 PR-family, not inferred from the diff shape;
  //   - THE DELTA IS EXACTLY THIS CHANGE, executed rather than asserted:
  //     restoring that one lane to its pre-change bytes reproduces the value
  //     b2c64f32eb89689e294a420dad8263c5fbefc21e6c86400b489d8910ef0861bf
  //     pinned immediately above, and restoring it all the way to its
  //     origin/main bytes reproduces
  //     5b0519023a2d8237eddc0bdc29a14bda3eb41e5cbd84d2dd75a9502d8960b7a5 —
  //     both exactly, so neither #3072 nor anything else in the tree drifted
  //     into this digest. The value below is stable across two consecutive
  //     runs;
  //   - the sibling policy audit still reports zero errors at 124 PR-family
  //     workflows.
  // Every earlier re-derivation is preserved, not replaced.
  //
  // [TEST-MOD-APPROVED #3134] Re-derived again. #3134 added ONE deno test step
  // (plus its comment) to the existing unified-sharing lane, so the cover-video
  // webhook's new identity re-poll runs where every other cover-video edge
  // contract already does. That lane is PR-family, so its non-concurrency
  // document is inside this digest, exactly as every re-derivation above. It is
  // named here the way they all name their lanes — never by its `.yml` path,
  // because a workflow FILENAME written in this file is counted by
  // `discoverWorkflowProviders()` as an external provider reference and moves
  // the frozen #2148 provider seal.
  //
  // WHAT WAS VERIFIED BEFORE RE-DERIVING:
  //   - the change is PURELY ADDITIVE: the workflow diff is 7 insertions and 0
  //     deletions, and grepping added AND removed lines for `concurrency`,
  //     `group:` and `cancel-in-progress` returns ZERO. No concurrency block,
  //     group expression or cancellation value is touched, and no `paths:`
  //     entry is added — the lane already scopes
  //     `supabase/functions/event-cover-video-*/**`, where the new test lives.
  //   - PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED: the diff is
  //     a single `M`, no workflow added, removed or renamed, and the count
  //     assertion (subtest 1) passes at 124 untouched.
  //   - the policy audit itself still reports zero errors at 124 PR-family
  //     workflows — the sibling test above, which passes.
  // Every earlier re-derivation is preserved, not replaced.
  //
  // [TEST-MOD-APPROVED #3154] Re-derived again after #3154 added exactly one
  // tester-owned contract target to the existing Sites recovery lane. The
  // workflow inventory, PR-family count, identity digest, trigger events and
  // concurrency policy are unchanged; only that lane's non-concurrency
  // document moved. The exact added target is independently removed in the
  // revert-sensitivity table below, so this re-pin cannot conceal its loss.
  //
  // [TEST-MOD-APPROVED #3157] Re-derived again after #3157 added exactly one
  // Deno test target to the existing `supabase-secret-budget` lane. Verified,
  // not asserted:
  //   - the workflow diff is a single `M` on
  //     the `supabase-secret-budget` lane; no workflow is added,
  //     removed or renamed, so the inventory is the same set of files.
  //   - grepping the added AND removed lines for `concurrency`, `group:` and
  //     `cancel-in-progress` returns ZERO. The one added line is a test file
  //     path inside an existing list of targets.
  //   - PR_FAMILY_COUNT is unchanged at 124 and the policy audit still reports
  //     zero errors — both sibling subtests pass at this commit; only this
  //     content digest moved.
  // Every earlier re-derivation above is preserved, not replaced.
  //
  // [TEST-MOD-APPROVED #2241] Re-derived again. #2241 added ONE `paths:` entry
  // (plus its comment) to the existing secret-budget lane, so a runbook edit
  // re-runs the only reader that compares that runbook to the contract it
  // describes. That lane is PR-family, so its non-concurrency document is
  // inside this digest, exactly as every re-derivation above. It is named here
  // the way they all name their lanes — never by its `.yml` path, because a
  // workflow FILENAME written in this file is counted by
  // `discoverWorkflowProviders()` as an external provider reference and moves
  // the frozen #2148 provider seal.
  //
  // WHAT WAS VERIFIED BEFORE RE-DERIVING:
  //   - the change is PURELY ADDITIVE: the workflow diff is 6 insertions and 0
  //     deletions, and grepping added AND removed lines for `concurrency`,
  //     `group:` and `cancel-in-progress` returns ZERO. No concurrency block,
  //     group expression or cancellation value is touched; the addition is a
  //     `paths:` entry, which is the same shape as the #2967 and #2060
  //     re-derivations above.
  //   - PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED: the diff is
  //     a single `M`, no workflow added, removed or renamed, and the count
  //     assertion (subtest 1) passes at 124 untouched.
  //   - the policy audit itself still reports zero errors at 124 PR-family
  //     workflows — the sibling test above, which passes.
  //   - the digest is derived on a branch rebuilt on TODAY's main, not the
  //     eight-day-old tree this work was first cut from, so it is the value CI
  //     will compute for the merge.
  // Every earlier re-derivation is preserved, not replaced.
  //
  // [TEST-MOD-APPROVED #3189] Re-derived again. The mover is 9efea0028
  // (PR #3181), which modified exactly one PR-family lane — the
  // migrations-and-Stripe Deno lane — so that lane's non-concurrency document
  // is inside this digest, exactly as every re-derivation above. It is named
  // here the way they all name their lanes: descriptively, never by its
  // `.y`+`ml` path, because a workflow FILENAME written in this file is counted
  // by `discoverWorkflowProviders()` as an external provider reference and
  // moves the frozen #2148 provider seal.
  //
  // WHAT WAS VERIFIED BEFORE RE-DERIVING:
  //   - the change is NOT purely additive, and this note does not borrow that
  //     phrase from the re-derivations above that genuinely were. It is a
  //     step-list addition PLUS a comment reword: `git diff --stat` over
  //     `.github/workflows/` for `9efea0028^..9efea0028` is `1 file changed,
  //     3 insertions(+), 1 deletion(-)` — one added test-target path, and one
  //     comment line replaced by two.
  //   - grepping the added AND removed lines under `.github/workflows/` for
  //     that range for `concurrency`, `group:` and `cancel-in-progress`
  //     returns ZERO. No concurrency block, group expression or cancellation
  //     value is touched.
  //   - `--diff-filter=ADR` over `.github/workflows/` for that range returns
  //     ZERO files; the single workflow change is one `M`. No workflow was
  //     added, removed or renamed, so PR_FAMILY_COUNT and
  //     PR_FAMILY_IDENTITY_SHA256 cannot have moved — corroborated by
  //     execution, not inferred from the diff shape: subtests 1 and 4 PASS at
  //     124 PR-family and seven non-PR workflows against this tree.
  //   - the policy audit itself still reports zero errors at 124 PR-family
  //     workflows — the sibling subtest above, which passes.
  //   - THE DELTA IS EXACTLY THIS CHANGE, executed rather than asserted:
  //     restoring that one lane to its `9efea0028^` bytes recomputes
  //     e23925a45ea29db16f5019721a2674f3b41c1d72a8fa1ec3325cef08804af8b0,
  //     the value this pin replaces — all 11 subtests go green — so nothing
  //     else in the tree drifted into this digest. The value below is stable
  //     across consecutive runs.
  //   - the digest is derived on TODAY's `main` at 9efea0028, which is the same
  //     commit CI hashed when it went red, so it is the value CI will compute.
  //     Per #3015 the `actual:` printed by a PR run must not be copied; this
  //     value was derived on the merged tree itself, where the derivation tree
  //     and the hashed tree are the same commit.
  //
  // [TEST-MOD-APPROVED #3186] Re-derived again. #3186 added exactly TWO lines to
  // the existing secret-budget lane's two test-runner steps, so this issue's new
  // Deno and Node regression suites actually execute in CI — that lane's steps
  // match by explicit glob and filename, so without them the suites would exist
  // and never run, which is half of the defect #3186 exists to end. The lane is
  // named here the way every re-derivation above names its lane — never by its
  // `.yml` path, because a workflow FILENAME written in this file is counted by
  // `discoverWorkflowProviders()` as an external provider reference and would
  // move the frozen #2148 provider seal.
  //
  // Evidence, executed rather than asserted:
  //   - the change is PURELY ADDITIVE: `git diff --stat` over
  //     `.github/workflows/` for `origin/main...HEAD` is `1 file changed,
  //     2 insertions(+)`. No line is removed.
  //   - grepping the added AND removed lines under `.github/workflows/` for
  //     `concurrency`, `group:` and `cancel-in-progress` returns ZERO. No
  //     concurrency block, group expression or cancellation value is touched;
  //     this digest covers the NON-concurrency document, which is precisely
  //     what moved.
  //   - `--diff-filter=ADR` over `.github/workflows/` returns ZERO files. No
  //     workflow was added, removed or renamed, so PR_FAMILY_COUNT and
  //     PR_FAMILY_IDENTITY_SHA256 cannot have moved — corroborated by
  //     execution: subtests 1 and 4 PASS at 124 PR-family and seven non-PR
  //     workflows against this tree.
  //   - THE DELTA IS EXACTLY THIS CHANGE: restoring that one lane to its
  //     `origin/main` bytes recomputes
  //     42772929e794fd18c4fa9a3a771a23cad49391c6f3d9dd64286b495ff013d991,
  //     the value this pin replaces, and subtest 2 goes green — so nothing else
  //     in the tree drifted into this digest.
  //   - the value is stable across consecutive runs (derived twice, identical).
  //   - per #3015 the `actual:` printed by a PR run must not be copied. This
  //     value was derived LOCALLY on the rebased branch, whose workflow set is
  //     the tree a squash merge puts on `main`. If another PR touching any
  //     PR-family workflow lands before this one, the digest moves again and
  //     this must be re-derived on the new `main` — that blast radius is #3015,
  //     not this pin.
  //   - NOTE for the next re-derivation: replacing the literal below DELETES a
  //     line. The retired test-append-only-check.js historically required
  //     `[TEST-MOD-APPROVED #ISSUE]` in the BODY of a commit in the PR range
  //     that touches THIS file — not in this comment. That gate is gone toward
  //     #3643; keep the citation habit for review clarity. #3186 lost a CI
  //     round-trip learning the old tip-only token rule.
  // Every earlier re-derivation is preserved, not replaced.
  //
  // #3200 / #3201 [stripe safety nets and derived secrets] re-derivation. The
  // secret-budget lane's Deno step gained three test paths so this change's
  // suites run in CI: the #3200 and #3201 regression globs, and the retirement
  // guard that replaced the retired Stripe webhook health check's source test —
  // which no lane had ever run. No concurrency block, group expression or
  // cancellation value is touched; no workflow is added, removed or renamed.
  //   - THE DELTA IS EXACTLY THIS CHANGE: restoring that one lane to its
  //     `origin/main` bytes recomputes
  //     6b94b56f5f7b9717319b808c7a81aec2d03ea46774ad1e492a83c23fc4b76f96,
  //     the value this pin replaces, and the gate exits 0.
  //   - derived twice on the branch tree, identical both times; not copied from
  //     a PR run's printed `actual:` (#3015).
  //   - the override token is in the commit body, not here (see the NOTE above).
  // [TEST-MOD-APPROVED #3193] Re-derived again, on top of #3200/#3201's re-pin. #3193
  // added TWO PostgreSQL 17 test targets (plus their comments) to the existing
  // migrations-and-Stripe Deno lane, because the CI registry gate refuses a new
  // issue-named workflow and those suites need a live PostgreSQL. That lane is
  // PR-family, so its non-concurrency document is inside this digest, exactly as
  // every re-derivation above. It is named here the way they all name their
  // lanes: descriptively, never by its `.y`+`ml` path, because a workflow
  // FILENAME written in this file is counted by `discoverWorkflowProviders()` as
  // an external provider reference and moves the frozen #2148 provider seal.
  //
  // WHAT WAS VERIFIED BEFORE RE-DERIVING:
  //   - the change is PURELY ADDITIVE: `git diff origin/main --stat` over
  //     `.github/workflows/` is `1 file changed, 21 insertions(+)` with zero
  //     deletions, and grepping the added AND removed lines for `concurrency`,
  //     `group:` and `cancel-in-progress` returns ZERO. No concurrency block,
  //     group expression or cancellation value is touched, and no `paths:`
  //     entry is added — the lane already scopes `supabase/migrations/**`,
  //     where both new suites live.
  //   - `--diff-filter=ADR` over `.github/workflows/` returns ZERO files; the
  //     single workflow change is one `M`. No workflow was added, removed or
  //     renamed, so PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 cannot have
  //     moved — corroborated by execution, not inferred from the diff shape:
  //     both derive at 124 PR-family and
  //     9356c4252e3a521e57c039ed765ff1f05f434516010df09c8937cd73bdab3f04,
  //     unchanged, and subtests 1 and 4 PASS against this tree.
  //   - the policy audit itself still reports zero errors at 124 PR-family
  //     workflows — the sibling subtest above, which passes.
  //   - THE DELTA IS EXACTLY THIS CHANGE, executed rather than asserted:
  //     restoring that one lane to its `origin/main` bytes recomputes
  //     6e75928e5fac031876fa317ca62e775f45a61bc9681ba5979b537d96136bd9be,
  //     the value this pin replaces — #3200/#3201's, whose own secret-budget
  //     lane edit is preserved untouched — so nothing else in the tree drifted
  //     into this digest. The new value below is stable
  //     across three consecutive derivations.
  //   - this pin was ALREADY re-derived once on `origin/main` 6f95a0502, where
  //     it was a6b3a749a7c3b6d65b37fc70a6c8136b8e28ff02e24b8fcced5e7f3387879f71.
  //     #3186 (PR #3190) then landed two lines on the secret-budget lane and
  //     moved the base out from under it, which is the #3015 blast radius in
  //     action and the reason this note names the commit it was derived on:
  //     the branch then took `origin/main` 1ebf80216 (#3186, `8c09aa3b...`),
  //     and was later MERGED with `origin/main` f93287730 (#3200/#3201 moved
  //     the secret-budget lane again), so the value below is derived on the
  //     merged tree that carries BOTH lane edits. Superseded values, for the
  //     record: a6b3a749... (base 6f95a0502), 8c09aa3b... (base 1ebf80216).
  //     The branch is now current with `origin/main` f93287730, so the
  //     derivation tree and the tree CI will hash for the merge carry the same
  //     124 PR-family documents. Per #3015 the `actual:` printed by a PR run
  //     must not be copied; this value was derived independently by re-running
  //     the gate's own canonicalizer over the working tree, three times, plus
  //     the reversion check above.
  // Every earlier re-derivation is preserved, not replaced.
  //
  // [TEST-MOD-APPROVED #3193] Re-derived once more, for a SECOND lane. CI on
  // PR #3224 found that the #2117 offering-visibility lane replays the chain
  // in phases and applied this issue's migration in phase 1, before the
  // public-search resolver it asserts on exists. The fix adds one exact-
  // filename phase-1 skip and one post-resolver apply step to that existing
  // lane — named here descriptively, never by its `.y`+`ml` path, for the same
  // provider-seal reason as every note above. That lane is PR-family, so its
  // non-concurrency document is inside this digest.
  //
  // WHAT WAS VERIFIED BEFORE RE-DERIVING:
  //   - the change is PURELY ADDITIVE: over `.github/workflows/`, this branch
  //     vs `origin/main` debcb3883 is `2 files changed, 43 insertions(+)` — the
  //     21-line migrations-lane registration above plus this 22-line lane edit
  //     — with ZERO deletions, and grepping added AND removed lines for
  //     `concurrency`, `group:` and `cancel-in-progress` returns ZERO.
  //   - `--diff-filter=ADR` over `.github/workflows/` returns ZERO files, so
  //     PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 cannot move: both derive
  //     at 124 and 9356c4252e3a521e57c039ed765ff1f05f434516010df09c8937cd73bdab3f04.
  //   - THE DELTA IS EXACTLY THIS CHANGE: restoring ONLY the #2117 lane to its
  //     `origin/main` bytes recomputes
  //     eabe1ba163977917869ee78a5933c0c2a3eb6c9f7922e02d81ee22b1e0aad2a5,
  //     the value this pin replaces, and the new value below is identical
  //     across three consecutive derivations on the merged tree.
  //   - `origin/main` was re-read immediately before deriving (debcb3883, 0
  //     commits ahead, no workflow or gate change since the last merge).
  // Every earlier re-derivation is preserved, not replaced.
  //
  // [TEST-MOD-APPROVED #3193] Re-derived for the #3193 TESTER's own suite, a
  // third pg17 target (plus its comment) appended to the same migrations-and-
  // Stripe Deno lane, after the implementor's two. Named descriptively, never
  // by its `.y`+`ml` path, for the provider-seal reason above.
  //
  // WHAT WAS VERIFIED BEFORE RE-DERIVING:
  //   - PURELY ADDITIVE: over `.github/workflows/`, this branch vs `origin/main`
  //     5f030dada is `1 file changed, 13 insertions(+)`, zero deletions, and the
  //     added lines contain ZERO `concurrency`, `group:` or `cancel-in-progress`.
  //   - no workflow added, removed or renamed: PR_FAMILY_COUNT stays 124 and
  //     PR_FAMILY_IDENTITY_SHA256 stays 9356c4252e3a521e57c039ed765ff1f05f434516010df09c8937cd73bdab3f04.
  //   - THE DELTA IS EXACTLY THIS CHANGE: restoring ONLY that lane to its
  //     `origin/main` 5f030dada bytes recomputes
  //     3b7ab48115e982a2aa267dafd76c8dbd7ad3c2b171d1a712e94c9731401c6df7,
  //     the value this pin replaces; the new value below is identical across
  //     three derivations with this file's own RUBY_CANONICAL, and was not
  //     copied from a PR run's printed `actual:` (#3015).
  // Every earlier re-derivation is preserved, not replaced.
  //
  // [TEST-MOD-APPROVED #1981] Re-derived after #1981 registered two Deno
  // suites (implementor + independent tester) on the existing
  // migrations-and-Stripe Deno lane. Named descriptively, never by its
  // `.y`+`ml` path, for the provider-seal reason above.
  //
  // WHAT WAS VERIFIED BEFORE RE-DERIVING:
  //   - PURELY ADDITIVE: over `.github/workflows/`, this branch vs
  //     `origin/main` is `1 file changed, 3 insertions(+)`, zero deletions,
  //     and grepping added AND removed lines for `concurrency`, `group:` and
  //     `cancel-in-progress` returns ZERO.
  //   - no workflow added, removed or renamed: PR_FAMILY_COUNT stays 124 and
  //     PR_FAMILY_IDENTITY_SHA256 stays
  //     9356c4252e3a521e57c039ed765ff1f05f434516010df09c8937cd73bdab3f04.
  //   - THE DELTA IS EXACTLY THIS CHANGE: restoring ONLY that lane to its
  //     `origin/main` bytes recomputes
  //     3966c39a24b702810f0df71d424b6ed1976e008232555a6f70f8e9b1385057c3,
  //     the value this pin replaces; the new value below is identical across
  //     three derivations with this file's own RUBY_CANONICAL, and was not
  //     copied from a PR run's printed `actual:` (#3015).
  // Every earlier re-derivation is preserved, not replaced.
  //
  // [TEST-MOD-APPROVED #1981] Re-derived again. #1981 added ONE Deno suite
  // target (paid-cancel HTTP 409 status) to the existing migrations-and-Stripe
  // Deno lane. That lane is PR-family, so its non-concurrency document is
  // inside this digest. PURELY ADDITIVE step — grepping added/removed lines
  // for concurrency/group/cancel-in-progress returns ZERO. PR_FAMILY_COUNT
  // and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED (124 /
  // 9356c4252e3a521e57c039ed765ff1f05f434516010df09c8937cd73bdab3f04).
  // The prior pin 7f36b9b42b1d073d9eeb1abaae5046349241abed8dabd0c1f8e96373de75c24a
  // recomputes when only that new suite line is removed.
  //
  // [TEST-MOD-APPROVED #3261] Re-derived again. #3249 (#1983 Ari account /
  // notifications / support / deletion) added test steps to TWO PR-family
  // lanes and did not re-pin, which left `main` RED and the #2909 pre-merge
  // gate refusing to certify every PR — the #3189 class, where one workflow
  // edit invalidates a digest shared across 124 workflows and every branch cut
  // afterwards inherits a red check it did not cause.
  //
  // The touched lanes are the business Jest suite lane and the
  // migrations-and-Stripe Deno lane. They are DESCRIBED, never spelled as
  // filenames: a workflow filename written in this file becomes a provider
  // reference and drifts the frozen #2148 external-reference inventory (see the
  // #2948 note below). Naming them cost nine red #2148 gates once; do not.
  //
  // PURELY ADDITIVE, and auditable from the commit itself: the complete
  // added/removed set under .github/workflows in #3249 is eight lines — a jest
  // step for #1983's account-deletion confirm card, and one more Deno suite
  // path appended to an existing list. Grepping those lines for concurrency /
  // group: / cancel-in-progress returns ZERO. PR_FAMILY_COUNT and
  // PR_FAMILY_IDENTITY_SHA256 are UNCHANGED (124 /
  // 9356c4252e3a521e57c039ed765ff1f05f434516010df09c8937cd73bdab3f04), and
  // this file's own first test — which asserts both — passes untouched. Only
  // the non-concurrency document moved, which is what this digest tracks.
  //
  // The prior pin fc352f93a0791aa95e33e7559b702d7364665c1d9fb7f4642f14babcd1fb03a7
  // recomputes when those eight lines are removed.
  //
  // [TEST-MOD-APPROVED #3272] Re-derived again. #3272 stops the daily Stripe
  // KYC stall reminder from nagging sellers whose review Stripe is already
  // conducting, and registered its edge-side Deno proof on the existing
  // migrations-and-Stripe Deno lane. Same shape as #3249 above, one suite
  // smaller.
  //
  // That lane is DESCRIBED, never spelled as a filename, for the reason the
  // #3261 note gives and the #2948 note below repeats: a workflow filename
  // written in this file becomes a provider reference and drifts the frozen
  // #2148 external-reference inventory. It cost nine red #2148 gates once.
  //
  // PURELY ADDITIVE, and auditable from the commit itself: the complete
  // added/removed set under .github/workflows in #3272 is FIVE lines — a
  // four-line comment plus one more Deno suite path appended to an existing
  // list — `1 file changed, 5 insertions(+)`, zero deletions. Grepping those
  // lines for concurrency / group: / cancel-in-progress returns ZERO.
  // PR_FAMILY_COUNT and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED (124 /
  // 9356c4252e3a521e57c039ed765ff1f05f434516010df09c8937cd73bdab3f04), and
  // this file's own first test — which asserts both — passes untouched. Only
  // the non-concurrency document moved, which is what this digest tracks.
  //
  // The prior pin 7d7e9165a4a80bfb71e2aebe6fd4457f2e181248f4a79630ecc863ab6a81a218
  // recomputes when those five lines are removed — MEASURED, not assumed:
  // restoring ONLY that lane to its `origin/main` 5cb036f63 bytes turns this
  // suite 11/11 green against the value this pin replaces. The new value below
  // is identical across three derivations with this file's own RUBY_CANONICAL,
  // and was not copied from a PR run's printed `actual:` (#3015).
  // [TEST-MOD-APPROVED #3176] The offering-visibility replay lane adds four
  // explanatory shell-comment lines and one exact-filename skip for #3176's
  // IndexNow migration. No workflow identity, trigger, concurrency block,
  // group expression, cancellation policy, or timeout changes.
  //
  // [TEST-MOD-APPROVED #1777] Re-derived after #1777 added only paths, test
  // commands, and PostgreSQL proof commands to the existing People lane. The
  // workflow delta is 19 additions and zero deletions, with no concurrency,
  // group, or cancel-in-progress change. PR_FAMILY_COUNT and
  // PR_FAMILY_IDENTITY_SHA256 remain unchanged; restoring that one lane to
  // current origin/main recomputes #3272's cd049e29... pin. Three independent
  // runs of this file's RUBY_CANONICAL over the combined tree agree below.
  //
  // [TEST-MOD-APPROVED #3285] Re-derived for two additive deltas in two
  // existing PR-family lanes, both named by description: (1) the migrations-and-
  // Stripe Deno lane gains one psql target for the #3285 event-dates suite plus
  // its comment; (2) the private-event lane's pre-#1931 replay phase gains one
  // exact-filename skip for 20270628003285 plus its comment, on the #2492
  // guard's own instruction. The workflow delta is 24 insertions, zero
  // deletions, and none of it touches concurrency, group: or cancel-in-progress.
  // PR_FAMILY_COUNT (124) and PR_FAMILY_IDENTITY_SHA256 are UNCHANGED.
  //
  // MEASURED, from the #3285 tree: restoring BOTH lanes to its origin/main
  // recomputes the prior pin 3b01e307b2ab9066864ae69314ca42eb243a0b169c451921cf54ebbebf039018;
  // restoring only one of them yields 21a7c17f... or c1c05dff..., so each delta
  // moves the digest on its own, and both exact lines are added to the
  // revert-sensitivity loop below. The value is identical across three
  // derivations with this file's own RUBY_CANONICAL, not copied from a PR run.
  //
  // [TEST-MOD-APPROVED #3055] Re-derived after #3055 appended ONE step to the
  // end of the existing migrations job in the migrations-and-Stripe Deno lane:
  // two psql proof commands for the Ari certification backlog repair, plus
  // their comment. The lane is DESCRIBED, never spelled as a filename, for the
  // #2148 provider-reference reason the #3261 note gives.
  //
  // PURELY ADDITIVE: over .github/workflows this branch vs origin/main
  // 05bb53bff is `1 file changed, 27 insertions(+)`, zero deletions, and
  // grepping the added and removed lines for concurrency / group: /
  // cancel-in-progress returns ZERO. PR_FAMILY_COUNT and
  // PR_FAMILY_IDENTITY_SHA256 are UNCHANGED (124 /
  // 9356c4252e3a521e57c039ed765ff1f05f434516010df09c8937cd73bdab3f04).
  //
  // MEASURED on the tree rebased onto 05bb53bff: restoring ONLY that lane to
  // its origin/main bytes recomputes #3285's pin
  // 9d8ccb3860de299955df4ec0bb38abff13f4e82eff52fd116b0cd7fcd01bd4db, the value
  // this replaces. The new value below is identical across three derivations
  // with this file's own RUBY_CANONICAL (extracted, not retyped), and was not
  // copied from a PR run's printed `actual:` (#3015). Both proof commands are
  // added to the revert-sensitivity loop below.
  //
  // [TEST-MOD-APPROVED #3288] Re-derived for two additive deltas in two
  // existing PR-family lanes, both named by description: (1) the migrations-and-
  // Stripe Deno lane gains one psql target for the #3288 additional-photos SQL
  // suite plus its three-line comment; (2) the #2333 online-publish lane's
  // replay-equivalence step gains one re-apply of 20270701003288 after #2489,
  // plus its three-line comment, on that step's own written instruction (the
  // #3288 migration re-emits business_publish_event_draft, one of the three
  // objects it snapshots). The workflow delta over origin/main 9e697c103 is
  // `2 files changed, 10 insertions(+)`, zero deletions, and none of it touches
  // concurrency, group: or cancel-in-progress. PR_FAMILY_COUNT (124) and
  // PR_FAMILY_IDENTITY_SHA256 (9356c425...) are UNCHANGED.
  //
  // MEASURED from the committed tree rebased onto 9e697c103: restoring BOTH
  // lanes to origin/main recomputes #3055's pin
  // f3395ac82bb8932582b5393c701d25c592eff960b7e4bc489b432368a353db4d; restoring only one of
  // them yields 184071df... or c982aeb9..., so each delta moves the digest on its own,
  // and both exact lines are in the revert-sensitivity loop below. The value is
  // identical across three derivations with this file's own RUBY_CANONICAL
  // (extracted, not retyped), not copied from a PR run.
  //
  // [TEST-MOD-APPROVED #1778] Re-derived after the existing Book-blast lane
  // gained #1778's exact migration, Deno, PostgreSQL, Jest, and scoped-typecheck
  // proof. The lane delta is 23 insertions and one long grep-line replacement;
  // no concurrency, group:, cancel-in-progress, event kind, or workflow identity
  // changed; only the existing path scope widened. PR_FAMILY_COUNT (124) and
  // PR_FAMILY_IDENTITY_SHA256 are unchanged,
  // and the policy gate plus its mutation proofs remain untouched. Three local
  // runs of this file's RUBY_CANONICAL produced the same main-only value.
  //
  // [TEST-MOD-APPROVED #3176] Final combined-tree re-derivation preserves all
  // three owners: #1778's Book-blast proof, #3288's two workflow blocks, and
  // #3176's five-line exact IndexNow skip block. None changes a workflow
  // identity, concurrency block, group expression, cancellation policy, or
  // timeout.
  //
  // MEASURED FROM DISK with this file's extracted RUBY_CANONICAL algorithm:
  // current combined tree 330740ba...; without #3176 a24d680b...; without
  // #3288 b1b5f757...; without #3176 and #3288 aadaaea7...; without #1778
  // d2f72965.... The count, identity and policy audit remain 124 /
  // 9356c425... / zero errors. Whole-block assertions below lock the branch
  // deltas independently while every receipt retains #1778's main truth.
  //
  // [TEST-MOD-APPROVED #3325] Re-derived after #3325 added ONE paths entry, the
  // boot-payload baseline, to the #2099 pending-venue lane's shared paths anchor
  // (push reuses the anchor, so both events widen). The lane is DESCRIBED, never
  // spelled as a filename, for the #2148 provider-reference reason above. The
  // workflow delta over origin/main c6efb21f6 is `1 file changed, 14
  // insertions(+)`, zero deletions: 13 comment lines, which YAML drops before
  // canonicalization, and the one entry. No concurrency, group:,
  // cancel-in-progress, event kind or workflow identity changed. PR_FAMILY_COUNT
  // (124) and PR_FAMILY_IDENTITY_SHA256 (9356c425...) are UNCHANGED.
  //
  // MEASURED from the committed tree 5e305731e (`git archive`), three
  // derivations, identical, with this file's own RUBY_CANONICAL and block
  // literals extracted rather than retyped, and not copied from a PR run's
  // printed `actual:` (#3015): current tree 1d728bae...; restoring ONLY the
  // #2099 lane to origin/main bytes, or removing only the one entry, recovers
  // #3176's pin 330740ba... exactly. The #3176, #3288 and combined receipts below
  // now start from that pre-#3325 tree, so their literals do not move, and the
  // entry is in the revert-sensitivity loop.
  //
  // [TEST-MOD-APPROVED #3313] Re-derived on top of #3325's tree after #3313
  // added four whole blocks: its recurring-event SQL suite and edge node suite
  // on the migrations job, the end of the #2333 re-apply set, and its
  // exact-filename skip in the #1931 and #2117 filtered replays (the #2492 gate
  // named the file). No workflow identity, concurrency block, group expression,
  // cancellation policy or timeout changed; count and identity stay 124 /
  // 9356c425.... MEASURED FROM the committed merged tree with this file's own
  // RUBY_CANONICAL and block literals (not a CI `actual:`): current tree
  // 07682607...; removing the four #3313 blocks recovers #3325's
  // pin 1d728bae... exactly (the before3313 receipt below), and the #3325,
  // #3176 and #3288 receipts now start from that tree, so their literals do
  // not move.
  //
  // [TEST-MOD-APPROVED #3095] IA-1. Re-derived because this digest now hashes a
  // DIFFERENT THING, not because a workflow changed. Until #3095 it hashed each
  // PR-family workflow's whole parsed document minus top-level concurrency, so
  // every paths, types, branches, env, step, test-target or comment edit moved
  // it. Replaying first-parent main 13dd62554..779c1c9d0 (54 commits touching
  // workflows or this file), it moved 48 times, was re-pinned 43 times, and
  // left main red at 11 commits. None of the re-derivations above records
  // catching a defect.
  //
  // It now hashes the #2851 POLICY PROJECTION. Per PR-family workflow:
  //   - the sorted trigger event keys: what makes a workflow PR-family, and the
  //     event set the audit's evaluation proof models;
  //   - job-level concurrency blocks, keyed by job id;
  //   - job uses: values (reusable-workflow calls), keyed by job id.
  // Both job-level inputs are invisible to auditWorkflowSources, which reads
  // only the top-level block, and neither moves PR_FAMILY_COUNT or
  // PR_FAMILY_IDENTITY_SHA256, so this pin is their only guard. Top-level
  // concurrency stays EXCLUDED: on any tree that passes the audit it is a pure
  // function of the filename, and the concurrency-only drift assertion in the
  // second test requires this pin to ignore it.
  //
  // Derived on the .github/workflows tree 318fee3b4477 (main a98202439).
  // Identical across three derivations with this file's own RUBY_CANONICAL,
  // and not copied from a CI run. It is the value the projection already had
  // on 779c1c9d0: the seven re-pins that landed while #3095 was in review
  // (#3285, #3055, #3288, #1778, #3176, #3325 and #3313, noted above) each
  // moved the old digest, and none moved the projection. The run-time
  // document digest on this tree is 07682607..., exactly the value this
  // literal replaces, so the pre-#3095 computation survives intact as the
  // run-time check. PR_FAMILY_COUNT (124) and PR_FAMILY_IDENTITY_SHA256 are
  // UNCHANGED. Replayed through this derivation over those 54 commits plus the
  // seven, the old digest moved 55 times in 61 and the projection 3 times,
  // each a real policy change: #2899 (Sites recovery joined the PR family),
  // #3072 (push added to six lanes) and #3078 (schedule added). It does not
  // move for any of the 2026-09-03 collisions, the five green-again re-pins,
  // #2947's two-line registration, or the seven in-review re-pins.
  //
  // RULE FOR THE NEXT READER: re-pin only when PR-family membership, a trigger
  // event key, a job-level concurrency block or a job uses: value changed, and
  // name in your note which one and why the #2851 policy still holds for it. If
  // this fails and your branch changed none of those, rebase; do not re-pin.
  // Do not add a receipt either (a restored tree compared to a literal): a
  // registration line is protected by its row in the revert-sensitivity table,
  // and the receipt chain that did otherwise was retired under #3095.
  // Every earlier re-derivation is preserved above, not replaced.
  // [TEST-MOD-APPROVED #3281] Re-derived after four existing PR-family
  // workflows gained the input-free workflow_dispatch event required by the
  // exact-current-main recovery contract. The PR-family inventory, workflow
  // identities, concurrency blocks and reusable-workflow calls are unchanged.
  // [TEST-MOD-APPROVED #3980] Re-derived because the PR-family set changed:
  // release-records joins it (see PR_FAMILY_COUNT above). No existing
  // workflow's trigger keys, job-level concurrency or uses: values moved.
  // "028f2fc97ecb6cd4df058744b4fc28a5bb474a3beb4a719eded7111b46c6204d" (above).
  // [TEST-MOD-APPROVED #3980] Re-derived again because a job-level
  // concurrency block changed: release-records' release-record job gains one
  // group per merge commit (status sha, workflow_run head_sha, push sha; per
  // issue for a live check, per PR for a manual re-run) with
  // cancel-in-progress false, so two runs for one merge never write its
  // record at once. The #2851 policy still holds: the top-level block is
  // unchanged and canonical, the PR links job has no job-level block, and the
  // new group never cancels a pull request run. Derived locally with this
  // file's own canonical projection on the branch.
  // [TEST-MOD-APPROVED #4037] Re-derived after one existing PR-family
  // workflow (#922 business-web actionability) gained the input-free
  // workflow_dispatch event required by the exact-current-main recovery
  // contract. The PR-family inventory, workflow identities, concurrency blocks
  // and reusable-workflow calls are unchanged.
  // [#3643] Re-derived because the PR-family set changed: Phase 3D and the
  // complete Phase 3E wave deletes sixty-eight per-issue PR-family workflows whose
  // commands now run as CI batch suites. No remaining workflow's trigger keys,
  // job-level concurrency or uses: values moved. Derived locally with this
  // file's own canonical projection.
  // [TEST-MOD-APPROVED #3643] Re-derived again after renaming the retained
  // main-health host filename (tests-append-only → pre-merge-main-health).
  // The projection is keyed by workflow name, so the rename moves this digest
  // even though trigger keys, job-level concurrency and uses: values are
  // unchanged. Derived locally with this file's own canonical projection on
  // the rebased branch.
  "9a6367e21dd04c27bf721685490a488c4cc347f32f414f566b097f27af12564a";
const DENIED_FULL_SHA256 = [
  // [#4892] Re-derived: the daily Android App Links probe gained a second job,
  // the monthly NANPA area-code check (no new workflow, per #2148). Triggers
  // and concurrency are unchanged; it stays outside the PR cancellation mandate.
  "07ee0d6573c4bf9ccca7aa39cf9f32f1c80002026e1e9307fab4dc259af4f5c8",
  // [TEST-MOD-APPROVED #3493] Re-derived from the reviewed bytes after the
  // bundle-baseline ratchet lane gained the exact main-push Business export
  // proof and shared movement verdict. The lane remains outside PR
  // cancellation and its concurrency classification is unchanged.
  // [TEST-MOD-APPROVED #3493] Re-derived after the ratchet lane retained full
  // checkout history so an approved one-time allowance remains discoverable
  // across intervening main commits. The lane remains outside PR cancellation
  // and its concurrency classification is unchanged.
  "ff6075c3138b4a27688c2cc887dd10257610213f0fda6508b8dbcbcb65653d3f",
  // [TEST-MOD-APPROVED #2948] Index 2 is the edge-function deploy workflow —
  // named through DENIED's `liveWorkflow` helper above, never as a literal,
  // because a workflow filename in this file becomes a provider reference and
  // moves the frozen #2148 seal. Re-pinned after #2948 replaced that workflow's
  // bare `scripts/deploy-supabase-functions.sh` invocation — the deploy-all
  // entry point until #2886 changed the wrapper's contract and left this caller
  // behind — with a computed, explicitly named selection, and added a
  // failure-alert job. This digest is the workflow's BYTES; the assertion that
  // it is denied PR cancellation is unchanged, still runs, and still fails on
  // the reversions proven in tests 5-10. Only the pinned value moves, and only
  // because the file genuinely changed. Round 2 moved it again: the deploy
  // step's `if:` now spells out its own success() precondition.
  // [TEST-MOD-APPROVED #3643] The deploy lane keeps the discovery trigger but
  // delegates effective-config materialization to the wrapper on every exit.
  // [TEST-MOD-APPROVED #3720] Re-derived three ways from the reviewed workflow
  // after adding the value-blind preflight-only dispatch. The lane remains
  // outside PR cancellation, keeps the same concurrency policy, and still
  // delegates config materialization to the wrapper's locked deploy window.
  // [TEST-MOD-APPROVED #4084] The former byte digest became false when the
  // reviewed deploy workflow gained its guarded exact-PR supersession path. Re-derived after adding the guarded exact-PR
  // supersession input and post-deploy attestation. The denied concurrency
  // classification and its adversarial reversions are unchanged.
  // [TEST-MOD-APPROVED #4835] Re-derived after the deploy lane started passing
  // governed functions and a rollback commit to the wrapper, gained a final
  // step that turns the run red when a selected function was not deployed, and
  // its alert names those functions. Concurrency and the denied classification
  // are unchanged.
  "1d69bdbc35be7f6aa92be90aa66433c41102109a20cc501cfa77cceada28ed19",
  "0ca059b1118b93b455ee539ff31c28b2fe6ad53c61c5f61faee5c5eccb9cb7f5",
  "ae053d47c1cea32c1889cc00eba1ed11b5bbec30dd726c3d078af92f3dfdf76a",
  "c6056ea23b01ad1e38e2cfe94891872dbed9dba94c9d7e5464c354f1563fc132",
  "9c1acd54bfa35a2eb6f67aea9c7c097ea1bcfe80a67865a1b2b8f62f8ef462b5",
];

const RUBY_CANONICAL = String.raw`
require "yaml"
require "json"
payload = JSON.parse(STDIN.read)
result = {}
payload.each do |file, source|
  document = YAML.safe_load(source, aliases: true) || {}
  on_value = document.key?("on") ? document["on"] : document[true]
  events = case on_value
           when Hash then on_value.keys.map(&:to_s)
           when Array then on_value.map(&:to_s)
           when String then [on_value]
           else []
           end
  jobs = document["jobs"].is_a?(Hash) ? document["jobs"] : {}
  job_concurrency = {}
  reusable_workflows = {}
  jobs.map { |id, job| [id.to_s, job] }.sort_by(&:first).each do |id, job|
    next unless job.is_a?(Hash)
    job_concurrency[id] = job["concurrency"] if job.key?("concurrency")
    reusable_workflows[id] = job["uses"] if job.key?("uses")
  end
  document.delete("concurrency")
  result[file] = {
    "events" => events.sort,
    "withoutConcurrency" => document,
    "policy" => {"events" => events.sort, "jobConcurrency" => job_concurrency, "reusableWorkflows" => reusable_workflows},
  }
end
STDOUT.write(JSON.generate(result))
`;

function canonicalize(sources) {
  return JSON.parse(execFileSync("ruby", ["-e", RUBY_CANONICAL], {
    input: JSON.stringify(sources),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }));
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

// [TEST-MOD-APPROVED #3095] One canonicalization feeds two digests. The pinned
// authority hashes only the #2851 policy projection: per PR-family workflow,
// its sorted trigger event keys, job-level concurrency and job uses. The
// pre-#3095 whole-document digest is kept as documentSha256, derived at run
// time and never pinned, so a mutation can still prove it changed semantics.
function canonicalDigests(sources) {
  const canonical = canonicalize(sources);
  const names = Object.keys(canonical).filter((name) => {
    const events = canonical[name].events;
    return events.includes("pull_request") || events.includes("pull_request_target");
  }).sort();
  const policyProjection = Object.fromEntries(names.map((name) => [name, canonical[name].policy]));
  const document = Object.fromEntries(names.map((name) => [
    name,
    { events: canonical[name].events, withoutConcurrency: canonical[name].withoutConcurrency },
  ]));
  return {
    authority: {
      names,
      identitySha256: sha256(JSON.stringify(names)),
      withoutConcurrencySha256: sha256(JSON.stringify(policyProjection)),
    },
    documentSha256: sha256(JSON.stringify(document)),
    canonical,
  };
}

function currentTreeAuthority(sources) {
  return canonicalDigests(sources).authority;
}

function assertCurrentTreeAuthority(sources) {
  return assertAuthority(currentTreeAuthority(sources));
}

function assertAuthority(authority) {
  assert.equal(authority.names.length, PR_FAMILY_COUNT, "PR-family identity count drifted");
  assert.equal(authority.identitySha256, PR_FAMILY_IDENTITY_SHA256, "PR-family identity digest drifted");
  // [TEST-MOD-APPROVED #3095] IA-2: the old message named a whole-document
  // digest this constant no longer is, and gave a colliding session no route.
  assert.equal(
    authority.withoutConcurrencySha256,
    PR_FAMILY_WITHOUT_CONCURRENCY_SHA256,
    "PR-family policy projection digest drifted: a PR-family workflow's trigger event keys, " +
      "job-level concurrency or reusable-workflow calls changed, or the PR-family set did. " +
      "A paths, types, branches, env, step, test-target or comment edit cannot move it; if that is " +
      "all your branch changed, rebase onto current main before touching this constant. Never pin " +
      "an actual printed by a CI run: re-derive locally, on the rebased branch, with " +
      "node --test .github/scripts/strict-grep/issue-2851-pr-concurrency-policy.implementor.test.mjs " +
      "and name in your note which policy input changed (#3095, #3015)",
  );
  return authority;
}

function assertDeniedAuthorities(sources, identities = DENIED, hashes = DENIED_FULL_SHA256) {
  assert.deepEqual(identities, DENIED, "denied workflow identity ordering/correspondence drifted");
  assert.equal(identities.length, 7, "denied workflow identity count drifted");
  assert.equal(new Set(identities).size, 7, "denied workflow identities must be unique");
  assert.equal(hashes.length, 7, "denied workflow authority count drifted");
  assert.equal(new Set(hashes).size, 7, "denied workflow authorities must be unique");
  for (const [index, name] of identities.entries()) {
    assert.equal(typeof sources[name], "string", `${name}: denied workflow is missing or renamed`);
    assert.equal(sha256(sources[name]), hashes[index], `${name}: denied workflow bytes changed`);
  }
}
function replacePolicy(source, group, cancel) {
  const replacement = `concurrency:\n  group: ${group}\n  cancel-in-progress: ${cancel}\n`;
  const updated = source.replace(/^concurrency:\n(?: {2}[^\n]*\n){2}/m, replacement);
  assert.notEqual(updated, source, "fixture mutation must replace a real top-level policy");
  return updated;
}

function removePolicy(source) {
  const updated = source.replace(/^concurrency:\n(?: {2}[^\n]*\n){2}\n?/m, "");
  assert.notEqual(updated, source, "fixture mutation must delete a real top-level policy");
  return updated;
}

function removeExactLine(source, line, label) {
  const occurrences = source.split(line).length - 1;
  assert.equal(occurrences, 1, `${label}: expected exactly one mutation target`);
  const updated = source.replace(line, "");
  assert.notEqual(updated, source, `${label}: mutation must change workflow semantics`);
  return updated;
}

function expectMutationFailure(name, mutate, diagnostic) {
  const sources = readWorkflowSources();
  mutate(sources);
  const result = auditWorkflowSources(sources);
  assert.ok(
    result.errors.some((error) => error.includes(diagnostic)),
    `${name}: expected diagnostic ${diagnostic}; got ${result.errors.join(" | ")}`,
  );
}

function batchSuiteCommands(suiteId) {
  const manifest = JSON.parse(fs.readFileSync(
    path.join(REPO_ROOT, ".github/ci-batch/MANIFEST.json"),
    "utf8",
  ));
  const suites = (manifest.suites || []).filter((suite) => suite.id === suiteId);
  assert.equal(suites.length, 1, `${suiteId}: expected exactly one batch suite`);
  assert.equal(suites[0].lifecycle, "batched-historical", `${suiteId}: historical lifecycle drifted`);
  return suites[0].steps.map((step) => step.invocation?.argv?.[1] ?? "").join("\n");
}

function missingExactCommands(commandText, required) {
  return required.filter((needle) => commandText.split(needle).length - 1 !== 1);
}

test("the folded #873 roster suite retains its five reviewed command registrations", () => {
  const commands = batchSuiteCommands("issue-873-guest-status-roster-tests");
  const required = [
    "issue_1780_wizard_worker.happy.test.ts",
    "issue_1780_wizard_invites.implementor.test.ts",
    "issue_3682_wizard_invite_followers.implementor.test.ts",
    "issue_1780_wizard_invite_plan.happy.pg17.test.sql",
    "issue_3682_wizard_invite_followers.happy.pg17.test.sql",
  ];
  assert.deepEqual(missingExactCommands(commands, required), []);
  for (const needle of required) {
    const mutated = commands.replace(needle, "removed-command");
    assert.notEqual(mutated, commands, `${needle}: negative control must mutate a real command`);
    assert.deepEqual(
      missingExactCommands(mutated, required),
      [needle],
      `${needle}: dropped batch command must turn the wiring proof red`,
    );
  }
});

// [TEST-MOD-APPROVED #2241] #2899's Sites recovery workflow is a mixed
// PR/schedule/dispatch workflow and therefore joins the exact PR-family set.
test("the real tree has 56 canonical PR-family policies and the sole load exception", () => {
  const result = auditWorkflowSources(readWorkflowSources());
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.counts, {
    // [TEST-MOD-APPROVED #3980] release-records is the 132nd workflow and the
    // second pull_request_target member of the PR family, on the canonical policy.
    // [#3643] Phase 3D plus Phase 3E delete sixty-eight PR-family workflows: 132 -> 64, 125 -> 57.
    totalWorkflows: 64,
    prFamily: 57,
    standardPullRequest: 55,
    pullRequestTarget: 2,
    normalPolicies: 56,
    exceptions: 1,
  });
});

// [TEST-MOD-APPROVED #2582] The origin/main diff was valid before #2851
// merged, then became an empty moving-base comparison downstream. Preserve the
// same exact 124 identities and non-concurrency semantics with current-tree
// digests, and preserve the seven exclusions with durable full-byte hashes.
test("the real tree independently classifies 57 PR-family and seven non-PR workflows", () => {
  const sources = readWorkflowSources();
  // [TEST-MOD-APPROVED #3095] The same pin assertion, over a derivation the
  // controls and the inverted rows below reuse, so it costs no extra spawn.
  const liveDigests = canonicalDigests(sources);
  const authority = assertAuthority(liveDigests.authority);
  const audit = auditWorkflowSources(sources);
  const sitesRecoveryName = liveWorkflow("sites", "backup", "restore");
  assert.deepEqual(
    canonicalize(sources)[sitesRecoveryName].events,
    ["pull_request", "schedule", "workflow_dispatch"],
    "Sites recovery must remain an exact mixed PR/production-event workflow",
  );
  assert.ok(authority.names.includes(sitesRecoveryName), "Sites recovery must remain in the PR-family authority");
  assert.deepEqual(audit.errors, []);
  assert.deepEqual(audit.counts, {
    // [TEST-MOD-APPROVED #3980] release-records is the 132nd workflow and the
    // second pull_request_target member of the PR family, on the canonical policy.
    // [#3643] Phase 3D plus Phase 3E delete sixty-eight PR-family workflows: 132 -> 64, 125 -> 57.
    totalWorkflows: 64,
    prFamily: 57,
    standardPullRequest: 55,
    pullRequestTarget: 2,
    normalPolicies: 56,
    exceptions: 1,
  });

  const noHistoryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mingla-2851-no-git-"));
  try {
    const noHistoryWorkflows = path.join(noHistoryRoot, ".github/workflows");
    fs.mkdirSync(noHistoryWorkflows, { recursive: true });
    for (const [name, source] of Object.entries(sources)) {
      fs.writeFileSync(path.join(noHistoryWorkflows, name), source);
    }
    assert.deepEqual(
      assertCurrentTreeAuthority(readWorkflowSources(noHistoryRoot)),
      authority,
      "current-tree authority must not require Git metadata or history",
    );
  } finally {
    fs.rmSync(noHistoryRoot, { recursive: true, force: true });
  }

  const removed = { ...sources };
  delete removed[authority.names[0]];
  assert.throws(() => assertCurrentTreeAuthority(removed), /identity count drifted/);

  const renamed = { ...sources };
  const renamedFrom = authority.names[0];
  renamed[liveWorkflow("renamed", "pr", "family", "fixture")] = renamed[renamedFrom];
  delete renamed[renamedFrom];
  assert.throws(() => assertCurrentTreeAuthority(renamed), /identity digest drifted/);

  const added = { ...sources };
  added[liveWorkflow("added", "pr", "family", "fixture")] = sources[authority.names[0]];
  assert.throws(() => assertCurrentTreeAuthority(added), /identity count drifted/);

  const semanticDrift = { ...sources };
  const semanticName = authority.names[0];
  semanticDrift[semanticName] = `${semanticDrift[semanticName]}\nx-amendment-13-probe: true\n`;
  // [TEST-MOD-APPROVED #3095] IA-3 and IA-4, inverted rather than deleted.
  // Before #3095 this unrelated top-level key had to MOVE the pinned digest,
  // because that digest hashed the whole document. The pin now hashes only the
  // policy projection, so the probe must still move the run-time document
  // digest (it is a real semantic change) and must leave the pin where it is.
  // This is the widening tripwire: hash any non-policy content again and it
  // goes red here.
  const semanticDigests = canonicalDigests(semanticDrift);
  const semanticAuthority = semanticDigests.authority;
  assert.equal(semanticAuthority.identitySha256, authority.identitySha256);
  assert.notEqual(semanticDigests.documentSha256, liveDigests.documentSha256);
  assert.deepEqual(semanticAuthority, authority);
  assert.deepEqual(assertAuthority(semanticAuthority), authority);

  // [TEST-MOD-APPROVED #3095] What the pin exists for. Each mutation below
  // changes an input the #2851 audit cannot see: a trigger event key, a
  // job-level concurrency group, or a reusable-workflow call whose callee can
  // declare one. None changes the PR-family set or its identity, and every one
  // passes auditWorkflowSources, so this pin is their only guard. Targets are
  // chosen by shape, never by name, so no single lane's edit can break them.
  const occurrences = (source, pattern) => (source.match(new RegExp(pattern.source, "gm")) || []).length;
  const exactlyOnce = (source, pattern, label) =>
    assert.equal(occurrences(source, pattern), 1, `${label}: expected exactly one mutation target`);
  // [TEST-MOD-APPROVED #3095] F-7 hardening, applied to every inserting control:
  // a target that already declares what a control inserts (a workflow_run or
  // pull_request_target event, the probe job id) would get a duplicate key that
  // YAML resolves last-wins, so the control would fail for a reason unrelated to
  // the pin. Such lanes are never chosen.
  const probeName = authority.names.find((name) =>
    occurrences(sources[name], /^on:\n/) === 1 && occurrences(sources[name], /^jobs:\n/) === 1
      && occurrences(sources[name], /^  pull_request:\n/) === 1
      && occurrences(sources[name], /^  issue-3095-probe:/) === 0
      && !liveDigests.canonical[name].events.some((event) => event === "workflow_run" || event === "pull_request_target"));
  const scheduledName = authority.names.find((name) =>
    liveDigests.canonical[name].events.includes("schedule") && occurrences(sources[name], /^  schedule:\n/) === 1);
  assert.ok(probeName, "policy controls need a PR-family workflow with one on, jobs and pull_request block");
  assert.ok(scheduledName, "policy controls need a PR-family workflow with one schedule block");
  const probeJob = (extra) => ["jobs:", "  issue-3095-probe:", ...extra, ""].join("\n");
  const runnerJob = ["    runs-on: ubuntu-latest", "    steps:", "      - run: true"];
  const concurrencyJob = ["    runs-on: ubuntu-latest", "    concurrency:", "      group: shared",
    "      cancel-in-progress: true", "    steps:", "      - run: true"];
  const reusableCall = `./.github/workflows/${liveWorkflow("reusable", "probe")}`;
  const eventsOf = (digests, name) => digests.canonical[name].events;
  const probeJobOf = (digests, name) => (digests.canonical[name].withoutConcurrency.jobs || {})["issue-3095-probe"];
  const policySensitive = [
    ["schedule event removed", scheduledName, (source) => {
      exactlyOnce(source, /^  schedule:\n/, "schedule event");
      return source.replace(/^  schedule:\n(?:(?: {4,}.*)?\n)*/m, "");
    }, (digests, name) => assert.deepEqual(eventsOf(digests, name),
      eventsOf(liveDigests, name).filter((event) => event !== "schedule"))],
    ["workflow_run event added", probeName, (source) => {
      exactlyOnce(source, /^on:\n/, "on block");
      return source.replace(/^on:\n/m, "on:\n  workflow_run:\n    workflows: [Checks]\n");
    }, (digests, name) => assert.deepEqual(eventsOf(digests, name),
      [...eventsOf(liveDigests, name), "workflow_run"].sort())],
    ["pull_request retargeted to pull_request_target", probeName, (source) => {
      exactlyOnce(source, /^  pull_request:\n/, "pull_request event");
      return source.replace(/^  pull_request:\n/m, "  pull_request_target:\n");
    }, (digests, name) => assert.deepEqual(eventsOf(digests, name),
      eventsOf(liveDigests, name).map((event) => (event === "pull_request" ? "pull_request_target" : event)).sort())],
    ["job-level concurrency added", probeName, (source) => {
      exactlyOnce(source, /^jobs:\n/, "jobs block");
      return source.replace(/^jobs:\n/m, probeJob(concurrencyJob));
    }, (digests, name) => assert.deepEqual(probeJobOf(digests, name)?.concurrency,
      { group: "shared", "cancel-in-progress": true })],
    ["reusable-workflow call added", probeName, (source) => {
      exactlyOnce(source, /^jobs:\n/, "jobs block");
      return source.replace(/^jobs:\n/m, probeJob([`    uses: ${reusableCall}`]));
    }, (digests, name) => assert.equal(probeJobOf(digests, name)?.uses, reusableCall)],
  ];
  for (const [label, name, mutate, applied] of policySensitive) {
    const mutated = { ...sources, [name]: mutate(sources[name]) };
    assert.notEqual(mutated[name], sources[name], `${label} (${name}): mutation must change the workflow`);
    const digests = canonicalDigests(mutated);
    applied(digests, name);
    assert.deepEqual(digests.authority.names, authority.names, `${label} (${name}): must not change PR-family membership`);
    assert.equal(digests.authority.identitySha256, authority.identitySha256, `${label} (${name}): must not move the identity digest`);
    assert.notEqual(
      digests.authority.withoutConcurrencySha256,
      authority.withoutConcurrencySha256,
      `${label} (${name}): must move the policy projection`,
    );
    assert.throws(() => assertAuthority(digests.authority), /policy projection digest drifted/, `${label} (${name})`);
  }

  // [TEST-MOD-APPROVED #3095] The deliberate non-sensitivities, pinned so a
  // silent widening of the projection is caught. Each partners a sensitive
  // mutation above: a job WITHOUT concurrency, and pull_request activity types
  // (the recorded #3095 residual: types changes neither PR-family membership
  // nor the audited obligation).
  //
  // [TEST-MOD-APPROVED #3095] F-7: the activity-types control never inserts a
  // second types key. It targets a lane whose parsed pull_request event declares
  // no types and inserts one; only if no such lane exists does it take a lane
  // with exactly one inline types list and REPLACE that list. Either way the
  // applied check proves the parsed pull_request.types is exactly the new list.
  const pullRequestOf = (name) => {
    const document = liveDigests.canonical[name].withoutConcurrency;
    const on = Object.hasOwn(document, "on") ? document.on : document.true;
    return on !== null && typeof on === "object" && !Array.isArray(on) && Object.hasOwn(on, "pull_request")
      ? on.pull_request : undefined;
  };
  const typesList = ["opened", "synchronize", "reopened", "closed"];
  const typesInsertName = authority.names.find((name) => {
    const pullRequest = pullRequestOf(name);
    return occurrences(sources[name], /^  pull_request:\n/) === 1
      && (pullRequest === null
        || (typeof pullRequest === "object" && !Array.isArray(pullRequest) && !Object.hasOwn(pullRequest, "types")));
  });
  const typesReplaceName = typesInsertName ? undefined : authority.names.find((name) =>
    occurrences(sources[name], /^ {4}types: \[[^\]\n]*\]\n/) === 1 && Array.isArray(pullRequestOf(name)?.types));
  const typesName = typesInsertName ?? typesReplaceName;
  assert.ok(typesName, "the activity-types control needs a PR-family lane it can give a types list without a duplicate key");
  const policyInsensitive = [
    ["job without concurrency added", probeName, (source) => {
      exactlyOnce(source, /^jobs:\n/, "jobs block");
      return source.replace(/^jobs:\n/m, probeJob(runnerJob));
    }, (digests, name) => assert.deepEqual(probeJobOf(digests, name),
      { "runs-on": "ubuntu-latest", steps: [{ run: true }] })],
    ["pull_request activity types added", typesName, (source) => {
      const list = `    types: [${typesList.join(", ")}]\n`;
      if (typesInsertName) {
        exactlyOnce(source, /^  pull_request:\n/, "pull_request event");
        return source.replace(/^  pull_request:\n/m, () => `  pull_request:\n${list}`);
      }
      exactlyOnce(source, /^ {4}types: \[[^\]\n]*\]\n/, "pull_request types list");
      return source.replace(/^ {4}types: \[[^\]\n]*\]\n/m, () => list);
    }, (digests, name) => {
      const on = digests.canonical[name].withoutConcurrency.on ?? digests.canonical[name].withoutConcurrency.true;
      assert.deepEqual(on.pull_request.types, typesList);
    }],
  ];
  for (const [label, name, mutate, applied] of policyInsensitive) {
    const mutated = { ...sources, [name]: mutate(sources[name]) };
    const digests = canonicalDigests(mutated);
    applied(digests, name);
    assert.notEqual(digests.documentSha256, liveDigests.documentSha256, `${label} (${name}): mutation must change the parsed document`);
    assert.deepEqual(digests.authority, authority, `${label} (${name}): must not move the policy projection`);
  }

  // [TEST-MOD-APPROVED #2241] Each workflow delta that legitimately moved the
  // digest is independently revert-sensitive; the unrelated semantic mutation
  // above remains a separate widening tripwire.
  //
  // [TEST-MOD-APPROVED #3095] IA-5: this loop is INVERTED for every row, including
  // the rows whose comments predate #3095 and still say a reversion must move or
  // invalidate the digest. Those comments were true of the whole-document digest
  // and are kept as history. [TEST-MOD-APPROVED #3643] The 15 suite-membership
  // rows migrated to the sealed self-registering plan are the bounded exception:
  // #3193 x3, #1981 x3, #3285, #3288, #3313 SQL, #3284, #3314, #3197 x2,
  // and #3426 x2. Their canonical plan/runner proof now owns membership and order.
  // Every remaining row
  // still proves its registered line is present exactly once in its live workflow
  // (so a CI registration cannot vanish silently) and that removing it is a real
  // semantic change (the run-time document digest moves). It now also proves that
  // removing it does NOT move the pinned policy projection. A row whose reversion
  // does move the projection is policy-relevant: it belongs with the must-move
  // controls above, not here.
  const revertRowsIncludingFolded = [
    [liveWorkflow("issue", "1930", "checkout", "current", "truth"), '      - "supabase/functions/_shared/secretBundle.ts"\n'],
    [liveWorkflow("supabase", "secret", "budget"), '      - "supabase/function-env.contract.json"\n'],
    [liveWorkflow("supabase", "secret", "budget"), "          supabase/functions/_shared/__tests__/issue_2893_sites_live_readiness.test.ts\n"],
    // [TEST-MOD-APPROVED #3016] The tester-owned malformed request guard must
    // remain executable in the existing pull-request Deno lane. Removing this
    // exact target must invalidate the non-concurrency authority digest.
    [liveWorkflow("supabase", "secret", "budget"),
      "          supabase/functions/_shared/__tests__/issue_3016_brand_site_control_cors_adversarial.test.ts\n"],
    // [TEST-MOD-APPROVED #3154] The abandoned-upload-grant adversarial guard
    // must remain executable in the existing mixed-event Sites recovery lane.
    // Removing this exact target must invalidate the semantic authority digest.
    [liveWorkflow("sites", "backup", "restore"),
      "          scripts/sites/__tests__/issue_3154_abandoned_upload_grants.tester.adversarial.test.mjs\n"],
    [liveWorkflow("web", "build", "check"), '      SITES_DATABASE_POOL_MAX: "3"\n'],
    [liveWorkflow("web", "build", "check"), '      - "mingla-business/scripts/ci/bundle-baseline.json"\n'],
    // [TEST-MOD-APPROVED #2981] The complete CI step and both runtime proof
    // commands are individually revert-sensitive. Comments do not enter the
    // YAML semantic document and therefore require no digest exception.
    [liveWorkflow("web", "build", "check"),
      `      - name: "#2981 marketing search foundation"\n        working-directory: mingla-marketing\n        run: |\n          npm run typecheck\n          npm run build\n          npm run test:search-foundation\n          node --test scripts/issue-2981-host-owner-isolation.tester.test.mjs\n`],
    [liveWorkflow("web", "build", "check"),
      "          npm run test:search-foundation\n"],
    [liveWorkflow("web", "build", "check"),
      "          node --test scripts/issue-2981-host-owner-isolation.tester.test.mjs\n"],
    [liveWorkflow("bundle", "baseline", "automerge"), '      - ".github/workflows/**"\n'],
    // [TEST-MOD-APPROVED #2979] One trigger and one executable guard from the
    // attendance continuity delta must each remain part of this authority.
    [liveWorkflow("issue", "871", "attendance", "entitlement", "tests"),
      '      - "supabase/functions/_shared/governedAdSecret.ts"\n'],
    [liveWorkflow("issue", "871", "attendance", "entitlement", "tests"),
      "          node .github/scripts/strict-grep/issue-2979-attendance-claim-continuity.mjs\n"],
    // [TEST-MOD-APPROVED #3060] The migration trigger, static guard and SQL
    // contract are separate closure legs. Reverting any one must invalidate
    // the reviewed non-concurrency authority digest.
    [liveWorkflow("issue", "871", "attendance", "entitlement", "tests"),
      '      - "supabase/migrations/20270614003060_issue_3060_attendance_noncustomer_closure.sql"\n'],
    [liveWorkflow("issue", "871", "attendance", "entitlement", "tests"),
      "          node .github/scripts/strict-grep/issue-3060-attendance-noncustomer-closure.mjs\n"],
    [liveWorkflow("issue", "871", "attendance", "entitlement", "tests"),
      "            -f supabase/migrations/__tests__/issue_3060_attendance_noncustomer_closure.tester.adversarial.test.sql\n"],
    // [TEST-MOD-APPROVED #2879] The two filtered-replay skip entries this work
    // added. Each must independently move the digest, or the re-pin above
    // would be accepting a change nothing proves.
    [liveWorkflow("issue", "1931", "private", "event", "access"),
      "              *20270609002879_issue_2879_redirect_window_counts_as_held.sql) continue ;;\n"],
    [liveWorkflow("issue", "2117", "offering", "visibility", "gate", "tests"),
      "              *20270609002879_issue_2879_redirect_window_counts_as_held.sql) continue ;;\n"],
    // [TEST-MOD-APPROVED #2905] The #1719 lane's two new `paths` triggers and
    // three new `deno test` targets. Each must independently move the digest.
    [liveWorkflow("issue", "1719", "unified", "sharing"),
      '      - "supabase/functions/_shared/bunnyStream.ts"\n'],
    [liveWorkflow("issue", "1719", "unified", "sharing"),
      '      - "supabase/functions/_shared/bunnyStream.issue2905.*.test.ts"\n'],
    [liveWorkflow("issue", "1719", "unified", "sharing"),
      "          supabase/functions/_shared/bunnyStream.issue2905.enum-seam.test.ts\n"],
    [liveWorkflow("issue", "1719", "unified", "sharing"),
      "          supabase/functions/event-cover-video-webhook/index.issue2905.silent200.test.ts\n"],
    [liveWorkflow("issue", "1719", "unified", "sharing"),
      "          supabase/functions/event-cover-video-reaper/__tests__/\n"],
    // [TEST-MOD-APPROVED #3009] The compile-time pilot switch and the
    // post-export bundle verifier are distinct semantic units. Removing either
    // must invalidate the authority digest, so the re-pin above cannot accept
    // the workflow change without proving both exact reversions stay visible.
    [liveWorkflow("web", "build", "check"),
      "EXPO_PUBLIC_FF_SITES_ENABLED=true "],
    [liveWorkflow("web", "build", "check"), [
      '      - name: "#3009 Sites feature switch is static in the exported bundle"',
      "        working-directory: mingla-business",
      "        run: node scripts/ci/issue-3009-sites-feature-flag-export.mjs",
      "",
    ].join("\n")],
    // [TEST-MOD-APPROVED #2947] The #2079 lane's two new `deno test` targets.
    // The implementor's expiry-filter suite and the tester's adversarial
    // limit-boundary suite are distinct semantic units — each is what makes one
    // of the two suites actually run — so each must independently move the
    // digest, or the re-pin above would be accepting a change nothing proves.
    [liveWorkflow("issue", "2079", "paystack", "late", "refund", "identity", "tests"),
      "          supabase/functions/reconcile-stuck-checkouts/__tests__/issue_2947_sweep_expiry_filter.test.ts\n"],
    [liveWorkflow("issue", "2079", "paystack", "late", "refund", "identity", "tests"),
      "          supabase/functions/reconcile-stuck-checkouts/__tests__/issue_2947_sweep_limit_boundary.tester_adversarial.test.ts\n"],
    // [TEST-MOD-APPROVED #1776] Every trigger, guard invocation, and executable
    // service/rendered test added to the existing People lane is independently
    // revert-sensitive. This proves the re-bank cannot conceal a lost export
    // coverage leg while leaving workflow identity and concurrency untouched.
    [liveWorkflow("issue", "1774", "people", "page", "tests"),
      '      - "mingla-business/src/services/brandBookExportService.ts"\n'],
    [liveWorkflow("issue", "1774", "people", "page", "tests"),
      '      - "mingla-business/src/utils/permissionGates.ts"\n'],
    [liveWorkflow("issue", "1774", "people", "page", "tests"),
      '      - "supabase/functions/brand-people-export/**"\n'],
    [liveWorkflow("issue", "1774", "people", "page", "tests"),
      '      - "supabase/functions/marketing-*/**"\n'],
    [liveWorkflow("issue", "1774", "people", "page", "tests"),
      '      - ".github/scripts/strict-grep/issue-1776-marketing-edge-rank-boundary.mjs"\n'],
    [liveWorkflow("issue", "1774", "people", "page", "tests"),
      '      - ".github/scripts/strict-grep/MANIFEST.json"\n'],
    [liveWorkflow("issue", "1774", "people", "page", "tests"),
      ["          node .github/scripts/strict-grep/issue-1776-marketing-edge-rank-boundary.mjs --self", "-test\n"].join("")],
    [liveWorkflow("issue", "1774", "people", "page", "tests"),
      "          node .github/scripts/strict-grep/issue-1776-marketing-edge-rank-boundary.mjs\n"],
    [liveWorkflow("issue", "1774", "people", "page", "tests"),
      "            src/services/__tests__/brandBookExportService.issue1776.test.ts \\\n"],
    [liveWorkflow("issue", "1774", "people", "page", "tests"),
      "            src/components/people/__tests__/BrandBookExportSheet.issue1776.happy.test.tsx \\\n"],
    [liveWorkflow("issue", "1774", "people", "page", "tests"),
      "            src/components/people/__tests__/BrandBookExportSheet.issue1776.tester.adversarial.test.tsx \\\n"],
    [liveWorkflow("issue", "1774", "people", "page", "tests"),
      "            src/components/people/__tests__/PeoplePage.issue1776.happy.test.tsx \\\n"],
    // [TEST-MOD-APPROVED #3643] #3193's three migrated SQL memberships now
    // live only in the sealed plan; these specialized skip/apply rows remain.
    [liveWorkflow("issue", "2117", "offering", "visibility", "gate", "tests"),
      "              *20270624003193_issue_3193_public_search_live_brand_row.sql) continue ;;\n"],
    [liveWorkflow("issue", "2117", "offering", "visibility", "gate", "tests"),
      "            -f supabase/migrations/20270624003193_issue_3193_public_search_live_brand_row.sql\n"],
    [liveWorkflow("issue", "2117", "offering", "visibility", "gate", "tests"),
      "              *20270627003176_issue_3176_indexnow_outbox.sql) continue ;;\n"],
    // [TEST-MOD-APPROVED #3643] #1981's three Deno memberships and #3285's SQL
    // membership moved to the sealed plan; this specialized replay skip remains.
    [liveWorkflow("issue", "1931", "private", "event", "access"),
      "              *20270628003285_issue_3285_event_dates_stable_identity.sql) continue ;;\n"],
    // [TEST-MOD-APPROVED #3055] The two Ari certification backlog repair proof
    // commands #3055 added to the migrations job. Each must independently move
    // the digest, or the re-pin above would accept a change nothing proves.
    [liveWorkflow("supabase", "migrations", "and", "stripe", "deno"),
      "            -f supabase/migrations/__tests__/issue_3055_ari_cert_backlog_repair.implementor.pg17.test.sql\n"],
    [liveWorkflow("supabase", "migrations", "and", "stripe", "deno"),
      "            -f supabase/migrations/__tests__/issue_3055_ari_cert_backlog_repair.adversarial.pg17.test.sql\n"],
    // [TEST-MOD-APPROVED #3643] #3288's SQL membership moved to the sealed
    // plan; the specialized #2333 migration re-apply remains.
    [liveWorkflow("issue", "2333", "online", "event", "publish"),
      "            -f supabase/migrations/20270701003288_issue_3288_gallery_absent_key_preserves.sql\n"],
    // [TEST-MOD-APPROVED #3325] The boot-payload baseline entry #3325 added to
    // the #2099 lane's shared paths anchor. It must independently move the
    // digest, or the re-pin above would accept a change nothing proves.
    [liveWorkflow("issue", "2099", "pending", "venue", "identity", "correction", "tests"),
      '      - "mingla-business/scripts/ci/bundle-baseline.json"\n'],
    // [TEST-MOD-APPROVED #3643] The sealed plan owns #3313's SQL membership;
    // #2851 retains the fixed Node command, migration re-apply, and two skips.
    [liveWorkflow("supabase", "migrations", "and", "stripe", "deno"),
      "          node --test supabase/functions/ticket-checkout-create/__tests__/issue_3313_day_choice_required.test.mjs\n"],
    // [TEST-MOD-APPROVED #3827] The #2333 re-apply of 20270702003313 was removed
    // (PR #4011): its closing `::regproc` probe is ambiguous once #3281 adds
    // overloads, and later files own the snapshotted definition, so the row that
    // proved that line is revert-sensitive goes with it. 67 -> 66.
    [liveWorkflow("issue", "1931", "private", "event", "access"),
      "              *20270702003313_issue_3313_recurring_event_occurrences.sql) continue ;;\n"],
    [liveWorkflow("issue", "2117", "offering", "visibility", "gate", "tests"),
      "              *20270702003313_issue_3313_recurring_event_occurrences.sql) continue ;;\n"],
    // [TEST-MOD-APPROVED #3643] #3284's SQL membership moved to the sealed
    // plan; the two specialized replay skips remain.
    [liveWorkflow("issue", "1931", "private", "event", "access"),
      "              *20270703003284_issue_3284_offering_refund_terms.sql) continue ;;\n"],
    [liveWorkflow("issue", "2117", "offering", "visibility", "gate", "tests"),
      "              *20270703003284_issue_3284_offering_refund_terms.sql) continue ;;\n"],
    // [TEST-MOD-APPROVED #3284] The consumer mapping suite's jest target in the
    // #1929 clients job, and its test-file trigger path. Same three proofs.
    [liveWorkflow("issue", "1929", "hidden", "direct", "checkout", "tests"),
      " src/hooks/__tests__/issue_3284_refund_policy_mapping.implementor.test.ts"],
    [liveWorkflow("issue", "1929", "hidden", "direct", "checkout", "tests"),
      '      - "app-mobile/src/hooks/__tests__/issue_3284_refund_policy_mapping*"\n'],
    // [TEST-MOD-APPROVED #3643] #3314's SQL membership moved to the sealed
    // plan; the two specialized replay skips remain.
    [liveWorkflow("issue", "1931", "private", "event", "access"),
      "              *20270704003314_issue_3314_bundle_hide_remaining.sql) continue ;;\n"],
    [liveWorkflow("issue", "2117", "offering", "visibility", "gate", "tests"),
      "              *20270704003314_issue_3314_bundle_hide_remaining.sql) continue ;;\n"],
    // [TEST-MOD-APPROVED #3643] #3197's two SQL memberships moved to the sealed
    // plan; the specialized offering-visibility skip and apply remain.
    [liveWorkflow("issue", "2117", "offering", "visibility", "gate", "tests"),
      "              *20270706003197_issue_3197_public_search_auto_promotion.sql) continue ;;\n"],
    [liveWorkflow("issue", "2117", "offering", "visibility", "gate", "tests"),
      "            -f supabase/migrations/20270706003197_issue_3197_public_search_auto_promotion.sql\n"],
    // [TEST-MOD-APPROVED #3643] The self-registering SQL plan owns the two
    // #3426 suite targets now; only the exact-filename phase-1 skips remain in
    // the two specialized filtered replay lanes. Neither adds a
    // trigger event key, a job-level concurrency block or a job `uses:` — every
    // line lands inside an existing `run:` script — so
    // PR_FAMILY_WITHOUT_CONCURRENCY_SHA256 is not re-pinned, per the #3095 rule.
    [liveWorkflow("issue", "2117", "offering", "visibility", "gate", "tests"),
      "              *20270707003426_issue_3426_brand_offering_sections.sql) continue ;;\n"],
    [liveWorkflow("issue", "1931", "private", "event", "access"),
      "              *20270707003426_issue_3426_brand_offering_sections.sql) continue ;;\n"],
    // [TEST-MOD-APPROVED #3643] A loader-only policy change must wake the
    // production secret-budget audit; removing this path is a semantic revert.
    [liveWorkflow("supabase", "secret", "budget"),
      '      - ".github/scripts/ci-discovery/function-policy.mjs"\n'],
    // [TEST-MOD-APPROVED #1780] #1780 extends the existing roster/invite lane
    // rather than adding a forbidden issue-specific workflow. Each executable
    // registration is independently revert-sensitive; none changes a trigger
    // event key, job-level concurrency block, or reusable-workflow call.
    [liveWorkflow("issue", "873", "guest", "status", "roster", "tests"),
      "          supabase/functions/offering-invite-dispatch/issue_1780_wizard_worker.happy.test.ts\n"],
    // [TEST-MOD-APPROVED #1780] The Jest registration is a folded `run: >-`
    // block, so the revert-sensitive byte line is the test path itself.
    [liveWorkflow("issue", "873", "guest", "status", "roster", "tests"),
      "          src/services/__tests__/issue_1780_wizard_invites.implementor.test.ts\n"],
    // [TEST-MOD-APPROVED #3682] Wave 2.8b Followers invite source registration.
    [liveWorkflow("issue", "873", "guest", "status", "roster", "tests"),
      "          src/services/__tests__/issue_3682_wizard_invite_followers.implementor.test.ts\n"],
    [liveWorkflow("issue", "873", "guest", "status", "roster", "tests"),
      "          -f supabase/migrations/__tests__/issue_1780_wizard_invite_plan.happy.pg17.test.sql\n"],
    // [TEST-MOD-APPROVED #3682] Wave 2.8b Followers invite PG17 registration.
    [liveWorkflow("issue", "873", "guest", "status", "roster", "tests"),
      "          -f supabase/migrations/__tests__/issue_3682_wizard_invite_followers.happy.pg17.test.sql\n"],
  ];
  // [#3643] Forty-six historical workflow rows above now belong to sealed
  // Phase 3E suites. Filter only the exact reviewed folded set; an unexpected
  // missing workflow remains in the table and fails below. The Phase 3E
  // contract owns the retained commands, template replays, and trigger paths.
  const foldedRevertRows = new Map([
    [liveWorkflow("issue", "871", "attendance", "entitlement", "tests"), 5],
    [liveWorkflow("issue", "1931", "private", "event", "access"), 6],
    [liveWorkflow("issue", "2117", "offering", "visibility", "gate", "tests"), 10],
    [liveWorkflow("issue", "1719", "unified", "sharing"), 5],
    [liveWorkflow("issue", "1774", "people", "page", "tests"), 12],
    [liveWorkflow("issue", "2333", "online", "event", "publish"), 1],
    [liveWorkflow("issue", "1929", "hidden", "direct", "checkout", "tests"), 2],
    [liveWorkflow("issue", "873", "guest", "status", "roster", "tests"), 5],
  ]);
  for (const [name, expected] of foldedRevertRows) {
    assert.equal(sources[name], undefined, `${name}: Phase 3E origin must remain deleted`);
    assert.equal(
      revertRowsIncludingFolded.filter(([candidate]) => candidate === name).length,
      expected,
      `${name}: reviewed folded row inventory drifted`,
    );
  }
  const revertRows = revertRowsIncludingFolded.filter(([name]) => !foldedRevertRows.has(name));
  assert.equal(revertRowsIncludingFolded.length, 66, "historical revert table must contain exactly 66 specialized semantic rows");
  assert.equal(revertRows.length, 20, "live revert table must contain exactly 20 specialized semantic rows");
  assert.equal(
    revertRows.filter(([name]) => name === liveWorkflow("supabase", "migrations", "and", "stripe", "deno")).length,
    3,
    "only the two #3055 SQL commands and fixed #3313 Node command remain workflow-owned",
  );
  for (const [name, line] of revertRows) {
    const reverted = { ...sources };
    reverted[name] = removeExactLine(reverted[name], line, name);
    const revertedDigests = canonicalDigests(reverted);
    assert.notEqual(revertedDigests.documentSha256, liveDigests.documentSha256, `${name}: reverting this row must change the parsed document`);
    assert.deepEqual(revertedDigests.authority, authority, `${name}: a non-policy reversion must not move the policy projection`);
  }

  // [TEST-MOD-APPROVED #3176] The five lines live inside YAML's `run: |` block,
  // so all five are semantic script bytes. Reverting the complete #3176 block
  // must reproduce origin/main's independently measured combined-history pin;
  // the loop above separately proves the executable skip cannot disappear while
  // its explanation remains behind.
  //
  // [TEST-MOD-APPROVED #3325] Reverting #3325's single paths entry must recover
  // #3176's combined-tree pin, and every older receipt starts from that
  // pre-#3325 tree so their literals stay exactly as their owners measured them.
  //
  // [TEST-MOD-APPROVED #3643] The historical #3313 receipt covered four blocks;
  // the sealed effective plan now owns its SQL suite. This test continues to own
  // the fixed Node invocation, migration re-apply, and two replay skips.
  //
  // [TEST-MOD-APPROVED #3643] The historical #3288 receipt covered its SQL
  // membership plus migration re-apply. The sealed plan now owns membership;
  // this test continues to own the specialized re-apply.
  //
  // [TEST-MOD-APPROVED #3095] RECEIPT CHAIN RETIRED (IA-6 REVISED ruling on
  // #3095). The four notes above are kept as history; the code they describe
  // is gone. Each receipt rebuilt a partly restored tree and compared its
  // WHOLE-DOCUMENT digest to a literal, so any paths, step or comment edit to
  // any PR-family lane turned it red and needed one more restoration layer:
  // the churn #3095 exists to end. Retired, by name:
  //   - IA-6', superseding IA-6: the #3176, #3288 and combined receipt
  //     literals (a24d680b..., b1b5f757..., aadaaea7...);
  //   - IA-7: the #3325 before3325 receipt literal (330740ba...);
  //   - IA-8: the #3313 before3313 receipt literal (1d728bae...);
  //   - the restoration scaffolding: the before3313, before3325, before3176,
  //     before3288 and beforeBoth trees, their exact-block removals, and
  //     IA-6's authority checks. With every literal removed it was still
  //     content-sensitive: a comment-only edit inside the #3176 block, a
  //     #3288 block or a #3313 block broke its exact-block removal and turned
  //     this test red.
  // [TEST-MOD-APPROVED #3643] Nothing they protected is lost. Migrated SQL/Deno
  // membership is sealed by the canonical plan. This table retains #3176's
  // IndexNow skip, #3288's replay re-apply, #3325's baseline path, and #3313's
  // fixed Node invocation, migration re-apply, and two replay skips. A later
  // receipt of the same shape is retired the same way: keep its note and its
  // rows, drop its literal and its restoration trees, and add its name here.

  const sitesWithoutPullRequest = { ...sources };
  sitesWithoutPullRequest[sitesRecoveryName] = removeExactLine(
    sitesWithoutPullRequest[sitesRecoveryName],
    `  pull_request:\n    paths:\n      - ".github/workflows/${sitesRecoveryName}"\n      - "scripts/sites/**"\n`,
    "Sites recovery pull_request authority",
  );
  assert.throws(() => assertCurrentTreeAuthority(sitesWithoutPullRequest), /identity count drifted/);

  const concurrencyDrift = { ...sources };
  const concurrencyName = liveWorkflow("framework", "major", "guard");
  concurrencyDrift[concurrencyName] = removePolicy(concurrencyDrift[concurrencyName]);
  const concurrencyAuthority = assertCurrentTreeAuthority(concurrencyDrift);
  assert.deepEqual(concurrencyAuthority, authority);
  assert.ok(
    auditWorkflowSources(concurrencyDrift).errors.some((error) =>
      error.includes(`${concurrencyName}: missing or non-object top-level concurrency policy`)),
  );

  assert.throws(() => assertCurrentTreeAuthority({}), /identity count drifted/);
  assert.throws(
    () => assertCurrentTreeAuthority({ [liveWorkflow("malformed", "fixture")]: "on: [pull_request\n" }),
    /Command failed/,
  );
});

// [TEST-MOD-APPROVED #2241] The #2899 recovery workflow mixes PR contracts
// with irreversible production backup/restore events. Its canonical policy
// must cancel only same-PR superseded runs and isolate every production run.
test("Sites recovery mixed events use the exact event-safe concurrency policy", () => {
  const sources = readWorkflowSources();
  const name = liveWorkflow("sites", "backup", "restore");
  assert.deepEqual(auditWorkflowSources(sources).errors, []);

  const reverted = { ...sources };
  reverted[name] = replacePolicy(reverted[name], "mingla-sites-production-backup-restore", false);
  const errors = auditWorkflowSources(reverted).errors;
  assert.ok(errors.some((error) => error.includes(`${name}: same-workflow cross-PR identity collision`)));
  assert.ok(errors.some((error) => error.includes(`${name}: cancellation is not exactly PR-family scoped`)));
});

test("the seven non-PR workflows remain outside the PR cancellation mandate", () => {
  const sources = readWorkflowSources();
  assertDeniedAuthorities(sources);

  const missing = { ...sources };
  delete missing[DENIED[0]];
  assert.throws(() => assertDeniedAuthorities(missing), /missing or renamed/);

  const renamed = { ...sources };
  renamed[liveWorkflow("renamed", "denied", "fixture")] = renamed[DENIED[0]];
  delete renamed[DENIED[0]];
  assert.throws(() => assertDeniedAuthorities(renamed), /missing or renamed/);

  const duplicated = [...DENIED];
  duplicated[1] = duplicated[0];
  assert.throws(() => assertDeniedAuthorities(sources, duplicated), /ordering\/correspondence drifted/);

  assert.throws(
    () => assertDeniedAuthorities(sources, [...DENIED].reverse()),
    /ordering\/correspondence drifted/,
  );

  const byteDrift = { ...sources };
  byteDrift[DENIED[0]] = `${byteDrift[DENIED[0]]}\n`;
  assert.throws(() => assertDeniedAuthorities(byteDrift), /denied workflow bytes changed/);
});

test("the deploy lane's discovery trigger and wrapper-owned materialization are independent semantic units", () => {
  const sources = readWorkflowSources();
  const deployName = liveWorkflow("deploy", "functions");
  const source = sources[deployName];
  const discoveryTrigger = "      - '.github/scripts/ci-discovery/**'\n";
  const materializationStep =
    "      - name: Materialize the disk-derived function gateway policy\n" +
    "        run: node .github/scripts/ci-discovery/function-policy.mjs --write-config supabase/config.toml\n\n";
  const deployStep = "      - name: Deploy the selected edge functions\n";

  // [TEST-MOD-APPROVED #3643] Reuse the deploy lane's one declared denied-byte
  // authority. The three counterfactual states are runtime-derived structural
  // mutations, not a durable chain of whole-workflow digest receipts.
  const deployIndex = DENIED.indexOf(deployName);
  assert.notEqual(deployIndex, -1, "deploy lane must remain denied from PR cancellation");
  assert.equal(DENIED.lastIndexOf(deployName), deployIndex, "deploy denied authority must be unique");
  const currentAuthority = DENIED_FULL_SHA256[deployIndex];
  assert.equal(sha256(source), currentAuthority, "current deploy bytes must match their declared denied authority");

  const occurrences = (state, unit) => state.split(unit).length - 1;
  assert.equal(occurrences(source, discoveryTrigger), 1, "U1 discovery trigger must exist exactly once");
  assert.equal(occurrences(source, materializationStep), 0, "U2 workflow materialization must stay absent");
  assert.equal(occurrences(source, deployStep), 1, "deploy insertion anchor must exist exactly once");

  const u1PlusU2 = source.replace(deployStep, `${materializationStep}${deployStep}`);
  assert.equal(occurrences(u1PlusU2, materializationStep), 1, "restored U2 must exist exactly once");
  assert.equal(occurrences(u1PlusU2, deployStep), 1, "restoring U2 must preserve one deploy step");
  const neither = removeExactLine(source, discoveryTrigger, "deploy discovery trigger");
  const u2Only = removeExactLine(u1PlusU2, discoveryTrigger, "deploy discovery trigger with restored materialization");

  const states = { currentU1Only: source, restoredU1PlusU2: u1PlusU2, neither, u2Only };
  assert.equal(new Set(Object.values(states)).size, 4, "all four semantic-unit byte states must be distinct");
  const stateDigests = Object.fromEntries(Object.entries(states).map(([name, value]) => [name, sha256(value)]));
  assert.equal(new Set(Object.values(stateDigests)).size, 4, "all four runtime-derived digests must be distinct");
  assert.equal(stateDigests.currentU1Only, currentAuthority, "current state must reuse the denied-byte authority");

  assert.doesNotThrow(() => assertDeniedAuthorities(sources), "current tree must satisfy denied authorities");
  for (const [label, counterfactual] of Object.entries({ restoredU1PlusU2: u1PlusU2, neither, u2Only })) {
    assert.throws(
      () => assertDeniedAuthorities({ ...sources, [deployName]: counterfactual }),
      /denied workflow bytes changed/,
      `${label}: deploy semantic-unit drift must be rejected`,
    );
  }
});

test("missing concurrency reversion turns the real repository scan red", () => {
  expectMutationFailure("missing", (sources) => {
    const name = liveWorkflow("framework", "major", "guard");
    sources[name] = removePolicy(sources[name]);
  }, "missing or non-object top-level concurrency policy");
});

test("github.workflow identity reversion turns the real repository scan red", () => {
  expectMutationFailure("workflow-name", (sources) => {
    const name = liveWorkflow("issue", "1423", "stay", "discovery", "tests");
    sources[name] = replacePolicy(sources[name], "${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}", NORMAL_CANCEL);
  }, "github.workflow is collision-prone");
});

test("github.ref non-PR fallback reversion turns the real repository scan red", () => {
  expectMutationFailure("ref-fallback", (sources) => {
    const name = liveWorkflow("ci", "batch");
    sources[name] = replacePolicy(sources[name], "ci-ci-batch-${{ github.event.pull_request.number || github.ref }}", NORMAL_CANCEL);
  }, "github.ref/head_ref can pending-displace non-PR runs");
});

test("unconditional cancellation reversion turns the real repository scan red", () => {
  expectMutationFailure("unconditional", (sources) => {
    const name = liveWorkflow("mingla", "business", "jest", "suite");
    sources[name] = replacePolicy(sources[name], expectedGroup(name), true);
  }, "unconditional cancellation reaches non-PR events");
});

test("pull_request_target mis-scope reversion turns the real repository scan red", () => {
  expectMutationFailure("target", (sources) => {
    const name = liveWorkflow("bundle", "baseline", "provenance", "guard");
    sources[name] = replacePolicy(sources[name], expectedGroup(name), "${{ github.event_name == 'pull_request' }}");
  }, "wrong pull_request_target cancellation scope");
});

test("load-smoke cancellation reversion turns the real repository scan red", () => {
  expectMutationFailure("load", (sources) => {
    const name = liveWorkflow("load", "smoke");
    sources[name] = replacePolicy(sources[name], LOAD_GROUP, true);
  }, "external-POST exception must be run-unique and non-cancellable");
});

test("strict-grep manifest wires the guard in both modes and this suite in class A", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, ".github/scripts/strict-grep/MANIFEST.json"), "utf8"));
  const byScript = new Map(manifest.gates.map((entry) => [entry.script, entry]));
  assert.deepEqual(byScript.get(".github/scripts/strict-grep/issue-2851-pr-concurrency-policy.mjs"), {
    script: ".github/scripts/strict-grep/issue-2851-pr-concurrency-policy.mjs",
    kind: "file",
    enforcement: "batch:A",
    invocation: "node",
    modes: ["plain", "self-test"],
    selfTest: "wired",
    jobKeys: ["issue-2851-pr-concurrency-policy"],
  });
  assert.deepEqual(byScript.get(".github/scripts/strict-grep/issue-2851-pr-concurrency-policy.implementor.test.mjs"), {
    script: ".github/scripts/strict-grep/issue-2851-pr-concurrency-policy.implementor.test.mjs",
    kind: "file",
    enforcement: "batch:A",
    invocation: "node --test",
    modes: ["plain"],
    selfTest: "none",
    jobKeys: ["issue-2851-pr-concurrency-policy-implementor"],
  });
});
