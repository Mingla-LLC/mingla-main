/**
 * #4737 — a tap on one of a brand's own links, business adapter.
 *
 *   T-1 web: one `brand_custom_link_tapped` with brand_id, brand_slug,
 *       link_position (1-based), link_count, link_host (hostname only) and
 *       surface "buyer_web"; nothing is opened (the anchor opens it);
 *   T-2 native: openBrowserAsync opens the exact url; no event;
 *   T-3 native: a browser failure falls back to Linking.openURL; a second
 *       failure is logged, never swallowed;
 *   T-4 the adapter wires the handler into the renderer and never counts a
 *       custom link as the website CTA (captureOfferingCta "website" /
 *       recordShareDestination "website" stay the brand website's only).
 *
 * fails-on-revert: sending the full url or label fails T-1; dropping the
 * openBrowserAsync call fails T-2; routing custom links through
 * handleOpenExternal fails T-4.
 */
import { readFileSync } from "fs";
import path from "path";

import { describe, expect, jest, test } from "@jest/globals";

import * as rules from "@mingla/brand-rendering/customLinks";

import {
  BRAND_CUSTOM_LINK_TAPPED,
  handleBrandCustomLinkTap,
  type BrandCustomLinkTapDeps,
} from "../brandCustomLinkTap";

const tap = {
  brand: { id: "brand-1", slug: "lantern-room" },
  link: { label: "Secret playlist", url: "https://open.spotify.com/playlist/abc?si=token" },
  position: 2,
  linkCount: 6,
};

const deps = (platform: string): BrandCustomLinkTapDeps & {
  capture: jest.Mock;
  loadRules: jest.Mock;
  openBrowser: jest.Mock;
  openUrl: jest.Mock;
  warn: jest.Mock;
} => ({
  platform,
  capture: jest.fn(),
  loadRules: jest.fn(async () => rules),
  openBrowser: jest.fn(async () => ({ type: "opened" })),
  openUrl: jest.fn(async () => true),
  warn: jest.fn(),
});

describe("#4737 custom link tap (business adapter)", () => {
  test("T-1 web records one event with the stated props and opens nothing", async () => {
    const d = deps("web");
    await handleBrandCustomLinkTap(tap, d);
    expect(d.capture).toHaveBeenCalledTimes(1);
    expect(d.capture).toHaveBeenCalledWith(BRAND_CUSTOM_LINK_TAPPED, {
      brand_id: "brand-1",
      brand_slug: "lantern-room",
      link_position: 2,
      link_count: 6,
      link_host: "open.spotify.com",
      surface: "buyer_web",
    });
    expect(BRAND_CUSTOM_LINK_TAPPED).toBe("brand_custom_link_tapped");
    // One event name: the adapter's constant equals the shared rules' one.
    expect(BRAND_CUSTOM_LINK_TAPPED).toBe(rules.BRAND_CUSTOM_LINK_TAPPED);
    const props = JSON.stringify(d.capture.mock.calls[0]);
    expect(props).not.toContain("Secret playlist");
    expect(props).not.toContain("token");
    expect(d.openBrowser).not.toHaveBeenCalled();
    expect(d.openUrl).not.toHaveBeenCalled();
  });

  test("T-1b web: a failed rules load is logged, never thrown or swallowed", async () => {
    const d = deps("web");
    d.loadRules.mockImplementation(async () => {
      throw new Error("chunk failed");
    });
    await handleBrandCustomLinkTap(tap, d);
    expect(d.capture).not.toHaveBeenCalled();
    expect(d.warn).toHaveBeenCalledTimes(1);
    expect(String(d.warn.mock.calls[0]?.[1])).toContain("chunk failed");
  });

  test("T-2 native opens the in-app browser at the exact url and sends no event", async () => {
    const d = deps("ios");
    await handleBrandCustomLinkTap(tap, d);
    expect(d.openBrowser).toHaveBeenCalledWith(tap.link.url);
    expect(d.openUrl).not.toHaveBeenCalled();
    expect(d.capture).not.toHaveBeenCalled();
  });

  test("T-3 native falls back to Linking, then logs a second failure", async () => {
    const d = deps("android");
    d.openBrowser.mockImplementation(async () => {
      throw new Error("no browser");
    });
    await handleBrandCustomLinkTap(tap, d);
    expect(d.openUrl).toHaveBeenCalledWith(tap.link.url);
    expect(d.warn).not.toHaveBeenCalled();
    d.openUrl.mockImplementation(async () => {
      throw new Error("no handler");
    });
    await handleBrandCustomLinkTap(tap, d);
    expect(d.warn).toHaveBeenCalledTimes(1);
    expect(String(d.warn.mock.calls[0]?.[1])).toContain("no browser");
    expect(String(d.warn.mock.calls[0]?.[1])).toContain("no handler");
  });

  test("T-4 the adapter wires the handler and keeps the website CTA counts truthful", () => {
    const adapter = readFileSync(
      path.join(process.cwd(), "src/components/brand/PublicBrandPage.tsx"),
      "utf8",
    );
    expect(adapter).toContain("onOpenCustomLink: handleOpenCustomLink,");
    // #4737 P1-1 — the rules reach the adapter only through the lazy owner.
    expect(adapter).toContain("loadRules: loadCustomLinks,");
    expect(adapter).not.toMatch(/from "@mingla\/brand-rendering\/customLinks"/);
    expect(adapter).toContain('import("expo-web-browser")');
    expect(adapter).toContain("openBrowserAsync(url)");
    const start = adapter.indexOf("const handleOpenCustomLink = useCallback(");
    const end = adapter.indexOf("const handleOpenEvent = useCallback(");
    expect(start).toBeGreaterThan(-1);
    const handler = adapter.slice(start, end);
    expect(handler).not.toContain("captureOfferingCta");
    expect(handler).not.toContain("recordShareDestination");
    expect(handler).not.toContain("handleOpenExternal");
    const tapModule = readFileSync(
      path.join(process.cwd(), "src/components/brand/brandCustomLinkTap.ts"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    expect(tapModule).not.toMatch(/captureOfferingCta\(|recordShareDestination\(/);
  });
});
