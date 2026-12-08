#!/usr/bin/env node
// #2399 — buyer-web multi-day selection belongs inside the purchase card and
// owns the displayed multiplier/readiness on both box and floating CTA.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const PATHS = {
  page: "mingla-business/src/components/event/PublicEventPage.tsx",
  toast: "mingla-business/src/components/ui/Toast.tsx",
  foundation: "mingla-business/src/components/event/FoundationEventPreview.tsx",
  chooser: "mingla-business/src/components/event/MultiDateDayChooser.tsx",
  truth: "mingla-business/src/utils/publicEventOccurrenceTruth.ts",
  shared: "packages/offering-rendering/EventOfferingBody.tsx",
  route: "mingla-business/app/e/[brandSlug]/[eventSlug].tsx",
  previewRoute: "mingla-business/app/event/[id]/preview.tsx",
  previewFoundation: "mingla-business/src/components/event/DraftEventFoundationPreview.tsx",
  previewAdapter: "mingla-business/src/utils/draftEventBuyerPreview.ts",
  recovery: "mingla-business/src/utils/publicEventDayRecovery.ts",
  previewTest: "mingla-business/src/components/event/__tests__/issue_2399_business_preview_shared_route.happy.test.tsx",
  browserTest: "mingla-business/playwright/issue2399/chooser-web-dom.spec.ts",
  test: "mingla-business/src/components/event/__tests__/issue_2399_multiday_picker_ticket_box.happy.test.tsx",
  tester: "mingla-business/src/components/event/__tests__/issue_2399_multiday_picker_ticket_box.tester.adversarial.test.tsx",
  registry: ".github/ci-batch/MANIFEST.json",
};
const readSources = () =>
  Object.fromEntries(
    Object.entries(PATHS).map(([key, rel]) => [
      key,
      fs.readFileSync(path.join(ROOT, rel), "utf8"),
    ]),
  );
const code = (source) =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

export function check(raw) {
  const failures = [];
  const page = code(raw.page);
  const foundation = code(raw.foundation);
  const chooser = code(raw.chooser);
  const truth = code(raw.truth);
  const shared = code(raw.shared);

  if (page.includes("ticketedStateBanner")) {
    failures.push("detached ticketedStateBanner chooser placement returned");
  }
  for (const token of [
    "leadingPurchaseSection={multiDateDayChooser}",
    "priceMultiplier={selectedDayMultiplier}",
    "purchaseReady={multiDatePurchaseReady}",
    "setSelectedOccurrenceIds(NO_SELECTION)",
    '"Pick at least one day above"',
  ]) {
    if (!page.includes(token)) failures.push(`page contract missing: ${token}`);
  }
  if ((page.match(/if \(blockForDayTruth\(\)\) return;/g) ?? []).length !== 3) {
    failures.push("all three checkout entry points do not fail closed on day truth");
  }
  // #4420 — the premium frame keeps ONE in-flow ticket box at every width
  // (no desktop sticky panel). When the sticky panel exists it is a second
  // purchase container, and every container must still get the chooser and
  // the multiplier; the floating CTA always gets the multiplier.
  const hasDesktopPanel = page.includes("orch-1167-event-desktop-ticket-box");
  if (!hasDesktopPanel && !/const stickyPanel = null;/.test(page)) {
    failures.push("desktop purchase container is neither the sticky panel nor explicitly absent");
  }
  const containers = hasDesktopPanel ? 2 : 1;
  if ((page.match(/leadingPurchaseSection=\{multiDateDayChooser\}/g) ?? []).length !== containers) {
    failures.push("desktop and mobile purchase containers do not share chooser injection");
  }
  if ((page.match(/priceMultiplier=\{selectedDayMultiplier\}/g) ?? []).length !== containers + 1) {
    failures.push("desktop, mobile box, and floating CTA do not share multiplier");
  }
  const dayTruthStart = raw.page.indexOf("  const requiresMultiDatePurchase =");
  const dayTruthEnd = raw.page.indexOf("  const signInResumeHref", dayTruthStart);
  const chooserStart = raw.page.indexOf("  // issue #2399 — app-local");
  const chooserEnd = raw.page.indexOf("  // ORCH-1167-R2", chooserStart);
  const productionDayTruth =
    dayTruthStart === -1 || dayTruthEnd === -1 || chooserStart === -1 || chooserEnd === -1
      ? "missing-issue-2399-production-seam"
      : raw.page.slice(dayTruthStart, dayTruthEnd) + raw.page.slice(chooserStart, chooserEnd);
  if (/NODE_ENV|process\.env|legacyHarnessStateBanner|legacyOneRowHarness/.test(productionDayTruth)) {
    failures.push("test-only production compatibility path is forbidden");
  }

  for (const token of [
    "leadingPurchaseSection={leadingPurchaseSection}",
    "priceMultiplier={priceMultiplier}",
    "purchaseReady={purchaseReady}",
  ]) {
    if (!foundation.includes(token)) failures.push(`foundation passthrough missing: ${token}`);
  }
  const ticketBoxAt = shared.indexOf("export const EventTicketBox");
  const leadingAt = shared.indexOf("          {leadingPurchaseSection}", ticketBoxAt);
  const tiersAt = shared.indexOf("visibleTickets.map", ticketBoxAt);
  if (leadingAt === -1 || tiersAt === -1 || leadingAt >= tiersAt) {
    failures.push("leading purchase section is not before ticket tiers");
  }
  if ((shared.match(/computeRunningTotal\(event\.tickets, ticketQuantities, priceMultiplier\)/g) ?? []).length !== 2) {
    failures.push("ticket box and floating bar do not both multiply totals");
  }
  if ((shared.match(/!purchaseReady \|\| selectedQty === 0/g) ?? []).length !== 2) {
    failures.push("zero-day total is not unknown on both purchase controls");
  }
  if (!shared.includes('accessibilityLiveRegion="polite"')) {
    failures.push("ticket-box total lacks polite live-region semantics");
  }

  for (const token of [
    'accessibilityLabel="Days you\'re attending"',
    'accessibilityRole="checkbox"',
    'accessibilityRole="alert"',
    '"We couldn’t load the event days."',
    '"You’re offline. Reconnect to continue."',
    '"Those dates just changed. Refresh and choose again."',
    'nativeID="issue-2399-day-section"',
  ]) {
    if (!chooser.includes(token)) failures.push(`chooser state/a11y missing: ${token}`);
  }
  if (chooser.includes('accessibilityRole="radiogroup"')) {
    failures.push("chooser regressed to radio semantics");
  }

  for (const token of [
    "new Map<string, PublicEventOccurrence>()",
    "!validInstant(startAt)",
    "!validInstant(endAt)",
    ".sort(",
  ]) {
    if (!truth.includes(token)) failures.push(`occurrence normalization missing: ${token}`);
  }
  // The refetch must sit INSIDE onRetryOccurrences, not merely somewhere in
  // the route: since #4518 the page-level error notice also calls
  // publicEventQuery.refetch, which would otherwise satisfy a bare includes().
  if (!/onRetryOccurrences=\{async \(\) => \{\s*const result = await publicEventQuery\.refetch\(\);/.test(raw.route)) {
    failures.push("route does not own occurrence recovery");
  }
  for (const token of ["<DraftEventFoundationPreview", "buyerPreview.occurrences", "draftEventBuyerPreview", "onCheckout={() => setToast("]) {
    if (!raw.previewRoute.includes(token)) failures.push(`Business preview shared route missing: ${token}`);
  }
  if (raw.previewRoute.includes("PreviewEventView")) {
    failures.push("Business preview regressed to the legacy preview-only clone");
  }
  for (const token of [
    "<FoundationEventPreview",
    "<EventTicketBox",
    "leadingPurchaseSection={dayChooser}",
    "onProceedToCart={handleProceed}",
  ]) {
    if (!raw.previewFoundation.includes(token)) failures.push(`Business preview buyer-tree safety missing: ${token}`);
  }
  for (const token of [
    '"aria-checked": selected',
    'event.key === " "',
    'transitionDuration: reducedMotion ? "0ms" : "150ms"',
    '"background-color, border-color, color, opacity"',
  ]) {
    if (!raw.chooser.includes(token)) failures.push(`real web checkbox contract missing: ${token}`);
  }
  for (const token of [
    "preservePageFocusOnWeb={toast.preservePageFocus}",
    "toast.preservePageFocus ? revealDayChooser : undefined",
  ]) {
    if ((raw.page.match(new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) ?? []).length !== 2) {
      failures.push(`both public-page Toasts must settle chooser focus: ${token}`);
    }
  }
  // #4420 — Toast never renders a native <Modal> on any platform now (it
  // registers with a non-modal host), so page focus is never captured; the
  // recovery mode is carried as `announce` and renders an assertive alert.
  for (const token of [
    "announce: preservePageFocusOnWeb",
    'accessibilityRole={entry.announce ? "alert" : undefined}',
    'accessibilityLiveRegion={entry.announce ? "assertive" : "polite"}',
  ]) {
    if (!raw.toast.includes(token)) failures.push(`non-modal recovery Toast missing: ${token}`);
  }
  if (/import\s*\{[^}]*\bModal\b[^}]*\}\s*from\s*["']react-native["']/.test(raw.toast) || /<Modal\b/.test(stripCommentsLite(raw.toast))) {
    failures.push("non-modal recovery Toast must not render a native Modal");
  }
  if (!raw.page.includes("retryCanonicalDayTruth(") ||
      !raw.recovery.includes("if (!refreshed) {") ||
      raw.page.includes("setOccurrencesStale(false);\n          onRetryOccurrences")) {
    failures.push("stale retry does not remain fenced until canonical success");
  }
  for (const token of [
    '"id": "issue-2399-multiday-picker-ticket-box"',
    PATHS.test,
    PATHS.shared,
    PATHS.page,
    PATHS.toast,
    PATHS.previewRoute,
    PATHS.previewFoundation,
    PATHS.browserTest,
    "npx playwright install --with-deps chromium",
    "npx playwright test -c playwright.issue2399.config.ts",
    "issue-2399-multiday-picker-ticket-box.mjs --self-test",
  ]) {
    if (!raw.registry.includes(token)) failures.push(`batch registry coverage missing: ${token}`);
  }
  if (!raw.test.includes("omitting #2399 context preserves the true single-day rendered tree") ||
      !raw.test.includes("zero selected days keeps Total unknown")) {
    failures.push("implementor happy-path regression is incomplete");
  }
  for (const token of [
    'mount("error"',
    'mount("offline"',
    'mount("stale"',
    'accessibilityLabel: "Try again"',
    'accessibilityLabel: "Refresh days"',
  ]) {
    if (!raw.tester.includes(token)) failures.push(`tester recovery guard missing: ${token}`);
  }
  if (!raw.registry.includes(PATHS.tester)) {
    failures.push("tester adversarial guard is not executed by #2399 batch CI");
  }

  if (failures.length > 0) {
    throw new Error(`issue-2399-multiday-picker-ticket-box:\n- ${failures.join("\n- ")}`);
  }
}

function stripCommentsLite(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

const sources = readSources();
if (process.argv.includes("--self-test")) {
  check(sources);
  const mutations = [
    ["page", "leadingPurchaseSection={multiDateDayChooser}", "leadingPurchaseSection={null}"],
    ["page", "if (blockForDayTruth()) return;", "if (false) return;"],
    ["page", "const multiDateDayChooser =\n    requiresMultiDatePurchase &&", "const multiDateDayChooser =\n    process.env.NODE_ENV === \"test\" ? null : requiresMultiDatePurchase &&"],
    ["shared", "          {leadingPurchaseSection}", ""],
    ["shared", "ticketQuantities, priceMultiplier)", "ticketQuantities)"],
    ["shared", "!purchaseReady || selectedQty === 0", "selectedQty === 0"],
    ["chooser", 'accessibilityRole="checkbox"', 'accessibilityRole="radio"'],
    ["truth", "new Map<string, PublicEventOccurrence>()", "new Map()"],
    ["route", "await publicEventQuery.refetch()", "await Promise.resolve()"],
    ["previewRoute", "<DraftEventFoundationPreview", "<PreviewEventView"],
    ["previewFoundation", "<FoundationEventPreview", "<View"],
    ["chooser", '"aria-checked": selected', '"aria-checked": false'],
    ["chooser", 'transitionDuration: reducedMotion ? "0ms" : "150ms"', 'transitionDuration: "0ms"'],
    ["toast", "announce: preservePageFocusOnWeb", "announce: false"],
    ["toast", 'accessibilityRole={entry.announce ? "alert" : undefined}', 'accessibilityRole={undefined}'],
    ["toast", "      <ToastItem entry={entry} placement=\"top\" />", "      <Modal><ToastItem entry={entry} placement=\"top\" /></Modal>"],
    ["page", "preservePageFocusOnWeb={toast.preservePageFocus}", "preservePageFocusOnWeb={false}"],
    ["tester", 'mount("stale"', 'mount("ready"'],
    ["registry", '"id": "issue-2399-multiday-picker-ticket-box"', '"id": "missing-issue-2399-suite"'],
  ];
  for (const [key, from, to] of mutations) {
    if (!sources[key].includes(from)) throw new Error(`self-test fixture missing: ${from}`);
    const changed = { ...sources, [key]: sources[key].replace(from, to) };
    let rejected = false;
    try {
      check(changed);
    } catch {
      rejected = true;
    }
    if (!rejected) throw new Error(`self-test mutation survived: ${from}`);
  }
  console.log("issue-2399 multi-day picker ticket box self-test: PASS");
} else {
  check(sources);
  console.log("issue-2399 multi-day picker ticket box: PASS");
}
