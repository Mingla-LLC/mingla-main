export const CONTACT_IMPORT_ATTESTATION_VERSION =
  "contact-import-attestation-v1";
export const CONTACT_IMPORT_MAPPING_VERSION = "csv-contact-mapping-v1";
export const CONTACT_IMPORT_MAX_BYTES = 10 * 1024 * 1024;
export const CONTACT_IMPORT_MAX_ROWS = 10_000;

export const CONTACT_IMPORT_ATTESTATION_TEMPLATE =
  "I confirm the people on this list gave {brandName} permission to contact them by email and text, and that {brandName} collected this list itself — it wasn’t bought, rented or scraped. I understand Mingla records this confirmation with my name, today’s date and this exact wording, tied to this import.";

export type ContactImportTarget =
  | "full_name"
  | "first_name"
  | "last_name"
  | "email"
  | "phone"
  | "ignore";

export const CONTACT_IMPORT_ALIASES: Readonly<
  Record<Exclude<ContactImportTarget, "ignore">, readonly string[]>
> = {
  full_name: ["attendee name", "name", "full name", "contact name"],
  first_name: ["first name", "firstname", "first_name", "fname"],
  last_name: ["last name", "lastname", "last_name", "lname"],
  email: [
    "email",
    "email address",
    "email_address",
    "e-mail",
    "e-mail address",
  ],
  phone: [
    "cell phone",
    "phone",
    "phone number",
    "mobile",
    "mobile phone",
    "sms phone",
  ],
};

export function renderContactImportAttestation(brandName: string): string {
  return CONTACT_IMPORT_ATTESTATION_TEMPLATE.replaceAll(
    "{brandName}",
    brandName,
  );
}

export function normalizeContactImportHeader(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase().replace(/[\s_-]+/g, " ");
}

export function suggestContactImportMapping(
  headers: readonly string[],
): Record<string, ContactImportTarget> {
  const candidates = headers.map((header) => {
    const normalized = normalizeContactImportHeader(header);
    const target = (Object.entries(CONTACT_IMPORT_ALIASES).find(([, aliases]) =>
      aliases.some((alias) =>
        normalizeContactImportHeader(alias) === normalized
      )
    )?.[0] ?? "ignore") as ContactImportTarget;
    return { header, target };
  });
  const counts = new Map<ContactImportTarget, number>();
  candidates.forEach(({ target }) =>
    counts.set(target, (counts.get(target) ?? 0) + 1)
  );
  return Object.fromEntries(candidates.map(({ header, target }) => [
    header,
    target !== "ignore" && (counts.get(target) ?? 0) > 1 ? "ignore" : target,
  ]));
}

// #4764 S5 — phone contacts use the same import rail as a file, marked
// source 'phone_contacts', capped at 2,000 rows per import (the app sends a
// bigger book in batches), and recorded with their own consent statement.
export type ContactImportSource = "file" | "phone_contacts";
export const PHONE_CONTACTS_ATTESTATION_VERSION =
  "contact-import-attestation-v2";
export const PHONE_CONTACTS_MAX_ROWS = 2_000;
// The words the host agrees to, once per import (approved 2026-12-31, #4764).
// The same words are the app's fallback in phoneContactsCopy.ts.
export const PHONE_CONTACTS_ATTESTATION_TEMPLATE =
  "I know these people, and they're OK with {brandName} contacting them by email and text, including invites and Blasts. I'm responsible for adding them. Mingla records this with my name, today's date and this wording.";

export function contactImportSource(value: unknown): ContactImportSource {
  if (value === undefined || value === null || value === "" || value === "file") {
    return "file";
  }
  if (value === "phone_contacts") return "phone_contacts";
  throw new Error("contact_import_source_invalid");
}

export function contactImportAttestationFor(
  source: ContactImportSource,
  brandName: string,
): { version: string; text: string } {
  if (source === "phone_contacts") {
    return {
      version: PHONE_CONTACTS_ATTESTATION_VERSION,
      text: PHONE_CONTACTS_ATTESTATION_TEMPLATE.replaceAll(
        "{brandName}",
        brandName,
      ),
    };
  }
  return {
    version: CONTACT_IMPORT_ATTESTATION_VERSION,
    text: renderContactImportAttestation(brandName),
  };
}

export interface PickedPhoneContact {
  name?: string | null;
  phones?: string[] | null;
  emails?: string[] | null;
}

function csvCell(value: string): string {
  const safe = value.replace(/[\r\n]+/g, " ").trim();
  // A leading formula character is neutralised so the CSV can never be read
  // as a spreadsheet formula anywhere it is opened.
  const guarded = /^[=+\-@]/.test(safe) && !/^\+\d/.test(safe)
    ? `'${safe}`
    : safe;
  return /[",]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

// The picked contacts become the same CSV a file import reads: one row per
// person (first phone, first email). A contact with neither is skipped and
// counted, never sent.
export function buildPhoneContactsCsv(
  contacts: PickedPhoneContact[],
): { csv: string; rowCount: number; skippedNoContact: number } {
  if (contacts.length > PHONE_CONTACTS_MAX_ROWS) {
    throw new Error("phone_contacts_too_many");
  }
  const lines = ["name,phone,email"];
  let skippedNoContact = 0;
  for (const contact of contacts) {
    const phone = (contact.phones ?? []).map((p) => String(p).trim()).find(
      (p) => p.length > 0,
    ) ?? "";
    const email = (contact.emails ?? []).map((e) => String(e).trim()).find(
      (e) => e.length > 0,
    ) ?? "";
    if (phone === "" && email === "") {
      skippedNoContact += 1;
      continue;
    }
    lines.push(
      [csvCell(String(contact.name ?? "")), csvCell(phone), csvCell(email)]
        .join(","),
    );
  }
  return {
    csv: lines.join("\n") + "\n",
    rowCount: lines.length - 1,
    skippedNoContact,
  };
}
