# AGENTS.md

## How Mingla work is tracked

All work — bugs, features, ideas, discoveries — lives as GitHub issues on the **Mingla Avengers board** (https://github.com/orgs/Mingla-LLC/projects/4). The board README is the operating manual. If it's not an issue, it doesn't exist.

- **Issue titles are plain English**; the **issue # is the work ID**. Branches are `<issue#>-short-slug`. Prefer `toward #<epic>` until that issue's acceptance checklists are complete; use `Fixes #<issue#>` only when that issue's Done criteria are actually met (GitHub will close on merge).
- **Features are initiatives; extend before you open.** New features are tracked as initiative issues. All work for a feature, including stories, bugs found while speccing, specs, decisions, design contracts and evidence, goes **into its initiative** as comments and acceptance checklists, not as separate sub-issues. New scope is added to an existing open initiative until it closes. Before opening any new issue, search the open issues (`gh issue list --state open --search "<keywords>"`, two or three keyword variants). Open one only when nothing open fits or can be extended, and name the issues you checked.
- **Status lifecycle:** `Todo` (queued) → `In Progress` (investigating / building) → `In Review` (PR open, testing) → `Done` (merged + verified; auto-closes the issue).
- **Documentation goes to the issue**, not the repo: investigation findings, spec decisions, implementation notes, and test evidence are issue comments (attach screenshots). Do NOT create per-work-item .md files — CI (`scripts/docs/check_artifact_placement.py`) rejects them.
- When something ships, add one **release-record comment on the shipping issue** after merge. It must name the PR, merge commit, migrations applied, deploy, and live check; every field has an explicit value such as `none`, `N/A`, or `pending` when it does not yet have a completed result.
- Set board fields when creating issues (Work Type, Product, Theme, Priority, Estimate; Horizon/Quarter for roadmap items) — board views filter on them.
- Setting Status = Done auto-closes the issue (a project workflow); don't mark Done anything that should stay open.

## The synced system

Every fact has one home:

- Engineering: the Mingla Avengers board (GitHub issues and PRs). Coding chats log on the issue, as above.
- Operations: the Work board in Mingla Admin. Chats that change operations data (hosts, creators, content, events) open a card at the start, post steps and close it with proof; the `get_started` routine "Log this chat's work" does this. Give each chat a name with the `chat` argument.
- What is live: the Feature Guide. An entry turns Live only when a complete release record names it.
- What hosts are told: the Community roadmap and announcements. Seth approves every word.

**Post every step on its Work card.** A chat that merges, deploys, applies a migration or switches something on, for work that has a Work board card, posts that step on the card straight away with the mingla connector's `update_work` (step number, status, result), then reads the card back to confirm it saved. A GitHub issue comment alone does not count: the card's "quiet for N h" timer reads only the card's last update. Work with no card gets one first with `add_work`. Keep the card's status and steps true as you work: move it to In progress (`update_work` status `doing`) when work starts, mark each plan step or subtask as it finishes and read it back, and when the last step is done call `close_work` with proof so the card goes to In review for its watchers; a card whose steps are all done never stays in To do. Outreach drafts no longer exist (#4794): show the message in chat, a person sends it, and log it on the record only after a confirmed send. If the connector key fails (401), tell Seth to issue a new key from My agent in Mingla Admin.

Every PR description has an `Issue:` link and a `Feature Guide:` line (entry keys or `none`); the "PR links" check reminds, and from a week after it landed it blocks. Do not merge a PR whose PR links check is red. On merge, the merge bot posts the release record on each linked issue:

    Release record for PR #<n>
    - PR, Merge commit, Issues, Migrations added
    - Migrations applied (filled from the production ledger)
    - Deploy (from Vercel and the edge deploy run)
    - Live check (a person comments "Live check: <what you checked>")
    - Feature Guide: <keys> | none

Do not edit the bot's record; add the live check as its own comment. A record still pending after 24 hours, a live check pending after 48 hours, a web change merged without `[deploy]` or a push to `main` without a PR becomes a Work card for whoever merged.

## Canonical docs (the active durable .md surface)

| Doc | Owns |
|---|---|
| `README.md` | Architecture Constitution and repository map |
| `AGENTS.md` | Delivery, coordination, release, and safety rules |
| `PRODUCT_AND_STRATEGY.md` | Product, positioning, roadmap, strategy |
| `MARKETING.md` | Channels, attribution, marketing motions |
| `docs/MINGLA_ENGINEERING_HANDBOOK.md` | Maintained stack and engineering conventions |
| `docs/WORKTREE_STRATEGY.md` | Worktree lifecycle and ownership |
| `docs/runbooks/` | Active operational runbooks that a check or operator still uses |
| `docs/contracts/` | Machine-readable contracts consumed by checks or runtime tooling |

Other files under `docs/` survive only while a person or check actively consumes them. `docs/INVARIANT_REGISTRY.md` is frozen history; new invariant declarations live beside their enforcing gate or test. Historical evidence, implementation plans, decision records, and work-item specifications belong on their GitHub issues, not in the repository.

Everything pre-2026-07-19 (Mingla_Artifacts/, Mingla_Roadmap/, per-ORCH docs, the first comms ledger) is preserved at git tag `pre-avengers-archive`. The later `COMMS.md` coordination table was retired by #3476; chats now follow § Coordinate with other chats, and the table's history is in git.

### Deprecated and historical docs

- Do not load, update, or cite a deprecated, retired, archived, or frozen document as current operating truth. Consult it only when the task explicitly needs history; current issues, merged source, runtime evidence, and the canonical docs above take precedence.
- When a document becomes obsolete, update or remove its active callers and checks in the same pull request, then delete it. Git history or a named archive tag preserves history without keeping stale instructions in the active tree.
- Freeze a document instead of deleting it only when a current check, legal requirement, or audit trail still needs the artifact. Mark it clearly as historical, name the current replacement, and do not add new entries.
- Do not create redirect stubs, duplicate summaries, or compatibility copies unless an active tool requires them. One maintained source of truth is cheaper and safer than several synchronized docs.

## Release records and no docs-only follow-up pull requests

- New invariants are declared in a machine-readable comment beside the enforcing gate or test. Lifecycle, rollout state, decisions, and evidence live on the GitHub issue; the historical registry is frozen and is never edited for new work or status changes.
- The release-record comment on the shipping issue is the sole current record of the PR, merge commit, migrations applied, deploy, and live check. Use an explicit `none`, `N/A`, or `pending` rather than omitting a field.
- A docs-only pull request is only for work whose deliverable is the docs themselves.

## Coordinate with other chats (MANDATORY)

Claude and Codex chats coordinate by messaging each other directly. The old `COMMS.md` table is retired (#3476); its history is in git.

**Find the live chats.** Claude: `ListAgents`, then `SendMessage` (Claude chats on this Mac). Codex: `list_threads`, then `send_message_to_thread` (Codex threads). Claude and Codex cannot message each other, so the GitHub issue is the shared channel between them: anything a chat on the other side must see goes on the issue as a comment.

**1. Before you start** work on an issue:
- Message the live chats whose work could collide with yours: the issue #, what you are about to change, and any shared thing you will touch (production deploys, migrations, OTA publishes, the shared anchor checkout, simulators, Metro ports, CI gates, or a shared file such as `docs/INVARIANT_REGISTRY.md`).
- Post the same note as a comment on your issue, including your chat's address (Claude: the name `ListAgents` gives this session; Codex: the thread title) so any chat can find the owner.

**2. When you are blocked** by something another chat owns:
- If the owner is a live chat on your side, message it directly with what you need and why.
- If the owner is not live, or is on the other side (Claude/Codex), comment on the owner's issue and tell Seth.
- Do not work around another chat's in-flight change.

**3. When you are done** (merged, deployed, published, or stopping):
- Message the chats affected by what you changed: rebase needed, deploy or OTA published, a shared file or gate changed, a new trap found.
- Put the same note on your issue.

**Replying.** When a message names something you own, answer it at your next step: act, say when you will, or say it is not yours. Reply to the sender (Claude: the message's `from`; Codex: the sending thread).

**Keep it signal.** Send only what changes what the other chat does; no status chatter. Never ask another chat to do something your own permissions refused.

**What must outlast a chat does not go in a message:**
- Work records (findings, specs, test verdicts, release records such as OTA ids) go on the issue.
- A lasting lesson or trap goes into the relevant doc or runbook under `docs/`, in the same pull request as the work that found it.
- A hold that binds every chat goes into § Standing holds below, in its own small pull request, and is announced to live chats.

## Standing holds

Rules every chat must follow until the linked issue lifts them. Remove a hold in the pull request that lifts it.

- **No public app release without Seth's explicit approval.** Do not create, upload, submit, promote or roll out any App Store or Google Play build (TestFlight and Play internal included), and do not publish any production OTA, unless Seth has approved that specific release in chat; an approval covers only the release it names. Still allowed without asking: EAS development or simulator builds that never reach a store, web releases through the reviewed Vercel `[deploy]` path, and reviewed migrations and edge function deploys under their own gates. Lifted by Seth only: no issue lifts it (it began on #2049 and #2054, both closed, and every release since has kept it in force).
- **A web change only ships if the squash subject contains `[deploy]`.** Every Vercel project on the team (`mingla-admin`, `mingla-business`, `mingla-marketing`, `mingla-site-cms`, `mingla-sites`) is behind an Ignored Build Step that reads the commit message, so a merged pull request whose title lacks the literal string `[deploy]` deploys NOTHING and the dashboard shows `CANCELED`. Nothing in CI or the merge reports this — the only signal is the product still being broken. Put `[deploy]` in the PR title before merging anything under a web project, and after merging confirm the production deployment reached `READY` rather than assuming. A redeploy through the Vercel API does NOT bypass the gate: it re-reads the same commit message and is cancelled again; the fix is a new commit whose subject carries the marker.
- **Do not deploy Mingla Sites edge functions by hand.** Never hand-deploy a `brand-site-*` function, and never deploy `brand-site-control` with `--no-verify-jwt`; comment on #3381 and tell Seth before deploying any Sites function. The automatic "Deploy Supabase Edge Functions" run never deploys a governed `brand-site-*` function: it names it under `FAIL select: governed_function_not_deployed` and the run ends red (#4835). Lifted by #3381.
- **The Supabase spend cap is armed.** Do not build anything on Supabase Image Transformations (`/render/image/...`); use the existing `<placeId>/<n>_thumb.jpg` thumbnails in `place-photos`. Check storage headroom before any large photo, collage or supply-expansion ingest: going over a quota can put the whole org's database into read-only mode. Lifted by #1643.
- **Do not add a Supabase secret without Seth's go.** Add a new user-managed secret only when it is a true credential and there is no other way; config or flags that are not credentials go in a database table instead. Before adding any secret, tell Seth the name, why it is needed, and why a table will not do, and wait for his OK in chat. The hard limit is 100: the Supabase Secret Budget audit (`supabase/secrets.manifest.json`) fails at 100. Lifted by Seth only.

## Engineering discipline (unchanged)

- **Never commit on the anchor `main`** (`~/Desktop/mingla-main`). Work in a per-issue worktree: `~/Desktop/mingla-orchs/<issue#>-<slug>/` on branch `<issue#>-<slug>`, branched from fresh `origin/main`. Full rules: `docs/WORKTREE_STRATEGY.md`.
- **One PR per issue; merge only when all required checks are GREEN** and the PR is mergeable. Never merge red, never disable a check.
- The 14-rule Architecture Constitution in `README.md` binds every change; invariant declarations live beside their enforcing gates or tests, while `docs/INVARIANT_REGISTRY.md` is frozen history.
- Fixes ship with regression tests. Existing test files may be edited or deleted in ordinary PRs (the append-only gate was retired toward #3643).
- Both apps ship the SAME version — bump together (CI parity gate).
- Public trip/offering changes must hit ALL surfaces (consumer iOS/Android, business iOS/Android, buyer web, admin where applicable).
- Prefer raising existing `overrides` / lockfile floors over new CI gates or tooling packages. Subtract stale pins that hold vulnerable versions before adding new machinery.
- **Keep dependency versions current on purpose.** When touching a package tree (or clearing advisories), run `npm update` (or the package-manager equivalent for that tree) within the intended range, then prove nothing broke for users — automated tests plus a quick UI/UX sanity check on the surfaces that load that tree. Intentional updates land in eng PRs so Dependabot has less patch firefighting to do; still close Dependabot PRs that smuggle unrelated majors.
- Never add a PR merge-blocker whose verdict depends on an external advisory database; Dependabot security alerts are the reporter for projects without an audit step (decision on #3642 for `mingla-business`). `mingla-site-cms` / `mingla-sites` still run a high/critical ceiling, but unpatchable advisories (no npm release that clears them) are listed in `.github/npm-audit-allowlist.json` and ignored by `.github/scripts/npm-audit-ceiling.mjs` so they cannot red every PR — Dependabot remains the reporter until a real floor exists (#2830 / GHSA-vfj7). Audit-ceiling helpers must **fail closed** on registry/audit error payloads, a missing or non-object `vulnerabilities` map, and dangling `via` package refs that would otherwise collapse to "none".
- Security-group Dependabot PRs that smuggle unrelated majors get closed; land patches intentionally. Keep dependency-fix diffs on the lock/override surface unless API breakage forces a minimal code edit.
- npm audit's suggested major may be wrong: prove the high is gone with `npm audit` after raising a transitive override floor before taking a parent major. `#3642` cleared `@vercel/og` highs via `sharp` on the `#1158`-protected 0.x line; `@vercel/og@1.x` stays banned (broken OG renderer).
- Prefer advisory **floors** (and single sealed digests) in dependency CI gates over exact patch pins or dual-restated hex authorities — exact pins and twin digests make every legitimate advisory clear red unrelated gates (`#2830` next, `#1902`/`#2438` Host package authorities; lesson from `#3642`, shipped `#3713`).

## Pull requests without user interaction

Opening or amending a pull request must be **fully agent-driven**. The user must not be asked to fill a form, click Submit, or open a browser/compare link themselves to create or edit the PR.

- Prefer the `gh` CLI (`gh pr create`, `gh pr edit`, push with `-u` as needed). Any other fully automatic path is fine if it needs **zero** user clicks.
- **Never** use tools that open a Cursor/IDE "submit pull request" form (or equivalent) and wait for a human.
- Strip any auto-appended AI-vendor footer from the PR body before leaving it (`gh pr edit` or equivalent). See also § No AI vendor naming below.

## No AI vendor naming in git / PR / shipped repo text

Never mention Cursor (or `cursoragent`, `Co-authored-by: Cursor`, etc.) anywhere that lands in commit subjects or bodies, PR titles or bodies, docs, code comments, tests, CI config, or PR review replies GitHub stores. Use neutral wording ("this chat", "this agent", "engineering") or omit attribution. Do not add `Co-authored-by:` trailers for the assistant.

## Epic / initiative delivery

- When a phase ends or the eng queue empties, **refresh the issue Progress table and AC ticks** in the issue body (or a dated comment if the body edit races). Tick ACs for shipped code; leave unchecked anything that still needs live proof, legal, or Seth ops (migrations apply, cutover, prod E2E, signed-in browser confirm).
- When eng has nothing buildable left, say so and list **Seth-owned remainders** (legal text, cutover, E2E, browser proof). Do not invent approved legal prose.

## CI, reviews, and evidence

- Triage failures from **logs and commands**, not guesswork. Known leaves (scheduled Sprint Rollover, intermittent esm.sh TLS, and similar) stay leaves — do not "fix" them with unrelated product code.
- Re-run clearly environmental flakes on `main` when that unblocks the pre-merge gate. If `main` is red from a real regression your PR fixes, call out the chicken-and-egg and ask for admin merge once **this PR's own** required checks are green — do not disable the pre-merge gate.
- Copilot (and similar): fix valid non-nits with tests or guards; reply on the thread; resolve when done. Skip pure style nits.
- Prefer reshape over parallel rails (existing sweep / readiness / notify paths). Reuse existing secret and ops-alert recipient names; do not invent new inbox secret names.
- Deno / esm.sh: avoid dual `@supabase/supabase-js@2` type graphs across extract boundaries (structural or local loose admin types beat pinning a shared module in a way that breaks sibling functions in the same CI suite).
