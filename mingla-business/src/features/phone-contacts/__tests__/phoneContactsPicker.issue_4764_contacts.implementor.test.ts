/** #4764 — picker rules, permission states, availability (fake data only). */
import {
  allVisibleSelected,
  filterContacts,
  primaryDisabled,
  primaryLabel,
  selectAllRowLabel,
  selectAllVisible,
  showContactsOnlyLink,
  skippedCount,
  toggleContact,
} from "../phoneContactsPickerModel";
import { skippedNote, CONTACTS_USAGE_DESCRIPTION, DENIED_TITLE, OPEN_SETTINGS, importProgressLabel } from "../phoneContactsCopy";
import { toPhoneContact, toPhoneContactsPermission, type PhoneContact } from "../phoneContactsTypes";
import { resolvePhoneContactsAvailable } from "../phoneContactsAvailabilityModel";

const c = (id: string, name: string, phones: string[] = [], emails: string[] = []): PhoneContact => ({ id, name, phones, emails });
const book: PhoneContact[] = [
  c("1", "Ada Fake", ["+15550000001"]),
  c("2", "Bola Fake", [], ["bola@example.test"]),
  c("3", "Ada Nophone"),
  c("4", "Chidi Fake", ["+15550000004"], ["chidi@example.test"]),
  c("5", "Ada Third", ["+15550000005"]),
];

describe("#4764 picker model", () => {
  it("nothing is ticked on open; Select all reads 'Select all' with no search", () => {
    const selected = new Set<string>();
    expect(selected.size).toBe(0);
    expect(selectAllRowLabel(book, "")).toBe("Select all");
    expect(allVisibleSelected(selected, book)).toBe(false);
  });

  it("Select all ticks every reachable row, never the no-contact ones", () => {
    const all = selectAllVisible(new Set(), book);
    expect([...all].sort()).toEqual(["1", "2", "4", "5"]);
    expect(allVisibleSelected(all, book)).toBe(true);
  });

  it("with a search, reads 'Select all {n}' and ticks only the visible results", () => {
    const visible = filterContacts(book, "ada");
    expect(visible.map((x) => x.id)).toEqual(["1", "3", "5"]);
    expect(selectAllRowLabel(visible, "ada")).toBe("Select all 2");
    const picked = selectAllVisible(new Set(["2"]), visible);
    expect([...picked].sort()).toEqual(["1", "2", "5"]);
  });

  it("searches email and phone digits", () => {
    expect(filterContacts(book, "bola@").map((x) => x.id)).toEqual(["2"]);
    expect(filterContacts(book, "0004").map((x) => x.id)).toEqual(["4"]);
  });

  it("counts and words the skipped contacts", () => {
    expect(skippedCount(book)).toBe(1);
    expect(skippedNote(1)).toBe("1 have no phone number or email. They are skipped.");
  });

  it("a greyed row cannot be ticked", () => {
    expect(toggleContact(new Set(), book[2]).size).toBe(0);
    expect(toggleContact(new Set(), book[0]).has("1")).toBe(true);
    expect(toggleContact(new Set(["1"]), book[0]).has("1")).toBe(false);
  });

  it("primary label per mode and count", () => {
    expect(primaryLabel("event", true, 0)).toBe("Text invites");
    expect(primaryLabel("event", true, 1)).toBe("Text 1 invite");
    expect(primaryLabel("creator", true, 248)).toBe("Text 248 invites");
    expect(primaryLabel("book", false, 3)).toBe("Add 3 contacts");
    expect(primaryLabel("book", true, 3)).toBe("Text 3 invites");
    expect(primaryDisabled(0, true)).toBe(true);
    expect(primaryDisabled(2, false)).toBe(true);
    expect(primaryDisabled(2, true)).toBe(false);
  });

  it("'Add to my contacts only' shows only once someone is ticked, and not in plain book mode", () => {
    expect(showContactsOnlyLink("event", true, 0)).toBe(false);
    expect(showContactsOnlyLink("event", true, 1)).toBe(true);
    expect(showContactsOnlyLink("creator", true, 5)).toBe(true);
    expect(showContactsOnlyLink("book", false, 5)).toBe(false);
  });

  it("progress copy", () => {
    expect(importProgressLabel(2000, 2113)).toBe("Adding 2,000 of 2,113…");
  });
});

describe("#4764 permission states", () => {
  it("maps granted / limited (iOS 18) / denied / undetermined", () => {
    expect(toPhoneContactsPermission({ status: "granted", granted: true, accessPrivileges: "all" })).toBe("granted");
    expect(toPhoneContactsPermission({ status: "granted", granted: true, accessPrivileges: "limited" })).toBe("limited");
    expect(toPhoneContactsPermission({ status: "denied", granted: false, canAskAgain: false })).toBe("denied");
    expect(toPhoneContactsPermission({ status: "undetermined", granted: false, canAskAgain: true })).toBe("undetermined");
    expect(toPhoneContactsPermission(null)).toBe("denied");
    expect(DENIED_TITLE).toBe("Contacts are off for Mingla Host.");
    expect(OPEN_SETTINGS).toBe("Open Settings");
  });

  it("normalises a raw expo contact", () => {
    expect(
      toPhoneContact({ id: "x", firstName: "Ada", lastName: "Fake", phoneNumbers: [{ number: " +1 555 " }, { number: "" }], emails: [{ email: "a@example.test" }] }, 0),
    ).toEqual({ id: "x", name: "Ada Fake", phones: ["+1 555"], emails: ["a@example.test"] });
  });
});

describe("#4764 availability", () => {
  it("web is never available", () => {
    expect(resolvePhoneContactsAvailable("web", () => ({}))).toBe(false);
  });
  it("an older binary without ExpoContacts hides the entry instead of crashing", () => {
    expect(resolvePhoneContactsAvailable("ios", () => null)).toBe(false);
    expect(resolvePhoneContactsAvailable("android", () => {
      throw new Error("missing");
    })).toBe(false);
    expect(resolvePhoneContactsAvailable("ios", null)).toBe(false);
  });
  it("a binary with the module shows it", () => {
    expect(resolvePhoneContactsAvailable("ios", (n) => (n === "ExpoContacts" ? {} : null))).toBe(true);
  });
  it("the purpose string constant matches app.json", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const app = require("../../../../app.json");
    expect(app.expo.ios.infoPlist.NSContactsUsageDescription).toBe(CONTACTS_USAGE_DESCRIPTION);
  });
});
