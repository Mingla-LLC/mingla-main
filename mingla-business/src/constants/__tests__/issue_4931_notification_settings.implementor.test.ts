/**
 * #4931 — every switch on the Host settings screen does something: its kind has
 * a server preference, no kind has two switches, and dead switches are gone.
 */
import { describe, expect, test } from "@jest/globals";
import * as fs from "fs";
import * as path from "path";

import { HOST_CHANNEL_GROUPS, STAFF_CHANNEL_GROUP } from "../hostChannelPrefKinds";

const root = path.resolve(__dirname, "../../..");
const screen = fs.readFileSync(path.join(root, "app/account/notifications.tsx"), "utf8");
const migrationsDir = path.resolve(root, "../supabase/migrations");
const sql = fs
  .readdirSync(migrationsDir)
  .filter((file) => file.endsWith(".sql"))
  .map((file) => fs.readFileSync(path.join(migrationsDir, file), "utf8"))
  .join("\n");
const groups = [...HOST_CHANNEL_GROUPS, STAFF_CHANNEL_GROUP];
const kinds = groups.flatMap((group) => group.rows.flatMap((row) => row.kinds));

describe("notification settings", () => {
  test.each(kinds)("%s is a registered category, so saving it cannot fail", (kind) => {
    expect(sql).toContain(`'${kind}'`);
    expect(sql).toContain("notification_categories");
  });

  test("no kind has two switches", () => {
    expect(new Set(kinds).size).toBe(kinds.length);
    for (const kind of kinds) expect(screen).not.toContain(`"${kind}"`);
  });

  test.each(["rsvp_new", "venue_order_placed"])("%s", (name) => {
    // RSVPs have a server preference and a switch; venue orders have none yet.
    expect(kinds.includes(`business.${name}`)).toBe(name === "rsvp_new");
  });

  test.each(["hostMoments", "staffMoments"])("every new kind in %s has a switch", (file) => {
    const source = fs.readFileSync(path.resolve(root, `../supabase/functions/_shared/push/kinds/${file}.ts`), "utf8");
    const sent = [...source.matchAll(/^ {2}"((?:business|admin)\.[a-z_.]+)":/gm)].map((match) => match[1]);
    expect(sent.length).toBeGreaterThan(10);
    expect(sent.filter((kind) => !kinds.includes(kind))).toEqual([]);
  });

  test("staff alerts are push only and shown to staff only", () => {
    expect(STAFF_CHANNEL_GROUP.pushOnly).toBe(true);
    expect(screen).toContain("(staff ? [...HOST_CHANNEL_GROUPS, STAFF_CHANNEL_GROUP] : HOST_CHANNEL_GROUPS)");
  });

  test("switches that controlled nothing are gone", () => {
    expect(screen).not.toContain('label="Scanner activity"');
    expect(screen).not.toContain("business.cancel_refunds_released");
  });

  test("row ids are unique", () => {
    const ids = groups.flatMap((group) => group.rows.map((row) => row.id));
    expect(new Set(ids).size).toBe(ids.length);
  });
});
