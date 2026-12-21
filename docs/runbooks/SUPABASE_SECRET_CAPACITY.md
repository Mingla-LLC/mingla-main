# Supabase Secret Capacity

This runbook keeps Mingla below Supabase's 100 user-secret limit without exposing secret
material. The committed manifest and every audit output are names-only. Never paste a value,
digest, credential prefix, environment dump, or raw `supabase secrets list --output json`
response into GitHub, chat, logs, artifacts, or this file.

## Capacity policy

- Ceiling: 99 user-managed names (#1643, Seth's decision 2026-11-28). Anything below
  Supabase's hard limit of 100 passes; there are no dated capacity exceptions.
- Do not add a secret unless it is a true credential and there is no other way. Config or flags
  that are not credentials go in a database table. Before adding any secret, tell Seth the name,
  why, and why a table will not do, and wait for his OK in chat (AGENTS.md § Standing holds).
  Every new name still needs a manifest row with owner, data class, readers, secure source and
  review interval.
- A temporary migration name expires within 72 hours unless its issue records a shorter
  approved window.
- 100 or more user-managed names is an unconditional blocking breach.
- Supabase documents seven built-in Edge Function defaults: `SUPABASE_URL`, `SUPABASE_DB_URL`,
  `SUPABASE_PUBLISHABLE_KEYS`, `SUPABASE_SECRET_KEYS`, `SUPABASE_JWKS`, and the legacy
  `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`. With the existing
  `SUPABASE_SENTRY_DSN` platform classification, the #2241 readiness gate excludes one exact,
  sorted eight-name allowlist. Those names do not count against the user budget and never belong
  in `supabase/secrets.manifest.json`.
- The readiness exclusion is exact-name authority, not a `SUPABASE_*` prefix bypass. A future
  unknown `SUPABASE_*` name remains blocking until primary documentation, names-only runtime
  evidence, an investigation, and a reviewed exact-name contract change authorize it.
- Review names monthly. Escalate an expired, unexpected, missing, duplicate, or consumerless
  name immediately regardless of the count.

The pull-request audit validates the exact 92-name target manifest offline. The scheduled/manual
workflow uses the dedicated least-privilege `SUPABASE_SECRET_AUDIT_ACCESS_TOKEN` only at live
runtime and emits sorted names/reasons/counts, never raw CLI output. If that separately
authorized credential is missing, the scheduled/manual workflow emits an error and fails; a
green skipped live audit is forbidden.

`supabase/secrets.manifest.json` is in `enforced` / `complete` mode. The live audit accepts only
the exact 92-name manifest set and applies the 99-name ceiling. Slot 88 is the issue #2830 Sites
envelope; its live value remains separately gated. Its dated capacity exception expired
2026-11-28 and #1643 retired the exception mechanism, so the `exceptions` list stays empty and
the envelope carries no expiry beyond its 30-day review. Slot 89 is
`SPRINT_ROLLOVER_TOKEN` (#3980, see below). Slot 90 is `STRIPE_RAK_PAYOUT_RELEASE_LIVE` (#3645, see below). Slot 91 is
`GOOGLE_SEEDING_API_KEY` (#4276, see below). #4334 unset the retired map-vendor token (see
below), so the declared set was 90. #4599 added `ARI_MODEL_KEYS` (see below), so the declared set was 91. #4847 added `OUTREACH_CHANNEL_KEYS` (see below), so the declared set is 92, with seven slots left under the 99-name ceiling. The historical `transition` /
`pre_rollout` mode remains test-covered solely to prove the original #1203 consolidation math; it
is not an authorized production state.

The sections below record how the count reached 90 under the earlier 87/90 and 87/91 rules;
#1643 replaced those rules with the single 99-name ceiling, so their ceiling and exception
statements are history.

### #3980 slot 89: `SPRINT_ROLLOVER_TOKEN`

#3980: count 89 approved by Seth Ogieva on 2026-10-21 in chat. `SPRINT_ROLLOVER_TOKEN` is the
GitHub token that `product-avengers-sync` reads (an optional read; the function declares it in its
`function-policy.json`). It was set live before the manifest knew it, so every edge deploy failed
`live_name_set_mismatch` with `unexpected:SPRINT_ROLLOVER_TOKEN` until this record merged. Owner
Platform Engineering, backup Product, 90-day review, source the GitHub token settings plus the
secure vault. The decision is to keep it as its own name, not to fold it into a bundle.

What changed and why, so the system stays consistent:

- `rollout.expected_user_managed_count` and every gate that pins the declared count move from 88
  to 89. The 87/90 ceilings do NOT move. 89 is still at or under the absolute ceiling of 90, and
  any count over 87 still needs a current exception. The only exception is #2830's, which expires
  2026-11-28T03:40:33Z, so after that date the live audit fails at 89 just as it would have at 88.
  Renewing or replacing that window is a separate founder decision.
- The #2241 remediation mode demands manifest + band live and exactly 90. With 89 declared names,
  a two-name band would demand 91, over the absolute ceiling, so the mode could never pass. The
  band therefore narrows to the one name remediation itself requires,
  `CHECKOUT_REVOCATION_EXECUTE` (89 + 1 = 90). `ATTENDANCE_CLAIM_PEPPER` leaves the band. Its
  direct name is already gone from production, so normal deploys lose nothing. A live
  `ATTENDANCE_CLAIM_PEPPER` would now fail `unexpected:` in normal mode, which is correct.
- Nothing about exactness is relaxed. An undeclared 90th name still fails `unexpected:`, and a
  declared name that is missing still fails `missing:`.

### #3645 slot 90: `STRIPE_RAK_PAYOUT_RELEASE_LIVE`

Seth approved the live payout-release restricted key and its dedicated Supabase name on
2026-10-22. It is a Payments Engineering credential, backed up by Platform Engineering, read only
through `supabase/functions/_shared/stripeMode.ts` for the `PAYOUT_RELEASE` role, sourced from
Stripe API Keys plus the secure vault, and reviewed every 30 days. The separate name is required
for least-privilege Connect Balance read plus Connect Payouts write and an independent rotation
boundary.

The 87/90 ceilings do not move. The declared set is now exactly 90, the #2241 migration band is
empty, and any 91st name is an unconditional breach. The #2830 exception remains the sole current
exception authorizing operation above the normal 87-name ceiling through its recorded expiry.

### #4276 slot 91: `GOOGLE_SEEDING_API_KEY`

#4276: count 91 approved by Seth Ogieva on 2026-11-07 in chat, together with raising the absolute
ceiling from 90 to 91. It is a Location Engineering credential, backed up by Platform Engineering,
read only through `supabase/functions/_shared/seedingGoogleKey.ts` by `admin-seed-places` and
`backfill-place-photos` (an optional read in both functions' contract entries; when it is unset
both fall back to `GOOGLE_MAPS_API_KEY`), sourced from the Google Cloud console plus the secure
vault, and reviewed every 30 days. The separate name is required because city seeding and photo
downloads spend a separate Google Cloud project's trial credit, and a bundle field would move both
functions onto the manual governed-bundle deploy lane.

The normal ceiling stays 87; the absolute ceiling moves from 90 to 91. The declared set is now
exactly 91, the #2241 migration band stays empty, and any 92nd name is an unconditional breach.
The #2830 exception is unchanged and remains the sole current exception authorizing operation
above the normal 87-name ceiling through its recorded expiry.

### #4334: the retired map-vendor token leaves the manifest (90 names)

#4334: count 90 approved by Seth Ogieva on 2026-11-20 in chat. The retired map-vendor geocoding
token has no reader after #4334 moved every address surface to Google, so its manifest row is
removed and the live secret is unset straight after the recording pull request merges. The 87/91
ceilings do not move. The declared set is now exactly 90, the #2241 migration band stays empty,
and the readiness gate refuses any undeclared live name, so the unfilled slot 91 admits nothing
without a new approved manifest row. The #2830 exception is unchanged.

### #4599: `ARI_MODEL_KEYS` joins the manifest (91 names)

#4599: count 91 approved by Seth. `ARI_MODEL_KEYS` is one `credential_bundle` secret (fields
`anthropic`, `openai`, `amazon_bedrock`) read only by `supabase/functions/_shared/ariProviderCommon.ts`.
The 99-name ceiling does not move. The declared set is now exactly 91, the #2241 migration band
stays empty, and the readiness gate refuses any undeclared live name.

### #4847: `OUTREACH_CHANNEL_KEYS` joins the manifest (92 names)

#4847: count 92 approved by Seth (relayed by the #4847 conductor). `OUTREACH_CHANNEL_KEYS` is one
`credential_bundle` secret (fields `pressone_api_key`, `pressone_webhook_secret`,
`whatsapp_system_user_token`, `whatsapp_app_secret`) read through
`supabase/functions/_shared/outreachKeys.ts` by the PressOne and WhatsApp functions. Gmail sync reuses
the `GOOGLE_CALENDAR_KEYS` `drive_storage` service account and adds no field. The governed lane
supplies it with `--outreach-input`. The 99-name ceiling does not move. The declared set is now exactly
92, the #2241 migration band stays empty, and the readiness gate refuses any undeclared live name. The
values are set by Seth at go-live, never in a pull request.

## Ownership and secure re-entry

Every manifest record names a primary owner, backup owner, reader set, source type, review
interval, issue, status, and field-level owners for bundles. The manifest is an index, not a
vault. Values are reconstructed only by an authorized person from the named provider dashboard,
controlled operating record, or secure vault.

Supabase does not provide a plaintext value readback suitable for repacking. Never scrape
metadata, compare or publish digests, deploy an exfiltration function, or infer two settings are
semantically identical because their stored metadata matches. If the authoritative source is
missing, stop. Rotation requires a separately approved plan. For a recipient-fingerprint HMAC,
replacement without a previous key is permitted only under the zero-row epoch protocol below.

Stripe restricted keys remain separate by role and environment. Follow Stripe's
[API key security guidance](https://docs.stripe.com/keys-best-practices) and
[restricted-key guidance](https://docs.stripe.com/keys) so each service retains the minimum
permissions and an independent rotation boundary.

## Bounded bundles and the credential envelope

These objects are permitted:

- `MINGLA_PAYMENT_MODES_JSON`: independent `stripe_mode` and `paystack_mode`.
- `MINGLA_EMAIL_SENDERS_JSON`: independent `admin_from`, `system_from`, and `ticket_from`.
- `MINGLA_DELIVERY_FLAGS_JSON` schema v4: the original independent marketing, Nigeria SMS,
  and US SMS booleans plus an exact `payment_operations` object containing independent
  `payout_hold_onboard_flip`, `paystack_payout_hold_onboard_flip`,
  `payout_release_execute`, `source_refunds_post_disabled`, and
  `checkout_revocation_execute` JSON booleans. The Paystack onboarding field is bundle-only and
  has no direct-name fallback. Schemas v1, v2, and v3 remain readable for compatibility. During
  #2241, schema v3 plus exact `CHECKOUT_REVOCATION_EXECUTE` fallback stays authoritative until
  all 23 compatibility functions are verified; only then does the complete object move to v4.
- `MINGLA_ALERT_RECIPIENTS_JSON`: independent API-health, Stripe-dispute, and
  Stripe-webhook-failure lists.
- `MINGLA_RUNTIME_CONFIG_JSON`: eight required non-credential fields plus the optional
  `offering_invite_sms_price_book_v1` and `content_share_v1_create_enabled` fields enforced by
  `_shared/runtimeConfig.ts`. The content-share field is a strict JSON boolean; its retired
  compatibility name is `CONTENT_SHARE_V1_CREATE_ENABLED`.
- `AD_CONVERSION_TOKENS`: the existing private credential envelope. In addition to its existing
  independently named fields, it owns `NOTIFICATION_RECIPIENT_HMAC_SECRET` as exact raw material.
  The resolver never trims, normalizes, logs, rotates, or returns that value. It also owns the
  independent `BRAND_PERSON_ERASURE_CHALLENGE_SECRET` field for #1772. That field has its own
  Platform Security ownership and rotation boundary and is never derived from, substituted with,
  or exposed to any other envelope reader. #2241 also gives this open envelope four independently
  governed fields: `ATTENDANCE_CLAIM_PEPPER`, `META_COMPETITOR_ACCESS_TOKEN`,
  `META_COMPETITOR_IG_USER_ID`, and `RESEND_WEBHOOK_SECRET`. Each reads the valid envelope first,
  falls back only to its identical direct migration name, and never substitutes another field.
  #3392 adds the venue booking manage-link key ring: `VENUE_RESERVATION_MANAGE_TOKEN_CURRENT_KID`,
  `VENUE_RESERVATION_MANAGE_TOKEN_CURRENT_KEY_B64`, and the optional
  `VENUE_RESERVATION_MANAGE_TOKEN_PREVIOUS_KID` / `_PREVIOUS_KEY_B64` pair, read only by
  `_shared/venueReservationManageToken.ts`. There is no direct name and no fallback: absent or
  invalid fields fail closed (web bookings keep random tokens and confirmation emails send
  without the link).
- `OFFERING_INVITE_TOKEN_PEPPER`: the #1770 standalone cryptographic secret used only by the
  shared offering-invite token helper, `marketing-send`, and the authenticated dispatch boundary. It stays outside every bundle
  because its independent rotation and audit boundary is part of invite authorization.
- `MINGLA_SITES_SECURITY_JSON`: the #2830 slot-88 credential envelope. Only
  `_shared/sitesSecurity.ts` may read the Core environment name, and it returns narrow directional
  projections. The exact field contract, 30-day review, 90-day expiry, 24-hour previous-key
  overlap are fail-closed. Never set or distribute it from
  repository content; live mutation retains its separate production gate.

Do not put provider credentials, RAKs, account IDs, webhook/signing material, origins,
sender IDs, app IDs, or payment keys into an operational bundle. Credential material belongs
only in an approved credential envelope with field-level ownership. Every compatibility reader
prefers its own bundle field and may fall back only to its exact legacy name during a reviewed
migration window. Invalid bundles produce redacted field/reason telemetry and never invent a
value. Missing/invalid onboarding and payout authority resolve false; missing/invalid
source-refund authority resolves disabled=true. Content-share creation accepts only a bundled
JSON boolean or, during the #1808 migration window, the exact legacy string `true`; once the
direct name is retired, missing or invalid authority resolves false.

For the #1903 schema-v3 compatibility rollout, derive the runtime import closure before any
secret mutation. The reviewed closure is exactly: `attendance-claim-backfill`, `brand-paystack-onboard`,
`brand-stripe-onboard`, `payout-release-sweep`, `marketing-send`,
`event-cancel-refund-fanout`, `rsvp-contribution-refund`, `source-refund-sweep`,
`venue-reservation-cancel`, `send-pair-request`, `send-phone-invite`, `send-venue-sms`,
`ticket-confirmation-dispatch`, `notify-dispatch`, `offering-invite-dispatch`, `rsvp-notify`,
`guest-roster-actions`, `stay-reservations`, and `support-brand-person-erasure`. Deploy all 19 from one merged compatibility commit while production
is still schema v2, preserve each function's reviewed JWT posture, and require exact deployed
source parity. If the recursive guard derives any other set or count, stop for amendment. Only
after all 19 pass may the bundle be transformed value-blindly to exact schema v3 with the new
Paystack field false and all six pre-existing controls unchanged. Activation is a separate
post-#1845 operation.

Since #4711, `brand-paystack-onboard` no longer reads `paystack_payout_hold_onboard_flip`: adding a bank always
runs the idempotent hold-cutover stamp. The guarded runtime closure is now 18 functions. The bundle field stays
in schema v3 because the strict parser must keep accepting the live bundle.

Since #4959, `admin-send-email` sends Admin's marketing texts through the shared SMS adapter, which reads the
bundle's US / NG master switches: the guarded runtime closure is 19 functions (no new secret; verify_jwt stays true).

### #2241 exact-90 readiness reconciliation

`supabase/function-env.contract.json` is the checked inventory for every production Edge
function. Run `audit-function-secret-contract.mjs` before any deploy; it follows recursive
relative imports, rejects an unclassified literal read, and requires each dynamic getter to
declare exact allowed public names, governed fields, and local/import-closure call boundaries.
Adding a new literal to an approved getter without declaring that name or field fails the audit.
A non-literal, conditional, concatenated, template, or variable argument also fails unless its
exact normalized expression is contract-owned. Static relative template-literal `import()` calls
and valid second arguments enter the closure; every computed dynamic import fails closed.

The only production entrypoint for the #2241 set/deploy sequence is
`scripts/secrets/reconcile-governed-secrets.mjs` (or the
`scripts/deploy-supabase-functions.sh --issue-2241-remediation` wrapper). It creates an ephemeral
Ed25519 authority and one-use random nonce in memory. Signed receipts contain public names and
PASS flags only, expire within 15 minutes, and are never accepted from a file. Altered,
wrong-project, wrong-commit, wrong-function, stale, or replayed receipts fail. The secure bundle
inputs must come from stdin or mode-0600 files; the setter writes only the already-existing named
secret through `/dev/stdin` and never puts a value in argv or output. The stdin assignment uses
the exact double-quote and escape rules of the Supabase CLI's pinned `godotenv` parser, including
literal dollar signs, comment markers, quotes, backslashes, backticks, bangs, and line breaks.

Normal deployment of any bundle-dependent function must use the same wrapper with
the complete authoritative object(s) supplied in the same process: `--ad-input <0600-path>` for
an AD reader, `--delivery-input <0600-path>` for the checkout delivery reader, and
`--google-input <0600-path>` for a Calendar or Drive reader, alongside
the explicit `--function`, `--project-ref`, and `--merged-commit` arguments. Before its first
apply or deploy, that route requires value-blind live-name parity: every one of the 90 declared
names must be live and no extra name is tolerated. Any other live name fails `unexpected:`; any
absent declared name fails `missing:`. Normal and remediation modes both require exact 92-name
parity; the migration band is empty.
It then applies the complete object, creates and consumes the protected in-memory receipt, runs
the later function-readiness preflight, deploys only the selected functions with `--use-api`, and
verifies source/JWT parity. A receipt file, receipt CLI argument, receipt environment variable,
or second process is never accepted.

The Google wrapper object must carry the three existing Calendar strings plus one `drive_storage`
object containing exactly `client_email`, `private_key`, `shared_drive_id`, and
`host_details_folder_id`. `authoritativeExistingFieldNames` must attest all three Calendar field
names so the Drive rollout cannot erase the existing Calendar integration. The setter validates
the complete seven-field authority, converts it to the four-part runtime format in memory, and
writes the single `GOOGLE_CALENDAR_KEYS` value through stdin. Never paste this wrapper into chat,
put it in argv, or reconstruct its values from logs; obtain it from the approved provider
dashboards and secure vault, use a mode-0600 file, then securely remove that file after the lane
returns its same-process deploy and source/JWT verification receipt.

Because normal mode no longer refuses the deploy while the band is live, the risk that refusal was
holding — a function passing while it silently reads the OLD standalone copy, with the gap
surfacing only when that copy is deleted — is now WATCHED rather than assumed away. Every deploy
route whose normal-mode parity was relaxed ends with
`scripts/secrets/postdeploy-governed-fallback-watch.mjs`, which reads the deployed functions' logs
over a bounded window and FAILS the deploy job on any `governed_ad_legacy_fallback` or
`governed_ad_bundle_invalid`. It is the automated form of the manual "stop on any fallback or
invalid-bundle diagnostic" instruction below, and it fails closed on every way of not observing —
absent credential, empty window, unreadable response — so a zero is only ever reported alongside
its denominator.

Before the production invocation, all of these sources must exist and be independently attested:

- AppsFlyer API v2 material from its provider dashboard plus secure vault;
- every optional `*_PREVIOUS_*` field or pair as `present` or `intentionally_absent`;
- the exact current attendance pepper and Resend webhook secret from their secure vault owners;
- the exact checkout execution boolean from the approved Payments operating record;
- complete AD and delivery objects with every pre-existing field preserved; and
- the dedicated GitHub live-audit credential.

If any source is missing or ambiguous, stop. Never reconstruct from Supabase, inspect plaintext,
infer from metadata, partially patch an object, persist a deploy-authority receipt, or rotate a
credential as a substitute for continuity.

The remediation is valid only from the exact clean merged commit that current remote `main`
reports via `git ls-remote` (a stale local tracking ref is not authority), within 72 hours, against
production ref `gqnoajqerqhnvulmnyvv`, while live names equal the exact 92-name manifest. The
migration band narrowed from five names to two on 2026-09-02, to one on 2026-10-21 (#3980), and
to empty when #3645 consumed the then-final slot; it stays empty at #4276's slot 91, at #4334's 90 names, at #4599's 91 names and at #4847's 92 names. Its recursive
deploy set is exactly:

`brand-paystack-onboard`, `brand-stripe-onboard`, `payout-release-sweep`, `marketing-send`,
`event-cancel-refund-fanout`, `rsvp-contribution-refund`, `source-refund-sweep`,
`venue-reservation-cancel`, `send-pair-request`, `send-phone-invite`, `send-venue-sms`,
`ticket-confirmation-dispatch`, `notify-dispatch`, `offering-invite-dispatch`, `rsvp-notify`,
`guest-roster-actions`, `support-brand-person-erasure`, `checkout-sale-revocation`,
`attendance-claim-link`, `claim-attendance`, `attendance-claim-backfill`,
`competitor-intel-worker`, and `resend-webhook`.

The coordinator first proves exact value-blind 92-name remediation parity; mismatch permits zero
apply or deploy calls. It then applies the reconstructed complete AD object. A same-run applied AD receipt
and a prepared-transition receipt for the exact preserved delivery-v3 → v4 candidate authorize
that one 23-function deploy. It downloads each deployed function, recursively follows relative
imports, rejects any missing, extra, or drifted closure file, then reads the remote function list
as names plus `verify_jwt` metadata only and requires exact live parity with the local lock. It
then applies delivery v4 and verifies a fresh one-use applied receipt. No receipt authorizes an
unset.

While every direct fallback remains, run value-blind attendance, checkout (without money
movement), competitor observation, Resend signature, prior AD/delivery reader, and synthetic
non-PII #1772 challenge smokes. Only after all pass may a direct name be removed, one at a time.

Removal is partially complete. `META_COMPETITOR_IG_USER_ID`, `META_COMPETITOR_ACCESS_TOKEN` and
`RESEND_WEBHOOK_SECRET` were removed on 2026-09-02, each only after its bundle-first reader was
observed logging zero `governed_ad_legacy_fallback` across post-removal production runs. The
migration band was narrowed to the two names that remain so the gate keeps asserting a set that
can actually exist; a band still expecting three removed names is a check that cannot pass (#2113).

Separately, `EVENT_COVER_SOURCE_ACK_DEADLINE_MS` was live, absent from the manifest, and read by
zero files repo-wide. Its removal is what took live from 94 to 93; it never belonged in the
manifest and is not part of this band.

`ATTENDANCE_CLAIM_PEPPER`'s direct name has since been removed from production (its #2979 pepper
recovery closed and the value lives only in the `AD_CONVERSION_TOKENS` field), so #3980 dropped it
from the band. `CHECKOUT_REVOCATION_EXECUTE` is also absent from the exact live set, so #3645
closed the migration band instead of authorizing a 91st name; #4276's approved slot 91 does not
reopen it. Do not invoke
`attendance-claim-backfill` as a smoke: it sends claim deliveries in batches of up to 50. Stop on
any fallback or invalid-bundle diagnostic or failed smoke. Then run the exact names-only audit and
manually dispatch the credential-backed workflow; both must execute and report exact 92 parity.

Rollback before any unset restores the prior complete bundle from its authoritative source.
After an unset, restore that exact direct name first from its approved source, verify the fallback
rail, then restore the prior bundle/deployed revision if necessary, reversing the removal order.
Never roll back completed #1772 erasure records.

## No-downtime sequence

Every mutation and live-fire step requires issue-bound authorization. Code merge alone does not
authorize a secret, provider, or operational-boolean change.

1. Reconstruct the complete current object only from its named provider dashboard, approved
   private operating record, or secure vault. Supabase plaintext readback, runtime exfiltration,
   value inference, and digest comparison are forbidden.
2. Build replacements in memory and validate without echoing. Allowed evidence is bundle name,
   schema version, sorted field-name set, minimum-valid PASS, and parser PASS/FAIL.
3. Deploy strict bundle-first compatibility readers from an exact merged commit while every
   superseded direct name remains present. Verify downloaded live source and JWT posture.
4. Set the existing bundle name before removing any direct name. Run value-blind runtime checks
   proving every rail retains its prior behavior.
5. Remove only the approved direct names, one at a time, verifying after each. For the #1436
   exit the locked order is: `SOURCE_REFUNDS_POST_DISABLED`, `PAYOUT_RELEASE_EXECUTE`,
   `PAYOUT_HOLD_ONBOARD_FLIP`, then `NOTIFICATION_RECIPIENT_HMAC_SECRET`.
6. Run the exact names-only audit. After the #1770 approved standalone pepper, the enforced
   pre-Sites state is exactly 87 user-managed names. The approved repository target is exactly 92
   names: #4334 unset the retired map-vendor token from the pre-Sites set, then the #2830 slot-88
   exception, #3980 slot 89, #3645 slot 90, #4276 slot 91, #4599 `ARI_MODEL_KEYS` and #4847 `OUTREACH_CHANNEL_KEYS` were added. Supabase
   still reports 10 provider-capacity slots; repository policy (#1643) allows up to 99, but each
   new name needs Seth's go first; no other missing or unexpected name is allowed.
7. Merge repository truth only after live truth exists and independent testing passes. Removing
   compatibility code requires a separate reviewed issue.

A partial or concurrent deployment, deployment-commit mismatch, parser/missing-field event,
unknown ownership, missing source, or failed live-fire blocks every unset.

### #1772 brand-person erasure challenge field install

This procedure is authorized only after Seth accepts the exact independently tested #1772 release
candidate. It adds one independent field to the existing `AD_CONVERSION_TOKENS` object; it never
adds, removes, or renames a Supabase secret name and must leave the names-only audit at exactly 87.

1. Pause #1772 challenge creation. Before this field exists, the new resolver must remain fail
   closed, so no production brand-person erasure can start.
2. Reconstruct the complete current `AD_CONVERSION_TOKENS` object only from approved provider
   dashboards, private operating records, and the secure vault. Never use Supabase plaintext
   readback, runtime exfiltration, digest comparison, metadata inference, partial patching, or
   another field's value. Stop if any existing field's authoritative source is unavailable.
3. In authorized secure tooling, generate exactly 32 fresh random bytes. Immediately preserve the
   material in Platform Security's secure-vault record, encode it once as canonical standard
   Base64, and add only `BRAND_PERSON_ERASURE_CHALLENGE_SECRET` to the complete in-memory object.
   Never print or paste the value.
4. The value-blind preflight may report only the bundle name, sorted field-name set, existing-field
   preservation PASS, new-field owner/source PASS, canonical parser PASS, #1772 fail-closed test
   PASS, and serialized-object-below-48-KiB PASS. It must not report a value, byte/string length,
   raw/digest/hash/fingerprint, prefix, or suffix.
5. Atomically set the existing `AD_CONVERSION_TOKENS` Supabase name with the full reconstructed
   object before deploying `support-brand-person-erasure`. Do not set or unset any other name.
   The names-only audit must remain exactly 87 with exact parity and zero exception.
6. Deploy the exact merged Edge function, verify deployed-source and JWT-posture parity, then use
   synthetic non-production-PII fixtures for parser/create/execute proof. This does not waive the
   migration, independent tester, Seth pause, deployment, or OTA gates.
7. For rotation, pause new challenges and wait until every issued challenge is consumed,
   invalidated, or beyond the fixed 15-minute TTL. Then repeat the complete authoritative
   reconstruction and atomic replacement with fresh material.

Rollback restores the prior complete `AD_CONVERSION_TOKENS` object from its approved authoritative
source and verifies every pre-existing reader plus exact 87-name parity. If that source is
unavailable, retain the current complete bundle and stop; never delete this field, invent a value,
weaken the parser, or reconstruct from Supabase. The Edge function may be deactivated separately.
A completed database erasure, tombstone, or audit record is irreversible and is never rolled back
with secret configuration.

### #3392 venue booking manage-link key install

Seth approved (2026-09-15) putting a working "Manage or cancel" link in venue booking confirmation
emails. The link's token is `<kid>.` + base64url(HMAC-SHA256(key, checkout session id)); only its
hash is stored. The key is four fields of the existing `AD_CONVERSION_TOKENS` object. This adds,
removes and renames no Supabase secret name: the names-only audit stayed at exactly 88 at install
time (89 after #3980, 90 after #3645, 91 after #4276, 90 after #4334, 91 after #4599 and 92 after #4847).

**Never run `supabase secrets set VENUE_RESERVATION_MANAGE_TOKEN_...`.** A direct name is an
undeclared user-managed name: `preflight-function-secret-readiness` then fails `unexpected:<NAME>` and blocks
every CI edge deploy (COMMS-0177). The governed lane below is the only sanctioned setter; it runs
`supabase secrets set` itself, through stdin, with the complete object.

Both readers fail closed, so the install is order-independent with the #3392 function deploys.
Until the fields exist, `venue-reservation-create` logs
`venue_reservation_manage_key_unavailable` and issues today's random token, and
`notify-outbox-drain` logs `venue_reservation_manage_link_omitted` and sends the email without the
button. Treat either log line after the install as a failed install.

1. Reconstruct the complete current `AD_CONVERSION_TOKENS` object only from the approved provider
   dashboards, private operating records, and the secure vault (the same rule as #1772 step 2).
   Never read it back from Supabase. Stop if any existing field's source is unavailable.
2. In a private shell, generate the key straight into the vault record and never print it, for
   example with `umask 077; openssl rand -base64 32 | tr -d '\n' > <vault-record-file>`. The value
   must be canonical standard Base64 of exactly 32 bytes (44 characters ending in `=`), which is
   what that command produces. Pick a new lowercase key id, for example `m1`.
3. Build the mode-0600 input file for the setter. It is the wrapper object the setter prepares,
   not the bare bundle: `bundleName: "AD_CONVERSION_TOKENS"`; `bundleObject`, the complete
   object from step 1 plus `VENUE_RESERVATION_MANAGE_TOKEN_CURRENT_KID` and
   `VENUE_RESERVATION_MANAGE_TOKEN_CURRENT_KEY_B64`; `authoritativeExistingFieldNames`, every field
   name the live object already holds; `previousFieldStates`, with both `VENUE_RESERVATION_MANAGE_TOKEN_PREVIOUS_*`
   fields set to `intentionally_absent` alongside every other `*_PREVIOUS*` attestation; and
   `attestations`, with `{ owner: "Payments Engineering", source_type: "secure_vault" }` for each new
   field. Assemble the key into it from the vault file with a tool that reads stdin, for example
   `jq -Rs`, never through argv or an echoed variable.
4. Apply it through the governed lane from merged `main`. That lane only accepts an `--ad-input`
   alongside a function that declares `AD_CONVERSION_TOKENS` bundle fields, for example
   `resend-webhook`. Confirm that function's deployed source already matches the merge commit,
   because the lane redeploys it:
   `scripts/deploy-supabase-functions.sh --project-ref gqnoajqerqhnvulmnyvv --merged-commit <sha> --function resend-webhook --ad-input <0600-file>`.
   The setter's strict parser rejects a non-canonical key, a bad kid, or a kid or key equal to any
   other slot in the envelope. Then shred the input file.
   **Trap:** run `scripts/deploy-supabase-functions.sh --sites-input` (and every governed input flag) from a
   real path. In a checkout under `/tmp` (a symlink to `/private/tmp` on macOS) the Node steps skip their
   main block, print nothing and exit 0, so nothing deploys. Always read back the function version
   afterwards (seen 2026-11-19, #3381).
5. Verify with a synthetic web booking, never a real guest: the confirmation email shows **Manage
   or cancel**, the link opens the booking, and neither log line from above appears.

**Rotation.** Move the current pair to `VENUE_RESERVATION_MANAGE_TOKEN_PREVIOUS_KID` /
`_PREVIOUS_KEY_B64`, install a fresh current pair with a new kid, and apply the complete object as
above. Keep the previous pair for at least 24 hours: the email is sent about a minute after the
booking, and bookings made under the old key need it only until then. Links already sent keep
working after rotation because the booking stores the token's hash, not the key.

**Rotation does not revoke issued links.** If a key leaks, rotate it. Then treat already-issued
tokens as exposed: each remains valid for its booking until the booking is cancelled or completed.
Revoking them means rewriting those bookings' `guest_cancel_token_hash`, which is a separate,
reviewed production write.

Rollback restores the prior complete `AD_CONVERSION_TOKENS` object from its authoritative source.
Removing the fields is safe for bookings: new bookings fall back to random tokens and emails send
without the link.

### #1808 content-share switch reconciliation

The active `CONTENT_SHARE_V1_CREATE_ENABLED` direct name is not part of the pre-Sites 87-name
manifest. Reconcile it without a capacity exception in this exact order:

1. Deploy the exact merged `shared-card` revision containing `resolveRuntimeBoolean` while the
   direct name remains `true`. The older bundle has no content-share field, so compatibility
   fallback preserves creation.
2. Reconstruct the complete approved `MINGLA_RUNTIME_CONFIG_JSON` record, add
   `content_share_v1_create_enabled:true`, and validate it with the exact merged parser before
   replacing the bundle. Never patch an object recovered from Supabase metadata.
3. Prove one controlled content-share creation and read while both authorities exist.
4. Unset only `CONTENT_SHARE_V1_CREATE_ENABLED`; prove creation and read again, then require an
   exact names-only audit of 86 user-managed names.
5. Set the separately governed `OFFERING_INVITE_TOKEN_PEPPER`; the exact audit must then match
   the historical 87-name manifest. Issue #2830 subsequently adds the separately approved slot-88
   Sites envelope record. If the bundle-backed smoke fails before the unset, stop. If it
   fails immediately after the unset, restore only the direct flag and investigate; do not
   weaken the parser or bundle the pepper.

## Notification HMAC zero-row epoch

Historical recipient fingerprints must retain the exact HMAC material that created them. If the
current material is unavailable, do not infer recipients, rewrite fingerprints, expose a hash
oracle, or add a second reader. A replacement epoch is allowed only when one value-blind
transaction proves zero HMAC-backed notification deliveries in every queued, failed, claimed,
provider-accepted, or open-provider-window state and zero pending payout alert intents.

Generate at least 32 random bytes privately, persist the exact replacement immediately in the
approved secure master source and `AD_CONVERSION_TOKENS`, and keep the direct compatibility name
until one operator-only transactional email plus an identical retry proves exactly one provider
acceptance and one durable terminal row. After the direct name is removed, a third identical retry
must return the same durable provider identity with no additional provider request. Report only
counts and PASS/FAIL; never report the recipient, logical key, row/provider identity, fingerprint,
payload hash, value, digest, prefix, or length.

After the controlled row exists, rollback must keep the new epoch: repair the bundle from the
secure master source or restore the exact new value under the direct compatibility name. Never
restore an unavailable old value. Any dependent row before rotation, identity conflict,
acceptance ambiguity, duplicate provider request, or inability to restore the new value is an
immediate stop for manual review.

## Rollback order

Before a direct unset, rollback restores the prior bundle from its authoritative source; all
direct names remain available.

After a direct unset, restore that exact direct value from its authoritative secure source first,
verify the direct path, and only then restore or remove a bundle. Never remove a bundle while a
superseded direct name is absent, restore one field from another field's current value, or assume
equality. Notification HMAC replacement additionally requires the zero-row epoch protocol above.

## Audit commands

Offline target validation is safe and requires no credential:

```bash
node scripts/secrets/audit-supabase-secret-budget.mjs --manifest-only
node scripts/secrets/audit-function-secret-contract.mjs
node --test scripts/secrets/issue_1203_*.test.mjs
node --test scripts/secrets/issue_2241_*.test.mjs
node .github/scripts/strict-grep/issue-1203-secret-capacity.mjs --self-test
node .github/scripts/strict-grep/issue-1203-secret-capacity.mjs
node .github/scripts/strict-grep/issue-2241-secret-readiness.mjs --self-test
node .github/scripts/strict-grep/issue-2241-secret-readiness.mjs
```

Run the live audit through the scheduled/manual GitHub workflow. Do not run or paste raw
secret-list output in an incident channel. Audit failures expose only names and reasons.

## Recovery verification

For any recovery, confirm:

1. the manifest owner and backup acknowledge the source and intended environment;
2. the object validates without echoing and is below 48 KiB;
3. the replacement is set before any old name is removed;
4. every affected function reports the reviewed merged deployment identity;
5. role/rail/region/domain live-fire passes without money movement or live delivery unless
   separately approved;
6. redacted telemetry contains no bundle-invalid or fallback event after soak; and
7. the live names-only audit reports the expected count and exact manifest parity.

## Primary references

- [Supabase Edge Function limits](https://supabase.com/docs/guides/functions/limits)
- [Supabase Edge Function secrets and platform defaults](https://supabase.com/docs/guides/functions/secrets)
- [Supabase CLI secret management](https://supabase.com/docs/reference/cli/supabase-secrets)
- [Supabase Edge Function deployment](https://supabase.com/docs/guides/functions/deploy)
- [Stripe API key security and least privilege](https://docs.stripe.com/keys-best-practices)
- [Stripe API and restricted-key management](https://docs.stripe.com/keys)
