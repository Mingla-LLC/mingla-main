// MINGLA-INVARIANT: I-HOST-CHAT-ONE-KIT | issue #4734 | Every Host chat thread draws its messages with the one Host chat kit (an inverted HostChatThread with a keyboard frame and composer), never the keyboard-aware ScrollView and never scrollToEnd; the kit is reached only through the chat loaders' dynamic import (one per loader, each handing the kit to its own area's holder), and its modules are never statically imported by a screen, so it stays out of the eager bundle and __common; and the kit holds no module-scope expo-* or AsyncStorage import.
/**
 * I-HOST-CHAT-ONE-KIT — a source scan.
 *
 * FAILS ON REVERT: put SmartScrollView's ScrollView or a scrollToEnd call back
 * into a thread listed below, render a thread's messages without
 * HostChatThread, import() the kit from anywhere but a listed loader, import
 * a kit module statically from a screen, or add a module-scope expo-* /
 * AsyncStorage import to the kit, and a test below fails.
 *
 * Wave 3 of #4734 added the enquiry thread, the brand group thread, the guest
 * chat (text, links and time only: its list was already inverted, #2649) and
 * Ari (links only, D7).
 */
import { describe, expect, test } from "@jest/globals";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..", "..", "..", "..");
const read = (relativePath: string): string => readFileSync(join(ROOT, relativePath), "utf8");

/** Screens whose message list is the kit's, and the holder each reads it from. */
const THREADS = [
  "src/components/minglaTeam/TeamThreadScreen.tsx",
  "src/components/support/SupportThreadCore.tsx",
  "src/components/messages/BrandEnquiryThreadScreen.tsx",
  "app/messages/[conversationId].tsx",
];
const HOLDER_CALL: Record<string, string> = {
  "src/components/minglaTeam/TeamThreadScreen.tsx": "teamChatKit()",
  "src/components/support/SupportThreadCore.tsx": "supportChatKit()",
  "src/components/messages/BrandEnquiryThreadScreen.tsx": "enquiryChatKit()",
  "app/messages/[conversationId].tsx": "brandChatKit()",
};

/**
 * The only files that import() the kit, and the holder each hands it to.
 * #4734 gap 1: a loader module two chunks import statically is hoisted into
 * the eager web `__common` chunk, so each loader carries its own import().
 */
const LOADERS: Record<string, string> = {
  "src/components/support/LazySupportScreens.tsx": "module.installSupportChatKit(kit)",
  "app/team/index.tsx": "module.installTeamChatKit(kit)",
  "app/messages/enquiry/[enquiryId].tsx": "module.installEnquiryChatKit(kit)",
  // The Brand group route loads the kit with the Messages words, in its one
  // existing lazy step (BrandGroupMessagesShell), never a new boundary.
  "app/messages/[conversationId].tsx": "installBrandChatKit(kit)",
  "src/components/groupChat/LazyGroupChatPanel.tsx": "module.installGroupChatKit(kit)",
  // Ari's chunk has four loaders (I-ARI-CHAT-ONE-CHUNK); its bubbles load the
  // kit once themselves, for links only (D7).
  "src/components/ari/ariChatKit.ts": "installAriChatKit(kit)",
};

/**
 * Screens that keep their own list but draw message text, links and times
 * with the kit: the guest chat (its list was already inverted, #2649) and Ari
 * (links only, its own look, D7).
 */
const KIT_TEXT: Record<string, { holder: string; uses: string[] }> = {
  "src/components/groupChat/GroupChatPanel.tsx": { holder: "groupChatKit()", uses: ["kit.HostChatText", "kit.chatTimeLabel", "kit.openHostChatLink"] },
  "src/components/ari/ChatBubble.tsx": { holder: "useAriChatKit()", uses: ["kit.linkifyMessageText", "openAriChatLink("] },
};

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
    expect(text).toContain(HOLDER_CALL[file]);
  });

  test.each(THREADS)("%s has no keyboard-aware ScrollView and no scrollToEnd", (file) => {
    const text = code(read(file));
    expect(text).not.toMatch(/scrollToEnd/);
    expect(text).not.toMatch(/import\s*\{[^}]*\bScrollView\b[^}]*\}\s*from\s*["'][^"']*SmartScrollView["']/);
    expect(text).not.toMatch(/<ScrollView[\s>]/);
  });

  test.each(Object.keys(KIT_TEXT))("%s draws message text and links with the kit, never a raw toLocaleString()", (file) => {
    const text = code(read(file));
    expect(text).toContain(KIT_TEXT[file].holder);
    for (const use of KIT_TEXT[file].uses) expect(`${file}: ${text.includes(use)}`).toBe(`${file}: true`);
    expect(text).not.toMatch(/toLocaleString\(/);
  });

  test("the kit itself never uses the keyboard-aware ScrollView or scrollToEnd", () => {
    for (const file of walk(KIT_DIR)) {
      const text = code(read(file));
      expect(`${file}: ${/scrollToEnd/.test(text)}`).toBe(`${file}: false`);
      expect(`${file}: ${/SmartScrollView/.test(text)}`).toBe(`${file}: false`);
    }
  });

  test("the kit is imported dynamically only by the listed loaders, once each, and handed to their holder", () => {
    // A type position (`typeof import("./kit")`) loads nothing, so it does not count.
    const dynamic = /(?<!typeof\s*)import\(\s*["'][^"']*(?:hostChat\/kit|\.\/kit)["']\s*\)/g;
    const offenders = [...walk("src"), ...walk("app")].filter((file) => !(file in LOADERS) && (code(read(file)).match(dynamic) ?? []).length > 0);
    expect(offenders).toEqual([]);
    for (const [loader, handOver] of Object.entries(LOADERS)) {
      expect(`${loader}: ${(code(read(loader)).match(dynamic) ?? []).length}`).toBe(`${loader}: 1`);
      expect(code(read(loader))).toContain(handOver);
    }
  });

  test("no file outside the kit imports a kit module statically (type imports are allowed)", () => {
    const staticKit = /^\s*import\s+(?!type\b)[^;]*?from\s*["'][^"']*hostChat\/([A-Za-z]+)["']/gm;
    const offenders: string[] = [];
    for (const file of [...walk("src"), ...walk("app")]) {
      if (file.startsWith(KIT_DIR)) continue;
      for (const match of code(read(file)).matchAll(staticKit)) {
        offenders.push(`${relative(ROOT, join(ROOT, file))} -> ${match[1]}`);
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

// [#4734 rework 1] The scans above read source only, which the #1047 "no new
// source-only pin" gate refuses as a sole regression proof. This one runs the
// kit's link rule, the one every thread draws its text through.
describe("the kit's one link rule runs (executed behavior)", () => {
  test("a thread's text splits into text and links, and a Host web link stays in the app", async () => {
    const links = await import("../hostChatLinks");
    const tokens = links.linkifyMessageText("see https://host.usemingla.com/messages now");
    expect(tokens.map((token) => token.type)).toEqual(["text", "link", "text"]);
    expect(links.classifyMessageLink("https://host.usemingla.com/messages")).toEqual({ kind: "host_web", path: "/messages" });
  });
});
