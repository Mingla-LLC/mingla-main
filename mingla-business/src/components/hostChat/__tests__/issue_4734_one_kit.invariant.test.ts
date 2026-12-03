// MINGLA-INVARIANT: I-HOST-CHAT-ONE-KIT | issue #4734 | Every Host chat thread draws its messages with the one Host chat kit (an inverted HostChatThread with a keyboard frame and composer), never the keyboard-aware ScrollView and never scrollToEnd; the kit is reached only through loadHostChatKit(), the kit's single dynamic import, and its modules are never statically imported by a screen, so it stays out of the eager bundle and __common; and the kit holds no module-scope expo-* or AsyncStorage import.
/**
 * I-HOST-CHAT-ONE-KIT — a source scan.
 *
 * FAILS ON REVERT: put SmartScrollView's ScrollView or a scrollToEnd call back
 * into a thread listed below, render a thread's messages without
 * HostChatThread, import() the kit from anywhere but loadHostChatKit.ts, import
 * a kit module statically from a screen, or add a module-scope expo-* /
 * AsyncStorage import to the kit, and a test below fails.
 *
 * Later waves of #4734 add the brand group thread, the enquiry thread, the
 * guest chat and Ari to THREADS as they move onto the kit.
 */
import { describe, expect, test } from "@jest/globals";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..", "..", "..", "..");
const read = (relativePath: string): string => readFileSync(join(ROOT, relativePath), "utf8");

/** Screens whose message list is the kit's. */
const THREADS = [
  "src/components/minglaTeam/TeamThreadScreen.tsx",
  "src/components/support/SupportThreadCore.tsx",
];

const KIT_DIR = "src/components/hostChat";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = join(dir, name);
    if (name === "node_modules" || name === "__tests__") continue;
    if (statSync(join(ROOT, rel)).isDirectory()) walk(rel, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(rel);
  }
  return out;
}

/** The code with block and line comments removed, so comments never count. */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("I-HOST-CHAT-ONE-KIT", () => {
  test.each(THREADS)("%s draws its messages with HostChatThread", (file) => {
    const text = code(read(file));
    expect(text).toContain("HostChatThread");
    expect(text).toContain("hostChatKit()");
  });

  test.each(THREADS)("%s has no keyboard-aware ScrollView and no scrollToEnd", (file) => {
    const text = code(read(file));
    expect(text).not.toMatch(/scrollToEnd/);
    expect(text).not.toMatch(/import\s*\{[^}]*\bScrollView\b[^}]*\}\s*from\s*["'][^"']*SmartScrollView["']/);
    expect(text).not.toMatch(/<ScrollView[\s>]/);
  });

  test("the kit itself never uses the keyboard-aware ScrollView or scrollToEnd", () => {
    for (const file of walk(KIT_DIR)) {
      const text = code(read(file));
      expect(`${file}: ${/scrollToEnd/.test(text)}`).toBe(`${file}: false`);
      expect(`${file}: ${/SmartScrollView/.test(text)}`).toBe(`${file}: false`);
    }
  });

  test("the kit is imported dynamically only by loadHostChatKit.ts", () => {
    const loader = `${KIT_DIR}/loadHostChatKit.ts`;
    const dynamic = /import\(\s*["'][^"']*(?:hostChat\/kit|\.\/kit)["']\s*\)/;
    const offenders = [...walk("src"), ...walk("app")].filter((file) => file !== loader && dynamic.test(code(read(file))));
    expect(offenders).toEqual([]);
    expect(code(read(loader))).toMatch(dynamic);
    expect(code(read(loader)).match(/\bimport\(/g)).toHaveLength(1);
  });

  test("no file outside the kit imports a kit module statically (type imports and the loader are allowed)", () => {
    const staticKit = /^\s*import\s+(?!type\b)[^;]*?from\s*["'][^"']*hostChat\/([A-Za-z]+)["']/gm;
    const offenders: string[] = [];
    for (const file of [...walk("src"), ...walk("app")]) {
      if (file.startsWith(KIT_DIR)) continue;
      for (const match of code(read(file)).matchAll(staticKit)) {
        if (match[1] !== "loadHostChatKit") offenders.push(`${relative(ROOT, join(ROOT, file))} -> ${match[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("the kit has no module-scope expo-* or AsyncStorage import", () => {
    const bad = /(?:from\s*|import\s*|require\(\s*)["'](?:expo-[^"']*|expo|@react-native-async-storage\/async-storage)["']/;
    const offenders = walk(KIT_DIR).filter((file) => bad.test(code(read(file))));
    expect(offenders).toEqual([]);
  });

  test("the kit reaches the keyboard only through the platform-split wrappers (I-1104-NO-KBC-ON-WEB)", () => {
    for (const file of walk(KIT_DIR)) {
      expect(code(read(file))).not.toMatch(/react-native-keyboard-controller/);
    }
  });
});
