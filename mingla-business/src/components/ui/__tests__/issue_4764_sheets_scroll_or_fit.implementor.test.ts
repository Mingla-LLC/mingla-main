/**
 * #4764 — every bottom sheet either fits its content or scrolls.
 *
 * @invariant I-4764-SHEETS-FIT-OR-SCROLL
 * rule: a `<Sheet>` (ui/Sheet) with a fixed height (peek / half / full / a number,
 *   or no snapPoint, which means half) clips whatever is too tall. So each one
 *   must (a) size itself with sheetFitHeight / minglaTeamSheetSnap, or (b) hold
 *   something that scrolls, itself or in a component up to two levels down.
 *   `<FitSheet>` does both and always passes. Anything else must be a reviewed
 *   entry in BASELINE below.
 * issue: #4764
 * enforcement: this jest test (registered by the sibling .ci-batch.json). It
 *   reads the source with the TypeScript compiler API, so comments and strings
 *   never count. BASELINE is exact in both directions.
 */
import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";

const APP_ROOT = path.resolve(__dirname, "../../../..");
const SCAN_DIRS = ["src", "app"];
const MAX_COMPONENT_DEPTH = 2;

/**
 * Reviewed sheets that neither scroll nor fit. Key: `file::testID`, or
 * `file::EnclosingComponent#n` (n = order among that component's sheets).
 * A reason starting "KNOWN RISK:" means the content can outgrow the sheet and
 * should be converted to FitSheet.
 */
const BASELINE: Readonly<Record<string, string>> = {
  "src/components/analytics/TrafficAnalyticsDashboard.tsx::traffic-selected-page-sheet":
    "One page card: two-line title, three numbers and one link.",
  "src/components/ari/AriAttachmentSourceSheet.tsx::ari-add-context-sheet":
    "A title and two fixed rows in a 260pt sheet.",
  "src/components/ari/ConversationDrawer.tsx::ConversationDrawer#1":
    "Two-line conversation title, three fixed actions and one notice line.",
  "src/components/ari/ConversationDrawer.tsx::ConversationDrawer#2":
    "Rename form: one single-line input (60 characters) and two buttons.",
  "src/components/brand/BrandAvatarPickerSheet.tsx::BrandAvatarPickerSheet#1":
    "Fixed copy, one error or progress line and two side-by-side buttons.",
  "src/components/checkout/ThreeDSStubSheet.tsx::ThreeDSStubSheet#1":
    "Stub bank check: two lines of copy, a 6-digit input and two buttons.",
  "src/components/checkout/intake/IntakeFilePickerChooserSheet.tsx::IntakeFilePickerChooserSheet#1":
    "At most three fixed rows and Cancel in a 360pt sheet.",
  "src/components/checkoutReminders/CheckoutRemindersSettings.tsx::checkout-reminders-sheet":
    "KNOWN RISK: the code picker lists every one of the brand's promo codes, one row each, at half height with no scroll.",
  "src/components/event/AddToCalendarChooser.tsx::AddToCalendarChooser#1":
    "A few fixed calendar options and a note; the height changes with the note and follow-up.",
  "src/components/event/CreatorStep2When.tsx::CreatorStep2When#1":
    "The iOS time spinner and a Done button.",
  "src/components/event/CreatorStep2When.tsx::CreatorStep2When#5":
    "One-day confirm: a short paragraph built from two dates and two buttons.",
  "src/components/event/EndSalesSheet.tsx::EndSalesSheet#1":
    "Confirm: a title, one sentence with the event name and two buttons.",
  "src/components/event/TicketTierEditSheet.tsx::WaitlistEntriesSheet#1":
    "KNOWN RISK: up to 25 waitlist rows in a full-height sheet with no scroll.",
  "src/components/experience/ActivitiesSnapInput.native.tsx::ActivitiesSnapInput#1":
    "Title, hint, three fixed rows and one status line.",
  "src/components/experience/ActivitiesSnapInput.tsx::ActivitiesSnapInput#1":
    "Title, hint, three fixed rows and one status line.",
  "src/components/experience/MenuSnapInput.native.tsx::MenuSnapInput#1":
    "Title, hint, three fixed rows and one status line.",
  "src/components/experience/MenuSnapInput.tsx::MenuSnapInput#1":
    "Title, hint, three fixed rows and one status line.",
  "src/components/groupChat/GroupChatPanel.tsx::brand-guests-message-sheet":
    "Message actions: a reaction row and at most four one-line rows.",
  "src/components/guests/GuestRosterExperience.tsx::GuestRosterExperience#1":
    "Guest action confirm: two lines of counts and cost and two buttons.",
  "src/components/intel/PrePublishGateSheet.tsx::experience-prepublish-intelligence":
    "Full height: a heading, the compact turnout card and one button.",
  "src/components/invites/InvitePeopleEntry.tsx::invite-people-menu":
    "A heading, one sentence with the event name, at most three rows and Cancel.",
  "src/components/marketing/ComposerV2/SchedulePickerSheet.tsx::SchedulePickerSheet#1":
    "A header row and one date and time field.",
  "src/components/messages/BrandPlanPanel.tsx::brand-plan-menu-sheet":
    "A plan title (capped by the database) and three buttons, or a confirm with two.",
  "src/components/minglaTeam/TeamThreadScreen.tsx::team-options-sheet":
    "Height is computed from its row count (one row, or four in a group).",
  "src/components/people/ManualGroupDetail.tsx::manual-group-confirm-sheet":
    "One small dialog at a time: a capped group name, short copy and up to three buttons.",
  "src/components/people/ManualGroupFlow.tsx::manual-group-discard-confirm":
    "Fixed discard question, one line of help and two buttons.",
  "src/components/programs/ProgramSheet.tsx::ProgramSheet#1":
    "Forwards every prop to Sheet; each ProgramSheet call site is checked by this guard.",
  "src/components/sites/website/workspace/EditPanel.tsx::add-section-sheet":
    "KNOWN RISK: one row per section type the design offers, with descriptions, full height and no scroll.",
  "src/components/sites/website/workspace/MoreMenu.tsx::more-sheet":
    "KNOWN RISK: up to a dozen menu rows at full height with no scroll; a small phone or large text can cut the last ones off.",
  "src/components/sites/website/workspace/WorkspaceShell.tsx::section-ari-sheet":
    "Section card: one-line title, one input, a few suggestion chips and two buttons.",
  "src/components/stay/StayStaffReservationCreateSheet.tsx::StayStaffReservationCreateSheet#1":
    "Full-height success page: fixed copy, a two-line link and two buttons.",
  "src/components/team/InvitePendingSheet.tsx::InvitePendingSheet#1":
    "Accept or decline: two sentences with the brand name and two buttons.",
  "src/components/trip/TripManageMenu.tsx::trip-manage-menu":
    "A heading and at most four fixed rows.",
  "src/components/ui/DayDateField.tsx::DayDateField#1":
    "A month grid of at most six 44pt weeks in a 0.7 sheet.",
  "src/components/ui/Menu.tsx::Menu#1":
    "Height is computed from the item count; every caller passes a few one-line actions.",
  "src/components/ui/OnIntentLazySheet.web.tsx::OnIntentSheet#1":
    "A loading spinner only.",
  "src/components/ui/ScreenHeader.tsx::screen-header-menu":
    "Header overflow menu: callers pass a short list of one-line actions (at most six).",
  "src/components/ui/ShareModal.tsx::ShareModal#1":
    "Every text line is clamped to one; shareSheetSnap computes the height, including the QR.",
  "src/components/ui/Sheet.web.tsx::Sheet#1":
    "The web implementation of Sheet itself, handing its props to the mobile sheet.",
  "src/components/ui/calendarHostConfig.tsx::HostCalendarSheet#1":
    "Calendar adapter: its children come from packages/calendar, which puts them in a ScrollView.",
  "src/components/venue/ReservationDetailSheet.tsx::ReservationDetailSheet#1":
    "KNOWN RISK: shows the guest's own notes unclamped, above the action buttons, in a 0.7 sheet with no scroll.",
  "src/components/venue/features/today/TodayMoneyTiles.tsx::venue-today-money-sheet":
    "At most five fixed money rows, a total, two lines and one button.",
  "src/components/venue/station/StationScreen.tsx::station-mute-sheet":
    "Mute choices: a heading, two buttons and one footnote.",
  "src/components/waitlist/JoinWaitlistSheet.tsx::JoinWaitlistSheet#1":
    "KNOWN RISK: a long sign-up form (three fields, quantity, consent, button) with the keyboard up and no scroll.",
  "src/features/phone-contacts/PhoneContactsFlow.tsx::PhoneContactsFlow#1":
    "KNOWN RISK: the small steps include consent wording sent by the server, unclamped, at half height with no scroll.",
  "src/screens/hostAds/HostAdCreateScreen.tsx::host-ad-rights-sheet":
    "A heading, three fixed rights choices and Done.",
  "src/screens/hostAds/HostAdCreateScreen.tsx::host-ad-leave-sheet":
    "A heading, short copy and two side-by-side buttons.",
  "src/screens/hostAds/HostAdCreateScreen.tsx::host-ad-duplicate-sheet":
    "A heading with a file name, one sentence and two buttons.",
  "app/__styleguide.tsx::StyleguideScreen#1":
    "Developer styleguide demo with fixed copy.",
  "app/brand/[id]/scanners.tsx::BrandScannersListRoute#1":
    "Scanner actions: name, email, two pills and two buttons.",
  "app/event/[id]/scanners/index.tsx::EventScannersListRoute#1":
    "Scanner actions: name, email, pills and two buttons.",
};

// Elements that scroll by themselves. Anything else is followed into its source.
const SCROLLING = new Set([
  "ScrollView",
  "SmartScrollView",
  "KeyboardAwareScrollView",
  "BottomSheetScrollView",
  "FlatList",
  "SectionList",
  "FlashList",
  "BottomSheetFlatList",
  "DraggableFlatList",
  "SheetScrollLayout",
  // Lazy door in @mingla/offering-rendering; its panel is a FlatList.
  "LazyGifPickerPanel",
]);
// Modules whose sheet tag is checked like `<Sheet>`. ProgramSheet forwards every
// prop to Sheet, so the content to judge is at its call sites.
const SHEET_MODULE =
  /(?:^|\/)components\/(?:ui\/(Sheet|Sheet\.web|SheetMobile|FitSheet)|programs\/(ProgramSheet))$/;
const FIT_CALLS = new Set(["sheetFitHeight", "minglaTeamSheetSnap"]);
// A scroller inside one of these belongs to that overlay, not to the sheet.
const OTHER_OVERLAYS = new Set(["Modal", "Sheet", "FitSheet"]);

interface Host {
  /** Source of an app-relative path, or undefined when there is no such file. */
  read(file: string): string | undefined;
}

interface Binding {
  /** Name as exported by the module ("default" for default imports). */
  imported: string;
  spec: string;
}

interface Violation {
  key: string;
  file: string;
  line: number;
}

function createAnalyzer(host: Host): (files: readonly string[]) => Violation[] {
  const parsed = new Map<string, ts.SourceFile | null>();

  const parse = (file: string): ts.SourceFile | null => {
    let sf = parsed.get(file);
    if (sf === undefined) {
      const text = host.read(file);
      sf = text === undefined
        ? null
        : ts.createSourceFile(
            file,
            text,
            ts.ScriptTarget.Latest,
            true,
            file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
          );
      parsed.set(file, sf);
    }
    return sf;
  };

  const resolveModule = (from: string, spec: string): string | null => {
    let base: string;
    if (spec.startsWith(".")) base = path.posix.join(path.posix.dirname(from), spec);
    else if (spec.startsWith("@/")) base = spec.slice(2);
    else return null;
    const candidates = [
      base,
      `${base}.tsx`,
      `${base}.ts`,
      `${base}.native.tsx`,
      `${base}/index.tsx`,
      `${base}/index.ts`,
    ];
    return candidates.find((c) => /\.tsx?$/.test(c) && parse(c) !== null) ?? null;
  };

  const importBinding = (sf: ts.SourceFile, name: string): Binding | null => {
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
      const spec = st.moduleSpecifier.text;
      const clause = st.importClause;
      if (!clause) continue;
      if (clause.name?.text === name) return { imported: "default", spec };
      const named = clause.namedBindings;
      if (named && ts.isNamedImports(named)) {
        const el = named.elements.find((e) => e.name.text === name);
        if (el) return { imported: (el.propertyName ?? el.name).text, spec };
      }
    }
    return null;
  };

  /** The ui/Sheet or ui/FitSheet a local JSX tag refers to, if any. */
  const kitSheet = (sf: ts.SourceFile, tag: string): "Sheet" | "FitSheet" | null => {
    const binding = importBinding(sf, tag);
    if (!binding) return null;
    let spec = binding.spec;
    if (spec.startsWith(".")) spec = path.posix.join(path.posix.dirname(sf.fileName), spec);
    const match = SHEET_MODULE.exec(spec.replace(/\.tsx?$/, ""));
    if (!match) return null;
    return match[1] === "FitSheet" ? "FitSheet" : "Sheet";
  };

  /** A same-file declaration visible from `from`, innermost scope first. */
  const localDeclaration = (from: ts.Node, name: string): ts.Node | null => {
    for (let scope: ts.Node | undefined = from; scope; scope = scope.parent) {
      if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
      for (const st of scope.statements) {
        if (ts.isFunctionDeclaration(st) && st.name?.text === name) return st;
        if (ts.isClassDeclaration(st) && st.name?.text === name) return st;
        if (ts.isVariableStatement(st)) {
          for (const d of st.declarationList.declarations) {
            if (ts.isIdentifier(d.name) && d.name.text === name) return d.initializer ?? null;
          }
        }
      }
    }
    return null;
  };

  /** The declaration of an export, following `export { X } from` barrels. */
  const exportedDeclaration = (file: string, name: string, hops = 0): ts.Node | null => {
    const sf = parse(file);
    if (!sf || hops > 4) return null;
    const follow = (spec: string, next: string): ts.Node | null => {
      const target = resolveModule(file, spec);
      return target ? exportedDeclaration(target, next, hops + 1) : null;
    };
    const has = (st: ts.Node, kind: ts.SyntaxKind): boolean =>
      ts.canHaveModifiers(st) && (ts.getModifiers(st) ?? []).some((m) => m.kind === kind);

    for (const st of sf.statements) {
      if (name === "default") {
        if (ts.isExportAssignment(st)) {
          return ts.isIdentifier(st.expression)
            ? localDeclaration(sf, st.expression.text)
            : st.expression;
        }
        if (has(st, ts.SyntaxKind.DefaultKeyword)) return st;
      }
      if (ts.isExportDeclaration(st)) {
        const spec = st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)
          ? st.moduleSpecifier.text
          : null;
        if (st.exportClause && ts.isNamedExports(st.exportClause)) {
          const el = st.exportClause.elements.find((e) => e.name.text === name);
          if (el) {
            const original = (el.propertyName ?? el.name).text;
            return spec ? follow(spec, original) : localDeclaration(sf, original);
          }
        } else if (!st.exportClause && spec) {
          const found = follow(spec, name);
          if (found) return found;
        }
      }
    }
    return name === "default" ? null : localDeclaration(sf, name);
  };

  /**
   * `lazy(() => import("./x"))`, or a bare loader function handed to a lazy
   * boundary; optionally `.then((m) => ({ default: m.X }))`.
   */
  const lazyTarget = (decl: ts.Node): ts.Node | null => {
    if (ts.isCallExpression(decl)) {
      const callee = decl.expression;
      const calleeName = ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : callee.getText();
      // React.lazy, lazy() and createRetryableLazyErrorBoundary().
      if (!/lazy/i.test(calleeName)) return null;
    } else if (!ts.isArrowFunction(decl) || containsJsx(decl)) {
      return null;
    }
    let spec: string | null = null;
    let member = "default";
    const visit = (n: ts.Node): void => {
      if (
        ts.isCallExpression(n) &&
        n.expression.kind === ts.SyntaxKind.ImportKeyword &&
        n.arguments[0] && ts.isStringLiteral(n.arguments[0])
      ) {
        spec = n.arguments[0].text;
      }
      if (
        ts.isPropertyAssignment(n) &&
        n.name.getText() === "default" &&
        ts.isPropertyAccessExpression(n.initializer)
      ) {
        member = n.initializer.name.text;
      }
      ts.forEachChild(n, visit);
    };
    visit(decl);
    if (spec === null) return null;
    const file = resolveModule(decl.getSourceFile().fileName, spec);
    return file ? exportedDeclaration(file, member) : null;
  };

  const switchedOff = (el: ts.JsxOpeningLikeElement): boolean =>
    el.attributes.properties.some((a) => {
      if (!ts.isJsxAttribute(a)) return false;
      const name = a.name.getText();
      const value = a.initializer && ts.isJsxExpression(a.initializer)
        ? a.initializer.expression?.kind
        : undefined;
      if (name === "horizontal") return value !== ts.SyntaxKind.FalseKeyword;
      return name === "scrollEnabled" && value === ts.SyntaxKind.FalseKeyword;
    });

  /** `sheet` is the opening tag under test; every other overlay is skipped. */
  const scrolls = (
    root: ts.Node,
    sheet: ts.JsxOpeningLikeElement,
    depth: number,
    seen: Set<ts.Node>,
  ): boolean => {
    let found = false;

    const followComponent = (decl: ts.Node | null): void => {
      if (!decl || found || depth >= MAX_COMPONENT_DEPTH || seen.has(decl)) return;
      seen.add(decl);
      found = scrolls(lazyTarget(decl) ?? decl, sheet, depth + 1, seen);
    };

    const element = (el: ts.JsxOpeningLikeElement): boolean => {
      const sf = el.getSourceFile();
      const tag = el.tagName.getText();
      const head = tag.split(".")[0];
      const last = tag.split(".").pop() as string;
      const binding = importBinding(sf, head);
      const name = binding && tag === head && binding.imported !== "default"
        ? binding.imported
        : last;
      // A nested overlay scrolls its own content only.
      if (el === sheet) return true;
      if (kitSheet(sf, tag) !== null || OTHER_OVERLAYS.has(name)) return false;
      if (SCROLLING.has(name)) {
        if (!switchedOff(el)) found = true;
        return true;
      }
      if (tag !== head || /^[a-z]/.test(tag)) return true;
      if (binding) {
        const file = resolveModule(sf.fileName, binding.spec);
        if (file) followComponent(exportedDeclaration(file, binding.imported));
      } else {
        followComponent(localDeclaration(el, tag));
      }
      return true;
    };

    const visit = (n: ts.Node): void => {
      if (found) return;
      if (ts.isJsxElement(n)) {
        if (!element(n.openingElement)) return;
        n.openingElement.attributes.forEachChild(visit);
        n.children.forEach(visit);
        return;
      }
      if (ts.isJsxSelfClosingElement(n)) {
        if (element(n)) n.attributes.forEachChild(visit);
        return;
      }
      // `{body}` / `{renderRows()}`: JSX held in a same-file const or function.
      if (ts.isIdentifier(n) && isValueUse(n)) {
        const decl = localDeclaration(n, n.text);
        if (!decl || seen.has(decl)) return;
        if (containsJsx(decl)) {
          seen.add(decl);
          found = scrolls(decl, sheet, depth, seen);
        } else if (lazyTarget(decl)) {
          followComponent(decl);
        }
        return;
      }
      ts.forEachChild(n, visit);
    };

    visit(root);
    return found;
  };

  const isFitSnap = (expr: ts.Expression, seen = new Set<ts.Node>()): boolean => {
    if (seen.has(expr)) return false;
    seen.add(expr);
    if (
      ts.isParenthesizedExpression(expr) ||
      ts.isAsExpression(expr) ||
      ts.isNonNullExpression(expr)
    ) {
      return isFitSnap(expr.expression, seen);
    }
    if (ts.isConditionalExpression(expr)) {
      return isFitSnap(expr.whenTrue, seen) && isFitSnap(expr.whenFalse, seen);
    }
    if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
      const local = expr.expression.text;
      return FIT_CALLS.has(importBinding(expr.getSourceFile(), local)?.imported ?? local);
    }
    if (ts.isIdentifier(expr)) {
      const decl = localDeclaration(expr, expr.text);
      return decl !== null && ts.isExpression(decl) && isFitSnap(decl, seen);
    }
    return false;
  };

  return (files) => {
    const violations: Violation[] = [];
    for (const file of files) {
      const sf = parse(file);
      if (!sf) continue;
      const ordinals = new Map<string, number>();
      const keys = new Set<string>();
      const visit = (n: ts.Node): void => {
        ts.forEachChild(n, visit);
        if (!ts.isJsxElement(n) && !ts.isJsxSelfClosingElement(n)) return;
        const opening = ts.isJsxElement(n) ? n.openingElement : n;
        if (kitSheet(sf, opening.tagName.getText()) !== "Sheet") return;
        const owner = enclosingName(n);
        const ordinal = (ordinals.get(owner) ?? 0) + 1;
        ordinals.set(owner, ordinal);
        const snap = attributeExpression(opening, "snapPoint");
        if (snap && isFitSnap(snap)) return;
        if (scrolls(n, opening, 0, new Set())) return;
        const testId = attributeExpression(opening, "testID");
        let id = testId && ts.isStringLiteralLike(testId) ? testId.text : `${owner}#${ordinal}`;
        if (keys.has(id)) id = `${id}#${ordinal}`;
        keys.add(id);
        violations.push({
          key: `${file}::${id}`,
          file,
          line: sf.getLineAndCharacterOfPosition(opening.getStart()).line + 1,
        });
      };
      visit(sf);
    }
    return violations;
  };
}

function attributeExpression(
  el: ts.JsxOpeningLikeElement,
  name: string,
): ts.Expression | null {
  for (const a of el.attributes.properties) {
    if (!ts.isJsxAttribute(a) || a.name.getText() !== name || !a.initializer) continue;
    if (ts.isStringLiteral(a.initializer)) return a.initializer;
    if (ts.isJsxExpression(a.initializer)) return a.initializer.expression ?? null;
  }
  return null;
}

/** Nearest enclosing component (a capitalised function or const). */
function enclosingName(node: ts.Node): string {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (
      (ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n) || ts.isClassDeclaration(n)) &&
      n.name && ts.isIdentifier(n.name) && /^[A-Z]/.test(n.name.text)
    ) {
      return n.name.text;
    }
  }
  return "module";
}

/** False for the identifier positions that only name something. */
function isValueUse(n: ts.Identifier): boolean {
  const p = n.parent;
  if (ts.isPropertyAccessExpression(p) && p.name === n) return false;
  if (ts.isJsxAttribute(p) || ts.isPropertyAssignment(p) && p.name === n) return false;
  if (ts.isJsxClosingElement(p)) return false;
  if ((ts.isVariableDeclaration(p) || ts.isFunctionDeclaration(p)) && p.name === n) return false;
  return true;
}

function containsJsx(node: ts.Node): boolean {
  if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) {
    return true;
  }
  return ts.forEachChild(node, (child) => containsJsx(child) || undefined) === true;
}

function compareToBaseline(
  violations: readonly Violation[],
  baseline: Readonly<Record<string, string>>,
): { unlisted: string[]; stale: string[] } {
  const found = new Set(violations.map((v) => v.key));
  return {
    unlisted: violations
      .filter((v) => !(v.key in baseline))
      .map((v) => `${v.key} (${v.file}:${v.line})`),
    stale: Object.keys(baseline).filter((key) => !found.has(key)),
  };
}

const FIX_HINT =
  "This <Sheet> has a fixed height and nothing in it scrolls, so tall content is " +
  "cut off (I-4764-SHEETS-FIT-OR-SCROLL). Use <FitSheet> from components/ui/FitSheet.";
const STALE_HINT =
  "These BASELINE entries no longer match a failing sheet. Delete them.";

function listTsx(dir: string): string[] {
  return fs.readdirSync(path.join(APP_ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      return entry.name === "__tests__" || entry.name === "node_modules" ? [] : listTsx(rel);
    }
    return entry.name.endsWith(".tsx") ? [rel] : [];
  });
}

describe("#4764 I-4764-SHEETS-FIT-OR-SCROLL", () => {
  const diskHost: Host = {
    read: (file) => {
      const full = path.join(APP_ROOT, file);
      return fs.existsSync(full) && fs.statSync(full).isFile()
        ? fs.readFileSync(full, "utf8")
        : undefined;
    },
  };
  let violations: Violation[] = [];
  beforeAll(() => {
    violations = createAnalyzer(diskHost)(SCAN_DIRS.flatMap(listTsx));
  }, 120_000);

  it("has no sheet that neither fits nor scrolls outside the reviewed baseline", () => {
    const { unlisted } = compareToBaseline(violations, BASELINE);
    expect({ hint: unlisted.length ? FIX_HINT : "", unlisted }).toEqual({ hint: "", unlisted: [] });
  });

  it("has no stale baseline entry", () => {
    const { stale } = compareToBaseline(violations, BASELINE);
    expect({ hint: stale.length ? STALE_HINT : "", stale }).toEqual({ hint: "", stale: [] });
  });

  it("gives every baseline entry a reason", () => {
    for (const reason of Object.values(BASELINE)) expect(reason.length).toBeGreaterThan(20);
  });
});

describe("#4764 guard self-tests", () => {
  const HEAD = `
    import { View, Text, ScrollView, FlatList, Modal } from "react-native";
    import { Sheet } from "../ui/Sheet";
    import { FitSheet } from "../ui/FitSheet";
    import { sheetFitHeight } from "../ui/sheetFitHeight";
  `;
  const run = (body: string, extra: Record<string, string> = {}): Violation[] => {
    const files: Record<string, string> = {
      "src/components/x/Case.tsx": HEAD + body,
      ...extra,
    };
    return createAnalyzer({ read: (f) => files[f] })(["src/components/x/Case.tsx"]);
  };
  const sheet = (inner: string, props = 'snapPoint="half"'): string =>
    `export function Case() { return <Sheet ${props}>${inner}</Sheet>; }`;

  it("fails a fixed half sheet with plain Views", () => {
    expect(run(sheet("<View><Text>a</Text></View>")).map((v) => v.key)).toEqual([
      "src/components/x/Case.tsx::Case#1",
    ]);
  });

  it("passes with a ScrollView", () => {
    expect(run(sheet("<ScrollView><View /></ScrollView>"))).toEqual([]);
  });

  it("ignores a scroller named only in a comment or a string", () => {
    expect(run(sheet('{/* <ScrollView /> */}<Text>{"<FlatList />"}</Text>'))).toHaveLength(1);
  });

  it("fails an omitted snapPoint", () => {
    expect(run(sheet("<View />", ""))).toHaveLength(1);
  });

  it("passes FitSheet and sheetFitHeight, but not a half-fixed conditional", () => {
    expect(run("export function Case() { return <FitSheet><View /></FitSheet>; }")).toEqual([]);
    expect(run(sheet("<View />", "snapPoint={sheetFitHeight(h, 0)}"))).toEqual([]);
    expect(
      run(sheet("<View />", 'snapPoint={a ? sheetFitHeight(h, 0) : "half"}')),
    ).toHaveLength(1);
  });

  it("rejects a stale baseline entry and names an unlisted one", () => {
    const found = run(sheet("<View />"));
    expect(compareToBaseline(found, { "gone.tsx::Case#1": "x" }).stale).toEqual([
      "gone.tsx::Case#1",
    ]);
    expect(compareToBaseline(found, {}).unlisted).toHaveLength(1);
    expect(compareToBaseline(found, { [found[0].key]: "x" })).toEqual({ unlisted: [], stale: [] });
  });

  it("detects an aliased import and SheetMobile", () => {
    for (const from of ["../ui/Sheet", "../ui/SheetMobile"]) {
      expect(
        run(`import { Sheet as Panel } from "${from}";
          export function Case() { return <Panel testID="p"><View /></Panel>; }`),
      ).toHaveLength(1);
    }
  });

  it("does not count horizontal, disabled or other-overlay scrollers", () => {
    expect(run(sheet("<ScrollView horizontal />"))).toHaveLength(1);
    expect(run(sheet("<FlatList scrollEnabled={false} />"))).toHaveLength(1);
    expect(run(sheet("<Modal><ScrollView /></Modal>"))).toHaveLength(1);
  });

  it("follows local, imported and lazy components two levels down", () => {
    expect(run(`const Body = () => <ScrollView />; ${sheet("<Body />")}`)).toEqual([]);
    expect(run(`const body = <ScrollView />; ${sheet("{body}")}`)).toEqual([]);
    const chain = {
      "src/components/x/A.tsx": 'import { B } from "./B"; export const A = () => <B />;',
      "src/components/x/B.tsx": 'import { C } from "./C"; export const B = () => <C />;',
      "src/components/x/C.tsx":
        'import { ScrollView } from "react-native"; export const C = () => <ScrollView />;',
    };
    expect(run(`import { B } from "./B"; ${sheet("<B />")}`, chain)).toEqual([]);
    expect(run(`import { A } from "./A"; ${sheet("<A />")}`, chain)).toHaveLength(1);
    expect(
      run(`const L = React.lazy(() => import("./C").then((m) => ({ default: m.C })));
        ${sheet("<L />")}`, chain),
    ).toEqual([]);
  });
});
