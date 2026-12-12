/** #4764 N1 — contacts permission lives in the Host app only; both app versions stay equal. */
import * as fs from "fs";
import * as path from "path";

const read = (rel: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", rel), "utf8"));

describe("#4764 contacts native config", () => {
  const business = read("app.json").expo;
  const consumer = read("../app-mobile/app.json").expo;

  it("Host app declares NSContactsUsageDescription and READ_CONTACTS", () => {
    expect(typeof business.ios.infoPlist.NSContactsUsageDescription).toBe("string");
    expect(business.ios.infoPlist.NSContactsUsageDescription.length).toBeGreaterThan(10);
    expect(business.android.permissions).toContain("android.permission.READ_CONTACTS");
    const plugin = business.plugins.find((p: unknown) => Array.isArray(p) && p[0] === "expo-contacts");
    expect(plugin?.[1]?.contactsPermission).toBe(business.ios.infoPlist.NSContactsUsageDescription);
  });

  it("Host app never asks to write contacts", () => {
    expect(business.android.permissions).not.toContain("android.permission.WRITE_CONTACTS");
    expect(business.android.blockedPermissions).toContain("android.permission.WRITE_CONTACTS");
  });

  it("Explorer (app-mobile) does not gain contacts access", () => {
    expect(consumer.ios?.infoPlist?.NSContactsUsageDescription).toBeUndefined();
    expect(consumer.android?.permissions ?? []).not.toContain("android.permission.READ_CONTACTS");
  });

  it("both app versions are equal", () => {
    expect(business.version).toBe(consumer.version);
  });
});
