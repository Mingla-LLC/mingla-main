/**
 * #1615 RETURN implementor happy path: typed producers and native receiver.
 * FAILS-ON-REVERT: deleting the RETURN client wiring makes C1-C6 fail while
 * the independent server and tester suites remain unchanged.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const require = createRequire(import.meta.url);
const sharing = require(path.join(ROOT, 'packages/sharing'));

test('C1 reusable facts reject sender planning preference', () => {
  const result = sharing.validateShareFactsV1({
    schemaVersion: 1,
    kind: 'place',
    title: 'Public place',
    planningPreference: 'Saturday afternoon',
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors, ['unexpected_field:planningPreference']);
  assert.equal(sharing.formatPlanningPreference({ dayOfWeek: 'weekend', timeOfDay: 'afternoon', planningTimeframe: 'this month' }), 'one weekend afternoon this month');
});

test('C2 both adapters expose nullable S4 only when media exists', () => {
  for (const file of [
    'app-mobile/src/services/contentShareAdapter.ts',
    'mingla-business/src/services/contentShareAdapter.ts',
  ]) {
    const source = read(file);
    assert.match(source, /s4Url:\s*string\s*\|\s*null|string\|null/);
    assert.match(source, /media\s*===\s*null\s*\?\s*null|media==null\?null/);
  }
});

test('C3 consumer preview renders only the canonical prepared message lifecycle', () => {
  // [TEST-MOD-APPROVED #1719] The old test pinned the removed provider-grid
  // modal and its S4 preview. The app-wide share sheet now opens first, then
  // loads its compact summary and independently prepares external sharing.
  const source = read('app-mobile/src/components/share/UnifiedShareProvider.tsx');
  // [TEST-MOD-APPROVED #4265] recipients now load through one React Query
  // (`loadRecipients()` refetches it), so the call no longer threads a token;
  // the order — open first, then the share, then the list — is unchanged.
  assert.match(source, /setVisible\(true\)[\s\S]*loadShare\(nextInput, token\)[\s\S]*loadRecipients\(\)/);
  assert.match(source, /prepared\?\.media\?\.posterUrl/);
  assert.doesNotMatch(source, /generatePersonalizedMessage|personalizedMessage|star rating|Let me know if you're interested/);
  // [TEST-MOD-APPROVED #1615] Physical Samsung reason: the response-classified
  // downgrade minted a fresh long `/p` URL after V1 failed, producing false
  // success with no WhatsApp cover. New creation must remain V1-only.
  assert.doesNotMatch(source, /ENABLE_LEGACY_PRIVATE_SHARE_FALLBACK|EXPO_PUBLIC_ENABLE_LEGACY_SHARE_FALLBACK/);
  assert.doesNotMatch(read('app-mobile/src/services/contentShareAdapter.ts'), /isLegacyRollbackEligible|createSharedCard|legacy_shared_card/);
  assert.match(source, /Retry share/);
  assert.doesNotMatch(source, /WhatsApp|Instagram|Twitter|s4Url/);
  assert.match(source, /sharePreparedContent\(prepared\)/);
});

test('C4 receiver consumes exact sanitized place and curated discriminants', () => {
  // [TEST-MOD-APPROVED #1615] The prior assertion required `placeId` inside
  // public curated details, contradicting the binding no-private-ID response.
  const service = read('packages/sharing/index.d.ts');
  const route = read('app-mobile/app/s/[code].tsx');
  for (const field of ['directionsUrl', 'utcOffsetMinutes', 'stops', 'imageUrl']) {
    assert.ok(service.includes(field), field);
  }
  assert.doesNotMatch(service, /stops:\s*Array<\{[^}]*placeId/s);
  assert.match(read('app-mobile/src/services/contentShareAdapter.ts'), /publicDetails:\s*data\.publicDetails\s*\?\?\s*null/);
  assert.match(route, /details\?\.kind === 'place'/);
  assert.match(route, /details\?\.kind === 'curated'/);
  assert.match(route, /details\.stops\.map/);
  assert.match(route, /key=\{`\$\{stop\.title\}:\$\{index\}`\}/);
  assert.doesNotMatch(route, /stop\.placeId|savedCardId|placePoolId|profileId|source_reference/);
});

test('C5 content-share ignores raw referral while retaining exact code navigation', async () => {
  // [TEST-MOD-APPROVED #1615] The prior assertion required native to retain
  // content-share af_sub1, contradicting the binding that installed-direct
  // native stores only opaque {shortCode,version}; web/server attribution stays
  // private. Prove af_sub1 is absent from the destination and persistence path.
  const resolver = read('app-mobile/src/services/oneLinkResolver.ts');
  const dispatch = read('app-mobile/app/index.tsx');
  assert.match(resolver, /kind: 'content_share'; code: string }/);
  assert.doesNotMatch(resolver, /kind: 'content_share'; code: string; referralCode/);
  assert.match(resolver, /REFERRAL_CODE_RE\s*=\s*\/\^\[0-9A-Za-z\]/);
  assert.match(resolver, /sanitizeReferralCode\(data\.af_sub1\)/);
  const runtimeResolver = await import(pathToFileURL(path.join(ROOT, 'app-mobile/src/services/oneLinkResolver.ts')));
  const code = 'Aa0Bb1Cc2Dd3Ee4F';
  assert.deepEqual(
    runtimeResolver.resolveOneLinkDestination({
      deep_link_value: 'content_share',
      deep_link_sub1: code,
      af_sub1: 'REF-PRIVATE',
    }),
    { kind: 'content_share', code },
  );
  const route = read('app-mobile/app/s/[code].tsx');
  // [TEST-MOD-APPROVED #1615] The route and authenticated root now share one
  // exact opaque-state helper; the old assertion pinned a write-only literal.
  assert.match(route, /persistContentShareAttribution\(AsyncStorage, \{ shortCode: next\.shortCode, version: next\.version \}\)/);
  assert.match(read('app-mobile/src/services/contentShareAttribution.ts'), /@mingla_content_share_attribution/);
  assert.doesNotMatch(route, /\bref\b|@mingla_referral_code/);
  assert.doesNotMatch(dispatch, /const referralQuery|\?ref=/);
  const contentShareBranch = dispatch.match(/case 'content_share': \{([\s\S]*?)case 'share':/);
  assert.ok(contentShareBranch);
  assert.match(contentShareBranch[1], /const path = `\/s\/\$\{encodeURIComponent\(dest\.code\)\}`/);
  assert.doesNotMatch(contentShareBranch[1], /referralCode|persistValidatedReferralCode|@mingla_referral_code/);
  assert.doesNotMatch([route, dispatch].join('\n'), /content_share_attribution_v1|claimContentShareAttribution/);
});

test('C6 analytics use only observed success vocabulary plus typed failure', () => {
  // [TEST-MOD-APPROVED #1615] The prior assertion blessed invented
  // `share_link_destination` success after a promise resolution.
  const sources = [
    read('app-mobile/src/components/share/UnifiedShareProvider.tsx'),
    read('app-mobile/src/services/contentShareAdapter.ts'),
    read('app-mobile/app/s/[code].tsx'),
    read('mingla-business/src/components/ui/ShareModal.tsx'),
    read('mingla-business/src/components/ui/ShareModalContent.tsx'),
  ].join('\n');
  for (const event of ['share_link_ready', 'share_sheet_opened', 'share_sheet_returned', 'share_native_opened', 'share_destination_action', 'share_failure', 'failure_type']) {
    assert.ok(sources.includes(event), event);
  }
  assert.doesNotMatch(sources, /['"]share_link_open['"]|share_link_destination|share_link_failure|['"]af_share['"]|trackExperienceShared/);
});

test('C7 exact eight-kind message grammar, budgets, planning, and sender-note position execute', () => {
  const code = 'Aa0Bb1Cc2Dd3Ee4F';
  const url = `https://usemingla.com/s/${code}`;
  const fixtures = [
    [{ schemaVersion: 1, kind: 'place', title: 'Namu', category: 'Korean', area: 'Durham' }, `How about Namu in Durham? Korean.\n\n${url}`],
    [{ schemaVersion: 1, kind: 'curated', title: 'Saturday in Durham', stopCount: 3, area: 'Downtown', duration: '4 hours' }, `Saturday in Durham is a 3-stop plan around Downtown. 4 hours.\n\n${url}`],
    [{ schemaVersion: 1, kind: 'event', title: 'Jazz Night', localDate: 'Sat, Aug 8', localTime: '8 PM', venue: 'The Yard' }, `Jazz Night is Sat, Aug 8 at 8 PM at The Yard.\n\n${url}`],
    [{ schemaVersion: 1, kind: 'rsvp_event', title: 'Studio Supper', localDate: 'Aug 12', localTime: '7 PM', venue: 'North Star' }, `Want to join Studio Supper? Aug 12 at 7 PM at North Star.\n\n${url}`],
    [{ schemaVersion: 1, kind: 'trip', title: 'Blue Ridge Weekend', destination: 'Asheville', dateRange: 'Sep 4–6', duration: '3 days' }, `Blue Ridge Weekend runs Sep 4–6 in Asheville. 3 days.\n\n${url}`],
    [{ schemaVersion: 1, kind: 'experience', title: 'Clay Workshop', area: 'Raleigh', duration: '2 hours' }, `How about Clay Workshop in Raleigh? 2 hours.\n\n${url}`],
    [{ schemaVersion: 1, kind: 'venue', title: 'The Fruit', category: 'Arts venue', area: 'Durham' }, `Check out The Fruit in Durham. Arts venue.\n\n${url}`],
    [{ schemaVersion: 1, kind: 'brand', title: 'Bull City Nights', category: 'Events', area: 'Durham', upcomingPublicOfferingCount: 4 }, `See what Bull City Nights has coming up in Durham. 4 upcoming.\n\n${url}`],
  ];
  for (const [facts, expected] of fixtures) assert.equal(sharing.buildShareMessage(facts, { shortCode: code }), expected);
  assert.equal(
    sharing.buildShareMessage({ schemaVersion: 1, kind: 'place', title: 'Namu' }, { shortCode: code, planningPreference: { dayOfWeek: 'weekend', timeOfDay: 'afternoon', planningTimeframe: 'this month' } }),
    `How about Namu? Maybe one weekend afternoon this month.\n\n${url}`,
  );
  assert.equal(
    sharing.buildShareMessage(fixtures[0][0], { shortCode: code, senderNote: '\u202e Meet me there ' }),
    `From the sender: Meet me there\nHow about Namu in Durham? Korean.\n\n${url}`,
  );
});

test('C7b curated estimates have one visible disclosure and reject reversed ranges', () => {
  assert.equal(sharing.formatEstimate('$20–$40'), 'Estimated $20–$40');
  assert.equal(sharing.formatEstimate('Approx. $20–$40'), 'Approx. $20–$40');
  assert.equal(sharing.formatEstimate('Estimated $20–$40'), 'Estimated $20–$40');
  assert.equal(sharing.formatEstimate('$100.00-$0.00'), '');
  const facts = sharing.parseShareFactsV1({ schemaVersion: 1, kind: 'curated', title: 'Durham day', estimate: '$20–$40' });
  assert.equal(facts.estimate, 'Estimated $20–$40');
  assert.deepEqual(sharing.selectPreviewFacts(facts), ['Estimated $20–$40']);
  assert.match(sharing.buildShareMessage(facts, { shortCode: 'Aa0Bb1Cc2Dd3Ee4F' }), /Estimated \$20–\$40\./);
});

test('C8 native receiver is 4:5 and validates every external action', () => {
  const route = read('app-mobile/app/s/[code].tsx');
  assert.match(route, /hero:\s*\{[^}]*aspectRatio:\s*4\s*\/\s*5/);
  assert.match(route, /validatedPublicActionUrl[\s\S]*cleanHttpsUrl[\s\S]*digits\.length\s*<\s*7[\s\S]*digits\.length\s*>\s*15/);
  // #4261: outside links open inside Mingla. Validation still comes first, a
  // refused value returns before anything opens, and nothing here reaches the
  // system browser directly (the provider is the only caller of Linking.openURL).
  assert.match(route, /import \{ useOpenInMingla \} from '\.\.\/\.\.\/src\/components\/InAppBrowserProvider'/);
  assert.match(route, /const \{ open: openInMingla \} = useOpenInMingla\(\)/);
  assert.match(route, /const url = validatedPublicActionUrl\(kind, value\);\s*if \(url === null\) \{[^}]*\{[^}]*\}\);\s*return;\s*\}[\s\S]*openInMingla\(url, label\)/);
  assert.doesNotMatch(route, /Linking\.openURL/);
  assert.match(route, /share\.media\s*===\s*null\s*\?\s*null\s*:\s*buildSharePortraitUrl\(share\.shortCode, share\.version\)/);
  assert.match(route, /share_destination_action[\s\S]*short_code:\s*share\.shortCode[\s\S]*outcome:\s*'pressed'[\s\S]*openInMingla\(url, label\)/);
});

test('C9 Business retains the full binding state machine and exact portrait preview', () => {
  // [TEST-MOD-APPROVED #1719] The old test required the superseded S4/provider
  // preview state machine. Business now has a compact summary plus native
  // Share/Copy and web Share/Copy/QR with explicit loading and retry states.
  // [TEST-MOD-APPROVED #1719] The budget-safe wrapper and deferred sheet are
  // one runtime surface; inspect both without weakening the state contract.
  const source = read('mingla-business/src/components/ui/ShareModal.tsx') +
    read('mingla-business/src/components/ui/ShareModalContent.tsx');
  for (const state of ['prepared', 'failed', 'busy', 'copied', 'showQr', 'posterFailed']) assert.ok(source.includes(state), state);
  assert.match(source, /prepared\?\.media\?\.posterUrl/);
  // [TEST-MOD-APPROVED #3988] The effective share target is either the fully
  // prepared preview or the validated canonical fallback. QR must bind to that
  // same target so a transient preview failure does not recreate the broken,
  // empty share sheet while still never inventing a URL.
  assert.match(source, /QRCode value=\{shareTarget\.url\}/);
  assert.match(source, /Couldn't prepare this share/);
  assert.doesNotMatch(source, /shareAsync\(/);
});

test('C10 Android adapters put the canonical URL in message exactly once', () => {
  const consumer = read('app-mobile/src/services/contentShareAdapter.ts');
  const businessTransport = read('mingla-business/src/utils/sharePublicUrl.ts');
  // [TEST-MOD-APPROVED #3187] The old pin was `Share.share({title,message:prepared.message})`
  // on Android — the server text, which carries the /s/ interstitial link. That
  // is the Android half of the #3187 defect: changing only the URL field leaves
  // Android sharing the interstitial. The one transport now shares the DERIVED
  // text (server text with only the link replaced), and puts the URL in it.
  assert.match(consumer, /message: prepared\.shareMessage/);
  assert.match(consumer, /Platform\.OS === 'android'\) \{ await Share\.share\(\{ title: input\.title, message: input\.message\.includes\(input\.url\) \? input\.message : message \}\)/);
  assert.match(businessTransport, /stripUrlFromBody[\s\S]*buildAndroidPublicShareMessage[\s\S]*body\.includes\(url\)\s*\?\s*body\s*:\s*`\$\{body\}\\n\$\{url\}`/);
  const message = sharing.buildShareMessage({ schemaVersion: 1, kind: 'place', title: 'Namu' }, { shortCode: 'Aa0Bb1Cc2Dd3Ee4F' });
  assert.equal((message.match(/https:\/\/usemingla\.com\/s\/Aa0Bb1Cc2Dd3Ee4F/g) ?? []).length, 1);
});

test('C11 enabled V1 failures never mint a fresh legacy /p share', () => {
  // [TEST-MOD-APPROVED #1615] Physical Samsung reason: C11 formerly blessed
  // the exact 503 → new `/p` downgrade that surfaced stale artwork and no chat
  // preview. Historical `/p` reads remain; new producer fallback is forbidden.
  const adapter = read('app-mobile/src/services/contentShareAdapter.ts');
  // [TEST-MOD-APPROVED #2589] The PROPERTY here is "a V1 failure never mints a
  // fresh legacy /p share" — carried by the `doesNotMatch` below, which is
  // UNCHANGED and still passes. The `match` this replaces pinned the exact throw
  // EXPRESSION, `throw new Error(error?.message || 'share_create_failed')`. #2589
  // had to change that expression: three unrelated server outcomes (404 for an
  // unpublished offering, 401 signed-out, 503 outage) were arriving at the sheet
  // as one string beside a Retry that could not help two of them, so the throw
  // now carries a typed reason. The replacement pins MORE of the property than
  // the literal did: the success branch is unchanged, EVERY other path still
  // throws, and the reason is derived only for copy — never to select a fallback
  // producer, which is what the original was guarding against.
  assert.match(adapter, /if \(!error && data\?\.shortCode && data\?\.facts\) return \{ contract: 'content_share_v1' as const, data \};/);
  // [TEST-MOD-APPROVED #4832] the typed throw moved into one `shareFailure(reason)`
  // helper (B1 widened the reasons; B3 adds a timeout). Every failure still throws.
  assert.match(adapter, /const shareFailure = \(reason: ShareFailureReason\): Error =>\s*Object\.assign\(new Error\(`\$\{SHARE_FAILURE_PREFIX\}\$\{reason\}`\), \{ reason \}\);/);
  assert.doesNotMatch(adapter, /createSharedCard|prepareLegacyPublicFields|legacy_shared_card|usemingla\.com\/p\//);
});

test('C12 every v1 failure, including retryable and transport failures, stays visible for retry', () => {
  // [TEST-MOD-APPROVED #1615] Physical Samsung reason: transport, 408/425/429,
  // and 5xx were incorrectly classified as permission to mint `/p`; the
  // amended contract makes all of them fail visibly in the same V1 path.
  const adapter = read('app-mobile/src/services/contentShareAdapter.ts');
  // [TEST-MOD-APPROVED #4832] a transport failure is now named (`FunctionsFetchError` → `network`)
  // so the sheet can say "You're offline"; it still throws visibly and stays retryable.
  assert.doesNotMatch(adapter, /response\?\.status|FunctionsRelayError|RETRYABLE_STATUS/);
  // [TEST-MOD-APPROVED #2589] Same two shape pins, same surviving property.
  //
  // (a) The exact throw expression became a typed throw — see C11. Every failure
  //     still throws; none is reclassified into a fallback.
  // (b) `setPrepError(true)` was a BOOLEAN: it could record THAT preparation
  //     failed but never WHY, which is precisely why one runtime screenshot got
  //     attributed to the wrong cause during #2589's investigation. It is now a
  //     reason. THE GUARANTEE THIS TEST NAMES IS UNCHANGED AND IS ASSERTED
  //     HARDER: every failure this test enumerates — transport, 408/425/429, and
  //     5xx — maps to `unavailable` or `unknown`, and BOTH are in the retryable
  //     set, so all of them still fail visibly WITH a Retry. The only two causes
  //     that lost Retry are 401 and 404, which this test does not name and where
  //     a second attempt provably cannot succeed; each of those now states what
  //     the organiser must actually do instead.
  // [TEST-MOD-APPROVED #4832] the typed throw moved into one `shareFailure(reason)`
  // helper (B1 widened the reasons; B3 adds a timeout). Every failure still throws.
  assert.match(adapter, /const shareFailure = \(reason: ShareFailureReason\): Error =>\s*Object\.assign\(new Error\(`\$\{SHARE_FAILURE_PREFIX\}\$\{reason\}`\), \{ reason \}\);/);
  const provider = read('app-mobile/src/components/share/UnifiedShareProvider.tsx');
  assert.match(provider, /setPrepFailure\(reason\)[\s\S]*Retry share/);
  // [TEST-MOD-APPROVED #4832] timeout and network joined the retryable set; 400/429 are final.
  assert.match(provider, /RETRYABLE_SHARE_FAILURES = new Set<ShareFailureReason>\(\['unavailable', 'timeout', 'network', 'unknown'\]\)/);
  assert.match(provider, /RETRYABLE_SHARE_FAILURES\.has\(prepFailure\)[\s\S]*Retry share/);
});

test('C13 opaque installed-direct state activates once after identity and malformed state fails closed', async () => {
  const attribution = await import(pathToFileURL(path.join(ROOT, 'app-mobile/src/services/contentShareAttribution.ts')));
  const values = new Map();
  const storage = {
    async getItem(key) { return values.get(key) ?? null; },
    async setItem(key, value) { values.set(key, value); },
    async removeItem(key) { values.delete(key); },
  };
  const events = [];
  const capture = (event, properties) => events.push({ event, properties });
  const state = { shortCode: 'Aa0Bb1Cc2Dd3Ee4F', version: 7 };

  // Signed-out open writes only opaque state; later authenticated consumption
  // emits the approved event and deletes before a second attempt can fire.
  assert.equal(await attribution.persistContentShareAttribution(storage, state), true);
  assert.equal(events.length, 0);
  assert.equal(await attribution.consumeContentShareAttributionAfterIdentity(storage, capture), 'consumed');
  assert.equal(values.has(attribution.CONTENT_SHARE_ATTRIBUTION_KEY), false);
  assert.deepEqual(events, [{ event: 'share_native_opened', properties: {
    short_code: state.shortCode,
    version: 7,
    recipient_app: 'consumer',
    recipient_surface: 'native_content_share',
    outcome: 'identified_activation',
  } }]);
  assert.equal(await attribution.consumeContentShareAttributionAfterIdentity(storage, capture), 'empty');
  assert.equal(events.length, 1);

  // Already-identified roots subscribe for a later /s write. Its existing
  // resolved event remains separate and valid; this adds no new event name.
  let identifiedConsume;
  const unsubscribe = attribution.subscribeContentShareAttributionWrites(() => {
    identifiedConsume = attribution.consumeContentShareAttributionAfterIdentity(storage, capture);
  });
  await attribution.persistContentShareAttribution(storage, { ...state, version: 8 });
  assert.ok(identifiedConsume);
  assert.equal(await identifiedConsume, 'consumed');
  unsubscribe();
  assert.equal(events.length, 2);
  const route = read('app-mobile/app/s/[code].tsx');
  assert.match(route, /share_native_opened[\s\S]*outcome: 'resolved'/);

  values.set(attribution.CONTENT_SHARE_ATTRIBUTION_KEY, JSON.stringify({ ...state, version: 9, referralCode: 'RAW-REF' }));
  assert.equal(await attribution.consumeContentShareAttributionAfterIdentity(storage, capture), 'malformed');
  assert.equal(values.has(attribution.CONTENT_SHARE_ATTRIBUTION_KEY), false);
  assert.equal(events.length, 2);
  const root = read('app-mobile/app/index.tsx');
  assert.match(root, /mixpanelService\.trackLogin[\s\S]*consumeContentShareAttributionAfterIdentity\(AsyncStorage/);
  assert.doesNotMatch(read('app-mobile/src/services/contentShareAttribution.ts'), /referral|reward|claim/i);
});
