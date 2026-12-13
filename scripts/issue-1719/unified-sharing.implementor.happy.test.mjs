/**
 * #1719 implementor happy-path oracle.
 * FAILS-ON-REVERT: provider routing, immutable server message, atomic delivery,
 * poster triplets, or Business platform split each have an independent pin.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { assertCoverWriterInventory, scanCoverWriters } from './cover-poster-writer-gate.mjs';

const ROOT = process.env.ISSUE_1719_ROOT
  ? path.resolve(process.env.ISSUE_1719_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const readBusinessShareModal = () => [
  read('mingla-business/src/components/ui/ShareModal.tsx'),
  read('mingla-business/src/components/ui/ShareModalContent.tsx'),
].join('\n');
const require = createRequire(import.meta.url);
const sharing = require(path.join(ROOT, 'packages/sharing'));

const factsByKind = {
  place: { schemaVersion:1,kind:'place',title:'Yonder Coffee',category:'Coffee shop',area:'Durham',rating:4.6,route:{placeId:'ChIJ-test'} },
  curated: { schemaVersion:1,kind:'curated',title:'Durham afternoon',stopCount:3,area:'Durham',duration:'3 hours' },
  event: { schemaVersion:1,kind:'event',title:'Jazz night',localDate:'Aug 20',localTime:'7 PM',venue:'The Room',route:{eventSlug:'jazz'} },
  rsvp_event: { schemaVersion:1,kind:'rsvp_event',title:'Rooftop mixer',localDate:'Aug 21',venue:'The Roof',route:{eventSlug:'mixer'} },
  trip: { schemaVersion:1,kind:'trip',title:'Blue Ridge weekend',destination:'Asheville',dateRange:'Aug 22–24',route:{eventSlug:'ridge'} },
  experience: { schemaVersion:1,kind:'experience',title:'Pottery class',area:'Durham',nextDate:'Aug 23',route:{eventSlug:'pottery'} },
  venue: { schemaVersion:1,kind:'venue',title:'The Patio',category:'Bar',area:'Durham',route:{brandSlug:'patio',venueSlug:'durham'} },
  brand: { schemaVersion:1,kind:'brand',title:'Bull City Events',category:'Events',area:'Durham',upcomingPublicOfferingCount:2,route:{brandSlug:'bull-city'} },
};

test('H1 all eight kinds produce concise truthful text with exactly one short link', () => {
  for (const [kind, facts] of Object.entries(factsByKind)) {
    const message = sharing.buildShareMessage(facts, { shortCode:'Aa0Bb1Cc2Dd3Ee4F', channel:'generic' });
    assert.equal((message.match(/https:\/\/usemingla\.com\/s\/Aa0Bb1Cc2Dd3Ee4F/g) ?? []).length, 1, kind);
    assert.doesNotMatch(message, /\/p\/|app\.appsflyersdk\.com|business\.usemingla\.com/, kind);
    assert.match(message, new RegExp(facts.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), kind);
  }
});

test('H2 the 120-grapheme law preserves emoji families, flags, modifiers and combining marks', () => {
  const clusters = ['👨‍👩‍👧‍👦', '🇧🇪', '👍🏿', 'e\u0301'];
  assert.equal(sharing.segmentGraphemes(clusters.join('')).length, 4);
  const exact = clusters[0].repeat(117) + clusters.slice(1).join('');
  assert.equal(sharing.normalizeContentShareNote(exact).graphemeCount, 120);
  const clipped = sharing.normalizeContentShareNote(exact + 'x');
  assert.equal(clipped.graphemeCount, 120);
  assert.equal(clipped.note, exact.normalize('NFC'));
});

// [TEST-MOD-APPROVED #4265] Written reason: #4265 moved people and chats into
// React Query (one cache per user, refreshed on open), so loadRecipients no
// longer takes the open token, and the per-row second line ("Friend · chat
// starts when sent") is now computed once per fetch in shareRecipientsModel.ts.
// The behaviour pinned here is unchanged: the sheet opens first, then both
// loads start, independently.
test('H3 Consumer opens synchronously and keeps preparation and recipients independent', () => {
  const provider = read('app-mobile/src/components/share/UnifiedShareProvider.tsx');
  const model = read('app-mobile/src/components/share/shareRecipientsModel.ts');
  const open = provider.slice(provider.indexOf('const openContentShare'), provider.indexOf('useEffect(() => { registerContentShareHandler'));
  assert.ok(open.indexOf('setVisible(true)') < open.indexOf('loadShare(nextInput, token)'));
  assert.ok(open.indexOf('setVisible(true)') < open.indexOf('loadRecipients()'));
  assert.ok(open.indexOf('loadRecipients()') > -1);
  assert.match(provider, /Share elsewhere[\s\S]*Send in Mingla/);
  assert.match(model, /Friend · chat starts when sent/);
  assert.match(provider, /Couldn't send yet\. Nothing was duplicated\./);
  assert.doesNotMatch(provider, /WhatsApp|Instagram|Twitter|Copy message|s4Url/);
});

test('H4 one immutable server message feeds external and degraded internal delivery', () => {
  const migration = read('supabase/migrations/20270227001719_issue_1719_unified_content_sharing.sql');
  const edge = read('supabase/functions/_shared/contentShareService.ts');
  const consumer = read('app-mobile/src/services/contentShareAdapter.ts');
  const business = read('mingla-business/src/services/contentShareAdapter.ts');
  assert.match(migration, /content_share_versions ADD COLUMN IF NOT EXISTS message_text/);
  assert.match(migration, /v_content:=concat_ws\([\s\S]*v_version\.message_text/);
  assert.match(migration, /resolve_content_share_message[\s\S]*SELECT v\.message_text/);
  assert.match(edge, /resolve_content_share_message/);
  assert.match(consumer, /message:\s*data\.message/);
  assert.match(business, /message:\s*data\.message/);
  assert.doesNotMatch(consumer + business, /buildShareMessage\s*\(/);
});

test('H5 delivery is authenticated, commit-only, atomic per target and idempotent under concurrency', () => {
  const sql = read('supabase/migrations/20270227001719_issue_1719_unified_content_sharing.sql');
  const service = read('app-mobile/src/services/contentShareDeliveryService.ts');
  assert.match(sql, /v_sender uuid := auth\.uid\(\)/);
  assert.match(sql, /pg_advisory_xact_lock\(hashtextextended\(v_sender::text\|\|':'\|\|p_operation_id/);
  assert.match(sql, /CONSTRAINT content_share_message_deliveries_idempotency UNIQUE/);
  assert.ok(sql.indexOf('SELECT * INTO v_existing') > sql.indexOf('pg_advisory_xact_lock'));
  assert.match(sql, /idempotency_identity_mismatch/);
  assert.match(sql, /blocked_users/);
  assert.match(sql, /can_insert_message_into_conversation/);
  assert.match(service, /beginContentShareOperation/);
  assert.match(service, /p_sender_note_grapheme_count: note\.graphemeCount/);
});

test('H6 every production cover writer discovered by rule carries a stable poster', () => {
  assert.deepEqual(assertCoverWriterInventory(scanCoverWriters(ROOT)), { violations: 0 });
  const picker = read('mingla-business/src/components/ui/CoverPicker.tsx');
  const eventWriter = read('mingla-business/src/services/eventCoverMediaService.ts');
  assert.match(picker, /extractCoverGifPoster/);
  assert.match(picker, /processedPosterUrl/);
  assert.match(eventWriter, /stablePosterUrl === null[\s\S]*fallback image is missing or invalid/);
  assert.match(eventWriter, /data\.cover_media_poster_url !== stablePosterUrl/);
  const migration = read('supabase/migrations/20270227001719_issue_1719_unified_content_sharing.sql');
  assert.match(migration, /assert_cover_media_triplet/);
  assert.match(migration, /biz_create_venue_listing[\s\S]*p_cover_media_poster_url/);
  assert.match(migration, /CASE WHEN v_type='image' THEN v_url END/);
  assert.match(migration, /v_has_cover:=p_payload \? 'cover'[\s\S]*UPDATE public\.events SET cover_media_poster_url=v_poster/);
  assert.match(migration, /biz_create_venue_brand_authoring[\s\S]*venue_creation_moved:update_app/);
});

test('H7 Mingla chat uses a static rich card and opens the exact immutable share', () => {
  const bubble = read('app-mobile/src/components/chat/MessageBubble.tsx');
  const messages = read('app-mobile/src/services/messagingService.ts');
  const surface = bubble.slice(bubble.indexOf('if (isContentShareCardPayload(payload))'), bubble.indexOf('// ORCH-0908: defensive legacy-payload'));
  assert.match(messages, /contract: 'content_share_card_v1'/);
  assert.match(surface, /contentSharePoster/);
  assert.match(surface, /GIF' : 'Video'/);
  assert.doesNotMatch(surface, /VideoView|expo-video|autoPlay|shouldPlay|play-circle/);
  assert.match(read('app-mobile/src/components/MessageInterface.tsx'), /router\.push\(`\/s\/\$\{payload\.shareCode\}`/);
});

test('H8 Business is native Share/Copy and web Share/Copy/QR without provider buttons', () => {
  const modal = readBusinessShareModal();
  assert.match(modal, /canWebShare\(\)/);
  assert.match(modal, /Platform\.OS === 'web'/);
  // [TEST-MOD-APPROVED #3988] A validated canonical fallback is now the
  // effective target after retryable preview preparation failures. Every
  // external action must use that same target so Share, Copy, and QR agree.
  assert.match(modal, /const shareTarget = prepared[\s\S]*: fallback/);
  assert.match(modal, /copyPublicUrl\(shareTarget\.url\)/);
  assert.match(modal, /QRCode value=\{shareTarget\.url\}/);
  assert.match(modal, /Preview unavailable\. You can still share this link\./);
  assert.doesNotMatch(modal, /WhatsApp|Twitter|Instagram|Copy message|raw URL/);
});

test('H9 Consumer and Business ship the same new runtime version', () => {
  const consumer = JSON.parse(read('app-mobile/app.json')).expo.version;
  const business = JSON.parse(read('mingla-business/app.json')).expo.version;
  assert.equal(consumer, business);
  // #2425 — 1.1.5 is the historical release marker for this suite. Later
  // unified trains remain valid when both apps carry the same stable SemVer.
  if (consumer !== '1.1.5') {
    assert.match(consumer, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
    return;
  }
  assert.equal(consumer, '1.1.5');
});

test('H10 delivery rejects revoked and deleted links at the mutation boundary', () => {
  const migration = read('supabase/migrations/20270227001719_issue_1719_unified_content_sharing.sql');
  const send = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION public.send_content_share_message'),
    migration.indexOf('REVOKE ALL ON FUNCTION public.send_content_share_message'),
  );
  assert.match(send, /v_link\.revoked_at IS NOT NULL/);
  assert.match(send, /v_link\.deleted_at IS NOT NULL/);
  assert.match(send, /RAISE EXCEPTION 'share_unavailable'/);
});

test('H11 restored operations reconcile exact live targets and zero-target sends cannot succeed', () => {
  const service = read('app-mobile/src/services/contentShareDeliveryService.ts');
  const provider = read('app-mobile/src/components/share/UnifiedShareProvider.tsx');
  assert.match(service, /reconcileContentShareOperation/);
  assert.match(service, /recipient\?\.targetKind === target\.targetKind && recipient\.targetId === target\.targetId/);
  assert.match(service, /if \(input\.recipients\.length === 0\) throw new Error\('no_available_recipients'\)/);
  // [TEST-MOD-APPROVED #4832] C7: the operation loads once the link exists and is
  // reconciled only when the live recipients are also present.
  assert.match(provider, /if \(!restoredOperation \|\| !recipientsReady\) return/);
  assert.match(provider, /reconcileContentShareOperation\(restoredOperation, recipients\)/);
  assert.match(provider, /reconciled\.targets\.filter\(\(target\) => target\.state !== 'sent'\)/);
  const send = provider.slice(provider.indexOf('const send = useCallback'), provider.indexOf('const finishSuccess'));
  assert.ok(send.indexOf('if (targets.length === 0)') < send.indexOf('sendContentShareToRecipients'));
  assert.ok(send.indexOf("setOutcome({ kind: 'success'") > send.indexOf('sendContentShareToRecipients'));
});

// [TEST-MOD-APPROVED #1719] Written reason: approved physical-device amendment
// 5230185417 makes external preview readiness an honest independent state. The
// prior assertion that the external section never reads offline state is now
// wrong: native Share must disable while offline, while Copy and in-Mingla work
// remain independent once the canonical link exists.
// [TEST-MOD-APPROVED #4265] Written reason: #4265 stops the app-root provider
// re-rendering on every connectivity change: NetInfo is now subscribed only
// while the sheet is open (NetInfo.addEventListener inside a visible-gated
// effect) instead of useNetInfo() at the root. The offline rule is unchanged.
test('H12 offline mode keeps Copy/internal independent while fail-closing unready native Share', () => {
  const provider = read('app-mobile/src/components/share/UnifiedShareProvider.tsx');
  assert.match(provider, /if \(!visible\) return undefined;\s*return NetInfo\.addEventListener\(/);
  assert.match(provider, /isConnected === false \|\| state\.isInternetReachable === false/);
  assert.match(provider, /You're offline\. Reconnect to send in Mingla\./);
  // #4656: Send also stays disabled while the note counter has no segmenter (noteState.unavailable).
  // [TEST-MOD-APPROVED #4832] the Send rule is one named value; the action row
  // moved above the name switch (compact design). Offline readiness is still set.
  assert.match(provider, /const sendDisabled = !prepared \|\| selected\.size === 0 \|\| sending \|\| isOffline \|\| noteState\.unavailable;/);
  assert.match(provider, /disabled=\{sendDisabled\}/);
  const external = provider.slice(provider.indexOf('<View style={styles.actionRow}>'), provider.indexOf('{externalError ?'));
  assert.match(provider, /setReadiness\('offline'\)/);
  assert.match(external, /disabled=\{!shareReady \|\| sending\}/);
  assert.match(external, /disabled=\{!prepared \|\| sending\}[\s\S]*copyLink/);
  assert.doesNotMatch(provider, /cached.*(?:shortCode|canonicalUrl)|fabricat/i);
});

test('H13 Business web traps focus, closes on idle Escape, returns focus, and preserves exact actions', () => {
  const modal = readBusinessShareModal();
  const dialogStart = modal.indexOf('<View ref={dialogRef}');
  const dialogOpenTag = modal.slice(dialogStart, modal.indexOf('>', dialogStart) + 1);
  assert.match(modal, /const invokingControl = documentValue\.activeElement/);
  assert.match(modal, /event\.key === 'Escape' && !busyRef\.current/);
  assert.match(modal, /event\.key !== 'Tab'/);
  assert.match(modal, /last\.focus\?\.\(\)/);
  assert.match(modal, /invokingControl\?\.focus\?\.\(\)/);
  assert.match(modal, /canWebShare\(\) \? <Pressable/);
  assert.match(modal, /copyPublicUrl\(shareTarget\.url\)/);
  assert.match(modal, /QRCode value=\{shareTarget\.url\}/);
  assert.match(modal, /accessibilityViewIsModal/);
  assert.match(dialogOpenTag, /role=\{Platform\.OS === 'web' \? 'dialog' : undefined\}/);
  assert.match(dialogOpenTag, /aria-modal=\{Platform\.OS === 'web' \? true : undefined\}/);
  assert.doesNotMatch(dialogOpenTag, /\saccessible(?:\s|=)/);
});

test('H14 summaries honor status-first hierarchy and Consumer search has an icon', () => {
  const consumer = read('app-mobile/src/components/share/UnifiedShareProvider.tsx');
  const business = readBusinessShareModal();
  // [TEST-MOD-APPROVED #4832] Consumer's header + summary merged into one
  // preview row: kind/status line, then a one-line title, then one fact line.
  const preview = consumer.slice(consumer.indexOf('<View style={styles.previewRow}>'), consumer.indexOf('accessibilityLabel="Close share"'));
  assert.ok(preview.indexOf('kindLine') < preview.indexOf('style={styles.title}'));
  assert.ok(preview.indexOf('style={styles.title}') < preview.lastIndexOf('factsLine'));
  assert.match(consumer, /const kindLine = prepared\s*\?\s*`\$\{shareKindLabel\(prepared\.kind\)\}\$\{statusLabel/);
  for (const source of [business]) {
    const summary = source.slice(source.indexOf('<View style={styles.summary}>'), source.indexOf('</View>\n      {prep', source.indexOf('<View style={styles.summary}>')));
    const title = summary.indexOf('numberOfLines={2} style={styles.title}');
    assert.ok(summary.indexOf('status') < title);
    assert.ok(title < summary.lastIndexOf('facts'));
    assert.match(summary, /numberOfLines=\{2\}/);
  }
  assert.match(consumer, /<Icon name="search-outline"/);
  assert.match(consumer, /accessibilityLabel="Search people and chats"/);
});

test('H15 telemetry failures are isolated and preparation/poster timings are complete', () => {
  const consumerAdapter = read('app-mobile/src/services/contentShareAdapter.ts');
  const businessAdapter = read('mingla-business/src/services/contentShareAdapter.ts');
  const consumer = read('app-mobile/src/components/share/UnifiedShareProvider.tsx');
  const business = readBusinessShareModal();
  assert.match(consumerAdapter, /try \{ mixpanelService\.track/);
  assert.match(consumerAdapter, /try \{ logAppsFlyerEvent/);
  assert.match(businessAdapter, /try\{postHogService\.capture/);
  assert.match(businessAdapter, /try\{captureWeb/);
  assert.match(businessAdapter, /try\{logAppsFlyerEvent/);
  assert.match(business, /share_link_ready'[\s\S]*result_class: 'ready'[\s\S]*duration_ms/);
  assert.match(business, /failure_type: 'prepare'[\s\S]*result_class: 'failed'[\s\S]*duration_ms/);
  for (const source of [consumer, business]) {
    assert.match(source, /share_poster_result'[\s\S]*result_class: 'ready'[\s\S]*duration_ms/);
    assert.match(source, /share_poster_result'[\s\S]*result_class: 'failed'[\s\S]*duration_ms/);
  }
});

test('H16 safe-area, accessibility-size, and recipient-state contracts are explicit', () => {
  const consumer = read('app-mobile/src/components/share/UnifiedShareProvider.tsx');
  const business = readBusinessShareModal();
  const businessSheet = read('mingla-business/src/components/ui/SheetMobile.tsx');
  assert.match(consumer, /paddingBottom: Math\.max\(insets\.bottom, 12\)/);
  // [TEST-MOD-APPROVED #4420] spacing.lg retired; space[6] is the same 24.
  // The resting pad is still space[6] + bottomInset; #4420 lets a keyboard-open
  // sheet swap in its keyboard pad, so the safe-area arm sits after a ternary.
  assert.match(businessSheet, /paddingBottom: [^,}\n]*space\[6\] \+ bottomInset/);
  // [TEST-MOD-APPROVED #1719] Written reason: the second orchestrator review restored the binding
  // 92px/64×72 compact geometry and responsive `Share {title}` header, so the prior plain-Share
  // assertions were wrong at standard text sizes and must now pin both standard and accessibility modes.
  // [TEST-MOD-APPROVED #4832] Consumer follows the approved compact design: a
  // 64pt preview row (56pt thumb) whose one-line title is the a11y heading.
  assert.match(business, /const shareHeading = shareTarget && fontScale < 1\.4 \? `Share \$\{shareTarget\.title\}` : 'Share'/);
  assert.match(consumer, /previewRow:\{minHeight:64/);
  assert.match(consumer, /poster:\{width:56,height:56/);
  assert.match(consumer, /posterSkeleton:\{width:56,height:56/);
  for (const source of [business]) {
    const heading = source.match(/<Text\b[^>]*>\{shareHeading\}<\/Text>/)?.[0] ?? '';
    assert.notEqual(heading, '', 'the dynamic share heading Text is missing');
    assert.match(heading, /numberOfLines=\{1\}/);
    assert.match(heading, /ellipsizeMode="tail"/);
    assert.match(heading, /style=\{styles\.heading\}/);
    assert.match(source, /summary:\{minHeight:92/);
    assert.match(source, /posterWrap:\{width:64,height:72/);
    assert.match(source, /poster:\{width:64,height:72/);
    assert.match(source, /posterSkeleton:\{width:64,height:72/);
    assert.doesNotMatch(source, /summary:\{minHeight:104|poster(?:Wrap|Skeleton)?:\{width:64,height:80/);
  }
  const consumerHeading = consumer.match(/<Text ref=\{shareHeadingRef\}[^>]*>/)?.[0] ?? '';
  assert.match(consumerHeading, /numberOfLines=\{1\}/);
  assert.match(consumerHeading, /ellipsizeMode="tail"/);
  assert.match(consumer, /const shareHeadingRef = useRef<Text \| null>\(null\)/);
  assert.match(consumerHeading, /ref=\{shareHeadingRef\}/);
  assert.match(consumerHeading, /accessibilityRole="header"/);
  const consumerNativeShow = consumer.slice(
    consumer.indexOf('const handleNativeShow'),
    consumer.indexOf('const handleNativeDismiss'),
  );
  assert.match(consumerNativeShow, /findNodeHandle\(shareHeadingRef\.current\)/);
  assert.match(consumerNativeShow, /AccessibilityInfo\.setAccessibilityFocus\(headingNode\)/);
  assert.ok(
    consumerNativeShow.indexOf('AccessibilityInfo.setAccessibilityFocus(headingNode)') <
      consumerNativeShow.indexOf('attempt.presented.resolve()'),
    'Consumer focus must move into the heading before presentation completes',
  );
  assert.match(consumer, /posterFallback:\{width:56,height:56/);
  assert.match(business, /noCover:\{width:64,height:72/);
  assert.match(business, /useColorScheme\(\) === 'dark'/);
  assert.match(business, /createStyles\(dark\)/);
  // [TEST-MOD-APPROVED #4420] the light/dark pairs come from the Graphite
  // tokens (dark chrome / on-paper roles) instead of literals.
  assert.match(business, /const surface = dark \? color\.card : color\.paperEnd;/);
  assert.match(business, /const primary = dark \? color\.text1 : color\.ink;/);
  assert.match(business, /const error = dark \? color\.errorText : color\.onPaper\.danger;/);
  assert.match(consumer, /accessibilityLabel=\{`\$\{recipient\.displayName\}\. \$\{stateLabel\}`\}/);
  assert.match(consumer, /accessibilityState=\{\{ checked: active, disabled: sent \|\| sending \}\}/);
  assert.match(consumer, /disabled=\{sent \|\| sending\}/);
});

test('H17 one shared compact-fact selector gives status precedence for all eight kinds', () => {
  const duplicateFieldByKind = {
    place: { category:'Sold out' },
    curated: { duration:'Sold out' },
    event: { availability:'Sold out' },
    rsvp_event: { availability:'Sold out' },
    trip: { duration:'Sold out' },
    experience: { availability:'Sold out' },
    venue: { category:'Sold out' },
    brand: { category:'Sold out' },
  };
  for (const [kind, facts] of Object.entries(factsByKind)) {
    const statusFacts = { ...facts, status:'sold_out', ...duplicateFieldByKind[kind] };
    assert.equal(sharing.statusLabel(statusFacts.status), 'Sold out', kind);
    assert.equal(sharing.selectCompactPreviewFacts(statusFacts, 4).includes('Sold out'), false, kind);
  }
  for (const relative of [
    'app-mobile/src/components/share/UnifiedShareProvider.tsx',
    'app-mobile/src/components/chat/MessageBubble.tsx',
    'mingla-business/src/components/ui/ShareModal.tsx',
  ]) {
    const source = relative.endsWith('mingla-business/src/components/ui/ShareModal.tsx')
      ? readBusinessShareModal()
      : read(relative);
    assert.match(source, /selectCompactPreviewFacts/);
    assert.doesNotMatch(source, /selectPreviewFacts/);
  }
});

test('H18 headings are truly centered, Business owns its panel theme, and visible actions expose button roles', () => {
  const consumer = read('app-mobile/src/components/share/UnifiedShareProvider.tsx');
  const business = readBusinessShareModal();
  // [TEST-MOD-APPROVED #4832] Consumer's centred header became the compact
  // preview row; its close target is still 44pt with a 30pt circle.
  assert.match(consumer, /closeTarget:\{width:44,height:44/);
  assert.match(consumer, /closeCircle:\{width:30,height:30/);
  for (const source of [business]) {
    assert.match(source, /header:\{minHeight:60,alignItems:'center',justifyContent:'center',paddingHorizontal:60/);
    assert.match(source, /heading:\{width:'100%'[^}]*textAlign:'center'/);
    assert.match(source, /closeTarget:\{position:'absolute',right:-?\d+,width:44,height:44/);
  }
  // [TEST-MOD-APPROVED #4420] Business: the 44 close target sits so the glyph's
  // right edge meets the 16 content gutter (right:-13: the 44 target is centred on an 18 glyph), not 7 inside it.
  assert.match(business, /closeTarget:\{position:'absolute',right:-13,width:44,height:44/);
  // [TEST-MOD-APPROVED #4420] Business still owns its panel theme, now from tokens:
  // the opaque sheet material when dark, Paper when light.
  assert.match(business, /const panelBackground = dark \? materials\.sheet\.solidFill : color\.paper;/);
  assert.match(business, /<Sheet[\s\S]*?panelBackground=\{panelBackground\}/);
  assert.match(business, /canWebShare\(\) \? <Pressable accessibilityRole="button"/);
  assert.match(business, /<Pressable accessibilityRole="button" accessibilityLabel=\{copied/);
  assert.match(business, /Platform\.OS === 'web' \? <Pressable accessibilityRole="button" accessibilityLabel=\{showQr/);
  assert.match(business, /<Pressable accessibilityRole="button" onPress=\{prepare\}>/);
  // [TEST-MOD-APPROVED #4832] Retry list / Clear search are one-line pill buttons with hit slop.
  assert.match(consumer, /<Pressable accessibilityRole="button" hitSlop=\{4\} onPress=\{\(\) => loadRecipients/);
  assert.match(consumer, /<Pressable accessibilityRole="button" hitSlop=\{4\} onPress=\{\(\) => setSearch\(''\)\} style=\{styles\.pill\}>/);
});

// [TEST-MOD-APPROVED #1719] Written reason: independent tester P0-1 proved that the prior static
// idempotency assertions did not execute the empty-storage concurrency race, so this additive
// production-module harness now makes simultaneous callers and retry identity observable.
test('H19 concurrent identical sends single-flight and conflicting notes serialize on one operation identity', async () => {
  const loadDeliveryHarness = (rpcResponder = () => ({
    data: { deliveryId:'delivery-1', conversationId:'conversation-1', messageId:'message-1', inserted:false },
    error: null,
  })) => {
    const typescript = require(path.join(ROOT, 'app-mobile/node_modules/typescript'));
    const source = read('app-mobile/src/services/contentShareDeliveryService.ts');
    const output = typescript.transpileModule(source, {
      compilerOptions: {
        module: typescript.ModuleKind.CommonJS,
        target: typescript.ScriptTarget.ES2020,
        esModuleInterop: true,
      },
      fileName: 'contentShareDeliveryService.ts',
    }).outputText;
    const storage = new Map();
    let getCalls = 0;
    const asyncStorage = {
      getItem: (key) => {
        getCalls += 1;
        const snapshot = storage.get(key) ?? null;
        return new Promise((resolve) => setImmediate(() => resolve(snapshot)));
      },
      setItem: async (key, value) => { storage.set(key, value); },
      removeItem: async (key) => { storage.delete(key); },
    };
    const rpcCalls = [];
    const supabase = {
      rpc: async (name, args) => {
        assert.equal(name, 'send_content_share_message');
        rpcCalls.push(args);
        return rpcResponder(rpcCalls.length, args);
      },
    };
    const moduleValue = { exports: {} };
    const localRequire = (specifier) => {
      if (specifier === '@react-native-async-storage/async-storage') return { __esModule:true, default:asyncStorage };
      if (specifier === '@mingla/sharing') return sharing;
      if (specifier === './supabase') return { supabase };
      // #4656: the one secure id owner; Node has crypto.randomUUID.
      if (specifier === '../lib/secureId.ts') return { newUuid: () => globalThis.crypto.randomUUID() };
      throw new Error(`unexpected test dependency: ${specifier}`);
    };
    vm.runInNewContext(output, {
      module: moduleValue,
      exports: moduleValue.exports,
      require: localRequire,
      console,
      crypto: globalThis.crypto,
      setImmediate,
    }, { filename:'contentShareDeliveryService.js' });
    return {
      service: moduleValue.exports,
      rpcCalls,
      storage,
      getCalls: () => getCalls,
    };
  };

  const recipient = {
    key:'friend:user-2', targetKind:'friend', targetId:'user-2', personUserId:'user-2',
    displayName:'Alex', username:'alex', avatarUrl:null, conversationId:null, participantCount:null,
  };
  const baseInput = {
    recipients:[recipient], shortCode:'Aa0Bb1Cc2Dd3Ee4F', shareVersion:1,
    senderNote:'  See you there  ', title:'Jazz night',
  };

  const identical = loadDeliveryHarness();
  const firstSettled = [];
  const secondSettled = [];
  const [firstResult, secondResult] = await Promise.all([
    identical.service.sendContentShareToRecipients({ ...baseInput, onSettled:(key, state) => firstSettled.push(`${key}:${state}`) }),
    identical.service.sendContentShareToRecipients({ ...baseInput, onSettled:(key, state) => secondSettled.push(`${key}:${state}`) }),
  ]);
  assert.deepEqual(firstResult, secondResult);
  assert.equal(identical.getCalls(), 1);
  assert.equal(identical.rpcCalls.length, 1);
  assert.equal(new Set(identical.rpcCalls.map((call) => call.p_operation_id)).size, 1);
  assert.deepEqual(firstSettled, ['friend:user-2:sent']);
  assert.deepEqual(secondSettled, ['friend:user-2:sent']);

  const conflicting = loadDeliveryHarness();
  const conflictResults = await Promise.allSettled([
    conflicting.service.sendContentShareToRecipients({ ...baseInput, senderNote:'First note' }),
    conflicting.service.sendContentShareToRecipients({ ...baseInput, senderNote:'Different note' }),
  ]);
  assert.equal(conflictResults.filter((result) => result.status === 'fulfilled').length, 1);
  const rejected = conflictResults.find((result) => result.status === 'rejected');
  assert.equal(rejected?.reason?.message, 'operation_identity_mismatch');
  assert.equal(conflicting.rpcCalls.length, 1);

  const retry = loadDeliveryHarness((callNumber) => callNumber === 1
    ? { data:null, error:new Error('lost_response') }
    : { data:{ deliveryId:'delivery-1', conversationId:'conversation-1', messageId:'message-1', inserted:false }, error:null });
  const lostResult = await retry.service.sendContentShareToRecipients(baseInput);
  const retryResult = await retry.service.sendContentShareToRecipients(baseInput);
  assert.deepEqual({ sent:lostResult.sent, failed:lostResult.failed }, { sent:0, failed:1 });
  assert.deepEqual({ sent:retryResult.sent, failed:retryResult.failed }, { sent:1, failed:0 });
  assert.equal(retry.rpcCalls.length, 2);
  assert.equal(retry.rpcCalls[0].p_operation_id, retry.rpcCalls[1].p_operation_id);

  const secondRecipient = {
    ...recipient, key:'friend:user-3', targetId:'user-3', personUserId:'user-3',
    displayName:'Sam', username:'sam',
  };
  let secondRecipientFailed = false;
  const partial = loadDeliveryHarness((_callNumber, args) => {
    if (args.p_target_id === 'user-3' && !secondRecipientFailed) {
      secondRecipientFailed = true;
      return { data:null, error:new Error('temporary_failure') };
    }
    return {
      data:{ deliveryId:'delivery-1', conversationId:'conversation-1', messageId:'message-1', inserted:false },
      error:null,
    };
  });
  const partialResult = await partial.service.sendContentShareToRecipients({
    ...baseInput, recipients:[recipient, secondRecipient],
  });
  const failedOnlyRetry = await partial.service.sendContentShareToRecipients({
    ...baseInput, recipients:[secondRecipient],
  });
  assert.deepEqual({ sent:partialResult.sent, failed:partialResult.failed }, { sent:1, failed:1 });
  assert.deepEqual([...partialResult.failedKeys], ['friend:user-3']);
  assert.deepEqual({ sent:failedOnlyRetry.sent, failed:failedOnlyRetry.failed }, { sent:1, failed:0 });
  assert.equal(partial.rpcCalls.length, 3);
  assert.equal(partial.rpcCalls.filter((call) => call.p_target_id === 'user-2').length, 1);
  assert.equal(partial.rpcCalls.filter((call) => call.p_target_id === 'user-3').length, 2);
  assert.equal(new Set(partial.rpcCalls.map((call) => call.p_operation_id)).size, 1);
});
