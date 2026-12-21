// MINGLA-INVARIANT: I-4969-SHEET-HANDOFF | issue #4969 | a native window opened because another closed opens only from the closing surface's onDismissed; no Sheet is a Suspense fallback
"use strict";
/**
 * #4969 — structural check for I-4969-SHEET-HANDOFF. CommonJS, no dependencies of
 * its own: the caller passes its own `typescript` module.
 *
 * iOS shows one native window at a time. Code that closes one window and, in
 * the same function, presents another (a Sheet, a picker, a system share, an
 * alert) leaves the phone with a dead dimmed screen. The one safe way is the
 * closing surface's `onDismissed` (Host: `useSheetHandoff().closeThen`).
 *
 * Flags, per function body (nested functions are their own bodies; a
 * requestAnimationFrame / setTimeout callback counts as the same body):
 *   rule 1 a `setXxxOpen|Visible|Shown|Showing|setShowXxx(false)` followed later
 *          by a window opener (same-shaped setter with `true`, a native picker,
 *          Share.share, showAlert / Alert.alert, openContentShare). A setter
 *          only counts when its state really drives a window: the state is
 *          passed as `visible={state}` / `open={state}` to an element in the
 *          same file (so `setShowSaved(false)` or an animation flag is not a
 *          window). Navigation (router.push) is not a window presentation and
 *          is out of scope (spec deviation, noted on #4969).
 *   rule 2 a <Suspense> whose fallback renders a Sheet / Modal / *Sheet.
 * Escape hatch: `// sheet-handoff-ok: <reason of 10+ characters>` on the closing
 * call's line or the line above. Callers cap the number of markers.
 */
const fs = require("fs");
const path = require("path");

const SETTER = /^set\w*(Open|Visible|Shown|Showing)$|^setShow\w+$/;
const OPENER_FUNCTIONS = new Set([
  "launchImageLibraryAsync",
  "launchCameraAsync",
  "getDocumentAsync",
  "pickBrandGroupFiles",
  "openContentShare",
  "showAlert",
]);
const OPENER_MEMBERS = new Set([
  "Share.share",
  "Alert.alert",
]);
const DEFER = new Set(["requestAnimationFrame", "setTimeout"]);
const MARKER = /\/\/\s*sheet-handoff-ok:\s*(\S.{9,})/;

function isFunctionLike(ts, node) {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  );
}

function calleeName(ts, expr) {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression)) {
    return `${expr.expression.text}.${expr.name.text}`;
  }
  return null;
}

function literalBool(ts, arg) {
  if (!arg) return null;
  if (arg.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (arg.kind === ts.SyntaxKind.FalseKeyword) return false;
  return null;
}

/** Collect closers and openers of ONE function body, in source order. */
function collectEvents(ts, body, source, windows) {
  const events = [];
  const drivesWindow = (name) => windows.has(stateNameOf(name));
  const visit = (node, deferred) => {
    if (node !== body && isFunctionLike(ts, node)) return; // its own body
    if (ts.isCallExpression(node)) {
      const name = calleeName(ts, node.expression);
      const flag = literalBool(ts, node.arguments[0]);
      if (name && SETTER.test(name) && flag === false && !deferred && drivesWindow(name)) {
        events.push({ kind: "close", pos: node.getStart(source), node });
      } else if (name && SETTER.test(name) && flag === true && drivesWindow(name)) {
        events.push({ kind: "open", pos: node.getStart(source), node });
      } else if (name && (OPENER_FUNCTIONS.has(name) || OPENER_MEMBERS.has(name))) {
        events.push({ kind: "open", pos: node.getStart(source), node });
      }
      if (name && DEFER.has(name)) {
        for (const arg of node.arguments) {
          if (isFunctionLike(ts, arg)) {
            ts.forEachChild(arg.body, (child) => visit(child, true));
            if (!ts.isBlock(arg.body)) visit(arg.body, true);
          }
        }
        return;
      }
    }
    ts.forEachChild(node, (child) => visit(child, deferred));
  };
  if (body) {
    if (ts.isBlock(body)) ts.forEachChild(body, (child) => visit(child, false));
    else visit(body, false);
  }
  return events;
}

/** `setFooOpen` -> "fooOpen"; `setShowFoo` -> "showFoo". */
function stateNameOf(setter) {
  const base = setter.slice(3);
  return base.charAt(0).toLowerCase() + base.slice(1);
}

/** State names the file passes as `visible={...}` / `open={...}` to some element. */
function windowStates(ts, source) {
  const names = new Set();
  const visit = (node) => {
    if (ts.isJsxAttribute(node) && /^(visible|open|isVisible|isOpen)$/.test(node.name.getText()) && node.initializer) {
      const collect = (n) => {
        if (ts.isIdentifier(n)) names.add(n.text);
        ts.forEachChild(n, collect);
      };
      collect(node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

function fallbackShowsWindow(ts, node) {
  let found = null;
  const visit = (n) => {
    if (found) return;
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const tag = n.tagName.getText();
      if (tag === "Sheet" || tag === "Modal" || /Sheet$/.test(tag)) found = tag;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

/**
 * @param {typeof import("typescript")} ts
 * @returns {{violations: object[], markers: object[]}}
 */
function checkSource(ts, fileName, text) {
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const lines = text.split("\n");
  const windows = windowStates(ts, source);
  const violations = [];
  const markers = [];
  const lineOf = (pos) => source.getLineAndCharacterOfPosition(pos).line;
  const markerFor = (line) => {
    for (const candidate of [line, line - 1]) {
      const match = MARKER.exec(lines[candidate] || "");
      if (match) return { line: candidate + 1, reason: match[1].trim() };
    }
    return null;
  };

  const visit = (node) => {
    if (isFunctionLike(ts, node) && node.body) {
      const events = collectEvents(ts, node.body, source, windows).sort((a, b) => a.pos - b.pos);
      events.forEach((event, index) => {
        if (event.kind !== "close") return;
        const next = events.slice(index + 1).find((later) => later.kind === "open");
        if (!next) return;
        const line = lineOf(event.pos);
        const marker = markerFor(line);
        if (marker) {
          markers.push({ file: fileName, ...marker });
          return;
        }
        violations.push({
          file: fileName,
          line: line + 1,
          rule: 1,
          message: `closes a window (${event.node.getText().slice(0, 40)}) then opens another in the same function (line ${lineOf(next.pos) + 1}); open from the closing surface's onDismissed (useSheetHandoff().closeThen)`,
        });
      });
    }
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      if (opening.tagName.getText() === "Suspense") {
        const fallback = opening.attributes.properties.find(
          (prop) => ts.isJsxAttribute(prop) && prop.name.getText() === "fallback",
        );
        const tag = fallback ? fallbackShowsWindow(ts, fallback) : null;
        if (tag) {
          violations.push({
            file: fileName,
            line: lineOf(opening.getStart(source)) + 1,
            rule: 2,
            message: `<Suspense> fallback renders <${tag}>: a window swapped for a window freezes iOS; suspend inside one Sheet instead`,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { violations, markers };
}

function walk(dir, files) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "__tests__" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(web|test|d)\.(ts|tsx)$/.test(entry.name) && !/\.d\.ts$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

/** Run over every native-reachable source file under `roots`. */
function checkTree(ts, roots) {
  const violations = [];
  const markers = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const file of walk(root, [])) {
      const result = checkSource(ts, file, fs.readFileSync(file, "utf8"));
      violations.push(...result.violations);
      markers.push(...result.markers);
    }
  }
  return { violations, markers };
}

module.exports = { checkSource, checkTree, MAX_MARKERS_PER_APP: 5 };
