/**
 * issue #4934 — source contract: every one of the nine buyer web screens
 * (events, experiences, trips × tickets, details, payment) is wired to the
 * shared quote-failure layer. The render suites prove the behaviour on the
 * events details step and on all three payment steps; this pins the wiring on
 * every screen so a new screen or a revert cannot bring the dead end back.
 *
 * INVARIANT issue-4934: a quote in status "error" always renders a retry
 * control; "Updating…" renders only while a request is in flight.
 */
import { readFileSync } from "fs";
import { join } from "path";

const ROOT = join(__dirname, "..", "..", "..", "..");
const ROUTES = [
  "app/checkout/[eventId]",
  "app/checkout-experience/[experienceEventId]",
  "app/checkout-trip/[tripEventId]",
];
const STEPS = ["index", "buyer", "payment"];
const SCREENS = ROUTES.flatMap((route) =>
  STEPS.map((step) => `${route}/${step}.tsx`),
);

const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

describe("#4934 all nine buyer screens use the shared failure layer", () => {
  it.each(SCREENS)("%s imports the notice STATICALLY and mounts it only on a failure", (path) => {
    const source = read(path);
    // Tester FAIL 7792431884: a React.lazy chunk failed to load OFFLINE and
    // the checkout crashed. The notice must render with no network fetch.
    expect(source).toContain(
      'import QuoteFailureNotice from "../../../src/components/checkout/QuoteFailureNotice";',
    );
    expect(source).not.toMatch(/import\(\s*["'][^"']*QuoteFailureNotice["']\s*\)/);
    expect(source).not.toMatch(/const QuoteFailureNotice\s*=\s*React\.lazy/);
    expect(source).not.toMatch(/<React\.Suspense[^>]*>\s*<QuoteFailureNotice/);
    // Mounted on intent only (keeps the happy path free of it).
    expect(source).toContain("const quoteNoticeWanted = useQuoteFailureNoticeWanted();");
    expect(source).toMatch(/quoteNoticeWanted \? \(\s*<QuoteFailureNotice \/>/);
  });

  it("the notice module itself loads nothing on demand", () => {
    // Code only: the header comment explains why it must not be lazy.
    const notice = read("src/components/checkout/QuoteFailureNotice.tsx")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(notice).not.toMatch(/\bimport\(/);
    expect(notice).not.toMatch(/React\.lazy|\blazy\(/);
    expect(notice).not.toMatch(/require\(/);
  });

  it.each(SCREENS)("%s never turns a non-ready quote straight into 'Updating…'", (path) => {
    const source = read(path);
    expect(source).toContain("quoteTotalText(");
    expect(source).not.toMatch(
      /(isPending|!== "ready"|quote === null)\s*\?\s*"Updating…"/,
    );
  });

  it.each(ROUTES.map((route) => `${route}/buyer.tsx`))(
    "%s commits the contact on blur and Continue, and retries on a captured tap",
    (path) => {
      const source = read(path);
      expect(source).toMatch(/if \(field !== "name"\) commitQuoteContact\(\);/);
      // Continue commits the contact first: inline before the handler (trip), or as the
      // handler's first line where #4514 pins onPress={handleDetailsContinue} (event, experience).
      expect(source).toMatch(
        /commitQuoteContact\(\);\s*\n\s*(void )?handle\w*Continue\(\);|const handleDetailsContinue = useCallback\(\(\): void => \{\s*\n\s*commitQuoteContact\(\);/,
      );
      expect(source).toContain("shouldRetryQuoteOnDisabledTap({");
    },
  );

  it.each(ROUTES.map((route) => `${route}/index.tsx`))(
    "%s tells a screen reader the price check failed",
    (path) => {
      expect(read(path)).toContain('quoteStatus === "error"\n                  ? "Price check failed"');
    },
  );

  it.each([
    "app/checkout/[eventId]/buyer.tsx",
    "app/checkout/[eventId]/payment.tsx",
    "app/checkout-experience/[experienceEventId]/buyer.tsx",
    "app/checkout-experience/[experienceEventId]/payment.tsx",
    "app/checkout-trip/[tripEventId]/buyer.tsx",
  ])("%s makes room for the notice so it never covers the form", (path) => {
    // Tester P3: the notice in the fixed bottom bar covered "By buying…".
    expect(read(path)).toContain(
      "insets.bottom + 140 + (quoteNoticeWanted ? QUOTE_NOTICE_ROOM : 0)",
    );
  });
});
