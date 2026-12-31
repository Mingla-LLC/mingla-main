// #4764 S5 — phone contacts through the #1775 import rail (pure contract).
import { assertEquals, assertThrows } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import {
  buildPhoneContactsCsv,
  CONTACT_IMPORT_ATTESTATION_VERSION,
  contactImportAttestationFor,
  contactImportSource,
  PHONE_CONTACTS_ATTESTATION_VERSION,
  PHONE_CONTACTS_MAX_ROWS,
} from "./importContract.ts";

Deno.test("PC-01 source defaults to file; only known sources pass", () => {
  assertEquals(contactImportSource(null), "file");
  assertEquals(contactImportSource(""), "file");
  assertEquals(contactImportSource("phone_contacts"), "phone_contacts");
  assertThrows(() => contactImportSource("scraped"));
});

Deno.test("PC-02 phone contacts carry the v2 consent, files keep v1", () => {
  const phone = contactImportAttestationFor("phone_contacts", "Harmattan Club");
  assertEquals(phone.version, PHONE_CONTACTS_ATTESTATION_VERSION);
  assertEquals(
    phone.text,
    "I know these people, and they're OK with Harmattan Club contacting them by email and text, including invites and Blasts. I'm responsible for adding them. Mingla records this with my name, today's date and this wording.",
  );
  assertEquals(contactImportAttestationFor("file", "Harmattan Club").version, CONTACT_IMPORT_ATTESTATION_VERSION);
});

Deno.test("PC-02b no consent text a host agrees to carries a developer note", () => {
  for (const source of ["file", "phone_contacts"] as const) {
    const { text } = contactImportAttestationFor(source, "Harmattan Club");
    assertEquals(/transitional|placeholder|todo|approves the words|[[\]{}]/i.test(text), false, text);
  }
});

Deno.test("PC-02c the app's fallback is word for word the server's text", async () => {
  const copy = await Deno.readTextFile(
    new URL("../../../mingla-business/src/features/phone-contacts/phoneContactsCopy.ts", import.meta.url),
  );
  const fallback = /CONSENT_V2_FALLBACK =\s*"([^"]+)"/.exec(copy)?.[1];
  assertEquals(
    fallback?.replaceAll("{brand}", "Harmattan Club"),
    contactImportAttestationFor("phone_contacts", "Harmattan Club").text,
  );
});

Deno.test("PC-03 contacts with no number or email are skipped and counted", () => {
  const out = buildPhoneContactsCsv([
    { name: "Ada", phones: ["+1 415 555 0101"], emails: [] },
    { name: "No Contact", phones: [], emails: [] },
    { name: "Bola", phones: [" "], emails: ["bola@example.test"] },
    { name: null, phones: null, emails: null },
  ]);
  assertEquals(out.rowCount, 2);
  assertEquals(out.skippedNoContact, 2);
  assertEquals(out.csv.split("\n")[0], "name,phone,email");
});

Deno.test("PC-04 names cannot become spreadsheet formulas or break the CSV", () => {
  const out = buildPhoneContactsCsv([
    { name: "=HYPERLINK(\"x\")", phones: ["+14155550101"] },
    { name: "Lee, Jr.\nSecond line", phones: ["+14155550102"] },
  ]);
  const lines = out.csv.trim().split("\n");
  assertEquals(lines.length, 3);
  assertEquals(lines[1].startsWith("\"'=HYPERLINK"), true);
  assertEquals(lines[2].startsWith("\"Lee, Jr. Second line\""), true);
});

Deno.test("PC-05 more than 2,000 picked contacts are refused (the app batches)", () => {
  const many = Array.from({ length: PHONE_CONTACTS_MAX_ROWS + 1 }, (_, i) => ({ phones: [`+1415555${i}`] }));
  assertThrows(() => buildPhoneContactsCsv(many), Error, "phone_contacts_too_many");
  assertEquals(buildPhoneContactsCsv(many.slice(0, PHONE_CONTACTS_MAX_ROWS)).rowCount, PHONE_CONTACTS_MAX_ROWS);
});
