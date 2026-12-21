// @ts-nocheck — Deno-runtime source suite; app-mobile's tsc sweep has no Deno globals.
//
// Issue #4969 (Samsung A72 findings, Explorer one-on-one chat):
//   * the attach tiles never truncate: the first tile uses the short
//     chat:attachLibraryTile ("Photos" and its translations, every locale), no
//     tile label has numberOfLines, tiles grow (minHeight) instead of a fixed
//     height, and the screen-reader label stays the long "Photos and videos";
//   * the GIF step clamps to the room above the composer, so with the keyboard
//     open its header, back button and search field stay below the status bar.
//
// FAILS-ON-REVERT: restore numberOfLines on the tile label, the fixed 84 tile
// height, or the fixed 55% GIF step height.
import { gifStepHeight } from "../gifStepHeight.ts";

const read = (rel: string) => Deno.readTextFile(new URL(rel, import.meta.url));
function ok(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}

Deno.test("tile labels wrap instead of truncating, and the first tile has a short label", async () => {
  const sheet = await read("../ChatAttachSheet.tsx");
  const label = sheet.slice(sheet.indexOf("styles.tileLabel}"), sheet.indexOf("</Text>", sheet.indexOf("styles.tileLabel}")));
  ok(label.includes("styles.tileLabel") && !label.includes("numberOfLines"), "tile label has no numberOfLines");
  ok(sheet.includes('title: t("chat:attachLibraryTile"), a11y: t("chat:attachLibrary")'), "short visible label, long a11y label");
  ok(sheet.includes("accessibilityLabel={row.a11y ?? row.title}"), "a11y label wired");
  ok(/tile: \{[^}]*minHeight: 84/.test(sheet) && !/tile: \{[^}]*\n    height: 84/.test(sheet), "tile grows, no fixed height");
});

Deno.test("every locale carries chat:attachLibraryTile", async () => {
  let count = 0;
  for await (const dir of Deno.readDir(new URL("../../../i18n/locales/", import.meta.url))) {
    if (!dir.isDirectory) continue;
    const json = JSON.parse(await Deno.readTextFile(new URL(`../../../i18n/locales/${dir.name}/chat.json`, import.meta.url)));
    ok(typeof json.attachLibraryTile === "string" && json.attachLibraryTile.length > 0 && json.attachLibraryTile.length <= 14, `${dir.name} has a short tile label`);
    count++;
  }
  ok(count >= 29, "all locales checked");
});

Deno.test("the GIF step clamps to the room above the composer", () => {
  ok(gifStepHeight(800) === 440, "no room reported: 55% of the window");
  ok(gifStepHeight(800, 900) === 440, "plenty of room: 55%");
  ok(gifStepHeight(800, 300) === 300, "keyboard open: shrinks to the room");
  ok(gifStepHeight(800, 300.9) === 300, "whole points");
  ok(gifStepHeight(800, -20) === 0, "never negative");
  ok(gifStepHeight(800, Number.NaN) === 440, "bad number falls back to 55%");
});

Deno.test("the chat passes the room left under the status bar and header", async () => {
  const ui = await read("../../MessageInterface.tsx");
  ok(/attachSheetAvailableHeight = Math\.max\(\s*0,\s*currentWindowHeight - safeInsets\.top - CHAT_HEADER_ALLOWANCE - finalInputBottom - ATTACH_CAPSULE_ALLOWANCE/.test(ui), "room maths");
  ok(ui.includes("availableHeight={attachSheetAvailableHeight}"), "passed to the sheet");
  const sheet = await read("../ChatAttachSheet.tsx");
  ok(sheet.includes("{ height: gifStepHeight(windowHeight, availableHeight) }"), "GIF step height is clamped");
});
