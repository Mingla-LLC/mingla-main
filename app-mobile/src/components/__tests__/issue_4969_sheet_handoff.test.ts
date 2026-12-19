// MINGLA-INVARIANT: I-4969-SHEET-HANDOFF | issue #4969 | a native window opened because another closed opens only from the closing surface's onDismissed; no Sheet is a Suspense fallback
/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4969 — the structural guard for Explorer. iPhone shows one native window at a
 * time; closing one and presenting another in the same function leaves a dead
 * dimmed screen. Runs the repo's one checker (scripts/sheet-handoff-check.cjs)
 * over this app's `src/` and `app/`.
 *
 * FAILS ON REVERT: restoring `setShowNewMessageSheet(false); requestAnimationFrame(() => setShow…(true))`
 * in ConnectionsPage, or the report-after-menu pair in EnquiryThreadScreen, raises a violation
 * (those files are not in KNOWN_UNFIXED).
 *
 * KNOWN_UNFIXED is a RATCHET, not a licence: close-then-open sites that existed before #4969 and
 * are outside its sweep list. A file may never exceed its count; fixing one lowers it. They are
 * recorded on #4969 for a follow-up and each fix goes through `useCloseThen` (src/hooks).
 */
import path from "path";

const ts = require("typescript") as typeof import("typescript");
const checker = require("../../../../scripts/sheet-handoff-check.cjs") as {
  checkSource: (tsModule: unknown, file: string, text: string) => { violations: { rule: number }[]; markers: { reason: string }[] };
  checkTree: (tsModule: unknown, roots: string[]) => { violations: { file: string; line: number }[]; markers: { file: string; line: number; reason: string }[] };
  MAX_MARKERS_PER_APP: number;
};

const KNOWN_UNFIXED: Record<string, number> = {
  "src/components/ConnectionsPage.tsx": 3,
  "src/components/SwipeableCards.tsx": 1,
  "src/components/activity/CalendarTab.tsx": 3,
  "src/components/activity/SavedTab.tsx": 1,
  "src/components/brandEnquiry/ExplorerBrandMessageHost.tsx": 1,
  "src/screens/ConsumerBrandProfileScreen.tsx": 1,
  "src/screens/Experience/ConsumerExperienceDetailScreen.tsx": 2,
  "app/creator/gig/[gigId].tsx": 1,
  "app/index.tsx": 4,
};

const WINDOWS = `
const P = () => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  return <><Modal visible={menuOpen} /><Modal visible={reportOpen} /></>;
};`;

describe("I-4969-SHEET-HANDOFF checker fixtures (Explorer)", () => {
  it("catches close-then-open, a deferred open, and a Sheet as a Suspense fallback", () => {
    expect(checker.checkSource(ts, "f.tsx", `${WINDOWS}\nconst a = () => { setMenuOpen(false); setReportOpen(true); };`).violations).toHaveLength(1);
    expect(checker.checkSource(ts, "f.tsx", `${WINDOWS}\nconst a = () => { setMenuOpen(false); requestAnimationFrame(() => setReportOpen(true)); };`).violations).toHaveLength(1);
    expect(checker.checkSource(ts, "f.tsx", `const X = () => <Suspense fallback={<BottomSheet visible />}><B /></Suspense>;`).violations.map((v) => v.rule)).toEqual([2]);
  });
  it("passes the closeThen shape", () => {
    expect(checker.checkSource(ts, "f.tsx", `${WINDOWS}\nconst a = () => handoff.closeThen(() => setMenuOpen(false), () => setReportOpen(true));`).violations).toEqual([]);
  });
});

describe("I-4969-SHEET-HANDOFF over app-mobile", () => {
  const root = path.resolve(__dirname, "../../..");
  const result = checker.checkTree(ts, [path.join(root, "src"), path.join(root, "app")]);

  it("no new function closes a window and opens another (known sites may only shrink)", () => {
    const counts: Record<string, number> = {};
    for (const v of result.violations) {
      const rel = path.relative(root, v.file);
      counts[rel] = (counts[rel] ?? 0) + 1;
    }
    const over = Object.entries(counts).filter(([file, n]) => n > (KNOWN_UNFIXED[file] ?? 0));
    expect(over).toEqual([]);
  });

  it(`uses at most ${5} escape markers (every marker is printed for reviewers)`, () => {
    // eslint-disable-next-line no-console
    for (const m of result.markers) console.log(`sheet-handoff-ok ${path.relative(root, m.file)}:${m.line} ${m.reason}`);
    expect(result.markers.length).toBeLessThanOrEqual(checker.MAX_MARKERS_PER_APP);
  });
});
