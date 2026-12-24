/**
 * #4931 — the switches on the Host settings screen: no kind has two, and staff
 * alerts are push only. That each one is registered and that every new push has
 * one is held by .github/scripts/strict-grep/issue-4931-host-push-switches-and-icon.mjs.
 */
import { describe, expect, test } from "@jest/globals";

import { HOST_CHANNEL_GROUPS, STAFF_CHANNEL_GROUP } from "../hostChannelPrefKinds";

const groups = [...HOST_CHANNEL_GROUPS, STAFF_CHANNEL_GROUP];
const kinds = groups.flatMap((group) => group.rows.flatMap((row) => row.kinds));

describe("notification settings", () => {
  test("no kind has two switches", () => {
    expect(kinds.length).toBeGreaterThan(20);
    expect(new Set(kinds).size).toBe(kinds.length);
  });

  test("row ids are unique", () => {
    const ids = groups.flatMap((group) => group.rows.map((row) => row.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("RSVPs have a switch; venue orders have no server preference yet, so none", () => {
    expect(kinds).toContain("business.rsvp_new");
    expect(kinds).not.toContain("business.venue_order_placed");
  });

  test("staff alerts are push only and never mixed into the host groups", () => {
    expect(STAFF_CHANNEL_GROUP.pushOnly).toBe(true);
    expect(HOST_CHANNEL_GROUPS.flatMap((g) => g.rows.flatMap((r) => r.kinds)).filter((k) => k.startsWith("admin."))).toEqual([]);
  });
});
