/**
 * #4734 fault 2 (links do not open) — happy path in the threads.
 *
 * A message body in team chat and in support renders its links as real links
 * (accessibilityRole "link") that call the opener with the right address, and a
 * failed open says "Couldn't open this link." and leaves the screen alone.
 * No raw toLocaleString() text is drawn by either thread (SC-9).
 *
 * FAILS ON REVERT: put team or support message bodies back to plain <Text>, drop
 * the opener, or draw a raw toLocaleString() time and a test below fails.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/* eslint-disable @typescript-eslint/no-require-imports */
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => {
    root: { findAll: (predicate: (node: { props: Record<string, unknown> }) => boolean) => { props: Record<string, unknown> }[] };
    unmount: () => void;
  };
  act: (work: () => void | Promise<void>) => Promise<void>;
};
const { HostChatText } = require("../HostChatText") as typeof import("../HostChatText");
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = join(__dirname, "..", "..", "..", "..");
const source = (relative: string): string => readFileSync(join(ROOT, relative), "utf8");

describe("#4734 links in a message are real links", () => {
  test("https, www., a bare usemingla.com path, host.usemingla.com and mingla-business:// all render link roles that open the right address", async () => {
    const opened: string[] = [];
    let tree!: ReturnType<typeof TestRenderer.create>;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        <HostChatText
          text="a https://x.com/a b www.y.com c usemingla.com/e/x d host.usemingla.com/events e mingla-business://event/1 f javascript:alert(1) g a@b.com"
          onOpenLink={(url) => opened.push(url)}
          linkLabel={(url) => `Link öffnen ${url}`}
        />,
      );
    });
    // findAll returns the composite and the host node of each Text: one press handler per link.
    const handlers = [...new Set(
      tree.root.findAll((node) => node.props.accessibilityRole === "link" && typeof node.props.onPress === "function").map((node) => node.props.onPress as () => void),
    )];
    expect(handlers).toHaveLength(5);
    // The label is the caller's translated words, never an English default.
    expect(tree.root.findAll((node) => node.props.accessibilityRole === "link" && node.props.accessibilityLabel === "Link öffnen https://x.com/a").length).toBeGreaterThan(0);
    await TestRenderer.act(async () => {
      for (const press of handlers) press();
    });
    expect(opened).toEqual([
      "https://x.com/a",
      "https://www.y.com",
      "https://usemingla.com/e/x",
      "https://host.usemingla.com/events",
      "mingla-business://event/1",
    ]);
    await TestRenderer.act(async () => tree.unmount());
  });

  test("plain text and a mention render with no link role", async () => {
    let tree!: ReturnType<typeof TestRenderer.create>;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(<HostChatText text="see you at 6, @Zara" mentionNames={["Zara"]} onOpenLink={() => undefined} linkLabel={(url) => url} />);
    });
    expect(tree.root.findAll((node) => node.props.accessibilityRole === "link")).toHaveLength(0);
    await TestRenderer.act(async () => tree.unmount());
  });
});

describe("#4734 team chat and support draw message text with the kit and tell a failed open", () => {
  test("both bodies are HostChatText with the opener, and a rejected open says so", () => {
    const team = source("src/components/minglaTeam/TeamThreadScreen.tsx");
    expect(team).toContain("<HostChatText");
    expect(team).toContain("onOpenLink={onOpenLink}");
    expect(team).toContain('.catch(() => setToast(t("chat.link_failed")))');
    const support = source("src/components/support/SupportThreadCore.tsx");
    expect(support).toContain("<HostChatText text={message.content} onOpenLink={openLink}");
    expect(support).toContain('showAlert(t("chat.link_failed")');
  });

  test("gap 2: \"Couldn't open this link.\" is the locale key chat.link_failed in all 29 languages, and its English loads with the kit", () => {
    const english = JSON.parse(source("src/i18n/locales/en/hostChat.json")) as { chat: { link_failed: string } };
    expect(english.chat.link_failed).toBe("Couldn't open this link.");
    const languages = "ar bin bn de el es fr ha he hi id ig it ja ko ms nl pl pt ro ru sv th tr uk vi yo zh".split(" ");
    for (const language of languages) {
      const copy = JSON.parse(source(`src/i18n/locales/${language}/brandGroupMedia.json`)) as { chat: { link_failed?: string } };
      expect(`${language}: ${typeof copy.chat.link_failed === "string" && copy.chat.link_failed.length > 0 && copy.chat.link_failed !== english.chat.link_failed}`).toBe(`${language}: true`);
    }
    // The kit registers its English on load; no screen hard-codes the words.
    expect(source("src/components/hostChat/kit.ts")).toContain("addHostChatEnglish();");
    for (const file of ["src/components/minglaTeam/TeamThreadScreen.tsx", "src/components/support/SupportThreadCore.tsx"]) {
      expect(source(file)).not.toContain("Couldn't open this link.");
    }
  });

  test("neither thread draws a raw toLocaleString() time (SC-9)", () => {
    for (const file of ["src/components/minglaTeam/TeamThreadScreen.tsx", "src/components/support/SupportThreadCore.tsx"]) {
      const code = source(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
      expect(`${file}: ${/toLocaleString\(/.test(code)}`).toBe(`${file}: false`);
      expect(`${file}: ${/kit\.chatTimeLabel\(/.test(code)}`).toBe(`${file}: true`);
    }
  });
});
