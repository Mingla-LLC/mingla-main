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
  it.each(SCREENS)("%s loads the notice on demand and renders it", (path) => {
    const source = read(path);
    expect(source).toMatch(
      /const QuoteFailureNotice = React\.lazy\(\s*\(\) => import\("\.\.\/\.\.\/\.\.\/src\/components\/checkout\/QuoteFailureNotice"\),?\s*\)/,
    );
    expect(source).toContain("<QuoteFailureNotice />");
    // Mounted on intent only: the happy path never loads or suspends on it.
    expect(source).toContain("const quoteNoticeWanted = useQuoteFailureNoticeWanted();");
    expect(source).toMatch(/quoteNoticeWanted \? \(\s*<React\.Suspense fallback=\{null\}>\s*<QuoteFailureNotice \/>/);
    // Never statically: a static import would put it in the shared boot chunk.
    expect(source).not.toMatch(/import [^;]*from "[^"]*checkout\/QuoteFailureNotice"/);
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
      expect(source).toMatch(/commitQuoteContact\(\);\s*\n\s*(void )?handle\w*Continue\(\);/);
      expect(source).toContain("shouldRetryQuoteOnDisabledTap({");
    },
  );

  it.each(ROUTES.map((route) => `${route}/index.tsx`))(
    "%s tells a screen reader the price check failed",
    (path) => {
      expect(read(path)).toContain('quoteStatus === "error"\n                  ? "Price check failed"');
    },
  );
});
