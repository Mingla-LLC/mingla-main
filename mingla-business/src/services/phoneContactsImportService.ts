/**
 * #4764 — phone contacts through the EXISTING contact-import rail (#1775).
 *
 * The picked rows become the same CSV a file import reads (a mirror of
 * buildPhoneContactsCsv in supabase/functions/_shared/contactImportContract.ts),
 * marked with `x-mingla-import-source: phone_contacts`, sent in sequential
 * batches of at most 2,000 rows (the server cap). The host ticks the v2 consent
 * once per import; it applies to every batch of that import.
 *
 * brand_person ids come from the import's own result rows (`personId`,
 * paged through `status`), mapped back by rowNumber (CSV line: header = 1).
 */
import { supabase } from "./supabase";
import {
  ContactImportError,
  executeContactImport,
  getContactImportStatus,
  type ContactImportFile,
  type ContactImportInspection,
  type ContactImportMapping,
  type ContactImportPreview,
  type ContactImportResult,
} from "./contactImportService";
import { CONTACT_IMPORT_MAPPING_VERSION } from "../constants/contactImportAttestation";

export const PHONE_CONTACTS_MAX_ROWS = 2_000;
export const PHONE_CONTACTS_SOURCE_HEADER = "x-mingla-import-source";
export const PHONE_CONTACTS_SOURCE = "phone_contacts";
export const PHONE_CONTACTS_MAPPING: ContactImportMapping = { name: "full_name", phone: "phone", email: "email" };

export interface PickedPhoneContact {
  name?: string | null;
  phones?: string[] | null;
  emails?: string[] | null;
}

function csvCell(value: string): string {
  const safe = value.replace(/[\r\n]+/g, " ").trim();
  const guarded = /^[=+\-@]/.test(safe) && !/^\+\d/.test(safe) ? `'${safe}` : safe;
  return /[",]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

/** Mirror of the server contract: one row per person (first phone, first email); no phone and no email = skipped. */
export function buildPhoneContactsCsv(contacts: PickedPhoneContact[]): {
  csv: string;
  rowCount: number;
  skippedNoContact: number;
  /** index into `contacts` for each CSV data row (row k -> rowNumber k + 2). */
  rowSources: number[];
} {
  if (contacts.length > PHONE_CONTACTS_MAX_ROWS) throw new Error("phone_contacts_too_many");
  const lines = ["name,phone,email"];
  const rowSources: number[] = [];
  let skippedNoContact = 0;
  contacts.forEach((contact, index) => {
    const phone = (contact.phones ?? []).map((p) => String(p).trim()).find((p) => p.length > 0) ?? "";
    const email = (contact.emails ?? []).map((e) => String(e).trim()).find((e) => e.length > 0) ?? "";
    if (phone === "" && email === "") {
      skippedNoContact += 1;
      return;
    }
    lines.push([csvCell(String(contact.name ?? "")), csvCell(phone), csvCell(email)].join(","));
    rowSources.push(index);
  });
  return { csv: lines.join("\n") + "\n", rowCount: lines.length - 1, skippedNoContact, rowSources };
}

export function chunkRows<T>(rows: readonly T[], size = PHONE_CONTACTS_MAX_ROWS): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

export type PhoneImportDeps = {
  writeFile: (csv: string, name: string) => Promise<ContactImportFile>;
  inspect: (brandId: string, file: ContactImportFile) => Promise<ContactImportInspection>;
  preview: (input: {
    brandId: string;
    file: ContactImportFile;
    inspection: ContactImportInspection;
    mapping: ContactImportMapping;
  }) => Promise<ContactImportPreview>;
  execute: typeof executeContactImport;
  status: typeof getContactImportStatus;
  newKey: () => string;
};

export type PhoneImportPerson = { brandPersonId: string; hasPhone: boolean; hasEmail: boolean; sourceIndex: number };

type PreparedBatch = {
  contacts: PickedPhoneContact[];
  /** offset of this batch in the whole picked list. */
  offset: number;
  csv: ReturnType<typeof buildPhoneContactsCsv>;
  file?: ContactImportFile;
  preview?: ContactImportPreview;
  idempotencyKey: string;
  done: boolean;
};

export type PhoneImportSession = {
  brandId: string;
  batches: PreparedBatch[];
  total: number;
  consent: { version: string; text: string } | null;
  people: PhoneImportPerson[];
  skipped: number;
};

export class PhoneContactsImportError extends Error {
  public constructor(public readonly code: string, public readonly batchIndex: number) {
    super(code);
    this.name = "PhoneContactsImportError";
  }
}

async function previewBatch(session: PhoneImportSession, b: PreparedBatch, index: number, deps: PhoneImportDeps): Promise<void> {
  if (b.preview) return;
  try {
    const file = b.file ?? (await deps.writeFile(b.csv.csv, `phone-contacts-${index + 1}.csv`));
    b.file = file;
    const inspection = await deps.inspect(session.brandId, file);
    b.preview = await deps.preview({ brandId: session.brandId, file, inspection, mapping: PHONE_CONTACTS_MAPPING });
  } catch (e) {
    throw new PhoneContactsImportError(e instanceof ContactImportError ? e.code : "IMPORT_FAILED", index);
  }
}

/** Builds the batches and previews the FIRST one, so the host sees the server's consent text before anything is added. */
export async function preparePhoneContactsImport(
  brandId: string,
  contacts: PickedPhoneContact[],
  deps: PhoneImportDeps,
): Promise<PhoneImportSession> {
  const chunks = chunkRows(contacts);
  let offset = 0;
  const batches: PreparedBatch[] = chunks.map((chunk) => {
    const b: PreparedBatch = { contacts: chunk, offset, csv: buildPhoneContactsCsv(chunk), idempotencyKey: deps.newKey(), done: false };
    offset += chunk.length;
    return b;
  });
  const session: PhoneImportSession = {
    brandId,
    batches,
    total: contacts.length,
    consent: null,
    people: [],
    skipped: batches.reduce((n, b) => n + b.csv.skippedNoContact, 0),
  };
  if (batches.length > 0) {
    await previewBatch(session, batches[0], 0, deps);
    const a = batches[0].preview?.attestation;
    session.consent = a && a.text ? { version: a.version, text: a.text } : null;
  }
  return session;
}

async function collectRows(brandId: string, result: ContactImportResult, deps: PhoneImportDeps): Promise<ContactImportResult["resultRows"]> {
  const rows = [...(result.resultRows ?? [])];
  const total = result.resultPage?.total ?? rows.length;
  const pageSize = result.resultPage?.pageSize ?? 200;
  for (let page = (result.resultPage?.page ?? 0) + 1; rows.length < total && page * pageSize < total; page += 1) {
    const next = await deps.status(brandId, result.batchId, page, pageSize);
    if (!next.resultRows?.length) break;
    rows.push(...next.resultRows);
  }
  return rows;
}

/**
 * Executes every batch not yet done, in order. Safe to call again after a
 * failure ("Try again"): finished batches are skipped and each batch reuses its
 * idempotency key, so the server never adds a row twice.
 */
export async function runPhoneContactsImport(
  session: PhoneImportSession,
  deps: PhoneImportDeps,
  onProgress: (done: number, total: number) => void,
): Promise<PhoneImportSession> {
  let done = session.batches.filter((b) => b.done).reduce((n, b) => n + b.contacts.length, 0);
  onProgress(done, session.total);
  for (let i = 0; i < session.batches.length; i += 1) {
    const b = session.batches[i];
    if (b.done) continue;
    await previewBatch(session, b, i, deps);
    let result: ContactImportResult;
    let rows: ContactImportResult["resultRows"];
    try {
      result = await deps.execute({
        brandId: session.brandId,
        preview: b.preview as ContactImportPreview,
        mapping: PHONE_CONTACTS_MAPPING,
        idempotencyKey: b.idempotencyKey,
      });
      rows = await collectRows(session.brandId, result, deps);
    } catch (e) {
      throw new PhoneContactsImportError(e instanceof ContactImportError ? e.code : "IMPORT_FAILED", i);
    }
    const seen = new Set<string>();
    rows.forEach((row) => {
      const k = Number(row.rowNumber) - 2;
      const sourceInBatch = b.csv.rowSources[k];
      if (typeof row.personId !== "string" || row.personId.length === 0 || sourceInBatch === undefined) {
        session.skipped += 1;
        return;
      }
      if (seen.has(row.personId)) return;
      seen.add(row.personId);
      const c = b.contacts[sourceInBatch];
      session.people.push({
        brandPersonId: row.personId,
        hasPhone: (c.phones ?? []).some((p) => String(p).trim().length > 0),
        hasEmail: (c.emails ?? []).some((e) => String(e).trim().length > 0),
        sourceIndex: b.offset + sourceInBatch,
      });
    });
    b.done = true;
    done += b.contacts.length;
    onProgress(done, session.total);
  }
  return session;
}

const sourceHeaders = (action: "inspect" | "preview", brandId: string): Record<string, string> => ({
  "x-mingla-import-action": action,
  "x-mingla-brand-id": brandId,
  [PHONE_CONTACTS_SOURCE_HEADER]: PHONE_CONTACTS_SOURCE,
});

const filePart = (file: ContactImportFile): Blob =>
  (file.webFile ?? { uri: file.uri, name: file.name, type: file.mimeType ?? "text/csv" }) as unknown as Blob;

async function invokeForm<T>(form: FormData, action: "inspect" | "preview", brandId: string): Promise<T> {
  const { data, error } = await supabase.functions.invoke("contact-import", { body: form, headers: sourceHeaders(action, brandId) });
  const p = (error ? null : data) as { ok?: boolean; data?: T; error?: { code?: string; message?: string; retryable?: boolean } } | null;
  if (p?.ok === true && p.data) return p.data;
  let code = p?.error?.code ?? "IMPORT_FAILED";
  if (error) {
    try {
      const ctx = (error as { context?: { json?: () => Promise<{ error?: { code?: string } }> } }).context;
      code = (await ctx?.json?.())?.error?.code ?? "TEMPORARILY_UNAVAILABLE";
    } catch {
      code = "TEMPORARILY_UNAVAILABLE";
    }
  }
  throw new ContactImportError(code, p?.error?.message ?? "We couldn't finish the import.", p?.error?.retryable === true);
}

export async function inspectPhoneContacts(brandId: string, file: ContactImportFile): Promise<ContactImportInspection> {
  const f = new FormData();
  f.append("action", "inspect");
  f.append("brandId", brandId);
  f.append("file", filePart(file));
  return invokeForm(f, "inspect", brandId);
}

export async function previewPhoneContacts(input: {
  brandId: string;
  file: ContactImportFile;
  inspection: ContactImportInspection;
  mapping: ContactImportMapping;
}): Promise<ContactImportPreview> {
  const f = new FormData();
  f.append("action", "preview");
  f.append("brandId", input.brandId);
  f.append("inspectionId", input.inspection.inspectionId);
  f.append("inspectionToken", input.inspection.inspectionToken);
  f.append("mappingVersion", CONTACT_IMPORT_MAPPING_VERSION);
  f.append("normalizedMapping", JSON.stringify(input.mapping));
  f.append("file", filePart(input.file));
  return invokeForm(f, "preview", input.brandId);
}

/** The real deps (the flow passes these; tests pass fakes). */
export function defaultPhoneImportDeps(
  writeFile: PhoneImportDeps["writeFile"],
  newKey: () => string,
): PhoneImportDeps {
  return {
    writeFile,
    inspect: inspectPhoneContacts,
    preview: previewPhoneContacts,
    execute: executeContactImport,
    status: getContactImportStatus,
    newKey,
  };
}
