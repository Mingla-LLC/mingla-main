// issue #4921 — HeroSwipeSurface deep-requires a gorhom INTERNAL module,
// `@gorhom/bottom-sheet/src/contexts/gesture`, to read BottomSheetDraggableContext
// (the sheet's content Pan) so the cover swipe can make the sheet wait for it.
// This is a BEHAVIOUR guard, not a version pin: it resolves that exact module from
// app-mobile, loads it, and asserts BottomSheetDraggableContext is a React context.
// It fails only when the internal we depend on actually moves or changes shape, so
// a legitimate gorhom bump that keeps it stays green.
//
// It needs app-mobile's node_modules (gorhom, react, babel). Where they are not
// installed it is skipped, never passed vacuously.
//
// FAILS-ON-REVERT: point the specifier at a path gorhom does not have, or have the
// module export something that is not a context -> this test fails.
//
// Run (from app-mobile): node --test src/components/offering/__tests__/issue_4921_gorhom_draggable_context.implementor.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const appMobile = path.resolve(here, "../../../..");
const SPECIFIER = "@gorhom/bottom-sheet/src/contexts/gesture";
const installed = fs.existsSync(path.join(appMobile, "node_modules/@gorhom/bottom-sheet/package.json"));
const appRequire = createRequire(path.join(appMobile, "package.json"));

test("HeroSwipeSurface requires exactly the guarded specifier", () => {
  const src = fs.readFileSync(path.join(appMobile, "src/components/offering/HeroSwipeSurface.tsx"), "utf8");
  assert.ok(src.includes(`require('${SPECIFIER}')`), "the surface and this guard name the same module");
  assert.ok(src.includes("gorhomGestureContexts.BottomSheetDraggableContext"));
  assert.ok(/\[TRANSITIONAL\] #4921/.test(src), "the deep import keeps its exit condition");
});

test(
  "gorhom's src/contexts/gesture resolves and BottomSheetDraggableContext is a React context",
  { skip: installed ? false : "app-mobile node_modules not installed" },
  () => {
    // Metro resolves the extensionless specifier to the .ts source; Node needs the extension.
    const file = appRequire.resolve(`${SPECIFIER}.ts`);
    const babel = appRequire("@babel/core");
    const { code } = babel.transformSync(fs.readFileSync(file, "utf8"), {
      filename: file,
      babelrc: false,
      configFile: false,
      presets: [appRequire.resolve("@babel/preset-typescript")],
      plugins: [appRequire.resolve("@babel/plugin-transform-modules-commonjs")],
    });
    const mod = { exports: {} };
    new Function("require", "module", "exports", code)(createRequire(file), mod, mod.exports);
    const ctx = mod.exports.BottomSheetDraggableContext;
    assert.ok(ctx !== null && typeof ctx === "object", "BottomSheetDraggableContext is exported");
    assert.equal(ctx.$$typeof, Symbol.for("react.context"), "it is a React context");
    assert.ok("Provider" in ctx && "Consumer" in ctx);
    // gorhom's own content view still provides it, so the context carries the sheet's gesture.
    const draggable = fs.readFileSync(
      appRequire.resolve("@gorhom/bottom-sheet/src/components/bottomSheetDraggableView/BottomSheetDraggableView.tsx"),
      "utf8",
    );
    assert.ok(/<BottomSheetDraggableContext\.Provider value=\{draggableGesture\}>/.test(draggable));
  },
);
