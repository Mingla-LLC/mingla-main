// #4737 — tester adversarial suite (a different angle from the implementor's
// R-* table): hostile url corpora, the "client accepts ⇒ server accepts"
// parity with brands_custom_links_valid, server-accepted-but-unsafe stored rows
// never reaching the page, and the tap event never leaking a path, query,
// fragment, credentials or label.
import {
  customLinkTapProps,
  normalizeCustomLinkUrl,
  readCustomLinks,
  validateCustomLinkLabel,
} from "../customLinks";

// The server check (20290101104737) restated in JS: url ^https://[^space cntrl]+$
// at most 1000; label btrim length 1-80 without control characters.
const SERVER_URL = /^https:\/\/[^\s\u0000-\u001f\u007f]+$/;
const serverAcceptsUrl = (url: string): boolean =>
  SERVER_URL.test(url) && url.length <= 1000;
const serverAcceptsLabel = (label: string): boolean => {
  const len = label.replace(/^ +| +$/g, "").length;
  return len >= 1 && len <= 80 && !/[\u0000-\u001f\u007f]/.test(label);
};

// Bidi overrides and zero-width characters must never survive into an href.
const INVISIBLE = /[​-‏‪-‮⁦-⁩﻿]/;

const HOSTILE: string[] = [
  "JaVaScRiPt:alert(1)",
  " \tjavascript:alert(1)",
  "java\tscript:alert(1)",
  "java\nscript:alert(1)",
  "\u0000javascript:alert(1)",
  "%6Aavascript:alert(1)",
  "vbscript:msgbox(1)",
  "VBScript:msgbox(1)",
  "DATA:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
  "ｊａｖａｓｃｒｉｐｔ:alert(1)",
  "https:javascript:alert(1)",
  "https://javascript:alert(1)",
  "‮https://lantern.example",
  "https://lantern.example/‮menu",
  "https://lantern​.example",
  "https://lantern.example　",
  "https://good.example\\@evil.example",
  "https:\\\\evil.example\\path",
  "//evil.example/x",
  "///evil.example",
  "https://аpple.com",
  "HTTPS://LANTERN.EXAMPLE/Menu?x=1#Y",
  "https://lantern.example:443/",
  "https://[::1]/",
  "https://127.0.0.1/",
  "blob:https://lantern.example/uuid",
  "file:///etc/passwd",
  "about:blank",
];

describe("#4737 tester adversarial: custom link url safety", () => {
  test.each(HOSTILE)("A-1 %j is refused or becomes a safe https href the server accepts", (input) => {
    const result = normalizeCustomLinkUrl(input);
    if (!result.ok) return;
    const parsed = new URL(result.url);
    expect(parsed.protocol).toBe("https:");
    expect(parsed.username).toBe("");
    expect(parsed.password).toBe("");
    expect(result.url.startsWith("https://")).toBe(true);
    expect(INVISIBLE.test(result.url)).toBe(false);
    // ASCII only: IDN lookalikes leave as punycode, never as raw unicode.
    expect(/^[\x21-\x7e]+$/.test(result.url)).toBe(true);
    expect(serverAcceptsUrl(result.url)).toBe(true);
  });

  test("A-2 script-like schemes in any case, prefix or width are never ok", () => {
    for (const input of [
      "JaVaScRiPt:alert(1)",
      " \tjavascript:alert(1)",
      "VBScript:msgbox(1)",
      "DATA:text/html;base64,AAAA",
      "ｊａｖａｓｃｒｉｐｔ:alert(1)",
      "https:javascript:alert(1)",
      "file:///etc/passwd",
      "blob:https://lantern.example/uuid",
    ]) {
      expect(normalizeCustomLinkUrl(input).ok).toBe(false);
    }
  });

  test("A-3 protocol-relative and backslash forms resolve to the real host, over https", () => {
    const rel = normalizeCustomLinkUrl("//evil.example/x");
    expect(rel).toEqual({ ok: true, url: "https://evil.example/x" });
    const slash = normalizeCustomLinkUrl("https://good.example\\@evil.example");
    expect(slash.ok && new URL(slash.url).hostname).toBe("good.example");
  });

  test("A-4 an IDN lookalike is stored as punycode, so the host is visible as what it is", () => {
    const r = normalizeCustomLinkUrl("https://аpple.com");
    expect(r.ok && new URL(r.url).hostname).toBe("xn--pple-43d.com");
  });

  test("A-5 every label the editor accepts is one the server accepts", () => {
    for (const label of ["Tickets", "  Menu  ", "a".repeat(40), "Café ☕", " Menu "]) {
      if (validateCustomLinkLabel(label)) expect(serverAcceptsLabel(label.trim())).toBe(true);
    }
    for (const label of ["", "   ", "\t", "a\nb", "a\u0085b", "a".repeat(41)]) {
      expect(validateCustomLinkLabel(label)).toBe(false);
    }
  });
});

describe("#4737 tester adversarial: stored rows the server accepted", () => {
  test("B-1 server-valid but unsafe or broken urls never reach the page; good ones come back normalised", () => {
    const stored = [
      { label: "No dot", url: "https://lantern" },
      { label: "Zero width", url: "https://lantern.example/​" },
      { label: "Bad port", url: "https://javascript:alert(1)" },
      { label: "Creds", url: "https://user:pw@lantern.example" },
      { label: "Upper", url: "https://LANTERN.Example/Menu" },
      { label: "  Tickets  ", url: "https://dice.fm/lantern" },
    ];
    const out = readCustomLinks(stored);
    for (const link of out) {
      expect(serverAcceptsUrl(link.url)).toBe(true);
      expect(INVISIBLE.test(link.url)).toBe(false);
      expect(new URL(link.url).username).toBe("");
    }
    expect(out.map((l) => l.label)).not.toContain("No dot");
    expect(out.map((l) => l.label)).not.toContain("Bad port");
    expect(out.map((l) => l.label)).not.toContain("Creds");
    expect(out).toContainEqual({ label: "Upper", url: "https://lantern.example/Menu" });
    expect(out).toContainEqual({ label: "Tickets", url: "https://dice.fm/lantern" });
  });

  test("B-2 non-array and prototype-polluted shapes read as no links", () => {
    expect(readCustomLinks({ 0: { label: "a", url: "https://a.example" }, length: 1 })).toEqual([]);
    expect(readCustomLinks("[]")).toEqual([]);
    expect(readCustomLinks(JSON.parse('[{"__proto__":{"label":"x","url":"https://x.example"}}]'))).toEqual([]);
  });
});

describe("#4737 tester adversarial: the tap event carries no url detail", () => {
  test("C-1 path, query, fragment, credentials and label never leave in the props", () => {
    const url =
      "https://Shop.Lantern.Example/orders/8812/secret-path?token=TOKSECRET&email=guest%40mail.test#FRAGSECRET";
    const props = customLinkTapProps({
      brand: { id: "b-4737", slug: "lantern-room" },
      url,
      position: 4,
      linkCount: 9,
      surface: "buyer_web",
    });
    const wire = JSON.stringify(props);
    for (const leak of ["orders", "8812", "secret-path", "TOKSECRET", "token", "guest", "mail.test", "FRAGSECRET", "https://"]) {
      expect(wire).not.toContain(leak);
    }
    expect(props.link_host).toBe("shop.lantern.example");
    expect(Object.keys(props).sort()).toEqual(
      ["brand_id", "brand_slug", "link_count", "link_host", "link_position", "surface"],
    );
  });

  test("C-2 an invalid url sends a null host, never the raw string", () => {
    const props = customLinkTapProps({
      brand: { id: "b", slug: "s" },
      url: "javascript:alert(document.cookie)",
      position: 1,
      linkCount: 1,
      surface: "explorer",
    });
    expect(props.link_host).toBeNull();
    expect(JSON.stringify(props)).not.toContain("cookie");
  });
});
