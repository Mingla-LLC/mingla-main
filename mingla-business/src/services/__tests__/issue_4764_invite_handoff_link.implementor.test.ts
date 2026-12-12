/**
 * #4764 — the RSVP page's Explorer hand-off carries a Guest list only invite
 * (deep_link_sub4) so the guest's RSVP in Explorer joins it. Malformed tokens
 * and pages opened without an invite add nothing.
 */
const LIVE = "https://mingla.onelink.me/abcd";
jest.mock("../../constants/storeLinks", () => {
  const actual = jest.requireActual("../../constants/storeLinks");
  return { ...actual, GUEST_FUNNEL_ONELINK_URL: LIVE };
});

import { buildGuestFunnelOneLinkUrl, resolveGuestFunnelTarget } from "../guestFunnelLink";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ab";
const entity = { entityType: "rsvp" as const, brandSlug: "lantern-room", entitySlug: "supper" };

describe("invite hand-off link (#4764)", () => {
  it("carries the invite token in deep_link_sub4", () => {
    const url = buildGuestFunnelOneLinkUrl(entity, TOKEN);
    expect(url).toContain(`deep_link_sub4=${TOKEN}`);
    expect(url).toContain("deep_link_value=event");
    expect(resolveGuestFunnelTarget(entity, "ios", TOKEN).ctaUrl).toBe(url);
  });
  it("no token or a malformed one: the link is exactly the one sent before", () => {
    const plain = buildGuestFunnelOneLinkUrl(entity);
    expect(plain).not.toContain("deep_link_sub4");
    expect(buildGuestFunnelOneLinkUrl(entity, null)).toBe(plain);
    expect(buildGuestFunnelOneLinkUrl(entity, "bad token&x=1")).toBe(plain);
  });
});
