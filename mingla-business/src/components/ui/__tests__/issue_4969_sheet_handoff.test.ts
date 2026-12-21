// Enforces I-4969-SHEET-HANDOFF (declared in scripts/sheet-handoff-check.cjs): a native window opened because another closed opens only from the closing surface's onDismissed; no Sheet is a Suspense fallback
/**
 * #4969 — the structural guard. iOS shows one native window at a time; closing
 * one and presenting another in the same function leaves a dead dimmed screen.
 * Runs the repo's one checker (scripts/sheet-handoff-check.cjs) over this app's
 * `src/` and `app/`.
 *
 * FAILS ON REVERT: restoring `setAttachOpen(false); setGifOpen(true);` or a
 * `<Suspense fallback={<Sheet …>}>` fails the fixture and the tree check.
 */
import path from "path";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ts = require("typescript") as typeof import("typescript");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const checker = require("../../../../../scripts/sheet-handoff-check.cjs") as {
  checkSource: (tsModule: unknown, file: string, text: string) => { violations: { rule: number }[]; markers: { reason: string }[] };
  checkTree: (tsModule: unknown, roots: string[]) => { violations: { file: string; line: number; message: string }[]; markers: { file: string; line: number; reason: string }[] };
  MAX_MARKERS_PER_APP: number;
};

const check = (text: string) => checker.checkSource(ts, "fixture.tsx", text);

const WINDOW_PANEL = `
const Panel = () => {
  const [attachOpen, setAttachOpen] = useState(false);
  const [gifOpen, setGifOpen] = useState(false);
  return <><Sheet visible={attachOpen} /><Sheet visible={gifOpen} /></>;
};`;

describe("I-4969-SHEET-HANDOFF checker fixtures", () => {
  it("catches close-then-open in one handler", () => {
    const result = check(`${WINDOW_PANEL}
const onGif = () => { setAttachOpen(false); setGifOpen(true); };`);
    expect(result.violations.map((v) => v.rule)).toEqual([1]);
  });

  it("catches close-then-native-picker and close-then-deferred-open", () => {
    expect(check(`${WINDOW_PANEL}
const pick = async () => { setAttachOpen(false); await launchImageLibraryAsync({}); };`).violations).toHaveLength(1);
    expect(check(`${WINDOW_PANEL}
const later = () => { setAttachOpen(false); setTimeout(() => { setGifOpen(true); }, 350); };`).violations).toHaveLength(1);
    expect(check(`${WINDOW_PANEL}
const alertAfter = () => { setAttachOpen(false); showAlert("Hi"); };`).violations).toHaveLength(1);
  });

  it("catches a Sheet used as a Suspense fallback", () => {
    const result = check(`const X = () => <Suspense fallback={<Sheet visible><Spinner /></Sheet>}><Body /></Suspense>;`);
    expect(result.violations.map((v) => v.rule)).toEqual([2]);
  });

  it("passes closeThen / onDismissed and a plain spinner fallback", () => {
    expect(check(`${WINDOW_PANEL}
const onGif = () => attach.closeThen(() => { setGifOpen(true); });`).violations).toEqual([]);
    expect(check(`const X = () => <Suspense fallback={<View><Spinner /></View>}><Body /></Suspense>;`).violations).toEqual([]);
  });

  it("ignores state that does not drive a window", () => {
    expect(check(`
const Banner = () => {
  const [showSaved, setShowSaved] = useState(false);
  const [gifOpen, setGifOpen] = useState(false);
  const f = () => { setShowSaved(false); setGifOpen(true); };
  return <Sheet visible={gifOpen} />;
};`).violations).toEqual([]);
  });

  it("honours a marker with a real reason, and only then", () => {
    const withReason = check(`${WINDOW_PANEL}
const f = () => {
  // sheet-handoff-ok: the closing surface is conditionally unmounted
  setAttachOpen(false);
  setGifOpen(true);
};`);
    expect(withReason.violations).toEqual([]);
    expect(withReason.markers).toHaveLength(1);
    const noReason = check(`${WINDOW_PANEL}
const f = () => {
  // sheet-handoff-ok: ok
  setAttachOpen(false);
  setGifOpen(true);
};`);
    expect(noReason.violations).toHaveLength(1);
  });
});

describe("I-4969-SHEET-HANDOFF over mingla-business", () => {
  const root = path.resolve(__dirname, "../../../..");
  const result = checker.checkTree(ts, [path.join(root, "src"), path.join(root, "app")]);

  it("no function closes a window and opens another", () => {
    expect(result.violations.map((v) => `${path.relative(root, v.file)}:${v.line} ${v.message}`)).toEqual([]);
  });

  it(`uses at most ${5} escape markers (every marker is printed here for reviewers)`, () => {
    // eslint-disable-next-line no-console
    for (const m of result.markers) console.log(`sheet-handoff-ok ${path.relative(root, m.file)}:${m.line} ${m.reason}`);
    expect(result.markers.length).toBeLessThanOrEqual(checker.MAX_MARKERS_PER_APP);
  });
});
