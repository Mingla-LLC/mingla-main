// MINGLA-INVARIANT: I-4832-NO-CONDITIONAL-NATIVE-SURFACE-MOUNT | issue #4832 | A native-surface component (an RN Modal wrapper, a wrapInRNModal BaseBottomSheet, ExpandedCardModal, a NativeModalLifecycleAdapter user) is never mounted behind a JSX condition (`cond &&`, `cond ? … :`) unless the exact file, component and condition are on NATIVE_SURFACE_MOUNT_ALLOWLIST with a reason: a condition that can flip false while the window is up unmounts a presented native window and freezes every touch.
// MINGLA-INVARIANT: I-4832-NO-NAVIGATE-UNDER-CLOSING-WINDOW | issue #4832 | A handler that closes a native-surface window (its visibility setter to false/null) never navigates in the same synchronous turn (an on{View,Open,Navigate,Go,Back,Message}* callback, router/navigation calls, setCurrentPage) unless the file, setter and call are on CLOSE_THEN_NAVIGATE_ALLOWLIST with a reason: the navigation can unmount the host (an overlay replaces the tabs, a screen is replaced) while the window is still up. Defer it with runAfterClosingWindowsGone.
//
// Structural gate, run by orch-1063-single-modal-instance.test.tsx (T-6) in the
// existing CI batch. It scans app-mobile/app and app-mobile/src (tests excluded):
//   1. finds every native-surface component: a file Foo.tsx that exports Foo and
//      renders a react-native <Modal>, a <BaseBottomSheet … wrapInRNModal> or a
//      <NativeModalLifecycleAdapter>; plus a raw <Modal> from react-native and an
//      inline <BaseBottomSheet … wrapInRNModal>;
//   2. finds every JSX mount of one directly behind `&&`, `?` or `:` (an
//      <ErrorBoundary> or fragment wrapper is looked through);
//   3. fails on any mount whose (file, component, condition) is not allowlisted,
//      and on any allowlist entry that no longer matches a mount (stale).
// How to fix a failure: keep the component mounted and flip only `visible`, or
// render it while `show || surfaceUp` / from useRetainedWhilePresented(…, id) so
// the condition stays true until the native window is gone (see app/index.tsx
// Preferences). Allowlist a mount only when its condition cannot flip while the
// window is up, and say why.

/* global __dirname */
const fs = require("node:fs");
const path = require("node:path");

const RETAINED = "Retained: the condition stays true until this window's nativeSurfaceStore entry is gone (useRetainedWhilePresented / hasSurfaceEntry), so the window always closes natively before the mount goes.";
const LATCHED = "Latched: useLatchedValue keeps the last non-null value, so once mounted the window stays mounted (a hidden RN Modal renders nothing) and the live condition only drives `visible`.";
const SAME_USER = "Stable while presented: the signed-in user id cannot change while this full-screen paywall is up (signing out needs the Profile screen it covers); showPaywall only drives isVisible.";

/** file (relative to app-mobile) | component | normalized condition → reason */
const NATIVE_SURFACE_MOUNT_ALLOWLIST = [
  // ── #4832 fixes: retained until the native window is gone ──────────────────
  { file: "app/index.tsx", component: "CustomPaywallScreen", condition: "user?.id && (showPaywall || paywallSurfaceUp)", reason: RETAINED },
  { file: "app/index.tsx", component: "PostExperienceModal", condition: "retainedReviewTarget", reason: RETAINED },
  { file: "app/index.tsx", component: "PreferencesSheet", condition: "collabPreferencesShown", reason: RETAINED },
  { file: "app/index.tsx", component: "PreferencesSheet", condition: "collabPreferencesShown ? (…) : showPreferences || preferencesSurfaceUp", reason: RETAINED },
  { file: "src/components/MessageInterface.tsx", component: "ExpandedCardModal", condition: "retainedChatCard", reason: RETAINED },
  { file: "src/components/MessageInterface.tsx", component: "PreferencesSheet", condition: "retainedPrefsSessionId", reason: RETAINED },
  // [TEST-MOD-APPROVED #4943] SessionViewModal (dead Boards view) is deleted; its two mounts left with it.
  { file: "src/components/activity/CalendarTab.tsx", component: "ProposeDateTimeModal", condition: "retainedRescheduleEntry", reason: RETAINED },
  { file: "src/components/activity/CalendarTab.tsx", component: "ExpandedCardModal", condition: "retainedModalTarget", reason: RETAINED },
  { file: "src/components/activity/SavedTab.tsx", component: "ExpandedCardModal", condition: "retainedModalTarget", reason: RETAINED },
  { file: "src/components/profile/ViewFriendProfileScreen.tsx", component: "ExpandedCardModal", condition: "retainedModalTarget", reason: RETAINED },

  // ── #4832 fixes: latched once mounted ──────────────────────────────────────
  { file: "src/components/MessageInterface.tsx", component: "CollabDeckSheet", condition: "collabDeckSessionId", reason: LATCHED },
  { file: "src/components/MessageInterface.tsx", component: "PlanPlaceSuggestSheet", condition: "planSheetsConversationId", reason: LATCHED },
  { file: "src/components/MessageInterface.tsx", component: "PlanCommentsSheet", condition: "planSheetsConversationId", reason: LATCHED },
  { file: "src/components/MessageInterface.tsx", component: "PlanFormSheet", condition: "planSheetsConversationId", reason: LATCHED },
  { file: "src/components/MessageInterface.tsx", component: "PlanMatchesSheet", condition: "planSheetsConversationId", reason: LATCHED },
  { file: "src/components/MessageInterface.tsx", component: "PlansSheet", condition: "planSheetsConversationId", reason: LATCHED },
  { file: "app/purchases/[kind]/[id].tsx", component: "DoorModeModal", condition: "doorContent", reason: LATCHED },
  { file: "app/purchases/[kind]/[id].tsx", component: "RsvpPassSheet", condition: "rsvpPassRow", reason: LATCHED },
  { file: "src/components/purchases/SharedPurchaseDetail.tsx", component: "DoorModeModal", condition: "doorPasses", reason: LATCHED },
  { file: "src/components/purchases/VenuePurchaseDetail.tsx", component: "DoorModeModal", condition: "doorPass !== null", reason: LATCHED },
  { file: "src/components/purchases/VenuePurchaseDetail.tsx", component: "DoorModeModal", condition: "memberDoorPass !== null", reason: LATCHED },
  { file: "src/screens/Event/ConsumerEventDetailScreen.tsx", component: "RsvpPassSheet", condition: "guestPassRow !== null", reason: LATCHED },
  { file: "src/components/expandedCard/ActionButtons.tsx", component: "BaseBottomSheet", condition: "flow.pickerMounted", reason: LATCHED },
  { file: "src/components/ProfilePage.tsx", component: "AccountSettings", condition: "accountSettingsOpenedRef.current", reason: "Latched (ORCH-0991): the ref turns true on first open and never back, so the sheet stays mounted for the life of ProfilePage." },
  { file: "src/components/ProfilePage.tsx", component: "BillingSheet", condition: "billingSheetOpenedRef.current", reason: "Latched (ORCH-0991): the ref turns true on first open and never back, so the sheet stays mounted for the life of ProfilePage." },

  // ── Stable: the condition cannot flip while the window is up ───────────────
  { file: "src/components/CustomPaywallScreen.tsx", component: "NativeModalLifecycleAdapter", condition: "presentInline", reason: "Stable: presentInline is a constant prop per call site (true only inside PreferencesSheet), so the page sheet and the inline overlay never swap on one mount." },
  { file: "src/components/ConnectionsPage.tsx", component: "CustomPaywallScreen", condition: "user?.id", reason: SAME_USER },
  { file: "src/components/friends/FriendActionsSheet.tsx", component: "CustomPaywallScreen", condition: "currentUserId", reason: SAME_USER },
  { file: "src/components/profile/BillingSheet.tsx", component: "CustomPaywallScreen", condition: "userId", reason: SAME_USER },
  { file: "src/components/chat/GroupInfoSheet.tsx", component: "AddGroupPeopleSheet", condition: "!managed && !isBrandGuests && conversationId", reason: "Stable: managed, brandGuests and conversationId are GroupInfoSheet props for the one group it was opened on; none changes while it is open." },
  { file: "src/components/ExpandedCardModal.tsx", component: "ConsumerExperienceDetailScreen", condition: "selectedVenueExperience !== null", reason: "Stable while presented: an in-tree screen (its windows are its own children); selectedVenueExperience is cleared only by the screen's own Back, which its open windows cover." },
  { file: "src/components/MessageInterface.tsx", component: "ConsumerEventDetailScreen", condition: "showGroupEventSheet && overlayCard", reason: "Stable while presented: an in-tree screen; showGroupEventSheet is cleared only by its own Back (covered by its open windows) and overlayCard is the conversation's prop." },
  { file: "src/components/LikesPage.tsx", component: "CalendarTab", condition: "activeTab === \"calendar\"", reason: "Known residual (#4832): a tab tap is covered by any open window, but external navigation (a notification or deep link with another Likes tab) can switch tabs under an open card. Same class as the app-wide page switch in app/index.tsx; recorded on the issue, not fixed here." },
];

const APP_MOBILE = (() => {
  const here = path.resolve(__dirname, "../../..");
  return fs.existsSync(path.join(here, "package.json")) ? here : path.resolve(process.cwd(), "app-mobile");
})();

function listSources(root) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "__tests__" || entry.name === "node_modules") continue;
        walk(full);
      } else if (/\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name)) {
        out.push(full);
      }
    }
  };
  for (const dir of ["app", "src"]) walk(path.join(root, dir));
  return out;
}

/** The attribute text of the JSX tag that starts at `start` (`<Name`), braces respected. */
function tagAttributes(src, start) {
  let depth = 0;
  for (let i = start + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (ch === ">" && depth === 0) return src.slice(start, i + 1);
  }
  return src.slice(start);
}

function rendersNativeWindow(src) {
  const rnModal = /import\s*\{[^}]*\bModal\b[^}]*\}\s*from\s*["']react-native["']/.test(src) && /<Modal\b/.test(src);
  if (rnModal || /<NativeModalLifecycleAdapter\b/.test(src)) return true;
  const re = /<BaseBottomSheet\b/g;
  let m;
  while ((m = re.exec(src))) if (/\bwrapInRNModal\b(?!\s*=\s*\{\s*false\s*\})/.test(tagAttributes(src, m.index))) return true;
  return false;
}

/** Native-surface component names, from files Foo.tsx that export Foo and render a native window. */
function nativeSurfaceComponents(sources) {
  const names = new Set(["ExpandedCardModal", "PreferencesSheet"]);
  for (const [file, src] of sources) {
    const base = path.basename(file, ".tsx");
    if (!/^[A-Z]/.test(base)) continue;
    const exported = new RegExp(`export\\s+(?:default\\s+)?(?:function|const|class)\\s+${base}\\b|export\\s+default\\s+${base}\\b`).test(src);
    if (exported && rendersNativeWindow(src)) names.add(base);
  }
  return names;
}

/** Index of the `{` that opens the JSX expression containing `index`. */
function enclosingBrace(src, index) {
  let depth = 0;
  for (let i = index - 1; i >= 0; i--) {
    const ch = src[i];
    if (ch === ")" || ch === "]" || ch === "}") depth++;
    else if (ch === "(" || ch === "[") depth = Math.max(0, depth - 1);
    else if (ch === "{") {
      if (depth === 0) return i;
      depth--;
    }
  }
  return -1;
}

const normalize = (text) => text.replace(/\s+/g, " ").trim();

/** The condition text a mount sits behind. JSX branches before it collapse to `(…)`. */
function conditionOf(src, braceStart, opIndex, op) {
  let text = src.slice(braceStart + 1, opIndex);
  if (op === ":") {
    // the else branch: the condition is everything up to the first top-level `?`
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if ("([{".includes(ch)) depth++;
      else if (")]}".includes(ch)) depth--;
      else if (ch === "?" && depth === 0 && text[i + 1] !== "." && text[i + 1] !== "?" && text[i - 1] !== "?") {
        text = text.slice(0, i);
        break;
      }
    }
  }
  // collapse parenthesised JSX branches of earlier ternary arms
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "(" && /^\(\s*</.test(text.slice(i))) {
      let depth = 0;
      let j = i;
      for (; j < text.length; j++) {
        if (text[j] === "(") depth++;
        else if (text[j] === ")" && --depth === 0) break;
      }
      out += "(…)";
      i = j;
    } else out += text[i];
  }
  return normalize(out);
}

/** Comments blanked out (newlines kept, so line numbers hold). */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
    .replace(/^([ \t]*)\/\/.*$/gm, (line) => line.replace(/[^\n]/g, " "));
}

/** Index just past the `{…}` expression container that starts at `start`. */
function skipBraces(src, start) {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return i + 1;
  }
  return src.length;
}

/** The direct child element tags of the wrapper whose opening tag ends at `from`. */
function directChildTags(src, from) {
  const out = [];
  let depth = 0;
  for (let i = from; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") {
      i = skipBraces(src, i) - 1;
      continue;
    }
    if (ch !== "<") continue;
    if (src[i + 1] === "/") {
      if (depth === 0) return out;
      depth--;
      i = src.indexOf(">", i);
      continue;
    }
    if (src[i + 1] === ">") {
      depth++;
      i++;
      continue;
    }
    const name = /^<([A-Za-z][\w.]*)/.exec(src.slice(i, i + 80));
    if (!name) continue;
    const tag = tagAttributes(src, i);
    if (depth === 0) out.push({ name: name[1], index: i, tag });
    if (!/\/>$/.test(tag)) depth++;
    i += tag.length - 1;
  }
  return out;
}

const WRAPPER_RE = /^<(?:ErrorBoundary|React\.Fragment)?>/;

/** Every conditional mount of a native-surface component in `sources` (Map file → text). */
function findConditionalNativeMounts(sources, natives = nativeSurfaceComponents(sources)) {
  const hits = [];
  const re = /(&&|\?|:)\s*\(?\s*<(?:([A-Z][\w.]*)\b|>)/g;
  for (const [file, raw] of sources) {
    const src = stripComments(raw);
    const rnModalImported = /import\s*\{[^}]*\bModal\b[^}]*\}\s*from\s*["']react-native["']/.test(src);
    const isNative = (name, tag) => {
      if (name === "BaseBottomSheet") return /\bwrapInRNModal\b(?!\s*=\s*\{\s*false\s*\})/.test(tag);
      if (name === "Modal") return rnModalImported;
      if (name === "NativeModalLifecycleAdapter") return true;
      return natives.has(name);
    };
    let m;
    while ((m = re.exec(src))) {
      const op = m[1];
      if (op === "?" && (src[m.index + 1] === "." || src[m.index + 1] === "?" || src[m.index - 1] === "?")) continue;
      const tagStart = src.indexOf("<", m.index);
      const root = tagAttributes(src, tagStart);
      const name = m[2];
      let candidates;
      if (!name || WRAPPER_RE.test(root)) {
        if (!WRAPPER_RE.test(root)) continue;
        candidates = directChildTags(src, tagStart + root.length);
      } else {
        candidates = [{ name, index: tagStart, tag: root }];
      }
      const natived = candidates.filter((c) => isNative(c.name, c.tag));
      if (natived.length === 0) continue;
      const brace = enclosingBrace(src, m.index);
      const condition = brace === -1 ? "?" : conditionOf(src, brace, m.index, op);
      for (const c of natived) {
        hits.push({ file, component: c.name, condition, line: src.slice(0, c.index).split("\n").length });
      }
    }
  }
  return hits;
}

const keyOf = (e) => `${e.file} | <${e.component}> | ${e.condition}`;

function checkAgainstAllowlist(hits, allowlist = NATIVE_SURFACE_MOUNT_ALLOWLIST) {
  const allowed = new Map(allowlist.map((e) => [keyOf(e), e]));
  const seen = new Set();
  const violations = [];
  for (const hit of hits) {
    const key = keyOf(hit);
    if (allowed.has(key)) seen.add(key);
    else violations.push(`${hit.file}:${hit.line} <${hit.component}> behind \`${hit.condition}\``);
  }
  const stale = allowlist.filter((e) => !seen.has(keyOf(e))).map(keyOf);
  const reasonless = allowlist.filter((e) => typeof e.reason !== "string" || e.reason.trim().length < 20).map(keyOf);
  return { violations, stale, reasonless };
}

// ── I-4832-NO-NAVIGATE-UNDER-CLOSING-WINDOW ──────────────────────────────────
// The chat menu's "View profile" closed its sheet and opened the friend-profile
// overlay in the same handler; the overlay replaces the tabs, so the chat (and
// its still-presented sheet) unmounted: "[native-surface] unmounted while
// presented". The check finds, per file, the setters that drive a native
// window's visibility, then any statement right after `setX(false|null);` in
// the same block that navigates directly (not inside a deferred callback).
const NAVIGATION_CALL_RE = /^\s*(?:void\s+)?(?:on(?:View|Open|Navigate|Go|Back|Message)\w*\??\.?\(|router\.(?:push|replace|navigate|back|dismiss)\w*\(|navigation\.(?:navigate|push|replace|goBack)\(|setCurrentPage\()/;

/** file | setter | normalized call → reason */
const CLOSE_THEN_NAVIGATE_ALLOWLIST = [
  { file: "src/components/HomePage.tsx", setter: "setShowNotificationsModal", call: "onOpenNotificationSettings();", reason: "Deferred by the parent (#4931): app/index.tsx handleOpenNotificationSettings runs in runAfterClosingWindowsGone, so the page only changes once the notifications window has really gone." },
  { file: "src/components/HomePage.tsx", setter: "setShowNotificationsModal", call: "onOpenPairingPlan();", reason: "Deferred by the parent (#4931): app/index.tsx handleOpenPairingPlan runs in runAfterClosingWindowsGone, so the page only changes once the notifications window has really gone." },
  { file: "app/index.tsx", setter: "setShowPaywall", call: "setCurrentPage(\"home\");", reason: "The host survives: app/index.tsx owns the paywall (retained outside the page chain) and setCurrentPage only swaps the tab below it." },
  { file: "app/index.tsx", setter: "setShowPreferences", call: "setCurrentPage(\"home\");", reason: "The host survives: app/index.tsx owns Preferences (retained until dismissed) and setCurrentPage only swaps the tab below it." },
  { file: "app/index.tsx", setter: "setShowCollabPreferences", call: "setCurrentPage(\"home\");", reason: "The host survives: app/index.tsx owns collab Preferences (retained until dismissed) and setCurrentPage only swaps the tab below it." },
  { file: "src/components/MessageInterface.tsx", setter: "setShowMoreOptionsMenu", call: "onOpenAddToBoardModal(friend);", reason: "No unmount: opens the add-to-board modal in the parent while the chat stays mounted, and the menu only reaches it through afterMenuCloses (after MENU_PRESENT_AFTER_DISMISS_MS)." },
  { file: "src/components/purchases/ExperienceStopsCard.tsx", setter: "setSupportOpen", call: "router.push(\"/support/new?from=experience_meeting_point\" as never);", reason: "No unmount: router.push stacks the support screen over this one, which stays mounted underneath until its sheet has gone." },
];

function findCloseThenNavigate(sources, natives = nativeSurfaceComponents(sources)) {
  const hits = [];
  for (const [file, raw] of sources) {
    const src = stripComments(raw);
    const setters = new Set();
    const tagRe = /<([A-Z][\w.]*)\b/g;
    let m;
    while ((m = tagRe.exec(src))) {
      const name = m[1];
      const tag = tagAttributes(src, m.index);
      const native = (name === "BaseBottomSheet" && /\bwrapInRNModal\b/.test(tag)) || name === "Modal" || natives.has(name);
      if (!native) continue;
      const visible = /\b(?:visible|isVisible|isOpen)=\{([^}]*)\}/.exec(tag);
      if (!visible) continue;
      for (const id of visible[1].match(/\b[A-Za-z_]\w*\b/g) ?? []) {
        if (/^(?:show|is)[A-Z]/.test(id) || /(?:Open|Visible)$/.test(id)) setters.add(`set${id[0].toUpperCase()}${id.slice(1)}`);
      }
    }
    for (const setter of setters) {
      const closeRe = new RegExp(`\\b${setter}\\((?:false|null)\\);`, "g");
      let k;
      while ((k = closeRe.exec(src))) {
        let depth = 0;
        let statementStart = k.index + k[0].length;
        for (let j = statementStart; j < src.length; j++) {
          const ch = src[j];
          if (ch === "(" || ch === "[" || ch === "{") depth++;
          else if (ch === ")" || ch === "]") depth--;
          else if (ch === "}") {
            if (depth === 0) break;
            depth--;
          } else if (ch === ";" && depth === 0) {
            const statement = src.slice(statementStart, j + 1);
            if (/^\s*(?:return|break)\b/.test(statement)) break;
            if (NAVIGATION_CALL_RE.test(statement)) {
              hits.push({ file, setter, call: normalize(statement), line: src.slice(0, k.index).split("\n").length });
            }
            statementStart = j + 1;
          }
        }
      }
    }
  }
  return hits;
}

function checkCloseThenNavigate(hits, allowlist = CLOSE_THEN_NAVIGATE_ALLOWLIST) {
  const key = (e) => `${e.file} | ${e.setter} | ${e.call}`;
  const allowed = new Set(allowlist.map(key));
  const seen = new Set();
  const violations = [];
  for (const hit of hits) {
    if (allowed.has(key(hit))) seen.add(key(hit));
    else violations.push(`${hit.file}:${hit.line} ${hit.setter}(false) then \`${hit.call}\` in the same turn`);
  }
  const stale = allowlist.filter((e) => !seen.has(key(e))).map(key);
  const reasonless = allowlist.filter((e) => typeof e.reason !== "string" || e.reason.trim().length < 20).map(key);
  return { violations, stale, reasonless };
}

function loadAppSources(root = APP_MOBILE) {
  const sources = new Map();
  for (const full of listSources(root)) sources.set(path.relative(root, full).split(path.sep).join("/"), fs.readFileSync(full, "utf8"));
  return sources;
}

function runNativeSurfaceMountGate(root = APP_MOBILE) {
  const sources = loadAppSources(root);
  const result = checkAgainstAllowlist(findConditionalNativeMounts(sources));
  const problems = [
    ...result.violations.map((v) => `not allowlisted: ${v}`),
    ...result.stale.map((s) => `stale allowlist entry (no such mount): ${s}`),
    ...result.reasonless.map((s) => `allowlist entry without a reason: ${s}`),
  ];
  const navigation = checkCloseThenNavigate(findCloseThenNavigate(sources));
  problems.push(
    ...navigation.violations.map((v) => `navigates under a closing window: ${v}`),
    ...navigation.stale.map((s) => `stale close-then-navigate entry: ${s}`),
    ...navigation.reasonless.map((s) => `close-then-navigate entry without a reason: ${s}`),
  );
  return problems;
}

/** Self-check: a reintroduced bad mount is caught; a retained one is not flagged as stale. */
function selfCheck() {
  const fixture = new Map([
    ["src/components/Fixture.tsx", 'export function Host() { return (<>{show && (<ExpandedCardModal visible={show} target={t} />)}{ready ? <PreferencesSheet visible /> : null}</>); }'],
  ]);
  const hits = findConditionalNativeMounts(fixture, new Set(["ExpandedCardModal", "PreferencesSheet"]));
  const { violations } = checkAgainstAllowlist(hits, []);
  const navFixture = new Map([
    ["src/components/Fixture.tsx", 'export function Host() { const pick = () => { setShowMenu(false); onViewProfile?.(id); return; }; const ok = () => { setShowMenu(false); runAfterClosingWindowsGone(() => onViewProfile?.(id)); }; return (<BaseBottomSheet visible={showMenu} wrapInRNModal onClose={pick} />); }'],
  ]);
  const nav = checkCloseThenNavigate(findCloseThenNavigate(navFixture, new Set()), []);
  return [...violations, ...nav.violations];
}

module.exports = {
  NATIVE_SURFACE_MOUNT_ALLOWLIST,
  CLOSE_THEN_NAVIGATE_ALLOWLIST,
  findCloseThenNavigate,
  checkCloseThenNavigate,
  findConditionalNativeMounts,
  nativeSurfaceComponents,
  checkAgainstAllowlist,
  loadAppSources,
  runNativeSurfaceMountGate,
  selfCheck,
};

if (require.main === module) {
  const problems = runNativeSurfaceMountGate();
  if (problems.length) {
    console.error(`FAIL I-4832-NO-CONDITIONAL-NATIVE-SURFACE-MOUNT / I-4832-NO-NAVIGATE-UNDER-CLOSING-WINDOW\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  console.log("PASS I-4832-NO-CONDITIONAL-NATIVE-SURFACE-MOUNT");
}
