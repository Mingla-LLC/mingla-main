/* eslint-disable import/first */
/**
 * #3720 Slice G — Host Help & Support hub (implementor).
 *
 * Pins:
 *   - Help & Support is support only (#4931)
 *   - communityEmailPrefService keeps the email choice, communityService support availability
 *   - Support still links Help Centre → usemingla.com/help
 *   - Support tab still shows Veronica + ticket start path
 *
 * Fails-on-revert: dropping the Help Centre row turns these red.
 *
 * [TEST-MOD #4420] Help & Support became Announcements and Support (Guides,
 * Roadmap, Ideas and Questions left the Host app). The tab-resolver tests
 * moved to support/__tests__/issue_4420_help_support_entry; the roadmap read
 * left with the roadmap; the wiring pins below follow the new files.
 */
import { describe, expect, jest, test, beforeEach } from "@jest/globals";
import fs from "node:fs";
import path from "node:path";

type DbResult = Promise<{ data: unknown; error: unknown }>;
const fromMock = jest.fn();
const rpcMock = jest.fn<(...args: unknown[]) => DbResult>();

jest.mock("../supabase", () => ({
  supabase: {
    from: (...args: unknown[]) => fromMock(...args),
    rpc: (...args: unknown[]) => rpcMock(...args),
  },
}));

import { getCommunityEmailPrefEnabled, setCommunityEmailPref } from "../communityEmailPrefService";
import { fetchSupportIsOnline } from "../communityService";
import { HELP_CENTRE_URL } from "../../constants/supportHostFacing";

const ROOT = path.resolve(__dirname, "../../..");
const SRC = path.join(ROOT, "src");

function chain(result: { data: unknown; error: unknown }) {
  const q: Record<string, unknown> = {};
  const self = (): typeof q => q;
  q.select = jest.fn(self);
  q.eq = jest.fn(self);
  q.order = jest.fn(self);
  q.maybeSingle = jest.fn(async () => result);
  q.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve(result).then(resolve);
  // Make awaitable as thenable for list queries
  Object.defineProperty(q, Symbol.toStringTag, { value: "Promise" });
  return q;
}

describe("#3720 Host Help & Support hub (implementor)", () => {
  beforeEach(() => {
    fromMock.mockReset();
    rpcMock.mockReset();
  });

  test("email pref defaults ON when no row; RPC sets pref", async () => {
    fromMock.mockReturnValue(
      chain({ data: null, error: null }),
    );
    expect(await getCommunityEmailPrefEnabled()).toBe(true);

    rpcMock.mockResolvedValue({ data: null, error: null });
    await setCommunityEmailPref(false);
    expect(rpcMock).toHaveBeenCalledWith("community_set_email_pref", {
      p_enabled: false,
    });
  });

  test("fetchSupportIsOnline calls support_is_online RPC", async () => {
    rpcMock.mockResolvedValue({ data: true, error: null });
    expect(await fetchSupportIsOnline()).toBe(true);
    expect(rpcMock).toHaveBeenCalledWith("support_is_online");
  });

  test("the route is support only and sends announcement links to the notifications list", () => {
    const src = fs.readFileSync(
      path.join(ROOT, "app/account/support.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/HelpSupportHubTabs|AnnouncementsPanel|useCommunityUnreadCount/);
    expect(src).toMatch(/<Redirect href=\{/);
    expect(src).toMatch(/SupportColumn/);
    expect(src).toMatch(/resolveHelpSupportEntry/);
  });

  test("Support column links to the growing Help Centre video catalogue", () => {
    const src = fs.readFileSync(
      path.join(SRC, "components/support/SupportColumn.tsx"),
      "utf8",
    );
    expect(src).toContain("openHelpCentre(HELP_CENTRE_URL)");
    expect(src).toContain('hubCopy("support.browse_videos")');
    expect(HELP_CENTRE_URL).toBe("https://usemingla.com/help");
  });

  // [TEST-MOD-APPROVED #3720] Wave 2 uses real Support sender names.
  // #4382: "Start a chat" became "New request"; the copy now lives in hostSupport.json.
  test("Support tab keeps the neutral Support fallback + online banner + new request", () => {
    const src = fs.readFileSync(
      path.join(SRC, "components/support/SupportTabPanel.tsx"),
      "utf8",
    );
    expect(src).toMatch(/SUPPORT_HOST_FACING_AGENT/);
    expect(src).toMatch(/useSupportIsOnline/);
    expect(src).toContain('supportCopy("panel.new_request")');
    expect(src).toContain('supportCopy("panel.online")');
    const copy = fs.readFileSync(path.join(SRC, "i18n/locales/en/hostSupport.json"), "utf8");
    expect(copy).toContain('"online": "Support is online"');
  });

  // #4734 SC-19 / D15: Account has no support rows. #4931: "News from Mingla" in
  // Messages opens the notifications list, and news never counts.
  test("News from Mingla in Messages opens the notifications list, with no count", () => {
    const account = fs.readFileSync(path.join(ROOT, "app/(tabs)/account.tsx"), "utf8");
    expect(account).not.toContain('label="Help & Support"');
    expect(account).not.toMatch(/useCommunityUnreadCount/);
    const messages = fs.readFileSync(path.join(SRC, "components/messages/BrandGroupInboxScreen.tsx"), "utf8");
    expect(messages).not.toMatch(/useCommunityUnreadCount|newsUnread/);
    expect(messages).toContain("router.push(NOTIFICATIONS_NEWS_ROUTE as never)");
  });

  test("Settings, not Help & Support, holds the News from Mingla email choice", () => {
    const src = fs.readFileSync(path.join(ROOT, "app/account/notifications.tsx"), "utf8");
    expect(src).toMatch(/useCommunityEmailPref/);
    expect(src).toContain("Updates always stay in your notifications, so you can read them later.");
  });
});
