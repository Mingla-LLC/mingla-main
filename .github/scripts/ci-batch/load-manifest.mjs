import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, "../../..");
export const BOOTSTRAP_PATH = path.join(ROOT, ".github/ci-batch/MANIFEST.json");
// #3281: re-sealed after the four affected live providers added the reviewed,
// input-free exact-current-main recovery trigger to their metadata.
// #4037: re-sealed after the #922 business-web actionability provider gained
// the same input-free recovery trigger.
// #4084: re-sealed after the existing deploy-functions provider gained its
// exact supersession regression consumer.
// #2331: re-sealed after the #905 /links and #922 actionability providers
// gained the privacy-bar owners in their path scope (the /links route
// suppression module is retired).
// #4111: re-sealed after the #679 brand-page suite gained the brand page foot
// render proof and the message-sheet rework proof (issue_4111_*.render.test.tsx).
// #4111: re-sealed after the #2272 workflow escaped `+` in its +native-intent.tsx
// path filter (GitHub reads `+` as a pattern operator), updating its pathScope and sourceSha256.
// #3643: re-sealed after 39 per-issue providers dropped the Host jest steps that
// only re-ran files the required full suite already runs (new sourceSha256 and,
// where a whole job went, jobKeys/runtimeVersions/setupActions). Six sourceSha256
// patches for those rows are folded into the bootstrap and deleted.
// #3643 Phase 3D: re-sealed after 20 no-database Deno/Node workflows were folded
// in as primary suites of two new Deno hosts (20 suites, 93 commands, 2 classes
// and profiles, 20 legacy rows flipped to batched-historical, 4 provider records
// to batched-provider). The #2240 sourceSha256 patch is folded in and deleted.
// #3643 Wave 4: re-sealed after the 88 live workflow rows dropped their byte
// fingerprint (sourceSha256) and gained their per-job timeouts; the validator
// now checks those rows by property.
// #3643 Phase 3E: re-sealed after PostgreSQL workflows moved behind the one
// replay / one template-copy-per-suite execution class; Wave 1 also widens
// #2269 routing to the two retained #871 assertions it executes and makes every
// Phase 3E suite watch the shared PostgreSQL setup/contract it depends on.
// The four sourceSha256-only patches are deleted and that patch op is refused.
// [TEST-MOD-APPROVED #3643] Re-sealed once for the terminal 48-suite Phase 3E fold.
// #3643: re-sealed after retaining #1403/#1421's complete pre-fold routing.
// #3643: isolate the foundation migration fixture and retire the stale discovery rewind.
// #3643: keep the retained attendance TypeScript tests on Node 22.
// #2829 W7c: re-sealed after the Sites goldens test became one reviewed
// reference on the retained arm64 web-build provider.
// #3872: re-sealed after the census prerequisite migration and its two
// self-registering SQL proofs entered the preserved replay inventories, with
// the exact repair excluded from the deliberately filtered pre-#1931 replay.
// #4137: re-sealed again after the four Blog migrations and both executable
// PostgreSQL suites entered the same preserved full-history inventories, with
// exact historical exclusions in the deliberately pre-#1931 replay.
// #1318: re-sealed once more after the VAT migration entered those three
// preserved replay authorities on top of the #4137 Blog additions.
// #2829 / #3645: re-sealed after the two reviewed activation migrations and
// their local proofs entered the same three preserved replay inventories.
// #2829 / #3872: re-sealed after the Sites and Creator Program general-
// availability migrations and their local proofs entered those inventories.
// #4037: re-sealed after the Home Pulse lifetime-sales and analytics listing-
// type migrations and their executable proofs entered those replay inventories.
// #4167: re-sealed after the #1532 route timeout widened from five to ten
// minutes following two consecutive checkout/router timeouts.
// #4173: re-sealed after the Brand group roster migration and its local
// PostgreSQL proof entered the three preserved full-history inventories.
// #4174: re-sealed after the Explorer internal-brand isolation migration
// entered the same three preserved full-history inventories, with exact
// exclusions beside #4073 in the deliberately filtered historical replays.
// #4179: re-sealed after the Feature Guide reconciliation migration and its
// PostgreSQL and structural proofs entered the preserved inventories.
// #4179: re-sealed after the release-reason repair entered the same three
// preserved historical replay inventories.
// #4179: re-sealed after the explicit JSON-null repair and its proofs entered
// those inventories without changing any preserved commands.
// #4182 / #4187 / #4188: re-sealed after the Local/Creator media lifecycle,
// Admin program-messaging, and Stay staff-reservation migrations plus their
// registered PostgreSQL proofs entered the preserved replay inventories.
// #3355: re-sealed after Ari's improvement-system migration and registered
// PostgreSQL proof entered those same preserved inventories, including its
// exact exclusion from the deliberately pre-#1931 historical replay.
// #3643: re-sealed after renaming tests-append-only.yml → pre-merge-main-health.yml
// (display name already Pre-merge main health; path + provider registry catch up).
// #3281: re-sealed after PR8 door scan day-label migration entered the three
// preserved full-history inventories (1857/1931/2117).
// #3281: re-sealed after PR9 cancel-date migration entered the same inventories.
// #3281: re-sealed after PR10 byDate quantities migration entered the same inventories.
// #3281: re-sealed after PR7 public schedule-card migrations and structural
// proofs entered the preserved inventories, with exact exclusions from the
// deliberately pre-#1931 historical replay.
// #4202 / #4203: re-sealed after the retained-purchase and hidden-event read
// migration plus its registered PostgreSQL proof entered the three preserved
// full-history inventories.
// #3281 / #3645: re-sealed after the terminal by-date + Paystack finalizer
// re-emit entered those inventories and their filtered historical replays.
// #3281: re-sealed after the production-order repair and its proofs entered
// those inventories and the same filtered historical replays.
// #4202: re-sealed after the Explorer phone-identity release migration entered
// the three preserved full-history inventories. Its executable proof stays in
// the already-registered #4202/#4203 PostgreSQL suite.
// #4202: re-sealed after the Local audit-row auth detach entered the same
// inventories with its self-registered PostgreSQL retention proof.
// #4202: re-sealed after the retry-safe auth.users phone-release migration
// and its self-registered PostgreSQL proof entered those inventories.
// #4202: re-sealed after the GoTrue pending-phone sentinel repair entered the
// same inventories and extended the existing phone-release proof.
// #4202: re-sealed after retained shared identities gained the reviewed
// already-owned event-chat repair in those same inventories and proof suite.
// #2830: re-sealed after the Ari brand-completeness migration and registered
// PostgreSQL proof entered the three preserved inventories, with the migration
// excluded by exact filename from the pre-#1931 replay that omits its #3355
// control-plane prerequisite.
// #4216: re-sealed after the Creator rights migration entered the same three
// full-history replay inventories and gained an exact-file exclusion from the
// deliberately pre-#1931 replay that has no Creator/gig schema.
// #3281: re-sealed after the per-date maximum migration entered the same
// inventories and filtered replays.
// #3281: re-sealed after the day-limited tickets migration and its PostgreSQL
// proof entered the same inventories and filtered replays.
// #3281: re-sealed after the door active date migration followed them.
// #4226: re-sealed after the ticket buyer people migration and its proof followed them.
// #3281: re-sealed after the Extras schema migration joined the same replays.
// #4226: re-sealed after the host contacts people migration and its proof followed them,
// and the #1995 blast suite watches the one email footer line instead of the retired
// per-reason module.
// #3281: re-sealed after the webhook fee migration joined the same replays.
// #3281: re-sealed after the Extras checkout migration joined the same replays.
// #3355: re-sealed after the renumbered #3355/#2830 migrations and proofs entered
// the preserved inventories, and brand readiness, paid-tier terms and event seed
// truth joined the deliberately pre-#1931 replay's skip list by exact filename (#2492).
// #3355: re-sealed after the Ari flow runs migration joined that skip list by exact
// filename (it links runs to ari_agent_jobs from the skipped control-plane migration).
// #3281: register the Extras authoring migration and its proof the same way.
// #3281: register the public Extras migration and its proof the same way.
// #3355: register the Ari flow engine flag migration and its proof the same way.
// #4238: re-sealed after the list-audience migration, its proof and the tester's adversarial proof joined the same replays.
// #4250: re-sealed after the profiles admin-flag drop, its proof and its adversarial proof joined the same replays.
// #3281: register the Explorer buyable-date migration and its proof the same way.
// #4251: register the going-RSVPs cover type migration and its proof the same way.
// #4256: register the no-auto-promo-cards migration the same way.
// #4255: register the admin access and Work closed-range migrations the same way.
// #3281: register the fast Explorer listing rule migration and its proof the same way.
// #3281: register the per-date Explorer listing rule migration and its proof the same way.
// #4261: register the friend-share, plan, place-vote, referral and repin migrations.
// #4261: register the friend-request decline fix migration and its proof the same way.
// #3682: register the follow closeout migrations (waves 1-3) and their proofs the same way.
// #3682: register the tester send-time switch migration and adversarial proofs the same way.
// #3682: the roster suite runs the closeout subject and empty-roster proofs.
// #3281: register the Discover card price and bookable experiences migration (20280402004265) and its proof the same way.
// #4273: register the Invite step sources-and-methods migration and its proofs the same way.
// #4273: register the Blast combined-audience migration and its proofs the same way.
// #4273: register the tester adversarial proofs the same way.
// #4273: register the rework proofs the same way.
// #4261: renumber the #4261 migrations after #3682, then after #4265 and #4270, before #4273 (20280403034261-20280403084261).
// #4261: the #1880 expanded-share suite also runs when PlansSheet or PlanMatchesSheet change (they own the two collab mounts now).
// #4273: register the tester retest proofs the same way.
// #4273: register the segment-count proofs the same way.
// #3281: register the door extras migration and test
// #3281: register the private link dates migration and test
// #3281: skip the private link dates migration on the pre-feature lanes
// #3281: skip the private link dates migration on the pre-feature lanes
// #4275: register the signal batch and cron stagger migrations and their proofs the same way.
// #4283: register the accept single-member-row migration and its proofs
// #4276: register the place-pipeline migrations and their proofs.
// #4276: skip the conductor, score-hold and unparseable-date migrations on the pre-#1931 replay
// (the conductor re-emits the #3872 Local picker typed on public.locals, which that replay skips).
// #2830: register the Website setup takeover migration and its proof; the recovery workflow names the Studio migration guard.
// #4271: re-sealed after the door pay migration and proof entered the preserved
// inventories and the migration joined the pre-#1931 replay skip list by exact filename.
// #4271: register the tester adversarial PostgreSQL proof the same way.
// #4271: register the rework implementor PostgreSQL proof the same way.
// #4271: register the Apple build PostgreSQL proof the same way.
// #4271: register the final tester PostgreSQL proof the same way.
// #4271: re-sealed after merging origin/main (#4261/#4273/#4275/#4276/#4283/#2830 rows kept beside the #4271 rows).
// #3645: register the stay flat-net migration the same way.
// #4271: register the resumable stuck-refund migration and its PostgreSQL proof.
// #4271: register the resumable stuck-refund tester PostgreSQL proof (PR #4303).
// #4271: PR #4303 rework renamed the migration and both proofs (failed-refund guard).
// #4276: re-sealed after merging origin/main (#4271/#2830 rows kept beside the #4276 rows).
// #4294: re-sealed after the Mingla connector migration entered the preserved inventories
// and joined the pre-#1931 replay skip list by exact filename.
// #4294: re-sealed after the connector's tester PostgreSQL proof joined the pre-#1931 template suites' inventories.
// #4294: re-sealed after merging origin/main (#4303 and #4296 rows kept beside the #4294 rows).
// #4273: register the buyer/follower auto opt-in, honest-quote and account-opt-out migrations and their proofs.
// #4270: register the brand plan migrations (20280427004270-20280427024270) and their proofs the same way.
// #3645: register the unpaid-release-holds migration and its PostgreSQL proof the same way.
// #4294: re-sealed after the company sign-in migration and its PostgreSQL proof entered the preserved inventories
// and the migration joined the pre-#1931 replay's exact-file exclusion.
// #4294 (tester): re-sealed after the company sign-in tester proof entered the preserved inventories.
// #4271: register the tap buyer-name migration and its PostgreSQL proofs the same way.
// #4271: the tap buyer-name migration joins the pre-#1931 replay's exact-file exclusion beside door pay.
// #3645: register the sell-and-publish integrity migration, its PostgreSQL proof and its re-emit guard.
// #3645: the sell-and-publish migration joins the pre-#1931 and pre-#2117 replay skip lists by exact filename.
// #4304: register the Brand group live migration and its PostgreSQL proof the same way.
// #4270 W7: register the admin Brand group inbox suites; migration 20280502004270; re-sealed after merging origin/main (#4322).
// #4273 polish: register the sent-previews migration, its PostgreSQL proofs (implementor + tester) and the campaign-screen render proof.
// #1023: skip the wave 2 theme migration (20280430011023) in the #1931 and #2117 filtered replays.
// #1023: re-sealed after merging origin/main (#3645, #4294, #4271, #4304, #4270 W7 rows kept beside the #1023 rows).
// #1023: re-sealed after merging origin/main 4ace6deafa (#4331 rows kept beside the #1023 rows).
// #1023: re-sealed after merging origin/main 5dd7f103ca (#4273 polish rows kept beside the #1023 rows).
// #1023: re-sealed after merging origin/main 6038982e1a.
// #4318: register the /links migration (20280508004318) and its implementor and tester PostgreSQL proofs; it joins the pre-#1931 replay skip list by exact filename.
// #4318: register the /links live-cities (20280514004318) and strip end-date (20280515004318) migrations and their PostgreSQL proofs; the end-date migration joins the pre-#1931 replay skip list by exact filename.
// #4318: register the /links per-city places migration (20280516004318) and its PostgreSQL proof the same way.
// #4273 unpriced country: register the sms-unpriced-country migration and its PostgreSQL proofs (implementor + tester); re-sealed after merging origin/main.
// #4273 all countries: register the all-countries / automatic-prices PostgreSQL proof.
// #4273 all countries (tester): register the tester adversarial PostgreSQL proof.
// #4273: re-sealed for the SMS opt-out link suite.
// #4273: re-sealed after merging origin/main (#4318) and moving the migration to 20280522004273.
// #4273 tester retest 3: register the SMS opt-out scope PostgreSQL proof.
// #4273: re-sealed after moving the migration to 20280522004273 (above production's 20280521004334).
// #4273: re-sealed after merging origin/main (#4350).
// #4339: register the Ari draft hand-off migration (20280512004339) and its implementor PostgreSQL proof in the #1857, #1931 and #2117 replay lanes, after merging origin/main 2e6e331749 (#4318).
// #4339: the #1931 lane skips 20280512004339_issue_4339_site_prompt_drafts.sql by exact filename (#2492 closure guard: CREATE TABLE columns are not credited as definitions).
// #4339 round A: register the Book a call leads migration (20280520004339) and its implementor PostgreSQL proof in the #1857, #1931 and #2117 replay lanes (the #2492 closure guard passes without a skip).
// #4339 round B: register the ad marketing destinations migration (20280522004339) and its implementor PostgreSQL proof in the #1857, #1931 and #2117 replay lanes.
// #4339: re-sealed after merging origin/main 85dba1f14e (#4349 /links rows kept beside the #4339 rows).
// #4339: re-sealed after merging origin/main 28f88fea6d (#4334 and #4273 rows kept beside the #4339 rows) and adding marketing-capture.ts to the issue-905 path scope.
// #4347: drop the deleted expanded hero and busyness service from the #1880 and #1605 originPaths (both files are gone; the patterns matched nothing).
// #4347: re-sealed after merging origin/main 671964a09e (#4339 and #4273 rows kept beside the #4347 originPath removals).
// #4255: register the work card email migration (20280524004255) and its implementor PostgreSQL proof in the #1857, #1931 and #2117 replay lanes.
// #4334: register the tester place-id re-pick PostgreSQL proof (issue_4334_place_id_repick.tester.pg17) in the #1931 and #2117 replay lanes.
// #4273 country switches: register the sms-country-switches migration and its PostgreSQL proof.
// #4273: re-sealed after merging origin/main be7ffb3fbd (#4255 and #4353 rows kept beside the #4273 rows).
// #4273: re-sealed after renumbering the country switches migration 20280523004273 -> 20280526004273 (above #4255's 20280524004255 and #4334's reserved 20280525004334).
// #4273: re-sealed after merging origin/main fff9cf9e16 (#4334 tester proof rows kept beside the #4273 rows).
// #4273: re-sealed after merging origin/main cb00e54bf8 (#4360 rows kept beside the #4273 rows).
// #4334: register the place-id follow-ups migration (20280526004334) in the #1857, #1931 and #2117 replay lanes, and its implementor PostgreSQL proof in the #1931 and #2117 lanes.
// #4334: re-sealed after merging origin/main d27f8b82c0 (#4273 country switch rows kept beside the #4334 follow-up rows).
// #4334: re-sealed after registering the tester follow-ups PostgreSQL proof (issue_4334_place_id_followups.tester) beside the implementor proof in the #1931 and #2117 lanes.
// #4334: re-sealed after merging origin/main b9d9ba3bab (#3645 payout ledger rows kept beside the #4334 follow-up rows).
// #4382: drop the deleted FeedbackHistorySheet.tsx from the #1540 pathScope (the file is gone; the path matched nothing); re-sealed.
// #4382: register the ticket Product stage migration (20280613044382) in the #1857, #1931 and #2117 replay lanes; re-sealed.
// #4382: register the tester adversarial PostgreSQL proof in the #1931 and #2117 lanes; re-sealed after merging origin/main b805c52b1d.
// #4382: register the support write guards migration (20280613054382) in the replay lanes; re-sealed.
// #4383: re-sealed after registering the Communications scheduling migration and its PostgreSQL proof in the #1857, #1931 and #2117 lanes.
// #4383: re-sealed after registering the tester adversarial PostgreSQL proof in the #1931 and #2117 lanes.
// #4382: re-sealed after merging origin/main 2aa45c6da1 (#4383 rows kept beside the #4382 rows).
// #4382: re-sealed after renumbering the Support Desk migrations to 20280613*4382.
// #3355 Wave B: re-sealed after registering the Feature Guide search and Wave B content migrations and the search PostgreSQL proof.
// #3355 Wave D: re-sealed after registering the memory, gap-logging and Wave D Feature Guide migrations and their PostgreSQL proofs.
// #3355 Wave D step 0: re-sealed after adding the two Wave A migrations to the #1931 replay lane skip list (issue-2492 closure).
// #3355 rework 1: re-sealed after merging origin/main 1d23fd97e8 (#4383 rows kept) and renaming the nine #3355 migrations out of the 20280606xx3355 range (since renumbered to 20280628xx3355, rework 3).
// #3355 rework 1: register 20280628103355 (discount-codes Feature Guide sync) in the #1857, #1931 and #2117 replay lanes (skipped by exact filename in #1931), and the rework and tester adversarial PostgreSQL proofs in #1931 and #2117.
// #3355 rework 2: register 20280628113355 (memory brand voice at read; skipped by exact filename in #1931) and 20280628123355 (quality panel follow-up runs) in the #1857, #1931 and #2117 lanes, and the rework 2 PostgreSQL proof in #1931 and #2117.
// #3355 rework 2: re-sealed after merging origin/main 62aabbdc6d (#4382 rows kept beside the #3355 rows).
// #3355 rework 3: register 20280628133355 (a follow-up setup run never cancels a parked or live one) in the #1857, #1931 and #2117 lanes, and the rework 3 PostgreSQL proof in #1931 and #2117.
// #3355 rework 3: merged origin/main 4ba9ec5ec3 (#4382 retire-beta-feedback rows kept) and renumbered the thirteen #3355 migrations into 20280628xx3355 (after production's 20280622004382); re-sealed.
// #4382: register the retire-beta-feedback migration (20280622004382) in the #1857, #1931 and #2117 replay lanes; re-sealed.
// #4255: re-sealed after registering the Work board v2 and Mingla team migrations and their PostgreSQL proofs in the #1857, #1931 and #2117 lanes.
// #4255: re-sealed after registering the tester adversarial PostgreSQL proof in the #1931 and #2117 lanes.
// #4255: re-sealed after registering the rework migration (20280624054255) and its PostgreSQL proof in the #1857, #1931 and #2117 lanes.
// #4255: re-sealed after registering the rework tester adversarial PostgreSQL proof in the #1931 and #2117 lanes.
// #4255: re-sealed after merging origin/main 62aabbdc6d (#4382 rows kept beside the #4255 rows).
// #4255: re-sealed after renumbering the Work board v2 and Mingla team migrations to 20280624*4255 (above production's applied 20280613054382).
// #4255: re-sealed after registering the rework 2 migration (20280624064255) and its PostgreSQL proof in the #1857, #1931 and #2117 lanes.
// #4255: re-sealed after registering the rework 2 tester adversarial PostgreSQL proof in the #1931 and #2117 lanes.
// #4255: re-sealed after merging origin/main 4ba9ec5ec3 (#4382 retire-beta-feedback rows kept beside the #4255 rows).
// #4255: re-sealed after renumbering the seven Work board v2 and Mingla team migrations to 20280624*4255 (above production's applied 20280622004382).
// #3355 rework 4: re-sealed after merging origin/main 3dc6c44093 (#4255 rows kept beside the #3355 rows).
// #3355 rework 6: re-sealed after merging origin/main 559e3e6902 (#3281 rows kept beside the #3355 rows).
// #3355 rework 6: register 20280628143355 (payout readiness for brand members) in the #1857, #1931 and #2117 replay lanes, and its PostgreSQL proof in #1931 and #2117; re-sealed.
// #3355 rework 7: register the retest 7 payout readiness callers PostgreSQL proof in the #1931 and #2117 replay lanes; re-sealed.
// #3355 rework 8: merged origin/main 811c033211 (#4398 rows kept) and renumbered the fourteen #3355 migrations to 20280628013355 … 20280628143355 (above main's 20280626044398), in order; re-sealed.
// #3355 final fix: register 20280628153355 (Ari understands first on for all brands, idempotent) in the #1857, #1931 (skipped by exact filename) and #2117 replay lanes, and its PostgreSQL proof in #1931 and #2117; re-sealed.
// #4389: re-sealed after registering the four #4389 migrations (renumbered 20280629*4389, above main's 20280626*4398) and their PostgreSQL proofs in the #1857, #1931 and #2117 lanes, skipping the brand setup migration in the #1931 template replay, and merging origin/main 811c033211.
// #4389: re-sealed after skipping the brand setup and Ari brand operation migrations in the #2117 pre-landing replay (they re-emit #2117-gated readers before #2117 lands there).
// #4389: re-sealed after merging origin/main b638986fc0 (#4402 rows kept beside the #4389 rows) and renumbering the four #4389 migrations to 20280701*4389 (above main's 20280630004402).
// #4402: re-sealed after registering the shared payee bank account migration (20280701904402) and its PostgreSQL proof in the #1857, #1931 and #2117 lanes, and skipping it in the #1931 template replay.
// #4402: register the creator review migration (20280702004402) and its pg17 suite in the #1857, #1931 and #2117 replay lanes; re-sealed.
// #4402 rework: register the tester's creator review pg17 proof beside the implementor's; re-sealed.
// #4402: register the admin band-change migration (20280702104402, skipped in the #1931 template replay) and its pg17 proof; re-sealed.
// #4402: re-sealed after merging origin/main 87e922d58f (the shared payee bank rows kept beside the creator review and band-change rows).
// #3355 merge of #4404 (origin/main 7ace80fa0a; #4389 and #4402 rows kept beside the #3355 rows): renumbered the fifteen #3355 migrations to 20280702013355 … 20280702153355 (above main's 20280701304389), in order; re-sealed.
// #3355 rework 9: register 20280702163355 (deleting a chat closes its Ari flow runs) in the #1857, #1931 (skipped by exact filename) and #2117 replay lanes, and its PostgreSQL proof in #1931 and #2117; re-sealed.
// #3355 merge of origin/main c6941aac31 (#4402 payee_shared_bank_account rows kept beside the #3355 rows); re-sealed.
// #3355 CI fix 1: skip 20280702133355 (flow follow-up never cancels, typed on the skipped ari_flow_runs) by exact filename in the #1931 pre-landing replay, and M2 in the #2117 one; re-sealed.
// #4402 merge of origin/main d116790964 (#4422 rows and #1931 skips kept beside the #4402 ones); re-sealed.
// #3355 CI fix 1b: withdraw 20280702103355 (discount codes Feature Guide sync) from the #1857, #1931 skip and #2117 lanes; re-sealed.
// #4402: register 20280704504402 (NGN minimum creator fee is ₦100) in the #1857, #1931 and #2117 replay lanes; re-sealed.
// #4402: register 20280704604402 (upload deadline follows the agreed due) and its PostgreSQL proof; re-sealed.
// #4402 merge of origin/main a5a5c59094 (#4419 20280706004419 rows kept after the #4402 rows); re-sealed.
// #4402 CI fix: skip the seven polish migrations (gig tables from skipped #3872) by exact filename in the #1931 pre-landing replay, and M2 in the #2117 one; re-sealed.
// #4402 merge of origin/main d116790964 (#4422 rows and #1931 skips kept beside the #4402 ones); re-sealed.
// #4423 Wave 2: register the four set-based ops/team_inbox migrations in the #1857, #1931 and #2117 lanes, and their two PostgreSQL proofs in #1931 and #2117; re-sealed.
// #4423 Wave 3: register the pre-request limit and database health migrations in the #1857, #1931 and #2117 lanes, and their PostgreSQL proof in #1931 and #2117; re-sealed.
// #4423 Wave 4a: register the hot-table index and cron hygiene migration in the #1857, #1931 and #2117 lanes, and its PostgreSQL proof in #1931 and #2117; re-sealed.
// #4423 Wave 4a CI fix: skip 20280707204423 (indexes on order_attributions, order_add_on_line_items, conversations.program_target_user_id) by exact filename in the #1931 and #2117 filtered replays, which never create them; re-sealed.
// #4423 integration: merged origin/main a5a5c59094 (#4419 20280706004419 rows kept beside the #4423 rows) and renamed the thirteen #4423 migrations 20280705*4423 to 20280707*4423 (after 20280706004419), in order; re-sealed.
// #4423 integration 2: merged origin/main ce482c996c; re-sealed.
// #4238 Wave 4: registered M-3 (checkout_surface) and its pg17 proof in the 1857/1931/2117 suites; re-sealed.
// #4238 Wave 3: registered M-2 (host funnel: ad_match_contexts, host event types, sign-up and first-publish triggers) and its pg17 proof in the 1857/1931/2117 suites; re-sealed.
// #4238 integration: merged origin/main 10ffda1eb5 (#4430 20280707424430 kept before the three #4238 rows); re-sealed.
// #4339 strip time zones: register 20280708004339 in the #1857, #1931 and #2117 lanes (skipped by exact filename in the #1931 filtered replay, which never creates links_strips) and its PostgreSQL proof in #1931 and #2117; re-sealed.
// #4339 tester: register issue_4339_links_strip_time_zone.tester.pg17.test.sql (and its .ci-suite.json) beside the implementor proof in #1931 and #2117; re-sealed.
// #4238 integration 2: merged origin/main ad97118a28 (#4339 20280708004339 and its implementor/tester proofs kept after the three #4238 rows); re-sealed.
// #4238 order after production: renamed the three #4238 migrations (M-1, M-3, M-2) from 20280707*4238 to 20280708014238/20280708024238/20280708034238 (after 20280708004339, already applied in production), same relative order, in the #1857, #1931 and #2117 lanes; re-sealed.
// #4430 Local review owner-read RLS test (after merging origin/main ad97118a28): listed the new pg17 suite and its sidecar in the #1931 and #2117 replay inventories; re-sealed.
// #4238 integration 3: merged origin/main f512401461 (#4438: the #4430 local review owner-read pg17 suite and sidecar kept in the #1931 and #2117 inventories beside the #4238 rows); re-sealed.
// #4420 filtered replay lanes (#1931, #2117) skip the experience venue-line privacy migration by exact filename; re-sealed.
// #4435 Phase 0 characterization: listed the four new pg17 suites and their sidecars in the #1931 and #2117 replay inventories beside the #4436 rows; re-sealed.
// #4436 follow-up 20280708046436 (invited self-join, own prefs): listed the migration after the #4436 guard migration in the #1857, #1931 and #2117 lanes and its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4435 W2: listed migrations 20280708054435 (group lifecycle) and 20280708064435 (chat reopen and clear) after 20280708046436 in the #1857, #1931 and #2117 lanes, and their four pg17 suites and sidecars in the #1931 and #2117 inventories; re-sealed.
// #4435 W3c: registered the concurrent-add cap race suite (issue_4435_group_cap_race) and its sidecar in the #1931 and #2117 inventories; re-sealed.
// #4435 CI fix: skip 20280708054435 (group lifecycle; re-emits the plan RPCs over chat_plans, chat_plan_place_options and chat_plan_place_votes, which only the skipped #4261 migrations create) by exact filename in the #1931 filtered replay; re-sealed.
// #4435 QA follow-up: listed migration 20280709004435 (group QA fixes) after 20280708064435 in the #1857, #1931 and #2117 lanes, skipped it by exact filename in the #1931 filtered replay (it re-emits functions over chat_plans, which only the skipped #4261 migrations create), and registered the group-edges tester suite and the group QA fixes suite with their sidecars in the #1931 and #2117 inventories; re-sealed.
// #4238 W4c: listed the three W2/W3/W4b migrations after 20280709004435 in the #1857, #1931 and #2117 lanes and registered their three pg17 proofs with sidecars in the #1931 and #2117 inventories; re-sealed.
// #4238 W6a: merged origin/4420-host-graphite-glass (its MANIFEST row change kept beside the #4238 W2/W3/W4b rows); re-sealed.
// #4238 rework 1 (tester P1-4): skipped the three #4238 W2/W3/W4b migrations by exact filename in the #1931 filtered replay (the #2492 closure guard keys on the plan_id and platform column names, which only skipped migrations also define on that lane) and registered the tester's host_ad_roles adversarial pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4435 leftovers: listed migration 20280710004435 (leftovers) after 20280709004435 in the #1857, #1931 and #2117 lanes (the #1931 filtered replay runs it: it passes there), and registered the group QA fixes tester suite, the leftovers suite and the leftovers tester suite with their sidecars in the #1931 and #2117 inventories; re-sealed.
// #4238 rework 2: merged origin/main 3c6bbd0d81 (#4435 leftovers row 20280710004435 kept in filename order between the #4238 rows); re-sealed.
// #4238 rework 3: renumbered the three #4238 migrations to 20280715004238 / 20280716004238 / 20280717004238 (after origin/main 20280710004435 and the sibling #4452 20280714004452) in the #1857, #1931 and #2117 lanes and the #1931 exact-filename skip list; re-sealed.
// #4452 retest 1: registered the tester rework adversarial pg17 suite and its sidecar in the #1931 and #2117 inventories; re-sealed.
// #4452 merge of main after #4454: kept the #4435 leftovers migration ahead of the #4452 migrations in the #1857, #1931 and #2117 lanes; re-sealed.
// #4452 PR checks: skipped the five #4452 migrations the #2492 closure gate cannot prove on the filtered #1931 template replay, by exact filename; re-sealed.
// #4452 PR checks round 2: also skipped the #4452 tool follow-ups migration (it seeds the skipped forms tables at run time) on the #1931 template replay, by exact filename; re-sealed.
// #4238 rework 5: merged origin/main e4cb2564bd (#4452 rows kept in filename order ahead of the #4238 rows; both #1931 exact-filename skip blocks kept); re-sealed.
// #4238 W7: merged origin/4420-host-graphite-glass a196ecfd7a (its 20280719004420 migration row kept after the #4238 rows in the #1857, #1931 and #2117 lanes); re-sealed.
// #4420 filtered replay lanes (#1931, #2117) skip the experience venue-line privacy migration by exact filename; re-sealed.
// #4238 W8: merged origin/4420-host-graphite-glass c37722672d (its 20280718004420 row and the #1931 filtered-replay skip for 20280719004420 kept beside the #4238 rows); re-sealed.
// #4420 merge of main after #4455: kept the #4420 Stay other-contact and experience venue-line privacy migrations after the #4452 migrations in the #1857, #1931 and #2117 lanes, and the #4420 venue-line privacy skip after the #4452 skips in the #1931 filtered replay; re-sealed.
// #4420 Stay other-contact recovery: listed migration 20280721004420 (recovery view + rate-limited resend) after 20280719004420 in the #1857, #1931 and #2117 lanes, and its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4420 experience stop-detail visibility migration and pg17 suite listed in the #1857, #1931 and #2117 replay inventories; the filtered #1931 and #2117 lanes skip it by exact filename; re-sealed.
// #4420 discovery coarse-point migration and pg17 suite listed in the #1857, #1931 and #2117 replay inventories; the filtered #1931 and #2117 lanes skip it by exact filename; re-sealed.
// #4238 rework 7: merged origin/4420-host-graphite-glass 33f59ce94a (its 20280721/22/23004420 rows and the #1931 filtered-replay skips for 20280722/23004420 kept beside the #4238 and #4452 B8 rows); re-sealed.
// #4452 follow-up B8: registered the dashboard last-lead migration in the #1857, #1931 and #2117 lanes and its pg17 suite (with sidecar) in the #1931 and #2117 inventories, and skipped it on the filtered #1931 template replay by exact filename; re-sealed.
// #4452 follow-up B21/B22/B25: registered the flow-validator migration in the #1857, #1931 and #2117 lanes and its pg17 suite (with sidecar) in the #1931 and #2117 inventories, and skipped it on the filtered #1931 template replay by exact filename; re-sealed.
// #4238 rework 8: merged origin/main 09a16113f2 (#4452 B21/B22/B25 flow-validator row and #1931 skip kept beside the #4238/#4420 rows) and origin/4420-host-graphite-glass; re-sealed.
// #4420 event location migration and pg17 suite listed in the #1857, #1931 and #2117 replay inventories; the filtered #1931 and #2117 lanes skip it by exact filename; re-sealed.
// #4452 follow-up B8: registered the dashboard last-lead migration in the #1857, #1931 and #2117 lanes and its pg17 suite (with sidecar) in the #1931 and #2117 inventories, and skipped it on the filtered #1931 template replay by exact filename; re-sealed.
// #4453 6a: added the 6a design-keys migration to the post-replay lanes and its pg17 suite; re-sealed.
// #4453 milestone 3 + 6a merge: both milestones' migrations and pg17 suites (proof part implementor + tester) registered; re-sealed.
// #4453 6b: added the 6b design-keys migration to the post-replay lanes and its pg17 suite; re-sealed.
// #4453 6c: added the 6c design-keys migration to the post-replay lanes and its pg17 suite; re-sealed.
// #4453 milestone 5 (after the 6c merge): booking-reads (implementor + tester) and stay-feed-kind migrations and pg17 suites registered; re-sealed.
// #4453 milestone 5 (after the 6c merge): booking-reads (implementor + tester) and stay-feed-kind migrations and pg17 suites registered; re-sealed.
// #4453 milestone 7: ari-design-pass migration and its pg17 suite registered; re-sealed.
// #4453 milestone 7 tester: adversarial design-pass pg17 suite registered; re-sealed.
// #4453 milestone 9: offering-detail migration and pg17 suites (implementor + tester) registered; re-sealed.
// #4453 milestone 7 merged with milestone 9 (0b096f08f0): union of both registrations; re-sealed.
// #4453 milestone 10: plan-preview migration and pg17 suite registered; re-sealed.
// #4453 milestone 11: ari-add-page flag migration and its pg17 suite registered; re-sealed after merging milestone 10.
// #4453 milestone 11 tester: the ari_add_page tester pg17 suite registered; re-sealed.
// #4453 final pass: renamed design_keys, website_proof_part and design_keys_6a to 20280807004453, 20280807014453 and 20280807024453 so they sort after main's 20280725004452; re-sealed.
// #4452 follow-up B21/B22/B25: registered the flow-validator migration in the #1857, #1931 and #2117 lanes and its pg17 suite (with sidecar) in the #1931 and #2117 inventories, and skipped it on the filtered #1931 template replay by exact filename; re-sealed.
// #4456: listed migration 20280721004456 (unsend and delete for me) after 20280720004452 in the #1857, #1931 and #2117 lanes, and registered its pg17 suites and sidecars in the #1931 and #2117 inventories; re-sealed.
// #4456 merge of main after #4461: kept 20280721004456 (unsend and delete for me) ahead of 20280725004452 (flow validator) in the #1857, #1931 and #2117 lanes; re-sealed.
// #4420 merge of main after #4462: kept the #4420 migrations and #4420 filtered-replay skips alongside 20280720004452, 20280721004456 and 20280725004452 in the #1857, #1931 and #2117 lanes; re-sealed.
// #4420 Stay pay link brand theme: listed migration 20280731104420 after 20280725004452 in the #1857, #1931 and #2117 lanes (plpgsql body, no filtered-replay skip needed; both filtered replays verified) and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4238 pre-PR merge of origin/main b855affc45 (#4420 merged): took main's rows and #1931 filtered-replay skips, renumbered the #4238 migrations to 20280801004238 / 20280802004238 / 20280803004238 (after main's 20280731104420) in the #1857, #1931 and #2117 lanes and the #1931 skip list; re-sealed.
// #3645 bundle 2A: registered the per-stop paid-price migration in the #1857, #1931 and #2117 lanes and its pg17 suite, live-patch declarations and structural suite (with sidecars) in the #1931 and #2117 inventories, and skipped it on the filtered #1931 temp replay and the #2117 phase-1 chain (its precondition needs source migrations those lanes skip).
// #4459 merge of main after #4466: listed migration 20280805004459 (brand Guest chat, renamed from 20280730004459 to sort after main's 20280803004238 and #4473's 20280804004473) after 20280803004238 in the #1857, #1931 and #2117 lanes and the #1931 exact-filename skip list, kept its pg17 suites and sidecars in the #1931 and #2117 inventories; re-sealed.
// #3281 bundle 3: registered the Ari experience parity pg17 tester suite (with sidecar) in the #1931 and #2117 inventories.
// #4453 final rework: skipped the booking-reads migration (20280807044453) on the filtered #1931 and #2117 template replays by exact filename (it calls #3313 helpers and reads #3827 ticket_type_links, which those replays skip; #2492 closure); re-sealed.
// #4453 final rework 2: the design_keys migration (20280807004453) skipped on the filtered #1931 template replay by exact filename (its CHECK reads brand_site_plans.design_key, added only by the skipped #2830 migrations); re-sealed.
// #4453 merge of main after #4481: renumbered the eleven #4453 migrations to 20280807004453..20280807104453 so they sort after #4473's 20280806004473 (production head), listed after main's rows in the #1857, #1931 and #2117 lanes, and kept main's plus the #4453 filtered-replay skips; re-sealed.
// #4389 implementor (764896f3c0): listed migration 20280808004389 (setup polish: brand terms record, hold rail, derived free-only) after 20280806004473 in the #1857, #1931 and #2117 lanes and registered its implementor pg17 suite (with sidecar) in the #1931 and #2117 inventories; re-sealed. Rework 2 changes the migration's contents only (no new files); seal unchanged.
// #4389 tester: registered the setup-polish tester adversarial pg17 suite (with sidecar) in the #1931 and #2117 inventories; re-sealed.
// #4389 setup polish: skipped 20280808004389 in the #1931 pre-landing template replay (it re-emits brand_readiness_internal, which needs brand_readiness_catalog from the skipped 20280307003355); re-sealed.
// #4389 merge of main after #4453: kept main's eleven #4453 rows and skip lines, listed 20280808004389 after them and kept its #1931 skip line; re-sealed.
// #4238 merge of main after #4453 and #4389: kept main's #4453 and #4389 rows, listed 20281118004238 and 20281118014238 after them; re-sealed.
// #3645 payout gaps: listed migration 20280809003645 in the #1857, #1931 and #2117 lanes (after main's #4453 and #4389 rows), registered its pg17 suite and sidecars in the #1931 and #2117 inventories, and skipped it by exact filename on the #1931 and #2117 filtered template replays (#2492 closure); re-sealed.
// #3645 merge of main after #4238: listed 20280809003645 before main's 20281118004238 and 20281118014238 rows (filename order); re-sealed.
// #3645 bundle 2C: registered the paid/free choice migration in the #1857, #1931 and #2117 lanes and its pg17 suite and declared patches (with sidecar) in the #1931 and #2117 inventories, and skipped it on the filtered #1931 temp replay and the #2117 phase-1 chain (its precondition needs 20280801003645, which those lanes skip).
// #4453 Website workspace (team requests): listed migrations 20281119004453 (website team requests) and 20281119014453 (workspace content ranks, audit vocabulary, Ari step events) after 20281118014238 in the #1857, #1931 and #2117 lanes and registered their two implementor pg17 suites (with sidecars) in the #1931 and #2117 inventories; re-sealed. The unmerged #4490 branch also adds rows and re-seals: whichever merges second re-seals again.
// #4226 tester suites: registered the people journey tester and retest pg17 suites (with sidecars) in the #1931 and #2117 inventories; re-sealed.
// #4508: registered the bring-a-friend RSVP migrations and their pg17 suites in the #1857, #1931 and #2117 inventories.
// #4508 tester: register issue_4508_bring_a_friend.tester.adversarial.pg17.test.sql (and its .ci-suite.json) beside the implementor proof in #1931 and #2117; re-sealed.
// #4508 tester retest: register issue_4508_one_place.tester.retest.pg17.test.sql (and its .ci-suite.json) beside the other #4508 proofs in #1931 and #2117; re-sealed.
// #4508 merge of main after #4226: listed the two #4508 migrations after main's 20281118024226 row and kept both lanes' skip lines; re-sealed.
// #4453 merge of main after #4226: kept main's 20281118024226 row before the two #4453 rows in the #1857, #1931 and #2117 lanes; re-sealed.
// #4490 P1-1 implementor: listed migrations 20281203004490 (venue spaces + features) and 20281203054490 (#2099 pin owner) after 20280808004389 in the #1857, #1931 and #2117 lanes, registered the P1 features pg17 suite (with sidecar) in the #1931 and #2117 inventories, skipped the pin owner on the filtered #1931 template replay, and added both migrations to the #2099 provider path scope; re-sealed.
// #4490 P1-2 implementor: listed migration 20281203014490 (hours: windows, special days) between 20281203004490 and the #2099 pin owner in the #1857, #1931 and #2117 lanes, registered the P1 hours pg17 suite (with sidecar) in the #1931 and #2117 inventories, and added the migration to the #2099 provider path scope; re-sealed.
// #4490 P1-3 implementor: listed migration 20281203024490 (events.venue_id/space_id/space_use + issue_4490_set_event_venue) before the #2099 pin owner in the #1857, #1931 and #2117 lanes, registered the P1 event-venue pg17 suite (with sidecar) in the #1931 and #2117 inventories, and added the migration to the #2099 provider path scope; re-sealed.
// #4490 P1-4 implementor: listed migration 20281203034490 (experience creator fixes) before the #2099 pin owner in the #1857, #1931 and #2117 lanes, registered its pg17 suite (with sidecar) in the #1931 and #2117 inventories, and skipped it by exact filename on the filtered #1931 and #2117 template replays; re-sealed.
// #4490 P1-5 implementor: listed migration 20281203044490 (pg_public_venue_page, Host preview, admin read) before the #2099 pin owner in the #1857, #1931 and #2117 lanes and registered its pg17 suite (with sidecar) in the #1931 and #2117 inventories; re-sealed.
// #4490 P1 venue grants implementor: listed migration 20281203064490 (issue_4188_set_member_venue_grants widened to venue.* capabilities and every non-stay venue type) and registered its pg17 suite (with sidecar); re-sealed.
// #4490 P2-1 implementor: listed migration 20281203074490 (venue offer engine: offer kinds on stay_offerings, pools, price options, booking settings, Stays isolation guards) and registered its pg17 suite (with sidecar); re-sealed.
// #4490 P2-2/P2-3 implementor: listed migrations 20281203084490 (venue offer checkout and cancel), 20281203094490 (check-in) and the #2099 pin owner 20281203104490 (skipped by exact filename on the filtered #1931 replay, like the P1 pin owner), registered their pg17 suites (with sidecars) and added them to the #2099 provider path scope; re-sealed.
// #4490 P2 implementor: skipped the P2 venue offer migrations (and, on the #2117 lane, the P2 pin owner) by exact filename on the filtered #1931 and #2117 template replays (issue-2492 C-1 closure); re-sealed.
// #4490 P2-7 implementor: listed migration 20281203114490 (admin_list_venue_offers, Admin venue offer list) after the P2 pin owner in the same lanes and registered its pg17 suite (with sidecar); re-sealed.
// issue #4490 P3 booking access: migration 20281203124490 and its pg17 suite registered; re-sealed.
// issue #4490 P3 collect online: migration 20281203134490 and its pg17 suite registered; re-sealed.
// issue #4490 P3-1 packages and deposits: migration 20281203144490 and its pg17 suite registered; re-sealed.
// #4490 P4-1 private hire registered; re-sealed.
// issue #4490 P5-1 tables, floor plan, waitlist, by the hour; re-sealed.
// issue #4490 P4 follow-up: hours you set, hire changes, damage deposit; re-sealed.
// issue #4490 P3 follow-up money fixes; re-sealed.
// issue #4490 P5 test pins follow the new guest writer; re-sealed.
// issue #4490 P5 follow-ups: hour pricing contract, flexible too-soon, calendar party; re-sealed.
// issue #4490 P6-1: memberships migration + pg17 suite registered; re-sealed.
// issue #4490 fix round 1: past-midnight service windows; re-sealed; re-sealed.
// issue #4490 fix round 1: features at create, presets, restore, member payments, hours flag, collected today; re-sealed; re-sealed.
// issue #4490 fix round 2: copy an offer as a draft, runs until, schedule saves keep selling; re-sealed.
// issue #4490 fix round 3: an event takes its space, combinations, calendar part in use; re-sealed.
// #4490 merge of main (#3645, #4238, #4226, #4453 rows): kept main's rows and skip lines beside the #4490 rows in filename order; re-sealed.
// issue #4490 gap list 07-A: party type optional at a venue; re-sealed.
// issue #4490 gap list 07-D: menu ordering mode; re-sealed.
// issue #4490 gap list 07-E: Today money; re-sealed.
// issue #4490 gap list 07-L: venue cover for an event; re-sealed.
// issue #4490 07 round 1 tester suites (N130); re-sealed.
// issue #4490 N147: finalize refuses a foreign payment reference; re-sealed.
// issue #4490 explorer W1: handoff and app-only pass; re-sealed.
// issue #4490 round 3: coworking requests, yearly plans, member door codes, multi-day passes and their pg17 proofs registered; re-sealed.
// issue #4490 rounds 2 and 3: remaining venue gap migrations and pg17 proofs registered; re-sealed.
// toward #4490 guest list registration; re-sealed.
// toward #4490 guest list filtered-lane registration; re-sealed.
// toward #4490 guest list filtered-lane registration; re-sealed.
// toward #4490 Stay venue features and filtered-lane registration; re-sealed.
// toward #4490 Stay venue features expectedFiles registration; re-sealed.
// issue #4490 explorer W2: purchases sweep, reads and visit reminders; re-sealed.
// issue #4490 W2 fix 1: guest list pin owner 20281203424490 registered; re-sealed.
// issue #4490 explorer W3: registered migration 20281203434490 (deck card facts) and its pg17 suite with sidecar, exact-filename skip lines in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// issue #4490 W3 fix 1: registered migration 20281203444490 (one grant decision per venue function) and its pg17 suite with sidecar, exact-filename skip lines in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// issue #4490 explorer W5: hosted deck wrappers migration + suite registered; re-sealed.
// issue #4490 explorer W6a: Discover venues migration + suite registered; re-sealed.
// issue #4490 explorer W6b: deck venue-type chips migration + suite registered; re-sealed.
// issue #4490 06-W4 fix 1: 20281203484490 (plan charges, one live payment page) + its pg17 suite registered; re-sealed.
// issue #4490 06-W4 fix 2: 20281203494490 (why everything is due now) + its pg17 suite registered; re-sealed.
// issue #4490 ops O1: Till core migration and suite registered; re-sealed.
// issue #4490 ops O1: #2099 repin over the Till lanes registered; re-sealed.
// issue #4490 ops O1 part 2: Till receipts and the held-round sweep / card refund migrations + suites registered; re-sealed.
// issue #4490 ops O1 fix 1: one-bill migration 20281203554490 + its pg17 suite registered; re-sealed.
// issue #4490 ops O1 fix 2: money-and-door migration 20281203544490 + its pg17 suite registered; re-sealed.
// issue #4490 ops O2: till-pay migration 20281203564490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// issue #4490 ops O2 fix 1: o2-fix1 migration 20281203574490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// issue #4490 ops O3 part A: stations migration 20281203584490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// issue #4490 ops O3 part A: #2099 repin 20281203594490 (pin owner) registered, the 1931 baseline skips it by exact filename, the #2099 path scope lists 600490 and 602490; re-sealed.
// issue #4490 ops O3 part A: the #2117 phase-1 lane skips the #2099 repin 20281203594490 by exact filename; re-sealed.
// issue #4490 ops O3 part A2: floor-alerts migration 20281203604490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// issue #4490 ops O3 fix 1: migration 20281203614490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// issue #4490 ops O3 fix 5: migration 20281203624490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// issue #4490 ops O4: split 20281203634490 + tables/hour 20281203644490 and their pg17 suites registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// issue #4490 ops O4 fix 1: migration 20281203654490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// issue #4490 ops O4 fix 2: migration 20281203664490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// issue #4490 ops O4 fix 3: migration 20281203674490 + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// issue #4490 ops O5 part A: PIN migration 20281203684490 + #2099 repin 20281203694490 + the PIN pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// issue #4490 ops O5 part B: daily close migration 20281203704490 + #2099 repin 20281203714490 + the close pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// issue #4490 ops O5 part C: stock migration 20281203724490 + the stock pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// issue #4490 ops O5 fix 1: migration 20281203734490 (O5-T3 sold-out lines; O5-T1 a day decided once; O5-T4 the no-screen void restock) + #2099 repin 20281203744490 (pin owner) + the fix 1 pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes, the #2099 path scope lists both; re-sealed.
// issue #4490 ops O5 fix 3: migration 20281203754490 + the fix 3 pg17 suite and the O5 tester adversarial suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// #3645 bundle 2e-1 (merge of main): registered the payout claim snapshots migration in the #1857, #1931 and #2117 lanes and its pg17 suite (with sidecar) in the #1931 and #2117 inventories; re-sealed.
// #4508 merge of main after #3645 2e-1 and #4453: listed the #3645, #4453 and #4508 migrations in filename order in the #1857, #1931 and #2117 lanes; re-sealed.
// #4420 merge of main after #4453: kept main's two #4453 rows before the three #4420 rows (filename order) in the #1857, #1931 and #2117 lanes; re-sealed.
// #4420 merge of main after #3645 bundle 2e-1: kept main's 20281119003645 row before the three #4420 rows (filename order); re-sealed.
// #4420 1931 replay: skipped 20281120014420_issue_4420_brand_guest_activity.sql by exact filename on the filtered #1931 temp replay (it calls issue_4459_is_brand_team, defined only by the skipped 20280805004459; #2492 closure); re-sealed.
// #4508 merge of main after #4420: kept main's three #4420 migration rows and its #1931 skip line beside the #4508 rows (filename order); re-sealed.
// #4514 merge of main after #4420: kept the three #4420 rows before the 20281120034514 row (filename order) and #4420's 20281120014420 skip;
// #4514 brand forms: the #1931 filtered template replay no longer skips the brand forms migration (the #2492 gate credits CREATE TABLE columns of applied migrations); re-sealed.
// #4514 CI fix: #1995's full mingla-business type-check (step 28) runs tsc with its own 6144 MB heap (node --max-old-space-size=6144 node_modules/typescript/bin/tsc), as #1403's delta script does: the runner strips NODE_OPTIONS and the graph outgrew 4 GB; re-sealed.
// #4508 merge of main after #4514: kept the #4508 and #4514 migration and pg17 rows in filename order, plus both filtered-replay decisions; re-sealed.
// #4541 RSVP brand forms: registered 20281121004541 and its pg17 proof (with sidecar) in the #1857, #1931 and #2117 inventories; skipped it by exact filename on the filtered #1931 template replay (#4508, which it builds on, is skipped there); re-sealed.
// #4420 tickets on the Work board: listed migration 20281121034420 after 20281121023281 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4420 rework: registered the tester's tickets-on-Work-board pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4541 forms fixes and Blast push: registered 20281122004541 and 20281122014541 in the #1857, #1931 and #2117 inventories and their two pg17 suites (with sidecars) in the #1931 and #2117 inventories; skipped both by exact filename on the filtered #1931 and #2117 template replays; re-sealed.
// #4541 merge of main after #4420 tickets on the Work board: kept main's 20281121034420 row and its pg17 suites before the two #4541 rows (filename order) and both #4541 filtered-replay skips; re-sealed.
// #4548 guest pack: registered 20281122024548 and its three pg17 proofs (implementor happy, implementor adversarial, tester adversarial; with sidecars) in the #1857, #1931 and #2117 inventories after #4541's rows; skipped it by exact filename on the filtered #1931 template replay (#4508 and #4459, which it reads, are skipped there); re-sealed.
// #4549 Host push repair: listed migration 20281124004549 after 20281121034420 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4549 tester: registered the tester adversarial host push device health pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4549 merge of main after #4541 forms fixes and Blast push: kept main's #4541 rows and skips and the #4549 migration and both #4549 pg17 suites (filename order); re-sealed.
// #4549 tester retest: registered the tester report-bounds pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4549 merge of main after #4548 guest pack: kept main's #4548 rows and filtered-replay skip, re-added the #4549 migration and its three pg17 suites (with sidecars) in filename order; re-sealed.
// #4571 W1 people and goals: listed migration 20281130014571 after 20281124004549 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4571 W2 links and call outcomes: listed migration 20281130024571 after 20281130014571 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4571 W3 host and creator card: listed migration 20281130034571 after 20281130024571 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4571 W4 demo bookings and the stage rule: listed migration 20281130044571 after 20281130034571 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4571 W5 Calendar week: listed migration 20281130054571 after 20281130044571 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4571 rework: listed migration 20281130094571 after 20281130084571 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4571 W7: listed migration 20281130104571 after 20281130094571 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4571 leftovers: also listed migration 20281130124571 and its pg17 suite and sidecar. #4571 final gate: listed migration 20281130114571 after 20281130104571 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4573 form request safeupdate: listed migration 20281127004573 after 20281124004549 in the #1857, #1931 and #2117 lanes, registered its pg17 suite and sidecar in the #1931 and #2117 inventories, and skipped it by exact filename on the filtered #1931 and #2117 template replays (it replaces functions from the skipped 20281122014541); re-sealed.
// #4574 Sites backup budget: listed migration 20281128004574 after 20281124004549 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4574 tester adversarial: registered the tester budget-boundary pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4574 merge of main after #4573 form request safeupdate: kept main's 20281127004573 rows, its pg17 suite and its filtered-replay skips before the #4574 migration and its two pg17 suites (filename order); re-sealed.
// #4572 events: listed migrations 20281129504572, 20281129604572 and 20281129704572 in the #1857, #1931 and #2117 lanes, skipped them on the #1931 and #2117 filtered replays, and registered their three pg17 suites and sidecars in the #1931 and #2117 inventories; re-sealed.
// #4572 website items: listed migrations 20281129004572 and 20281129104572 after 20281128004574 in the #1857, #1931 and #2117 lanes and registered their two pg17 suites and sidecars in the #1931 and #2117 inventories; re-sealed.
// #4572 one PR: merged the events and website halves (both lanes' rows kept, filename order); re-sealed.
// #4572 tester: registered issue_4572_one_pr.tester.adversarial.pg17 (and its sidecar) in the #1931 and #2117 inventories; re-sealed.
// #3969 step 2 profile access: listed migration 20281201003969 after 20281128004574 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #3969 step 2 ordering: renamed the migration to 20281201003969 (after the #4571 versions already applied in production), same lane position; re-sealed.
// #4572 rework after QA: merged main after #3969 step 2 (kept main's 20281201003969 rows after the #4572 migrations, filename order) and skipped 20281129004572 by exact filename on the #1931 and #2117 filtered replays; re-sealed.
// #4571 merge of main after #4573 and #4574: kept main's 20281127004573 and 20281128004574 rows and suites, renumbered the twelve #4571 migrations to 20281130014571 to 20281130124571 (same order) and listed them after 20281128004574 in the #1857, #1931 and #2117 lanes; re-sealed.
// #4571 pre-#1931 replay fix: skipped 20281130044571 (W4, reads book_call_leads.phone_e164 that only the skipped 20280712034452 adds) and the seven later #4571 migrations that build on it or on W6a (20281130064571 to 20281130124571, every one after W5) by exact filename in the #1931 SC-47 filtered replay; W1, W2, W3 and W5 still apply; re-sealed.
// #3969 step 2 profile access: listed migration 20281201003969 after 20281128004574 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #3969 step 2 ordering: renamed the migration to 20281201003969 (after the #4571 versions already applied in production), same lane position; re-sealed.
// #4571 merge of main after #3969 step 2: kept main's 20281201003969 rows and suites after the twelve #4571 migrations in the #1857, #1931 and #2117 lanes, and the pre-#1931 #4571 skips; re-sealed.
// #4580 release sync timeouts: listed migrations 20281202004580 and 20281202014580 after 20281201003969 in the #1857, #1931 and #2117 lanes and registered their two pg17 suites and sidecars in the #1931 and #2117 inventories; neither needs a filtered-replay skip (nothing they read is skipped); re-sealed.
// #4580 tester adversarial suite: registered issue_4580_release_sync.tester.adversarial.pg17.test.sql and its sidecar in the #1931 and #2117 inventories; re-sealed.
// #4572 merge of main after #4584: kept both sides' rows (filename order); re-sealed.
// #4572 restore: re-added main's eight #4571 pre-#1931 template-replay skips that the #4584 merge resolution dropped (our four #4572 skips kept); re-sealed.
// #4579 Mingla admin brand access: listed migration 20281202024579 after 20281201003969 in the #1857, #1931 and #2117 lanes, registered its implementor and tester adversarial pg17 suites (with sidecars) in the #1931 and #2117 inventories, and skipped it by exact filename on the filtered #1931 and #2117 template replays (it re-emits readers from skipped migrations behind a drift guard); re-sealed.
// #4579 merge of main after #4571, #4572 and #3969 step 2: took main's manifest and re-applied only the #4579 rows and skips (both duplicate #1931 templateReplay run keys carry the skip); re-sealed.
// #4579 renumber: renamed the migration to 20281202024579 (above production's 20281202014580, #4580) in the #1857, #1931 and #2117 lanes and the filtered-replay skips, same lane position; re-sealed.
// #4580 merge of main after #4590: kept both sides' rows (filename order) and main's #4571/#4572 skips; re-sealed.
// issue #4490 merge of origin/main 886723868d: kept both sides\' inventory rows (filename order) and both sides\' exact-filename skips in the #1931 baseline and #2117 phase-1 lanes (main\'s duplicate "run" key in the #1931 baseline replay collapsed to its effective, later value); re-sealed.
// issue #4490 renumber: the 76 #4490 migrations moved from 20280809004490..20280809618490 to 20281203004490..20281203754490 (same relative order, after every main migration); every lane row, exact-filename skip and suite reference follows; the three sorted expectedFiles inventories re-sorted; re-sealed.
// issue #4490 08-O5 fix 4: registered the fix 3 tester adversarial suite (issue_4490_o5_fix3.tester.adversarial.pg17.test.sql + sidecar) beside the O5 tester suite in the #1931 and #2117 inventories; re-sealed.
// issue #4490 retest P1/P3: registered the two fix 4 tester adversarial suites (issue_4490_o5_fix4 / issue_4490_p1_fix4 .tester.adversarial.pg17.test.sql + sidecars) in the #1931 and #2117 inventories; re-sealed.
// issue #4490 merge of origin/main 68a54f2f30 (#4580, #4592): kept both sides' rows (filename order; main's two #4580 migrations before the #4490 block); re-sealed.
// issue #4490 08-O5 fix 4: migration 20281203764490 + the fix 4 pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// #4579 merge of main after #4580 (#4591) and #4592: kept both sides' rows (filename order: 20281202004580, 20281202014580, then 20281202024579; #4579 suites before #4580 suites); re-sealed.
// #4522 slice 12 integration: kept #4508/#4514's rows and filtered-replay
// decisions, restored #3281/#4522 rows and proofs, then re-sealed.
// #4522 slice 13 switch on: registered 20281121014522_issue_4522_switch_on.sql and its pg17 proof (with sidecar) in the replay inventories; exact-filename skips for 20281120104522 and 20281121014522 on the filtered #1931 replay and for all #4522 migrations on the filtered #2117 replay (their md5 drift guards need bodies those lanes skip); re-sealed.
// #3281 S4 free parents and add-on refunds: registered 20281121023281_issue_3281_add_on_free_parent_refunds.sql and its pg17 proof (with sidecar) in the replay inventories; exact-filename skips for 20281121023281 on the filtered #1931 and #2117 replays
// #4522 merge of main after #4541: kept the #4541 migration, pg17 rows and #1931 skip beside the #3281/#4522 rows and skips; re-sealed.
// #3281 S5 add-on plan choice: registered 20281121033281_issue_3281_add_on_plan_choice.sql and its pg17 proof (with sidecar) in the replay inventories; exact-filename skips for 20281121033281 on the filtered #1931 and #2117 replays
// #3281 S3 add-on authoring: registered 20281121043281_issue_3281_add_on_authoring.sql and its pg17 proof (with sidecar) in the replay inventories; exact-filename skips for 20281121043281 on the filtered #1931 and #2117 replays (it needs the S1 links those replays skip); re-sealed.
// #3281 S2+S6 readers and RSVP add-ons: registered 20281121053281_issue_3281_add_on_readers_and_rsvp.sql and its pg17 proof (with sidecar) in the replay inventories; exact-filename skips for 20281121053281 on the filtered #1931 and #2117 replays (it needs the S1 links those replays skip); re-sealed.
// #4522 merge of main after #4420 polish pass: kept the #4420 migration and pg17 rows beside the #3281/#4522 rows and skips; re-sealed.
// #3281 gap E RSVP add-on picks stay: registered 20281122023281_issue_3281_rsvp_add_on_picks_stay.sql and its pg17 proof (with sidecar) in the replay inventories; exact-filename skips for 20281122023281 on the filtered #1931 and #2117 replays; re-sealed.
// #3281 S6 checkpoint 16 my RSVP add-ons: registered 20281122033281_issue_3281_my_rsvp_add_ons.sql and its pg17 proof (with sidecar) in the replay inventories; exact-filename skips for 20281122033281 on the filtered #1931 and #2117 replays; resealed.
// #4522 checkpoint 22 renumbering: moved the branch's 14 migrations (20281120043281..20281122033281) to 20281123013281..20281123143281 above main's 20281121004541 and 20281121034420, same relative order; expectedFiles re-sorted in the #1857, #1931 and #2117 lanes and the filtered #1931/#2117 exact-filename skips renamed; re-sealed.
// #4522 rework after tester FAIL (F1-F10): registered the three #4522 tester adversarial pg17 suites (flex_inflight_race, flex_alloc_rollover, discount_plan, with sidecars) in the #1931 and #2117 replay inventories and the #4523 calendar suite's same-day range test; no migration added; re-sealed.
// #4522 second rework after retest FAIL (N1-N10): registered three #4522 implementor pg17 suites (safeupdate_lifecycle, overpayment_return, custom_discount_exact, with sidecars) in the #1931 and #2117 replay inventories; no migration added; re-sealed.
// #4522 merge of main after #4541 Explorer forms: kept main's 20281122004541 and 20281122014541 rows, their two pg17 suites and their exact-filename skips on the filtered #1931 and #2117 replays beside the #3281/#4522 rows and skips; re-sealed.
// #4522 merge of main after #4548 guest pack: kept main's 20281122024548 row, its three pg17 suites and its exact-filename #1931 skip beside the #3281/#4522 rows and skips; re-sealed.
// #4522 third rework after retest FAIL (T3-1..T3-10): registered the #4522 implementor pg17 suite overpayment_refund_once (with sidecar) in the #1931 and #2117 replay inventories; no migration added; re-sealed.
// #4522 merge of main after #4549 Host push repair and #3645 provider minimums: kept main's 20281124004549 row and its three pg17 suites (with sidecars) beside the #3281/#4522 rows and skips (filename order); #3645 adds no MANIFEST rows (its Deno suites register by sidecar); re-sealed.
// #4522 renumbering after #4549: moved the branch's 14 migrations (20281123013281..20281123143281) to 20281125013281..20281125143281 above main's 20281124004549, same relative order and slugs; expectedFiles re-sorted in the #1857, #1931 and #2117 lanes (main's rows first) and the filtered #1931/#2117 exact-filename skips renamed; re-sealed.
// #4522 merge of main after #4573 form request safeupdate and #4574 Sites backup budget: kept main's 20281127004573 and 20281128004574 rows, their pg17 suites and filtered-replay skips beside the #3281/#4522 rows and skips; moved the branch's 14 migrations (20281125013281..20281125143281) to 20281129013281..20281129143281 above main's 20281128004574, same relative order and slugs; expectedFiles re-sorted; re-sealed.
// #4522 merge of main after #4571 Work cards, #3969 account access and #4575 Grid cover: kept main's twelve #4571 migrations (20281130014571 to 20281130124571), 20281201003969, their pg17 suites and the pre-#1931 #4571 skips beside the #3281/#4522 rows and skips; moved the branch's 14 migrations (20281129013281..20281129143281) to 20281202013281..20281202143281 above main's 20281201003969, same relative order and slugs; expectedFiles re-sorted; re-sealed.
// #4522 merge of main after #4572 Sites feed poster and event types (6093e949c4): kept main's five #4572 migrations (20281129004572..20281129704572), their pg17 suites and filtered-replay skips beside the #3281/#4522 rows and skips; the branch's 14 migrations stay at 20281202013281..20281202143281 above them; re-sealed.
// toward #4522: migrations renumbered 2028120203…16 above #4579
// #4522 merge of main after #4591 release sync and #4592 venue order (68a54f2f30): kept main's 20281202004580 and 20281202014580 rows before the branch's 14 migrations (20281202033281..20281202163281 stay above them); re-sealed.
// #4522 pass 10 rework (P10-1..P10-3): registered the #4522 implementor pg17 suite p10_late_sign_below_min (with sidecar) in the #1931 and #2117 replay inventories; no migration added; re-sealed.
// #4522 pass 11 rework (P11-1..P11-4): registered the #4522 implementor pg17 suite p11_outside_refund_books (with sidecar) in the #1931 and #2117 replay inventories; no migration added; re-sealed.
// #4522 pass 12 rework (P12-1, P12-2): registered the #4522 implementor pg17 suite p12_outside_refund_once (with sidecar) in the #1931 and #2117 replay inventories; no migration added; re-sealed.
// #4522 merge of main after #4579 (#4593, d3527e3b93): kept main's 20281202024579 rows, its two pg17 suites and its filtered-replay skips before the branch's 14 migrations (20281202033281..20281202163281 stay above it) and the #3281/#4522 rows and skips; re-sealed.
// issue #4490 merge of origin/main d3527e3b93 (#4579): kept both sides' rows (main's 20281202024579 and its two #4579 pg17 suites before the #4490 block, filename order; the #4579 exact-filename skips in the #1931 baseline and #2117 phase-1 lanes); re-sealed.
// issue #4490 after #4579: migration 20281203774490 (Till staff names follow #4579's public-name rule; Mingla admins may hold a Till PIN) + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// issue #4490 08-O5 fix 5: migration 20281203784490 (a cheaper sold-out swap follows the refund rule) + its pg17 suite registered, exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// issue #4490 merge of origin/main 97a75873e2 (#4594, #4595): kept both sides' rows (main's fourteen 20281202033281..20281202163281 migrations and their pg17 suites before the #4490 block, filename order) and both sides' exact-filename skips in the #1931 baseline and #2117 phase-1 lanes; re-sealed.
// #4571 Hosts board speed (merge of main after #4594, #4595 and #4597): listed migration 20281202174571 after main's 20281202163281 in the #1857, #1931 and #2117 lanes, registered its pg17 suite and sidecar in the #1931 and #2117 inventories, and added an EXACT filtered-replay skip beside the other #4571 skips; re-sealed.
// issue #4490 merge of origin/main 60e3e235d2 (#4598 Hosts board speed): kept both sides' rows (main's 20281202174571 after 20281202163281 and before the #4490 block, filename order; its pg17 suite and sidecar in the #1931 and #2117 inventories; its EXACT filtered-replay skip beside the #4490 skips); re-sealed.
// issue #4596 merge of origin/main 9289878e2a (#4490): kept main's 79 #4490 migration rows before 20281205004596, plus both #4596 pg17 suites and sidecars; re-sealed.
// issue #1493: registered the accepted-brand-member Venue Overview pg17 proof and sidecar in both filtered replay inventories; re-sealed.
// issue #4618: registered migration 20281205034618 in the #1857, #1931 and #2117 replay inventories and its implementor pg17 suite with sidecar in the #1931 and #2117 inventories; re-sealed.
// issue #4618 tester: registered the tester adversarial pg17 suite with sidecar in the #1931 and #2117 inventories; re-sealed.
// issue #4490 demo venue cleanup: registered migration 20281205044490 in the #1857, #1931 and #2117 replay inventories and its implementor pg17 suite with sidecar in the #1931 and #2117 inventories; re-sealed.
// issue #4572 venue offer Sites feed: registered 20281205054572 in the three preserved replay inventories and exact-skipped it from the #1931/#2117 historical replays whose filtered chains omit its #4572/#4490 prerequisites; re-sealed.
// issue #4624 offering discounts: registered migration 20281206004624 in the #1857, #1931 and #2117 replay inventories, its implementor pg17 suite with sidecar in the #1931 and #2117 inventories, and an EXACT filtered-replay skip in the #1931 template replay; re-sealed.
// issue #4624 tester: re-sealed after registering the tester adversarial pg17 suite and sidecar in the #1931 and #2117 inventories.
// issue #4624 ticket-capped codes: registered migration 20281206014624 in the #1857, #1931 and #2117 replay inventories, its implementor pg17 suite with sidecar in the #1931 and #2117 inventories, and an EXACT filtered-replay skip in the #1931 template replay; re-sealed.
// issue #4624 tester: re-sealed after registering the ticket-limit tester adversarial pg17 suite and sidecar in the #1931 and #2117 inventories.
// issue #4640 Host demo conversion: registered the migration in all three replay inventories, its pg17 proof in the two proof inventories, and exact skips on the two historical filtered replays; re-sealed.
// issue #4599 Ari answer truth: registered the unconfirmed-gap migration in all three replay inventories, its pg17 proof in the two proof inventories, and the exact pre-#1931 filtered-replay skip; re-sealed.
// issue #4624 used-up codes end: registered migration 20281207014624 in the #1857, #1931 and #2117 replay inventories, its implementor pg17 suite with sidecar in the #1931 and #2117 inventories, and an EXACT filtered-replay skip in the #1931 template replay; re-sealed.
// issue #4624 tester (used-up codes end): re-sealed after registering the tester adversarial pg17 suite and sidecar in the #1931 and #2117 inventories.
// issue #4624 follow-ups x #4599 merge: both replay skips kept (20281205064599 and 20281207014624); re-sealed.
// issue #4636 website CMS: registered migration 20281208004636 in all three replay inventories, its implementor happy and adversarial pg17 proofs (with sidecars) in the two proof inventories, and exact skips on the two historical filtered replays; re-sealed.
// issue #4636 tester: re-sealed after registering the redirects tester adversarial pg17 suite and sidecar in the two proof inventories.
// issue #4636 fix 1: re-sealed after registering the fix-1 implementor pg17 suite and sidecar in the two proof inventories.
// issue #4636 fix 3: merged origin/main a5729e315b (#4624 used-up codes end rows kept beside the #4636 rows); re-sealed.
// issue #4630 brand chat: registered migration 20281206024630 in the #1857, #1931 and #2117 replay inventories, its implementor pg17 suite with sidecar in the #1931 and #2117 inventories, and an EXACT filtered-replay skip in the #1931 template replay; re-sealed.
// issue #4630 tester: re-sealed after registering the tester adversarial pg17 suite and sidecar in the #1931 and #2117 inventories.
// issue #4630 x main merge: merged origin/main (#4599, #4624, #4636 and #4640 rows kept beside the #4630 rows); re-sealed.
// issue #3645 Paystack refund stop: registered migration 20281207003645 in the #1857, #1931 and #2117 replay inventories and its implementor pg17 suite with sidecar and its re-emit hunk declaration in the #1931 and #2117 inventories; no filtered-replay skip (it touches only #1221 source-refund functions, which those replays apply); re-sealed.
// issue #3645 Paystack refund stop x main merge: merged origin/main 6b1dc559ac (#4624 used-up codes and #4636 site CMS rows kept beside the #3645 rows); re-sealed.
// issue #4630 x main merge: merged origin/main ea3cc5397e (#3645 refund-stop rows and #4636 preview rows kept beside the #4630 rows); re-sealed.
// issue #3645 honest payout states: registered migration 20281208013645 in the #1857, #1931 and #2117 replay inventories and its pg17 suite, re-emit hunk guard and sidecars in the #1931 and #2117 inventories; re-sealed.
// issue #3645 honest payout states merge of main after #4636: kept main's 20281208004636 rows ahead of 20281208013645 in the three replay inventories; re-sealed.
// issue #3645 independent adversarial gate: registered its pg17 tester suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// issue #3645 honest payout states x #4630 merge: kept both migrations, both proof sets and filename order after merging origin/main 85aa1cc07b; re-sealed.
// issue #3645 D1 tab unsent bill reopen: registered migration 20281209003645 in the #1857, #1931 and #2117 replay inventories and its implementor and two-session concurrency pg17 suites with sidecars in the #1931 and #2117 inventories; no filtered-replay skip (it creates plpgsql functions over the #1790/#1792 tab tables those replays apply, and its one-time repair finds no settling tab there, so no #4490 Till object is reached); re-sealed.
// issue #3645 D1 tab bill x main merge: merged origin/main 649feab532 (#4651 rows kept beside the #3645 D1 rows); re-sealed.
// issue #3645 honest payout states x D1 tab bill merge: kept both migrations, all proof sets and filename order after merging origin/main fe2bdbaf21; re-sealed.
// issue #4637 fresh-main reconciliation: registered all seven Ari migrations in the three preserved replay inventories and all Ari pg17 proofs in the two proof inventories; re-sealed.
// initiative #4490 tab reopen owned attempt: registered migration 20281210004490 in the #1857, #1931 and #2117 replay inventories (it drops and recreates plpgsql functions over the #1790/#1792 tab tables those replays apply; no filtered-replay skip); its proof is in the existing #3645 D1 implementor and concurrency suites; re-sealed.
// issue #4640 embedded scheduler x current main 5beefa9c9e: kept the #4490 owned-attempt migration and proof inventory beside the #4640 migration and proof rows, preserved filename order, and re-sealed.
// issue #4640 Host Website booking: registered migration 20281211004640 in the #1857, #1931 and #2117 replay inventories; the existing embedded-scheduler pg17 suite proves the widened booking contract; re-sealed.
// issue #4637 x current main 1e8afbfad5: kept all Ari and #4640 replay/proof registrations in filename order; re-sealed.
// issue #4637 x current main e3be416657: kept all Ari, #4640 and #4490 replay/proof registrations in filename order; re-sealed.
// issue #4637 filtered pre-#1931 replay: exact-skipped the seven Ari migrations whose later prerequisites that historical replay intentionally omits; re-sealed.
// issue #4490 bill to phone goes to the provider once: registered migration 20281212004490 in the #1857, #1931 and #2117 replay inventories (it replaces issue_3645_tab_send_bill and adds issue_4490_bind_venue_bill_paystack over the #1790/#1792 tab tables those replays apply; no filtered-replay skip); its proof is in the existing #3645 D1 implementor and concurrency suites and the #4490 grants suite; re-sealed.
// initiative #4490 tab close generation (#4661), rebased onto main e3be416657 after #4669: the migration is renamed 20281211004490 -> 20281213004490 so it sorts after 20281211004640 and 20281212004490 (no shared function with either); registered in the #1857, #1931 and #2117 replay inventories in filename order; its proof is in the existing #3645 D1 implementor and concurrency suites; re-sealed.
// issue #4637 merge of current main 73f103f5e3: kept the seven Ari replay skips and all #4490/#4640 rows in filename order; re-sealed.
// issue #4656 composer fit: registered the issue_4656_composer_fit render test (run by jest.issue1780.render.cjs) in the #873 guest-status roster suite's expectedFiles and originPaths; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// issue #4490 no cash over phone money: registered migration 20281214004490 in the #1857, #1931 and #2117 replay inventories (it patches pg_venue_order_finalize_payment, pg_venue_order_mint_refund and biz_venue_tab_close in place and adds issue_4490_mark_card_bill_cancelled over the #1790/#1792 tab tables those replays apply; no filtered-replay skip); its proof is in the existing #3645 D1 implementor and concurrency suites and the #4490 grants suite; re-sealed.
// issue #4490 venue refund reference: registered migration 20281215004490 in the #1857, #1931 and #2117 replay inventories after 20281214004490; the #1931 and #2117 filtered replays skip both (EXACT filenames), as they skip the ops_stock and ops_o5 migrations whose function bodies they patch; covered by the unfiltered full-chain lanes and the #3645 D1 implementor suite; re-sealed.
// #3969 step 3 profile access: listed migration 20281216003969 (renamed from 20281214003969 to sort after 20281215004490) after 20281215004490 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4238 unfinished forms CI fix: the #1931 and #2117 filtered replays skip 20281217004238 and 20281218004238 by EXACT filename (they reference forms tables and site_public_form that only skipped #4452/#4640 migrations define); covered by the unfiltered full-chain lanes and the two #4238 pg17 suites; re-sealed.
// #4571 automatic-card routes save: listed migration 20281220004571 (renamed from 20281217004571 to sort after 20281219004238) after 20281219004238 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4238 social answer: 20281221004238 added to the #1857, #1931 and #2117 expectedFiles (it replays standalone: CREATE OR REPLACE only); re-sealed.
// #4677 rework: registered the tester adversarial pg17 suite issue_4677_requests_in_work.tester.adversarial and its sidecar beside the implementor suite in the #1931 and #2117 inventories; re-sealed.
// #4677 merge of origin/main 7b78417604: kept every main registration and renumbered the #4677 migrations to 20281223004677 and 20281223014677 (after the queued 20281222004691) in the #1857, #1931 and #2117 lanes; re-sealed.
// #4677 merge of origin/main 015b26d869: kept main's #4238 video hero replay change; the #4677 migrations still sort last (20281223004677, 20281223014677); re-sealed.
// #4677 merge of origin/main ca3f606e15: listed main's 20281221004238 before the #4677 migrations in the #1857, #1931 and #2117 lanes; re-sealed.
// #4677 merge of origin/main 49ce074b35: kept main's #4691 rooms module (20281222004691) before the #4677 migrations and its pg17 suite beside ours; re-sealed.
// #4677 Work board cost fix: listed migration 20281225004677 after 20281223014677 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar beside the #4677 suites in the #1931 and #2117 inventories; re-sealed.
// #4718 stay constraint names (on top of main 50d8c2270c): registered the pg17 suite issue_4718_stay_constraint_names.implementor and its sidecar in the #1931 and #2117 inventories (no migration); re-sealed.
// #4691 room lifecycle (on top of main 911289d2a8): listed migration 20281227004691 after 20281225004677 in the #1857, #1931 and #2117 lanes and kept its pg17 suite and sidecar beside the #4691 rooms-module suites; re-sealed.
// #4720 host demo polish (on top of main 48d76d15c0): listed 20281228004720 after 20281227004691 and its pg17 suite after #4718; re-sealed.
// #3281 S8: listed migration 20281228003281 after 20281225004677 in the #1857, #1931 and #2117 lanes, skipped it in the #1931 and #2117 filtered replays, and registered its pg17 suite and sidecar; re-sealed.
// #3281 switch-on: listed migration 20281228013281 after 20281228003281 in the #1857, #1931 and #2117 lanes, skipped it in the #1931 and #2117 filtered replays, and registered its pg17 suite and sidecar; re-sealed.
// #3281 experience writer: listed migration 20281228023281 after 20281228013281 in the #1857, #1931 and #2117 lanes, skipped it in the #1931 and #2117 filtered replays, and registered its pg17 suite and sidecar; re-sealed.
// #3281 merge of origin/main 7edaddb560: kept main's #4691 room lifecycle (20281227004691) and #4720 (20281228004720) registrations beside the #3281 migrations in filename order; re-sealed.
// #3281 merge of origin/main f4de544e78: kept main's #4656 (20281230004656) registration after the #3281 migrations in filename order; re-sealed.
// #4691 room service on approval (on top of main a8b461ffa3): listed 20281231004691 after 20281228004720 in the #1857, #1931 and #2117 lanes, skipped it in the filtered #1931/#2117 replays, and registered its pg17 suite and sidecar after the room lifecycle suite; re-sealed.
// #4691 room service on approval, tester adversarial suite: registered issue_4691_room_service_on_approval.tester.adversarial and its sidecar after the implementor suite in the #1931 and #2117 inventories; re-sealed.
// #4691 room service on approval: merged origin/main d352326f20 (#3281 add-ons) — kept the #3281 skips and registrations before 20281231004691 in filename order; re-sealed.
// #4599 Ari multi-model continuation cost: listed 20281231014599 after 20281231004691 in the #1857, #1931 and #2117 lanes, skipped it in the filtered pre-#1931 replay (which already skips #4637), and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #3281 add-ons all options: merged origin/main a5076304c2 (#4599) — listed 20290101033281 after 20281231014599 in filename order; re-sealed.
// #3281 add-ons all options: skipped 20290101033281 in the filtered pre-#1931 replays (it reads #1931-family objects); re-sealed.
// #3729 multi-table pick: listed 20290101093729 after 20290101033281 in filename order, skipped it in the filtered pre-#1931 replays (it reads skipped #4490 helpers), and registered its pg17 suite and sidecar beside #3281's; re-sealed.
// #4737 brand custom links check (merged origin/main c45dbf9bfb, after #3281 20290101033281): listed 20290101054737 after 20281231014599 in the #1857, #1931 and #2117 lanes and registered its pg17 suite and sidecar after #4720 in the #1931 and #2117 inventories; re-sealed.
// #4737 rework: skipped 20290101054737 in the filtered #1931/#2117 replays (it patches ari_update_brand_context, whose #1023 body those lanes skip); re-sealed.
// #4737 migration renamed 20290101054737 -> 20290101104737 (strictly after #3729 20290101093729) in the #1857, #1931 and #2117 lanes and the #1931/#2117 replay skips; merged origin/main; re-sealed.
// #4736 bank country change: merged origin/main 12d6f4aef7 (#4737); moved the migration to 20290101114736 (strictly after #4737 20290101104737) and listed it after #4737 in the #1857, #1931 and #2117 lanes; registered its pg17 suite and sidecar in the #1931 and #2117 inventories (no filtered-replay skip: plpgsql only, nothing resolved at create time); re-sealed.
// #3729: merged origin/main (#4736, #4737); ordered 20290101093729 before 20290101104737; re-sealed.
// #4734 support hand-off and send keys: merged origin/main 1ecd39c3ff (#3729); moved the migration to 20290101124734 (strictly after #4736 20290101114736) and listed it after #4736 in every lane; kept its two pg17 suites and sidecars in the #1931 and #2117 inventories; re-sealed.
// #4607 venue sites: listed 20290101134607 after #4734 20290101124734 in every lane that lists every migration (1857, 1931, 2117) and its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4743 demo cap and pick-up (merged origin/main with #4607): listed 20290101134743 after #4607 20290101134607 in the #1857, #1931 and #2117 lanes; added its two pg17 suites and sidecars to the #1931 and #2117 inventories; skipped it by exact filename in both filtered replays (it re-creates #4640 functions those replays skip); re-sealed.
// #3281 3d/3e stop address choice and meeting point: listed 20290102003281 and 20290102013281 after #4743 20290101134743 in the #1857, #1931 and #2117 lanes; added their two pg17 suites and sidecars to the #1931 and #2117 inventories; skipped both by exact filename in both filtered replays (md5-guarded patches of bodies those replays skip); re-sealed.
// #3281 3d/3e tester: added the two tester adversarial pg17 suites and sidecars to the #1931 and #2117 inventories; re-sealed.
// #3281 3e meeting point email: listed 20290102023281 after 20290102013281 in the #1857, #1931 and #2117 lanes; skipped it by exact filename in both filtered replays (it re-creates the meeting point writer); re-sealed.
// #4794 retire team drafts Phase 1 (merged origin/main with #3281 20290102023281): listed 20290104014794 after it in the #1857, #1931 and #2117 lanes, registered its implementor and tester pg17 suites and sidecars in the #1931 and #2117 inventories, and dropped the four retired draft test steps; re-sealed (Seth approved 6 Dec).
// #4794 drop team drafts Phase 2: listed 20290105004794 in the #1857, #1931 and #2117 lanes and registered its implementor pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed (Seth approved 6 Dec).
// #4810 call panel person_id: listed 20290106004810 in the #1857, #1931 and #2117 lanes, skipped it by exact filename in both filtered replays (its anchor comes from #4571 W4, skipped there), and registered its implementor pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed (Seth approved 7 Dec).
// #3281 When-save single owner: listed 20290107003281 in the #1857, #1931 and #2117 lanes, skipped it by exact filename in both filtered replays (its drift guard compares with the 20280228003281 body, skipped there), and registered its implementor and tester pg17 suites and sidecars in the #1931 and #2117 inventories; re-sealed.
// #4814 shared card: listed 20290108004814 in the #1857, #1931 and #2117 lanes and registered its SQL suite and sidecar in the #1931 and #2117 inventories; mingla-business package authority re-banked for qrcode; re-sealed on top of origin/main 31b827fe03 (Seth approved 8 Dec 2026).
// #4820 booking window, guests and Outreach Booking: listed 20290108004820, 20290108014820, 20290108024820 and the forward PT409 fix 20290108034820 in the #1857, #1931 and #2117 lanes, skipped all four by exact filename in both filtered replays (they extend booking_scheduler_profiles, book_call_leads and functions only the skipped #4640/#4743/#4810 migrations create), and registered the five #4820 pg17 suites and sidecars in the #1931 and #2117 inventories; re-sealed.
// #4557 / #4828 visibility and guest adding: listed 20290109004828 in the #1857, #1931 and #2117 lanes and registered its implementor pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed on top of origin/main d82a578e15 (for Seth's review in the PR).
// #4830 Buy X, get Y: listed the seven 20290110*4830 migrations in the #1857, #1931 and #2117 lanes, registered the ten #4830 pg17 suites and sidecars in the #1931 and #2117 inventories, and skipped the #4830 migrations by exact filename in the filtered #1931 and #2117 replays; re-sealed on top of origin/main 5c1eb64bc1.
// #4599 Ari routing pilot: listed 20290111004599 after 20290110064830 in the #1857, #1931 and #2117 lanes, skipped it in the filtered pre-#1931 replay (which already skips #4637), and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #3281 item 7 roster booked start: listed 20290111013281 after 20290111004599 in the #1857, #1931 and #2117 lanes, skipped it in the filtered pre-#1931 replay (it drift-guards the #4134 roster bodies and reads orders.booked_start_at), and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #3281 roster cursor zone: listed 20290111023281 after 20290111013281 in the #1857, #1931 and #2117 lanes and skipped it in the filtered pre-#1931 replay (it drift-guards the 20290111013281 roster list body); re-sealed.
// #3281 all-brand roster: listed 20290111033281 and 20290111043281 after 20290111023281 in the #1857, #1931 and #2117 lanes, skipped both in the filtered pre-#1931 replay (they drift-guard the live rollout and roster bodies), and registered the roster parity pg17 suite and sidecar in the #1931 and #2117 lanes; re-sealed.
// #3281 all-brand roster: skipped 20290111043281 in the #2117 filtered replay (it re-emits the roster projection, which reads ticket_type_links, and drift-guards the S2e capacity reader, both skipped there); re-sealed.
// #3281 rework: the GA migration renamed 20290111033281 -> 20290112003281 (never applied; file order = apply order, 20290111043281 first) in the #1857, #1931 and #2117 lanes and the filtered pre-#1931 replay skip, and registered the tester's roster parity adversarial suite in the #1931 and #2117 lanes; re-sealed.
// #3281 retest P2-1: roster parity 20290111043281 -> 20290113003281 and GA 20290112003281 -> 20290113013281 (never applied; after production's 20290112014844, order kept) in the #1857, #1931 and #2117 lanes and the filtered-replay skips; re-sealed.
// #4599 Ari shadow slots: listed 20290113024599 after 20290111023281 in the #1857, #1931 and #2117 lanes (a new table and function; the filtered pre-#1931 replay applies it, nothing it depends on is skipped) and its pg17 suite in the #1931 and #2117 lanes; re-sealed.
// #3281 merge of origin/main 90c1f396a3 (#4846): roster parity 20290113003281 and GA 20290113013281 listed before Ari 20290113024599 (version order) in the #1857, #1931 and #2117 lanes, every suite and filtered-replay skip kept; re-sealed.
// #4844 gig due time zone: listed 20290112014844 after 20290111023281 in the #1857, #1931 and #2117 lanes, skipped it in the filtered pre-#1931 replay (it replaces gig_save over tables only skipped migrations shape), and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4842 creator bank first currency: listed 20290111054842 and 20290111064842 after 20290111023281 and before 20290112014844 in the #1857, #1931 and #2117 lanes, skipped both in the filtered pre-#1931 replay (they redefine creator and gig functions over tables only the skipped #3872/#4402 migrations shape), and registered the implementor and tester pg17 suites and sidecars in the #1931 and #2117 inventories; re-sealed.
// #4842 + #4844 merge of origin/main 90c1f396a3 (#4599 20290113024599): lane order 20290111023281, 20290111054842, 20290111064842, 20290112014844, 20290113024599; #4599 kept unskipped in the filtered replay as main has it; re-sealed.
// #4842 + #4844 merge of origin/main 88852ff8a2 (#4848, #3281 20290113003281 and 20290113013281): lane order 20290111023281, 20290111054842, 20290111064842, 20290112014844, 20290113003281, 20290113013281, 20290113024599; both sides' filtered-replay skips kept; re-sealed.
// #4847 outreach CRM: the 21 #4847 migrations (20290114014847..20290114214847) and their pg17 suites and sidecars registered in the #1857, #1931 and #2117 inventories the typed replay selects; re-sealed.
// #4847 P8: M22, M23 and M24 (20290115014847, 20290115024847, 20290115034847) and the review brand-evidence suite registered in the #1857, #1931 and #2117 inventories; all 23 #4847 migrations skipped in the filtered pre-#1931 and pre-#2117 replays (they read forms, form_sessions and booking_reminder_jobs, which those replays never create); re-sealed.
// #4847 P9: M24 and M25 (20290115034847, 20290115044847) and the P9 stage-proof suite registered in the #1857, #1931 and #2117 inventories; all 25 #4847 migrations skipped in the filtered pre-#1931 and pre-#2117 replays (they read forms, form_sessions and booking_reminder_jobs, which those replays never create); re-sealed.
// #4847 card email (Gmail, From picker): M26 (20290115054847) and the email-senders suite registered in the #1857, #1931 and #2117 inventories; M26 skipped in the filtered pre-#1931 and pre-#2117 replays like every #4847 migration; re-sealed.
// #4847 M27 (many brands and places on a card, duplicates): M27 (20290115064847) and the card-links suite registered in the #1857, #1931 and #2117 inventories; M27 skipped in the filtered pre-#1931 and pre-#2117 replays like every #4847 migration; re-sealed.
// #4847 M28 (demo tasks are Work cards on the board and the host card): M28 (20290115074847) and the demo-tasks suite registered in the #1857, #1931 and #2117 inventories; M28 skipped in the filtered pre-#1931 and pre-#2117 replays; re-sealed.
// #4847 M29 (a host card is a person): M29 (20290115084847) and the person-cards suite registered in the #1857, #1931 and #2117 inventories; M29 skipped in the filtered pre-#1931 and pre-#2117 replays; re-sealed.
// #4847 B1 (the host library): M30 (20290115094847) and M31 (20290115104847) registered in the #1857, #1931 and #2117 inventories and the host-library suite in the #1931 and #2117 ones; M30 and M31 skipped in the filtered pre-#1931 and pre-#2117 replays; re-sealed.
// #4847 B2 (setup packs): M32 (20290115114847) and M33 (20290115124847) registered in the #1857, #1931 and #2117 inventories and the setup-requests suite in the #1931 and #2117 ones; M32 and M33 skipped in the filtered pre-#1931 and pre-#2117 replays; re-sealed.
// #4847 B3 (upload links, share links, Used on, Drive import): M34 (20290115134847) to M37 (20290115164847) registered in the #1857, #1931 and #2117 inventories and the upload-links suite in the #1931 and #2117 ones; M34 to M37 skipped in the filtered pre-#1931 and pre-#2117 replays; re-sealed.
// #4847 M38 (email threads and signatures): M38 (20290115174847) registered in the #1857, #1931 and #2117 inventories and the email-threads suite in the #1931 and #2117 ones; M38 skipped in the filtered pre-#1931 and pre-#2117 replays; re-sealed.
// #4847 M39 (email HTML): M39 (20290115184847) registered in the #1857, #1931 and #2117 inventories and the email-html suite in the #1931 and #2117 ones; M39 skipped in the filtered pre-#1931 and pre-#2117 replays; re-sealed.
// #4847 M40 (setup email words): M40 (20290115194847) registered in the #1857, #1931 and #2117 inventories and the setup-email-words suite in the #1931 and #2117 ones; M40 skipped in the filtered pre-#1931 and pre-#2117 replays; re-sealed.
// #4847 M41 and M42 (the next-action engine; the call schedule and escalation): M41 (20290115204847) and M42 (20290115214847) registered in the #1857, #1931 and #2117 inventories and the next-action-engine and call-schedule-escalation suites in the #1931 and #2117 ones; M41 and M42 skipped in the filtered pre-#1931 and pre-#2117 replays; re-sealed.
// #4847 M43 (round emails and booking moves): M43 (20290115224847) registered in the #1857, #1931 and #2117 inventories and the round-emails-booking-moves suite in the #1931 and #2117 ones; M43 skipped in the filtered pre-#1931 and pre-#2117 replays; re-sealed.
// #4847 M44 (card tokens): M44 (20290115234847) registered in the #1857, #1931 and #2117 inventories and the card-tokens suite in the #1931 and #2117 ones; M44 skipped in the filtered pre-#1931 and pre-#2117 replays; re-sealed.
// #4847 M47 (audit fixes): M47 (20290116104847) registered in the #1857, #1931 and #2117 inventories and the audit-fixes suite in the #1931 and #2117 ones; M47 skipped in the filtered pre-#1931 and pre-#2117 replays; re-sealed.
// #4844 gig today in listing zone: listed 20290114014844 after 20290113024599 in the #1857, #1931 and #2117 lanes, skipped it in the filtered pre-#1931 replay (it replaces gig_save over tables only skipped migrations shape), and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4842 rates follow bank: listed 20290115004842 after 20290114014844 in the #1857, #1931 and #2117 lanes, skipped it in the filtered pre-#1931 replay (it replaces the creator verification recompute and adds a payee_accounts trigger over tables only skipped migrations shape), and registered its pg17 suite and sidecar in the #1931 and #2117 inventories; re-sealed.
// #4764 Phase 1: the #1881 sign-in suite routes on mingla-business/src/utils/authFlowError.ts in place of the deleted authFailureCopy.ts (AuthContext no longer shows native Alerts); re-sealed on top of #4844 and #4842.
// #4764 Feature Guide visibility words: listed migration 20290116034764 after 20290115004842 in the #1857, #1931 and #2117 lanes (a data-only UPDATE, so no lane skips it) and registered its pg17 suite and sidecar; re-sealed.
// #4764 contacts to guest list: listed migrations 20290116044764, 20290116054764, 20290116064764 and 20290116074764 (renamed from 20290116004764-20290116034764 so they sort after the Feature Guide words migration 20290116034764) after 20290115004842 in the #1857, #1931 and #2117 lanes, skipped all four in the filtered pre-#1931 replay (044764 patches #1931-era bodies by exact anchors; the rest build on it), and registered their four pg17 suites and sidecars; re-sealed.
// #4764 pre-#2117 replay: skipped 20290116044764-074764 by exact filename (044764 anchors on full-chain bodies that lane does not build); re-sealed.
// #4847 merge with main (13 Dec): both sides' inventories kept (the #4847 M1–M44 and the #4844/#4842/#4764 entries); re-sealed.
// #4888 brand sales stats: listed migration 20290117014888 after 20290116094847 in the #1857, #1931 and #2117 lanes, skipped it in the filtered pre-#1931 and pre-#2117 replays (its function body reads tickets.admits_count, which only the skipped #3281 R2 migration adds), and registered its pg17 suite and sidecar; re-sealed.
// #4847 M47: merged origin/main 4f59de2849 (#4888 20290117014888 kept after M47 in the #1857, #1931 and #2117 lanes and both skip lists); re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4847 M48 (two WhatsApp lines): M48 (20290118104847) registered in the #1857, #1931 and #2117 inventories and the m48-whatsapp-lines suite in the #1931 and #2117 ones; M48 skipped in the filtered pre-#1931 and pre-#2117 replays (as M47 is); re-sealed.
// #3281 cancelled nights server: 20290119003281 registered in the #1857, #1931 and #2117 inventories and its pg17 suite in the #1931 and #2117 ones; skipped in the filtered pre-#1931 and pre-#2117 replays (its drift guard pins bodies whose migrations those replays skip); re-sealed.
// #4892 SMS Blast reach: migration 20290119004892 (biz_campaign_not_delivered_v1, CREATE OR REPLACE only, replays standalone) registered in the #1857, #1931 and #2117 inventories with its pg17 suite and sidecar in the #1931 and #2117 ones; the issue_4892_not_delivered render test (run by jest.issue1780.render.cjs) registered in the #873 suite's expectedFiles and originPaths; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4894 Guest chat staff hidden: 20290119004894 registered in the #1857, #1931 and #2117 inventories and the guest-chat-staff-hidden suite in the #1931 and #2117 ones; skipped in the filtered pre-#1931 and pre-#2117 replays (as #4459 and #4579 are); re-sealed.
// #4894 tester adversarial suite (guest-chat-staff-hidden tester) registered in the #1931 and #2117 inventories; re-sealed.
// #4569 WhatsApp codes: migration 20290120004569 (otp_default_channel on sms_country_switches) registered in the #1857, #1931 and #2117 inventories; not skipped (additive ALTER on a table every replay creates); re-sealed.
// #4880 venue Revenue card: migration 20290121004880 registered after #4569's in the #1857, #1931 and #2117 inventories, skipped in the filtered pre-#1931 and pre-#2117 replays, and its pg17 suite and sidecar registered; re-sealed.
// #4912 Explorer activation: migration 20290122004912 registered after #4880's in the #1857, #1931 and #2117 inventories, skipped in the filtered replay that skips #4226 (it alters person_journey, which #4226 creates), and its pg17 suite and sidecar registered; re-sealed.
// #4847 call jobs: migration 20290123004847 (M49) registered after #4912's in the #1857, #1931 and #2117 inventories; re-sealed.
// #4847 M50 PressOne contacts: migration 20290123014847 and its pg17 suite registered after #4912 in the #1857, #1931 and #2117 inventories; re-sealed.
// #4847 M50 PressOne contacts: migration 20290123014847 and its pg17 suite registered after #4912 in the #1857, #1931 and #2117 inventories; re-sealed.
// #4928 S1 unfinished checkouts: migration 20290201004928 and its pg17 suite registered after #4847 M50 / #4912 in the #1857, #1931 and #2117 inventories; skipped on the #1931 lane (references brand_discounts); re-sealed.
// #4928 S1 rework: the tester's pg17 suite (issue_4928_unfinished_checkouts.tester.pg17.test.sql) registered beside the implementor suite in the #1857 and #2117 inventories; re-sealed.
// #4928 S2 reminders: the S2 pg17 suite (issue_4928_unfinished_reminders.implementor.pg17.test.sql) registered beside the S1 suites in the #1931 and #2117 inventories; re-sealed.
// #4928 S3 host: the host pg17 suite (issue_4928_unfinished_host.implementor.pg17.test.sql) registered beside the S1 and S2 suites in the #1931 and #2117 inventories; re-sealed.
// #4931 brand guest media and host notifications: migrations 20290125004931 and 20290130004931 registered in the #1857, #1931 and #2117 inventories, 20290125004931 skipped by exact filename in the filtered pre-#1931 replay (it calls issue_4459_is_brand_guest_team, which only a skipped migration defines), and both pg17 suites and sidecars registered in #1931 and #2117; re-sealed.
// #4928 S4: the Message pg17 suite (issue_4928_unfinished_message.implementor.pg17.test.sql) registered beside the S1-S3 suites in the #1931 and #2117 inventories; re-sealed.
// #4928 S5: the early checkout start pg17 suite (issue_4928_unfinished_ad_start.implementor.pg17.test.sql) registered beside the S1-S4 suites in the #1931 and #2117 inventories; re-sealed.
// #4928 S6: the Admin pg17 suite (issue_4928_unfinished_admin.implementor.pg17.test.sql) registered beside the S1-S5 suites in the #1931 and #2117 inventories; re-sealed.
// #4931 guest roster speed: migration 20290131004931 registered in the #1857, #1931 and #2117 inventories and skipped by exact filename in both filtered pre-#1931 replays (it needs #4459 and #4894, which they skip).
// #4928: migration renamed 20290131004928 → 20290201004928 to sort after #4931's 20290131004931 (latest applied in production); re-sealed.
// #4943 read architecture: migrations 20290211004943..20290217004943 registered in the #1857, #1931 and #2117 inventories and their five pg17 suites and sidecars in #1931 and #2117; the Discover snapshot migrations (freshness, trips_experiences, venues, stays, city_snapshots on the pre-#1931 lane; venues, stays, city_snapshots on the pre-#2117 lane) skipped by exact filename in the filtered replays (they need brand_discounts, venue_membership_*, discover_v2_radius_km, issue_4174_explorer_brand_visible); re-sealed.
// #4943 interim chain: 20290212 (four-argument serving_discover, dropped by 20290217) skipped in the pre-#1931 replay, and 20290212 to 20290214 in the pre-#2117 replay, so no lane ends with the interim anon-executable function; re-sealed.
// #4569 Nigerian sign-in texts on Termii: migration 20290218004569 (otp_own_codes, otp_termii_sms_settings; needs only auth.users) registered in the #1857, #1931 and #2117 replay inventories, and its pg17 suite and sidecar in #1931 and #2117; re-sealed.
// #4943 brand reach queue: migration 20290218004943 registered in the #1857, #1931 and #2117 inventories and its pg17 suite and sidecar in #1931 and #2117; re-sealed.
// #4847 M51 Flows foundation: migration 20290218104847 and its pg17 suite registered after M50 in the #1857, #1931 and #2117 inventories, skipped in the filtered pre-#1931 and pre-#2117 replays like M50; re-sealed.
// #4847 M52 Flows server rules: migration 20290219104847 and its pg17 suite registered after M51 in the #1857, #1931 and #2117 inventories, skipped in the filtered pre-#1931 and pre-#2117 replays like M51; re-sealed.
// #4847 M53 Flows admin reads: migration 20290220104847 and its pg17 suite registered after M52 in the #1857, #1931 and #2117 inventories, skipped in the filtered pre-#1931 and pre-#2117 replays like M52; re-sealed.
// #4847 M54 Flows follow-ons (S4b): migration 20290221104847 and its pg17 suite registered after M53 in the #1857, #1931 and #2117 inventories, skipped in the filtered pre-#1931 and pre-#2117 replays like M53; re-sealed.
// #4847 M55 Flows S8 demo outcomes and touches: migration 20290222104847 and its pg17 suite registered after M54 (before M56, M57) in the #1857, #1931 and #2117 inventories, skipped in the filtered pre-#1931 and pre-#2117 replays like M54; re-sealed.
// #4847 Flows renumber: after merging origin/main 9fa233ecff (#4931 20290125004931 and 20290130004931 kept before the Flows rows), M51..M59 renamed from 20290124104847..20290201104847 to 20290218104847..20290226104847 (same order, after every migration on main); re-sealed. MANIFEST.json phase3eContractSha256 matches.
// #4847 whole-branch tester: registered the tester adversarial pg17 suite and its sidecar after the M52 server-rules suite in the #1931 and #2117 inventories; re-sealed.
// #4847 merge of origin/main ba0068a9d9 (#4944 #4928, #4941 #4931 20290131004931): main rows kept before the Flows rows (20290131004931, 20290201004928, then M51..M59 20290218104847..20290226104847); re-sealed.
// #4847 merge of origin/main 8c86e577e3 (#4949 #4943 20290211004943..20290217104943, #4946, #4947, #4948): main's suites, inventory rows and filtered-replay skips kept beside the Flows rows; re-sealed.
// #4847 Flows renumber 2: M51..M59 renamed to 20290218104847..20290226104847 (same order and slugs) to sort after #4943's 20290217104943 (latest applied in production); re-sealed.
// #4847 merge of origin/main 11cf4f8ea3 (#4953 #4569 20290218004569, #4955 #4943 20290218004943): main's rows kept before the Flows rows, which stay last (20290218104847..20290226104847); re-sealed.
// #4928 polish: migration 20290227014928 (Admin Unsubscribed uses the host rule) registered after 20290217104943 in the #1857, #1931 and #2117 inventories, skipped by the pre-#1931 replay with 20290201004928, and its pg17 suite and sidecar added to the two #1931 inventories.
// #4928 lifetime revenue: migration 20290227024928 (Host lifetime revenue counts every sale as it happens) registered after 20290227014928 in the #1857, #1931 and #2117 inventories, skipped by the pre-#1931 replay with 20290227014928, and its pg17 suite and sidecar added to the two #1931 inventories; re-sealed.
// #4928 waiting sales and recent metrics: migrations 20290227034928 (Payments counts sales not yet filed) and 20290227044928 (Recent tiles carry Hub metrics) registered after 20290227024928 in the #1857, #1931 and #2117 inventories, skipped by the pre-#1931 replay with 20290227024928, and their pg17 suites and sidecars added to the two #1931 inventories; re-sealed.
// #4928 renumber: after Flows #4957 (M51..M59 20290218104847..20290226104847, applied in production) the four #4928 migrations moved from 20290218014928..20290218044928 to 20290227014928..20290227044928 and now follow M59 in the #1857, #1931 and #2117 inventories; same pre-#1931 replay skips; re-sealed.
// #4928 payout screen guard: issue_4928_payout_screen_reemit_hunks (structural test, sidecar, hunks) registered before the 20290227034928 pg17 suite in the #1931 and #2117 inventories; #3645 honest-states latest-definition check now skips only those guarded #4928 re-emits; re-sealed.
// #4943 checkout lock modes: migration 20290228004943 registered in the #1857, #1931 and #2117 inventories (skipped by exact filename in the #1931 and #2117 filtered replays, which skip the 20280313003281 create_session it re-emits) and its two pg17 suites, their sidecars and the pre-#4943 body fixture in #1931 and #2117; re-sealed.
// #4943 brand reach refresh fairness: migration 20290228014943 registered after 20290228004943 in the #1857, #1931 and #2117 inventories (no filtered-replay skip) and its pg17 suite and sidecar in the #1931 and #2117 ones; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4962 rework: the tester's adversarial suite and the switch-off equivalence and contact-ownership suite (issue_4962_circle_default_on.tester.adversarial, issue_4962_circle_reach_rework.implementor) and their sidecars registered after the #4962 implementor suite in the two #1931 inventories; re-sealed.
// #4962 CI: migration 20290301004962 skipped by exact filename in the #1931 and #2117 filtered replays (its attendee reader needs tickets.holder_user_id, guest_comp_entries and venue_guest_list_entries from migrations those lanes skip); re-sealed.
// #4959 CI: migration 20290302004959 registered in the three full-replay inventories and skipped by exact filename in the #1931 and #2117 filtered replays (admin_audience_upcoming reads tickets.holder_user_id, holder_email and attendee_email from migrations those lanes skip), and the same for its PT409 follow-up 20290304004959; re-sealed.
// #4928 paystack settlement window: migration 20290303004928 (renamed from 20290228024928 to sort after production's 20290302004959) registered after 20290228014943 in the #1857, #1931 and #2117 inventories (no filtered-replay skip; 20281208013645 applies in both filtered replays) and its pg17 suite and sidecar in the #1931 and #2117 ones; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4962 followers reach: migration 20290304004962 registered after 20290304004959 in the #1857, #1931 and #2117 inventories (skipped by exact filename in the #1931 and #2117 filtered replays: it re-emits issue_4273_decided_people and private.issue_4962_eligible, which need migrations those lanes skip) and its implementor and tester pg17 suites and sidecars in the #1931 and #2117 ones; re-sealed after merging #4928's 20290303004928.
// #4943 step A: fifteen migrations 20290305004943..20290305504943 registered in the three full-replay inventories with their pg17 suites and sidecars; the deck box prefilter, stored CRM business line, paged CRM board, Gmail push single flight and thumbnail gate skipped by exact filename in the #1931 and #2117 filtered replays; re-sealed after merging origin/main 426eeb275b (#4928 20290303004928 and #4962 20290304004962 kept before the #4943 step A rows).
// #4959 Admin texts: migration 20290307004959 registered after 20290304004962 in the #1857, #1931 and #2117 inventories and skipped by exact filename in the #1931 and #2117 filtered replays (it alters admin_email_log and re-creates the #3720 claim and the #4419 list read); its pg17 suite and sidecar in the #1931 and #2117 ones; re-sealed.
// #4959 merge of origin/main (#4943): both registrations kept (the #4943 step A migrations and suites, then 20290307004959 and its suite); re-sealed.
// #4943 step B (2026-12-19): migration 20290308004943_issue_4943_thumb_reclaim_isolates_killer (renamed from 20290306004943 to sort after 20290307004959) registered after 20290307004959 in the three full-replay inventories (no filtered-lane skip: it only replaces the plpgsql tg_kick_pending_thumb_backfill); its K1-K4 cases live in the registered issue_4943_thumb_gate pg17 suite, and the pipeline host-thumbs deno suite has its own sidecar.
// #4847 M60 card links (2026-12-20): migration 20290308104847_issue_4847_m60_card_links_graded registered after 20290308004943 in the #1857, #1931 and #2117 inventories with its card_links pg17 suites and sidecars in the #1931 and #2117 ones, and skipped by exact filename in the #1931 and #2117 filtered replays (it reads creator_profiles, forms, flows and CRM tables those lanes skip); re-sealed.
// #4943 step B slice B1 (2026-12-20): migrations 20290309204943_issue_4943_cron_registry_and_response_health and 20290309214943_issue_4943_adopt_unowned_cron_jobs registered after 20290308004943 in the three full-replay inventories (no filtered-lane skip: they create their own tables and functions, re-create the #1647 purge function and guard on pg_cron/pg_net/Vault); the issue_4943_b1_cron_registry pg17 suite, the registry contract deno suite and their sidecars in the #1931 and #2117 ones; re-sealed.
// #4943 B1 rework 1: the tester adversarial suite issue_4943_b1_cron_response_health.tester_adversarial and its sidecar registered after the B1 contract suite in the #1931 and #2117 inventories; re-sealed.
// #4943 B1 follow-up: migration 20290309224943_issue_4943_register_card_links_audit (registry row for #4847 M60 issue_4847_card_links_audit) registered after 20290309214943 in the three full-replay inventories; re-sealed.
// #4912 bundle B (city and event report): migration 20290310004912 (renamed from 20290309004912 to sort after #4943's cron registry, 20290309224943) registered after 20290309224943 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar before the #4912 activation suite and the launch-city parity Deno suite and sidecar after it in the #1931 and #2117 lists; no filtered-replay skip (every function is plpgsql, nothing is bound at CREATE); re-sealed.
// #4569 sign-in code send caps: migration 20290309234569 (registers its purge job in the #4943 cron registry) registered after 20290309224943 in the #1857, #1931 and #2117 inventories (no filtered-lane skip) and its pg17 suite and sidecar in the #1931 and #2117 ones; re-sealed.
// #4969 GIF and chat files: migrations 20290310044969 and 20290310054969 registered in the #1857, #1931 and #2117 inventories (full replay, no filtered-lane skip) and the issue_4969_gif_and_chat_files pg17 suite and its sidecar in the #1931 and #2117 ones; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4912 bundle C (new explorer nudge): migration 20290311004912_issue_4912_explorer_save_nudge registered after 20290310004912 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar after the #4912 activation suite in the #1931 and #2117 lists; no filtered-replay skip (its functions are plpgsql, and its tables reference only auth.users and seeding_cities); re-sealed.
// #3281 bundle 4 (guest-list export follow-ups): migration 20290312003281_issue_3281_roster_export_followups registered after 20290311004912 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it drift-guards bodies they skip); its pg17 suite registered in both suite lists; re-sealed.
// paid-checkout-py-charge (#4988): migration 20290313100000_paid_checkout_py_charge_identity registered after 20290311004912 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar in the #1931 and #2117 lists
// #4847 tidy-up fix: migration 20290311104847_issue_4847_ops_reconcile_host_app_cards registered in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar in #1931 and #2117.
// #4847 People one screen + #4959 list upload: migrations 20290312004959 and 20290312104847 registered in the #1857, #1931 and #2117 inventories, their pg17 suites and sidecars in #1931 and #2117; both skipped by EXACT filename in the #1931 and #2117 filtered replays (they read leads, lead_events, card_links and CRM tables those lanes skip).
// #4995 + #4572 (PR #4996): migrations 20290314000100, 20290314000200 and 20290314000300 registered in the #1857, #1931 and #2117 inventories, their pg17 suites and sidecars in #1931 and #2117; 20290314000100 and 20290314000200 skipped by EXACT filename in the #1931 and #2117 filtered replays (they read claim_links, the #2489 gate, the #4508 reader and public_search_source_facts, which those lanes skip).
// #4962 deliverability: migrations 20290315004962/014962/024962/034962 registered after 20290304004959 in the #1857, #1931 and #2117 inventories (no filtered-replay skip) and the two pg17 suites and their sidecars in the #1931 and #2117 ones; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4962 rework: the inbox-safe render test joins suite issue-873 expectedFiles (jest.issue1780.render.cjs testMatch) and the tester's pacing-grant race pg17 suite and sidecar join the #1931 and #2117 inventories; re-sealed.
// #4962 CI: migration 20290315014962 skipped by exact filename in the #1931 filtered replay (its section 12b re-emits the #4928 unfinished-checkout message functions, which need the 20290201004928 tables that lane skips); re-sealed.
// #4962 merge of main after #4970: kept main's 20290304004962 rows, its pg17 suites and its #1931/#2117 filtered-replay skips beside the deliverability rows and the 20290315014962 #1931 skip; expectedFiles re-sorted; re-sealed.
// #4972 reach parity: migration 20290315014962 skipped by exact filename in the #2117 filtered replay too (section 13 re-emits issue_4273_decided_people and private.issue_4962_send_reasons, first defined in 20290304004962, which that lane skips); re-sealed.
// #4962 merge of origin/main 34801abf2b (#4943 step A 20290305004943..20290305504943, #4959 Admin texts 20290307004959): main's rows, suites and filtered-replay skips kept; the four deliverability migrations renumbered 20290306004962..20290306034962 -> 20290315004962..20290315034962 to sort after production's 20290307004959 and listed after it in the #1857, #1931 and #2117 inventories, the 20290315014962 skips sitting after main's 20290307004959 skip in the #1931 and #2117 filtered replays; the inbox-safe render test joins suite issue-873 originPaths (#2882 SC-8); re-sealed.
// #4972 merge of origin/main (#4943 B1 cron registry, #4912, #4569, #4969, #3281, #4988, #4847, #4959, #4995/#4572 through 20290314000300): main's rows, suites and filtered-replay skips kept; the four deliverability migrations renumbered 20290308004962..20290308034962 -> 20290315004962..20290315034962 to sort after 20290314000300, inventories re-sorted, the 20290315014962 skips placed last in the #1931 and #2117 filtered replays; the #4972 combined-audience speed equivalence and timing pg17 suites and sidecars join the #1931 and #2117 inventories; re-sealed.
// #4972 renumbered again so #4943 B13 (20290315104943) can apply first: 20290315004962..034962 -> 20290315114962..144962 in the #1857, #1931 and #2117 inventories and the 20290315124962 filtered-replay skips; re-sealed.
// #4943 step B slice B2: migration 20290310064943_issue_4943_b2_reach_skip_unchanged registered after 20290309224943 in the three full-replay inventories, and its pg17 suite issue_4943_b2_reach_skip_unchanged.implementor plus sidecar in the #1931 and #2117 inventories; re-sealed.
// #4943 B2 rework: migration renumbered to 20290310064943 (after 20290310034943 and 20290310054969); the tester suite issue_4943_b2_reach_skip_unchanged.tester.adversarial and its sidecar registered beside the implementor suite; re-sealed.
// #4943 step B slice B6 (shadow): migration 20290314144943_issue_4943_b6_reach_shadow registered after 20290310064943 in the three full-replay inventories (no filtered-lane skip: it needs only the brand reach tables B2 already needs), and its pg17 suite issue_4943_b6_reach_shadow.implementor plus sidecar after the B2 suites in the #1931 and #2117 inventories; re-sealed.
// #4943 step B slice B5: migration 20290311034943_issue_4943_b5_public_search_dirty registered after 20290310054969 in the three full-replay inventories (no filtered-lane skip: it depends only on the #2986/#3197 search tables and functions, admin_config, pg_cron and the B1 registry), and its pg17 suite issue_4943_b5_public_search_dirty.implementor plus sidecar after the B1 suites in the #1931 and #2117 inventories; re-sealed.
// #4943 step B slice B5 tester: the adversarial pg17 suite issue_4943_b5_public_search_dirty.tester.adversarial plus sidecar registered after the B5 implementor suite in the #1931 and #2117 inventories; re-sealed.
// #4943 B8 due guards: migration 20290314104943_issue_4943_b8_due_guards registered in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar in #1931 and #2117; re-sealed.
// #4943 B9 (WhatsApp ringing push): migration 20290311114943_issue_4943_b9_wa_ringing_push (renumbered from 20290311044943 to sort after the production ledger head 20290311104847) registered after 20290311004912 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar after the #4943 B1 cron suites in the #1931 and #2117 lists; no filtered-replay skip (plpgsql only; the realtime.messages policy is guarded); re-sealed.
// #4943 B12 (Realtime publication trim): migration 20290313124943_issue_4943_b12_publication_trim (numbered after the production ledger head 20290313100000) registered after 20290313100000 in the #1857, #1931 and #2117 inventories, its pg17 publication-pin suite and sidecar before the #4943 B1 cron suites (sorted order) in the #1931 and #2117 lists; no filtered-replay skip (one guarded DO block, no CREATE-time binding); re-sealed.
// #4943 B7a (ops jobs woken by a change): migration 20290314114943_issue_4943_b7a_wake_ops registered after 20290313100000 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar after the B1 suites in the #1931 and #2117 lists; skipped by EXACT filename in both filtered replays (its crm_record_links trigger needs a table they never create); re-sealed.
// #4943 B7b (place pipeline jobs woken by a change): migration 20290314124943_issue_4943_b7b_wake_places registered after 20290314114943 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar after the B7a suite in the #1931 and #2117 lists; skipped by EXACT filename in both filtered replays (it extends the B7a objects those replays never create); re-sealed.
// #4943 B7c (sends woken by a change): migration 20290314134943_issue_4943_b7c_wake_sends registered after 20290314124943 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar after the B7b suite in the #1931 and #2117 lists; skipped by EXACT filename in both filtered replays (it extends the B7a/B7b tables they skip); re-sealed.
// #4943 B13 group 1 (notifications broadcast): migration 20290315104943_issue_4943_b13_notifications_broadcast registered after 20290314000300 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar before the #4943 B1 cron suites (byte order) in the #1931 and #2117 lists; no filtered-replay skip (plpgsql only; the realtime.messages policy is guarded); re-sealed.
// #4943 B13 group 2 (chat broadcast): migration 20290315154943_issue_4943_b13_chat_broadcast registered after 20290315104943 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar before the B13 notifications suite (byte order) in the #1931 and #2117 lists; skipped by EXACT filename in the #1931 filtered replay (its trigger names conversation_participants.history_visible_from from #4261 plan places, which that lane skips); re-sealed.
// #4943 B13 group 3 (orders broadcast): migration 20290315164943_issue_4943_b13_orders_broadcast registered after 20290315154943 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar after the B13 notifications suite (byte order) in the #1931 and #2117 lists; no filtered-replay skip (both the #1931 baseline and the #2117 phase-1 replays apply it cleanly: plpgsql triggers, SQL helpers on events and biz_is_brand_member_for_read, the realtime.messages policy guarded); re-sealed.
// #4943 step B combined (4943-step-b-all): merged drop-pgjwt, B2+B6, B3 + dead features, B4, B5, B8, B9, B12, B7a-c and B13 notifications/chat/orders onto origin/main d8da601657; every side's rows, suites and filtered-replay skips kept (lists sorted; the B7a-c and B13 chat skips sit beside main's #4962 skips); re-sealed once at the end; MANIFEST.json phase3eContractSha256 matches.
// #4943 step B combined, #2492 closure: 20290311034943 (B5) and 20290311114943 (B9) skipped by EXACT filename in the #1931 and #2117 filtered replays (B5 reads public_search_documents, address_visibility and path; B9 triggers on whatsapp_ringing; each lane skips the migrations that create them); re-sealed.
// #4943 B13 group 4 (door broadcast): migration 20290315174943_issue_4943_b13_door_broadcast registered after 20290315164943 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar after the B13 chat suite (byte order) in the #1931 and #2117 lists; skipped by EXACT filename in the #1931 filtered replay (its trigger is on door_pay_codes from #4271, which that lane never creates); the #2117 phase-1 replay applies it cleanly; re-sealed.
// #4943 step B combined: merged 4943-b13-door-broadcast 2fecd7e0ef (20290315174943, skipped by EXACT filename in the #1931 filtered replay beside the B13 chat skip); re-sealed.
// #4943 step B pending-venue repin: migration 20290315184943_issue_4943_venue_dependency_repin (#2099 pin owner; re-pins over the five backup and archive place_pool_id tables 20290311014943 dropped) registered after 20290315174943 in the #1857, #1931 and #2117 inventories, skipped by EXACT filename in the #1931 baseline and #2117 phase-1 filtered replays like every earlier repin, the #2099 path scope lists it and 20290311014943; re-sealed.
// #4943 step B B4 serving guard: 20290311024943 skipped by EXACT filename in the #1931 baseline and #2117 phase-1 filtered replays (its precheck needs cron job city_pipeline_tick, which only the #4276 conductor both lanes skip schedules); re-sealed.
// #4943 step B M1 grants: 20290311014943 skipped by EXACT filename in the #1931 baseline filtered replay (that replay skips both #4435 migrations, so M1 would create create_group_chat and issue_4435_admit_member fresh with anon EXECUTE production never has); re-sealed.
// #4943 step B B5 bounded take: migration 20290315194943_issue_4943_b5_reconcile_bounded_take (CREATE OR REPLACE of the B5 minute reconcile, its queue DELETE bounded by queued_at <= clock_timestamp() for the #4573 SC-4 gate) registered after 20290315184943 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar after the B5 suites (byte order) in the #1931 and #2117 lists; skipped by EXACT filename in the #1931 baseline and #2117 phase-1 filtered replays beside the B5 skip (both lanes skip 20290311034943); re-sealed.
// #4572 pending-venue rename (wizard venues): migration 20290315204572_issue_4572_pending_venue_rename_wizard (new #2099 pin owner; same dependency seal, rewrites the three #2099 function bodies) registered after 20290315194943 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar in the #1931 and #2117 lists; skipped by EXACT filename in the #1931 baseline and #2117 phase-1 filtered replays like every earlier repin; the #2099 path scope lists it; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #4572 follow-up (NULL place): migration 20290315214572_issue_4572_rename_availability_pool_null (new #2099 pin owner; same seal) registered after 20290315204572 in the #1857, #1931 and #2117 inventories, its pg17 suite and sidecar in the #1931 and #2117 lists; skipped by EXACT filename in the #1931 baseline and #2117 phase-1 filtered replays like every earlier repin; the #2099 path scope lists it; re-sealed; MANIFEST.json phase3eContractSha256 matches.
// #3281 bundle 5 (door sales closed when every date is cancelled): migration 20290316003281_issue_3281_door_open_dates registered after 20290315144962 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it drift-guards issue_4830_door_price, which S2c defines and both skip); its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #3281 bundle 5 merge of origin/main 97b5fd95a (#5001, #5007, #5010: #4943 step B through 20290315194943): main's rows, suites and filtered-replay skips kept; 20290316003281_issue_3281_door_open_dates listed after 20290315194943 in the #1857, #1931 and #2117 inventories, its EXACT-filename skips kept beside main's in the #1931 baseline and #2117 phase-1 filtered replays, its pg17 suite and sidecar kept in both suite lists; re-sealed.
// #3281 bundle 5 merge of origin/main a82bfb5dc (#5009: #4572 pending-venue rename 20290315204572 and 20290315214572): main's rows and suites kept, this branch's 20290316003281 row after them; re-sealed.
// #4931 cancelled-event guest notices: migration 20290317004931_issue_4931_cancelled_event_guest_notices registered after 20290316003281 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (they skip the #3281 migrations it reads and drift-guards); its pg17 suite, structural test, hunks file and sidecars registered in both suite lists; re-sealed.
// #4931 push sender and moments: migrations 20290317104931, 124931, 134931, 144931 and 154931 registered after 20290317004931 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays; five pg17 suites added to both suite lists.
// #3281 bundle 6 (card from price): migration 20290318003281_issue_3281_card_from_price registered after 20290317154931 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it md5-guards four public readers that 20270707003426 and 20280719004420 define, and both replays skip those); its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #4931 no quiet hours: migration 20290318004931_issue_4931_no_quiet_hours registered after 20290317154931 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it edits the push sender and moments functions they skip); one pg17 suite added to both suite lists.
// #4931 no quiet hours merge of origin/main 6643947857 (#5021: #3281 card from price 20290318003281): main's row, suite and filtered-replay skips kept, this branch's 20290318004931 row after them; re-sealed.
// #3281 bundle 7a (partial refund admission, per stop keeps ticket): migrations 20290319003281_issue_3281_partial_refund_admission and 20290319013281_issue_3281_per_stop_keeps_ticket registered after 20290318004931 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (each md5-guards and rewrites live function bodies that migrations skipped there define); their two pg17 suites and sidecars registered in both suite lists; re-sealed.
// #3281 bundle 7c (refund-all preflight): migration 20290320003281_issue_3281_refund_all_preflight registered after 20290319013281 in the #1857, #1931 and #2117 inventories; it adds one plpgsql function and guards no existing body, so neither filtered replay skips it; its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #4995 approved details everywhere (PR #5029): migration 20290319104995_issue_4995_approved_details_everywhere registered after 20290319013281 and before 20290320003281 in the #1857, #1931 and #2117 inventories; it replaces two plpgsql bodies outright, guards no existing body and registers its gate carriers only where that table exists, so neither filtered replay skips it; its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #5023 City report: migration 20290320004023_issue_5023_city_report registered after 20290319013281 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it reads the private-event, address-privacy, card-price and brand-visibility functions they skip); its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #4995 plus-one link address: migration 20290320104995_issue_4995_plus_one_link_address registered after 20290320004023 in the #1857, #1931 and #2117 inventories; it replaces one plpgsql body outright, guards no existing body and registers its gate carrier only where that table exists, so neither filtered replay skips it; its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #3281 bundle 7c-2 (refund settles right tickets): migration 20290321003281_issue_3281_refund_settles_right_tickets registered after 20290320104995 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it md5-guards and rewrites refund function bodies that migrations skipped there define); its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #3281 bundle 7d (event cards from price): migration 20290322003281_issue_3281_event_cards_from_price registered after 20290321003281 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it md5-guards and rewrites price readers that migrations skipped there define); its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #4995 published event keeps no draft copy: migration 20290321104995_issue_4995_published_event_drops_draft_copy registered after 20290321003281 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it replaces the #2489 and #4420 theme functions they skip); its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #5023 City report repeats: migration 20290322005023_issue_5023_city_report_repeats registered after 20290322003281 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it builds on the City report tables of 20290320004023, which they skip); its checks are in the existing City report suite; re-sealed.
// #5040 end friendship: migration 20290323005040_issue_5040_end_friendship registered after 20290322005023 in the #1857, #1931 and #2117 inventories, not skipped by either filtered replay (every function it replaces is in the baseline); one pg17 suite added to both suite inventories; re-sealed.
// #3281 bundle 7f (door payments close on cancel): migration 20290323003281_issue_3281_door_payments_close_on_cancel registered after 20290322005023 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it md5-guards and replaces a #4271 door body that migrations skipped there define); its two pg17 suites and sidecars registered in both suite lists; re-sealed.
// #5023 City report page reading: migration 20290324005023_issue_5023_city_report_page_reading registered after 20290323005040 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it replaces a City report function of 20290320004023, which they skip); its checks are in the existing City report suite; re-sealed.
// #4995 signed-in event address rule: migration 20290323104995_issue_4995_signed_in_event_address_rule registered after 20290323005040 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it calls the #2489 address test they skip); its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #3281 bundle 7f-2 (door code lock order): migration 20290324003281_issue_3281_door_code_lock_order registered after 20290323104995 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it md5-guards and patches biz_update_live_trip, and adds a trigger on event_dates.status, a column that migrations skipped there add); its pg17 suite and sidecar registered in both suite lists; re-sealed.
// #5023 City report proof: migration 20290326005023_issue_5023_city_report_proof registered after 20290324005023 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it builds on the City report tables of 20290320004023, which they skip); its checks are in the existing City report suite; re-sealed.
// #4931 notifications: migrations 20290325004931_issue_4931_notification_inbox, 20290325014931_issue_4931_push_alerts, 20290325024931_issue_4931_database_alert_words, 20290325034931_issue_4931_alert_times, 20290325044931_issue_4931_pushes, 20290325054931_issue_4931_push_page, 20290325064931_issue_4931_news_lane, 20290325074931_issue_4931_push_drafts, 20290325084931_issue_4931_custom_alert_rules, 20290325094931_issue_4931_custom_alert_runner, 20290325104931_issue_4931_custom_alerts_switch_shown, 20290325114931_issue_4931_more_alert_words, 20290325124931_issue_4931_custom_alert_sets, 20290325134931_issue_4931_push_tapped, 20290325144931_issue_4931_alerts_that_wait, 20290325154931_issue_4931_payment_alert_words, 20290325164931_issue_4931_host_still_open, 20290325174931_issue_4931_dispute_support_ticket, 20290325184931_issue_4931_paystack_real_dispute_deadline registered after 20290324005023 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (they rewrite push functions those replays skip); pg17 suites issue_4931_alert_settings, issue_4931_alerts_that_wait, issue_4931_custom_alert_rules, issue_4931_custom_alert_runner, issue_4931_database_alert_words, issue_4931_dispute_tickets, issue_4931_friend_again, issue_4931_host_still_open, issue_4931_more_alert_words, issue_4931_news_lane, issue_4931_notification_inbox, issue_4931_payment_alert_words, issue_4931_paystack_dispute_deadline, issue_4931_push_drafts, issue_4931_pushes added to both suite lists.
// #5022 (discount money): migrations 20290401000000-20290401090000 registered after 20290321003281 in the #1857, #1931 and #2117 inventories; those that rewrite or read objects a filtered replay skips are skipped there by EXACT filename; their pg17 suites and sidecars registered in both suite lists; re-sealed.
// #5022 loyalty: migrations 20290402000000 through 20290402006000 registered after 20290321003281 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays; 4 pg17 suites and their shared fixture added to both suite lists. Migration 20290402007000 (the Feature Guide entry) registered after them; it only adds one row to the #3720 guide tables, which both filtered replays build, so neither skips it; its pg17 suite and sidecar added to both suite lists; re-sealed.
// #5023 City report faults: migration 20290403005023_issue_5023_city_report_faults registered after 20290402007000 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it builds on the City report tables of 20290320004023, which those replays skip).
// #5023 City report leftovers: migration 20290405005023_issue_5023_city_report_leftovers registered after 20290403005023 in the same three inventories and skipped by EXACT filename in both filtered replays, for the same reason.
// #5022 loyalty: the two-session suite (issue_5022_loyalty_races) added to both suite lists.
// #5022 loyalty: the last-days suite (issue_5022_loyalty_last_days) added to both suite lists.
// #4764 cancelled RSVP: migration 20290406004764_issue_4764_cancelled_rsvp_reads_cancelled registered after 20290405005023 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays; its pg17 suite and sidecar added to both suite lists.
// #4931 guest list count and inbox faults: migrations 20290407004931_issue_4931_roster_all_count and 20290407014931_issue_4931_inbox_two_faults registered in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (they patch functions of 20290113003281, 20290317104931 and 20290325164931, which those replays skip); their pg17 suites and sidecars registered in both suite lists; re-sealed.
// #4931 old RSVP alerts: migration 20290407024931_issue_4931_old_rsvp_alerts registered in the #1857, #1931 and #2117 inventories (it changes rows only and finds none in a replay, so no replay skips it); its pg17 suite and sidecar registered in the two suite lists; re-sealed.
// #4508 web plus-ones: migration 20290410004508_issue_4508_web_plus_ones registered after 20290407024931 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it alters a table of 20281119014508, which they skip); its pg17 suite and sidecar added to both suite lists; re-sealed.
// #4508 plus-ones wait: migration 20290410014508_issue_4508_plus_ones_wait_until_in registered after 20290410004508 in the #1857, #1931 and #2117 inventories (it only replaces a function of 20270204001447, which every replay builds, so no replay skips it); its pg17 suite and sidecar added to both suite lists; re-sealed.
// #5073 creators push audience: migration 20290411005073_issue_5073_push_creators_audience registered after 20290410014508 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it patches functions of 20290325044931 and 20290325074931, which they skip); its pg17 suite and sidecar added to both suite lists; re-sealed.
// #5022 Till checks: migration 20290412000000_issue_5022_till_close_empty registered after 20290411005073 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it re-creates functions on Till tables those replays skip); 2 pg17 suites added to both suite lists.
// #5022 Till refunds: migrations 20290413000000 through 20290413008000 registered after 20290412000000 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (they re-create functions on Till and refund objects those replays skip); 12 pg17 suites and their shared fixture added to both suite lists.
// #4764 phone contacts get Blasts: migration 20290414004764_issue_4764_phone_contacts_get_blasts registered after 20290413008000 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it edits functions the #4764 and #4962 migrations those replays skip had changed).
// #5022 loyalty messages are sent: migration 20290415000000_issue_5022_loyalty_messages_sent registered after 20290414004764 in the #1857, #1931 and #2117 inventories and skipped by EXACT filename in both filtered replays (it rewrites functions the loyalty and #4931 migrations those replays skip had made); its suite (issue_5022_loyalty_messages) added to both suite lists.
// #4943 step B slice B6 (switch): migration 20290415004943_issue_4943_b6_reach_change_driven registered after 20290415000000 in the #1857, #1931 and #2117 inventories (no filtered-lane skip: it re-creates one brand reach function whose tables and shadow helpers those replays already apply), and its pg17 suite issue_4943_b6_reach_change_driven.implementor plus sidecar before the B6 shadow suite in the #1931 and #2117 inventories; re-sealed.
// #4943 step B slice B6 (switch): pg17 suite issue_4943_b6_reach_change_driven.tester.adversarial plus sidecar added after the implementor suite in the #1931 and #2117 inventories; re-sealed.
export const BOOTSTRAP_SHA256 = "5c572487dc785f750a2e3d7f3be96bbce58046fa691d1e642783cb77ff6fec47";
export const DESCRIPTOR_SUFFIX = ".ci-batch.json";
export const PATCH_SUFFIX = ".ci-batch.patch.json";
export const PATCH_DIRECTORY = ".github/ci-batch/patches";

// Loader-owned provenance is deliberately not a JSON field. A descriptor cannot
// make itself trusted by spelling `localDescriptor` in its suite payload: only
// this module can attach the private symbol after the sealed bootstrap, patches,
// descriptors and derived capabilities have all been reconciled.
const TRUSTED_REGISTRY_VIEWS = Symbol("ci-batch-trusted-registry-views");

const SHA256 = /^[0-9a-f]{64}$/;
const ISSUE = /^#[1-9][0-9]*$/;
const DEPENDENT_SEAL_PATHS = Object.freeze({
  suites: [
    "/class", "/setupProfile", "/lifecycle", "/runtime", "/timeoutSeconds", "/steps",
    "/expectedFiles", "/envNames", "/generatedPaths", "/shadowContract", "/triggerContract",
    "/migrationWave", "/hostClass", "/executionClass", "/isolation",
  ],
  legacyOrigins: [
    "/disposition", "/providerWorkflow", "/replacementSuite", "/replacementSuites", "/routing",
    "/workflowMetadata/triggers", "/workflowMetadata/pathScope", "/workflowMetadata/jobKeys",
    "/workflowMetadata/runners", "/workflowMetadata/runtimeVersions", "/workflowMetadata/setupActions",
    "/workflowMetadata/concurrency", "/workflowMetadata/trustBoundary",
  ],
});

function fail(code, detail = "") {
  throw new Error(`ci-batch:effective-registry:${code}${detail ? `:${detail}` : ""}`);
}
function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function same(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function exactKeys(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    same(Object.keys(value).sort(), [...keys].sort());
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function repositoryRelative(value, { allowPattern = false, allowRoot = false } = {}) {
  if (allowRoot && value === ".") return true;
  return typeof value === "string" && value.length > 0 && value.trim() === value &&
    !path.isAbsolute(value) && !/^[A-Za-z]:/.test(value) && !value.includes("\\") &&
    !value.includes("\0") && !value.split("/").some((part) => !part || part === "." || part === "..") &&
    (allowPattern || !/[?*\[\]{}]/.test(value));
}

export function trustedRegistryViews(manifest) {
  return manifest?.[TRUSTED_REGISTRY_VIEWS] || null;
}

export function bootstrapRowSha256(row) {
  return sha256(JSON.stringify(row));
}

function walk(root, relative = "") {
  const absolute = path.join(root, relative);
  if (!fs.existsSync(absolute)) return [];
  const files = [];
  for (const entry of fs.readdirSync(absolute, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const child = path.posix.join(relative.split(path.sep).join(path.posix.sep), entry.name);
    if (entry.isDirectory()) files.push(...walk(root, child));
    else if (entry.isFile()) files.push(child);
  }
  return files;
}

export function loadBootstrap({ manifestPath = BOOTSTRAP_PATH, expectedSha = BOOTSTRAP_SHA256 } = {}) {
  const raw = fs.readFileSync(manifestPath);
  const actual = sha256(raw);
  if (actual !== expectedSha) fail("bootstrap_seal_mismatch", `${actual}:expected=${expectedSha}`);
  return JSON.parse(raw.toString("utf8"));
}

function targetIdentity(collection, selector) {
  return collection === "suites"
    ? `suites:id=${selector.id}`
    : `legacyOrigins:stem=${selector.stem}:extension=${selector.extension}`;
}

function selectedBootstrapRows(bootstrap, collection, selector) {
  const rows = bootstrap[collection];
  if (!Array.isArray(rows)) fail("bootstrap_collection_missing", collection);
  return rows.map((row, index) => ({ row, index })).filter(({ row }) => collection === "suites"
    ? row.id === selector.id
    : row.stem === selector.stem && row.extension === selector.extension);
}

function semanticDiffPaths(before, after, pointer = "") {
  if (same(before, after)) return [];
  if (Array.isArray(before) || Array.isArray(after) || !before || !after ||
      typeof before !== "object" || typeof after !== "object") return [pointer || "/"];
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return keys.flatMap((key) => semanticDiffPaths(before[key], after[key], `${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`));
}

function protectedSealPath(collection, pointer) {
  return DEPENDENT_SEAL_PATHS[collection].some((prefix) => pointer === prefix || pointer.startsWith(`${prefix}/`));
}

function validatePatchEnvelope(descriptorPath, declaration) {
  const topLevel = ["schemaVersion", "kind", "ownerIssue", "target", "operations", "dependentSeals", "reason"];
  if (!exactKeys(declaration, topLevel) || declaration.schemaVersion !== 1 ||
      declaration.kind !== "ci-batch-bootstrap-patch" || !ISSUE.test(declaration.ownerIssue) ||
      typeof declaration.reason !== "string" || declaration.reason.trim().length < 12 ||
      !Array.isArray(declaration.dependentSeals)) {
    fail("malformed_patch", descriptorPath);
  }
  if (declaration.dependentSeals.length !== 0) fail("dependent_seal_change", descriptorPath);
  if (!Array.isArray(declaration.operations) || declaration.operations.length === 0) {
    fail("malformed_patch_operations", descriptorPath);
  }
  if (/\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml/.test(JSON.stringify(declaration))) {
    fail("workflow_name_forbidden", descriptorPath);
  }
}

function validatePatchTarget(descriptorPath, target) {
  if (!exactKeys(target, ["collection", "selector", "baseRowSha256"]) ||
      !["suites", "legacyOrigins"].includes(target.collection) || !SHA256.test(target.baseRowSha256)) {
    if (target?.collection && !["suites", "legacyOrigins"].includes(target.collection)) {
      fail("unknown_patch_collection", `${descriptorPath}:${target.collection}`);
    }
    fail("malformed_patch_target", descriptorPath);
  }
  const selectorKeys = target.collection === "suites" ? ["id"] : ["stem", "extension"];
  if (!exactKeys(target.selector, selectorKeys) ||
      (target.collection === "suites" && (typeof target.selector.id !== "string" || !target.selector.id)) ||
      (target.collection === "legacyOrigins" &&
        (typeof target.selector.stem !== "string" || !/^[A-Za-z0-9_.-]+$/.test(target.selector.stem) ||
         !["yml", "yaml"].includes(target.selector.extension)))) {
    fail("malformed_patch_selector", descriptorPath);
  }
}

function validateOperationShape(descriptorPath, operation) {
  if (!exactKeys(operation, ["op", "path", "expected", "value"]) ||
      typeof operation.op !== "string" || typeof operation.path !== "string") {
    fail("malformed_patch_operation", descriptorPath);
  }
  if (["", "/"].includes(operation.path) || ["add", "remove", "move", "copy"].includes(operation.op)) {
    fail("row_mutation_forbidden", `${descriptorPath}:${operation.op}:${operation.path}`);
  }
  if (operation.path.split("/").slice(1).some((part) => /^[0-9]+$/.test(part))) {
    fail("index_target_forbidden", `${descriptorPath}:${operation.path}`);
  }
}

function applyOperation({ descriptorPath, root, collection, selector, original, patched, operation }) {
  validateOperationShape(descriptorPath, operation);
  if (protectedSealPath(collection, operation.path)) {
    fail("dependent_seal_change", `${descriptorPath}:${operation.path}`);
  }
  // [#3643 Wave 4] Live workflow rows no longer carry a byte fingerprint: the
  // validator checks their triggers, paths, jobs, runtimes, actions and trust
  // boundary against the YAML instead. A patch that re-banks a fingerprint
  // therefore has nothing to re-bank, and is refused by name rather than
  // silently accepted.
  if (collection === "legacyOrigins" && operation.path === "/workflowMetadata/sourceSha256") {
    fail("source_digest_patch_retired", `${descriptorPath}: live workflows are checked by property, not by byte fingerprint; edit the workflow and drop this patch`);
  }
  if (collection === "suites" && ["/originPaths", "/externalReferenceFiles"].includes(operation.path) &&
      operation.op !== "append-unique") {
    fail("provenance_mutation_forbidden", `${descriptorPath}:${operation.path}`);
  }
  if (collection === "suites" && ["/originPaths", "/externalReferenceFiles"].includes(operation.path)) {
    if (!Array.isArray(operation.expected) ||
        !operation.expected.every((entry) => typeof entry === "string") ||
        typeof operation.value !== "string" || !operation.value || path.isAbsolute(operation.value) ||
        operation.value.split("/").includes("..")) {
      fail("malformed_provenance_patch", `${descriptorPath}:${operation.path}`);
    }
    const key = operation.path.slice(1);
    const current = original[key];
    if (!same(current, operation.expected)) fail("patch_cas_mismatch", `${descriptorPath}:${operation.path}`);
    if (current.includes(operation.value)) fail("patch_noop", `${descriptorPath}:${operation.path}`);
    if (!fs.existsSync(path.join(root, operation.value))) fail("appended_path_missing", `${descriptorPath}:${operation.value}`);
    patched[key].push(operation.value);
    return;
  }
  fail("unknown_patch_path", `${descriptorPath}:${operation.path}`);
}

function readPatchDeclarations(root, allFiles) {
  const patchFiles = allFiles.filter((file) => file.endsWith(PATCH_SUFFIX));
  for (const descriptorPath of patchFiles) {
    if (path.posix.dirname(descriptorPath) !== PATCH_DIRECTORY) {
      fail("patch_location_forbidden", descriptorPath);
    }
  }
  return patchFiles.sort().map((descriptorPath) => {
    let declaration;
    try {
      declaration = JSON.parse(fs.readFileSync(path.join(root, descriptorPath), "utf8"));
    } catch (error) {
      fail("malformed_patch", `${descriptorPath}:${error.message}`);
    }
    return { descriptorPath, declaration };
  });
}

function applyBootstrapPatches({ root, bootstrap, allFiles }) {
  const effective = structuredClone(bootstrap);
  const targeted = new Set();
  for (const { descriptorPath, declaration } of readPatchDeclarations(root, allFiles)) {
    validatePatchEnvelope(descriptorPath, declaration);
    validatePatchTarget(descriptorPath, declaration.target);
    const { collection, selector, baseRowSha256 } = declaration.target;
    const identity = targetIdentity(collection, selector);
    if (targeted.has(identity)) fail("duplicate_patch_target", identity);
    targeted.add(identity);
    const matches = selectedBootstrapRows(bootstrap, collection, selector);
    if (matches.length !== 1) fail("patch_target_cardinality", `${identity}:matches=${matches.length}`);
    const { row: original, index } = matches[0];
    const actualBaseSha = bootstrapRowSha256(original);
    if (actualBaseSha !== baseRowSha256) {
      fail("stale_base_row", `${descriptorPath}:${actualBaseSha}:expected=${baseRowSha256}`);
    }
    const paths = new Set();
    const patched = structuredClone(original);
    for (const operation of declaration.operations) {
      if (paths.has(operation?.path)) fail("duplicate_patch_path", `${descriptorPath}:${operation?.path}`);
      paths.add(operation?.path);
      applyOperation({ descriptorPath, root, collection, selector, original, patched, operation });
    }
    const actualDiff = semanticDiffPaths(original, patched).sort();
    const declaredDiff = [...paths].sort();
    if (!same(actualDiff, declaredDiff)) {
      fail("patch_semantic_diff_mismatch", `${descriptorPath}:${JSON.stringify(actualDiff)}:declared=${JSON.stringify(declaredDiff)}`);
    }
    effective[collection][index] = patched;
  }
  return effective;
}

function validateLocalSuite({ descriptorPath, declaration, root, bootstrap }) {
  if (!exactKeys(declaration, ["schemaVersion", "kind", "ownerIssue", "suite"]) ||
      declaration.schemaVersion !== 1 || declaration.kind !== "ci-batch-suite" ||
      !ISSUE.test(declaration.ownerIssue)) {
    fail("malformed_descriptor", descriptorPath);
  }
  const suite = declaration.suite;
  const suiteKeys = [
    "id", "class", "originPaths", "steps", "lifecycle", "ownerIssue", "runtime",
    "setupProfile", "cwd", "envNames", "isolation", "expectedFiles",
    "externalReferenceFiles", "requiredContext", "timingSeconds", "generatedPaths",
    "exceptionRationale", "timeoutSeconds",
  ];
  if (!exactKeys(suite, suiteKeys)) fail("malformed_suite", descriptorPath);
  const requiredStrings = [
    "id", "class", "lifecycle", "ownerIssue", "setupProfile", "cwd", "isolation",
    "requiredContext", "exceptionRationale",
  ];
  for (const key of requiredStrings) {
    if (typeof suite[key] !== "string" || suite[key].length === 0) fail("missing_field", `${descriptorPath}:${key}`);
  }
  if (!/^[a-z0-9][a-z0-9-]*$/.test(suite.id) || suite.ownerIssue !== declaration.ownerIssue) {
    fail("descriptor_owner_mismatch", descriptorPath);
  }
  if (!Array.isArray(suite.steps) || suite.steps.length === 0 ||
      !Array.isArray(suite.expectedFiles) || suite.expectedFiles.length === 0 ||
      !Array.isArray(suite.originPaths) || suite.originPaths.length === 0 ||
      !Array.isArray(suite.envNames) || !Array.isArray(suite.generatedPaths) ||
      !Array.isArray(suite.externalReferenceFiles)) fail("missing_suite_arrays", descriptorPath);
  for (const key of ["originPaths", "envNames", "expectedFiles", "externalReferenceFiles", "generatedPaths"]) {
    if (!suite[key].every((entry) => typeof entry === "string") || new Set(suite[key]).size !== suite[key].length) {
      fail("malformed_suite_array", `${descriptorPath}:${key}`);
    }
  }
  if (!exactKeys(suite.runtime, ["name", "version"]) || suite.runtime.name !== "node" ||
      typeof suite.runtime.version !== "string" ||
      !Number.isInteger(suite.timeoutSeconds) || suite.timeoutSeconds < 1 || suite.timeoutSeconds > 1500) {
    fail("malformed_runtime_or_timeout", descriptorPath);
  }
  const validTiming = (value) => value === null || (Number.isFinite(value) && value >= 0);
  if (!exactKeys(suite.timingSeconds, ["p50", "p95", "evidence"]) ||
      !validTiming(suite.timingSeconds.p50) || !validTiming(suite.timingSeconds.p95) ||
      (suite.timingSeconds.p50 !== null && suite.timingSeconds.p95 !== null && suite.timingSeconds.p95 < suite.timingSeconds.p50) ||
      typeof suite.timingSeconds.evidence !== "string" || !suite.timingSeconds.evidence.trim()) {
    fail("malformed_timing", descriptorPath);
  }
  if (suite.lifecycle !== "batched-active" || suite.isolation !== "clean-worktree" || suite.envNames.length !== 0) {
    fail("unsupported_local_execution_contract", descriptorPath);
  }
  if (!bootstrap.classes.includes(suite.class) || !Object.hasOwn(bootstrap.setupProfiles, suite.setupProfile) ||
      bootstrap.setupProfiles[suite.setupProfile]?.classes?.includes(suite.class) !== true ||
      !same(bootstrap.setupProfiles[suite.setupProfile]?.runtime, suite.runtime)) {
    fail("unknown_class_or_setup", descriptorPath);
  }
  if (bootstrap.suites.some((entry) => entry.id === suite.id)) fail("bootstrap_shadow", suite.id);
  if (!repositoryRelative(suite.cwd, { allowRoot: true }) || !fs.existsSync(path.join(root, suite.cwd))) {
    fail("invalid_cwd", `${suite.id}:${suite.cwd}`);
  }
  for (const key of ["expectedFiles", "externalReferenceFiles"]) {
    for (const file of suite[key]) {
      if (!repositoryRelative(file) || !fs.existsSync(path.join(root, file))) {
        fail("missing_suite_path", `${suite.id}:${key}:${file}`);
      }
    }
  }
  for (const pattern of suite.originPaths) {
    if (!repositoryRelative(pattern, { allowPattern: true })) fail("invalid_origin_path", `${suite.id}:${pattern}`);
  }
  for (const generated of suite.generatedPaths) {
    if (!repositoryRelative(generated)) fail("invalid_generated_path", `${suite.id}:${generated}`);
  }
  if (!suite.expectedFiles.some((file) => path.posix.dirname(file) === path.posix.dirname(descriptorPath))) {
    fail("descriptor_not_local", descriptorPath);
  }
  const encoded = JSON.stringify(declaration);
  if (/\.github\/workflows\/[^"']+\.ya?ml/.test(encoded)) fail("workflow_name_forbidden", descriptorPath);
  for (const [index, step] of suite.steps.entries()) {
    if (!exactKeys(step, ["name", "cwd", "run", "commandId", "invocation", "exceptionRationale"]) ||
        typeof step.name !== "string" || !step.name.trim() || typeof step.run !== "string" || !step.run.trim() ||
        typeof step.commandId !== "string" || step.commandId !== `assert:${suite.id}:${String(index + 1).padStart(2, "0")}` ||
        !repositoryRelative(step.cwd, { allowRoot: true }) || !fs.existsSync(path.join(root, step.cwd)) ||
        typeof step.exceptionRationale !== "string" || !step.exceptionRationale.includes("legacy workflow") ||
        !exactKeys(step.invocation, ["kind", "command", "argv"]) || step.invocation.kind !== "raw-shell" ||
        step.invocation.command !== "bash" || !Array.isArray(step.invocation.argv) ||
        step.invocation.argv.length !== 2 || step.invocation.argv[0] !== "-c" || step.invocation.argv[1] !== step.run) {
      fail("malformed_step", `${suite.id}:${index}`);
    }
  }
  return {
    ...suite,
    origin: descriptorPath,
    originPaths: [...new Set([...suite.originPaths, descriptorPath])],
    localDescriptor: descriptorPath,
  };
}

export function loadEffectiveManifest({
  root = ROOT,
  manifestPath = BOOTSTRAP_PATH,
  expectedSha = BOOTSTRAP_SHA256,
  discover = manifestPath === BOOTSTRAP_PATH,
} = {}) {
  if (!discover) return JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const bootstrap = loadBootstrap({ manifestPath, expectedSha });
  const files = walk(root);
  const patchedBootstrap = applyBootstrapPatches({ root, bootstrap, allFiles: files });
  const locals = files.filter((file) => file.endsWith(DESCRIPTOR_SUFFIX) && !file.endsWith(PATCH_SUFFIX)).map((descriptorPath) => {
    let declaration;
    try {
      declaration = JSON.parse(fs.readFileSync(path.join(root, descriptorPath), "utf8"));
    } catch (error) {
      fail("malformed_descriptor", `${descriptorPath}:${error.message}`);
    }
    return validateLocalSuite({ descriptorPath, declaration, root, bootstrap });
  });
  const ids = new Set(bootstrap.suites.map((suite) => suite.id));
  for (const suite of locals) {
    if (ids.has(suite.id)) fail("duplicate_suite_id", suite.id);
    ids.add(suite.id);
  }
  const effectiveBase = structuredClone(patchedBootstrap);
  const suites = [...effectiveBase.suites, ...locals.sort((a, b) => a.id.localeCompare(b.id))];
  const localCommands = locals.flatMap((suite) => suite.steps.map((step, stepIndex) => {
    const command = {
      id: step.commandId,
      suiteId: suite.id,
      stepIndex,
      cwd: step.cwd,
      executable: step.invocation.command,
      argv: step.invocation.argv,
    };
    return {
      ...command,
      payloadSha256: crypto.createHash("sha256").update(JSON.stringify({
        cwd: command.cwd,
        executable: command.executable,
        argv: command.argv,
      })).digest("hex"),
    };
  }));
  const commands = [...effectiveBase.commandCapabilities.commands, ...localCommands];
  const commandIds = new Set();
  for (const command of commands) {
    if (commandIds.has(command.id)) fail("duplicate_command_id", command.id);
    commandIds.add(command.id);
  }
  const effective = {
    ...effectiveBase,
    expectedExecutableSuites: suites.length,
    expectedSuites: suites.length,
    commandCapabilities: {
      ...bootstrap.commandCapabilities,
      expectedCommands: commands.length,
      registrySha256: crypto.createHash("sha256").update(JSON.stringify(commands)).digest("hex"),
      commands,
    },
    suites,
  };
  Object.defineProperty(effective, TRUSTED_REGISTRY_VIEWS, {
    enumerable: false,
    configurable: false,
    writable: false,
    value: Object.freeze({
      rawBootstrap: deepFreeze(bootstrap),
      patchedBootstrap: deepFreeze(patchedBootstrap),
      localSuiteIds: Object.freeze(locals.map((suite) => suite.id)),
      localDescriptorClaims: Object.freeze(locals.map((suite) => Object.freeze({
        suiteId: suite.id,
        descriptorPath: suite.localDescriptor,
      }))),
      rawBootstrapSha256: expectedSha,
    }),
  });
  return effective;
}
