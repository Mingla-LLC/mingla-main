/** #4764 — batched phone-contacts import through the contact-import rail (fake data only). */
jest.mock("../supabase", () => ({ supabase: { functions: { invoke: jest.fn() }, rpc: jest.fn() } }));

import {
  buildPhoneContactsCsv,
  chunkRows,
  PhoneContactsImportError,
  preparePhoneContactsImport,
  runPhoneContactsImport,
  type PhoneImportDeps,
} from "../phoneContactsImportService";
import { importProgressLabel } from "../../features/phone-contacts/phoneContactsCopy";

const contacts = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    name: `Fake ${i}`,
    phones: i % 3 === 0 ? [] : [`+1555${String(i).padStart(7, "0")}`],
    emails: i % 3 === 0 ? [`fake${i}@example.test`] : [],
  }));

function fakeDeps(opts: { failExecuteOnce?: number } = {}) {
  let key = 0;
  let executes = 0;
  const calls = { inspect: 0, preview: 0, execute: [] as string[], status: 0 };
  const deps: PhoneImportDeps = {
    writeFile: async (csv, name) => ({ uri: `file://${name}`, name, mimeType: "text/csv", size: csv.length }),
    inspect: async () => {
      calls.inspect += 1;
      return { inspectionId: `i${calls.inspect}`, inspectionToken: "t" } as never;
    },
    preview: async ({ inspection }) => {
      calls.preview += 1;
      return {
        batchId: `b-${inspection.inspectionId}`,
        previewToken: "p",
        file: { sha256: "x" },
        attestation: { version: "contact-import-attestation-v2", text: "Server consent v2", brandName: "Fake" },
      } as never;
    },
    execute: async ({ preview, idempotencyKey }) => {
      executes += 1;
      calls.execute.push(idempotencyKey);
      if (opts.failExecuteOnce === executes) throw new Error("network");
      const batchId = preview.batchId;
      const size = batchId === "b-i1" ? 2000 : 113;
      // first page of 200 only; the rest come from status()
      return {
        batchId,
        state: "completed",
        counts: {} as never,
        resultRows: Array.from({ length: Math.min(200, size) }, (_, k) => ({ rowNumber: k + 2, outcome: "added", reasonCode: null, personId: `${batchId}-p${k}`, emailSuppressed: false, smsSuppressed: false })),
        resultPage: { page: 0, pageSize: 200, total: size },
      };
    },
    status: async (_brand, batchId, page = 0, pageSize = 200) => {
      calls.status += 1;
      const size = batchId === "b-i1" ? 2000 : 113;
      const from = page * pageSize;
      return {
        batchId,
        state: "completed",
        counts: {} as never,
        resultRows: Array.from({ length: Math.max(0, Math.min(pageSize, size - from)) }, (_, k) => ({ rowNumber: from + k + 2, outcome: "added", reasonCode: null, personId: `${batchId}-p${from + k}`, emailSuppressed: false, smsSuppressed: false })),
        resultPage: { page, pageSize, total: size },
      };
    },
    newKey: () => `key-${++key}`,
  };
  return { deps, calls };
}

describe("#4764 phone contacts CSV (mirror of the server contract)", () => {
  it("one row per person, first phone and first email, no-contact skipped", () => {
    const r = buildPhoneContactsCsv([
      { name: "Ada, Fake", phones: ["", "+15550000001", "+15550000002"], emails: [] },
      { name: "=cmd", phones: [], emails: ["x@example.test"] },
      { name: "Nobody", phones: [], emails: [] },
    ]);
    expect(r.csv).toBe('name,phone,email\n"Ada, Fake",+15550000001,\n\'=cmd,,x@example.test\n');
    expect(r.rowCount).toBe(2);
    expect(r.skippedNoContact).toBe(1);
    expect(r.rowSources).toEqual([0, 1]);
  });
  it("refuses more than 2,000 rows in one CSV", () => {
    expect(() => buildPhoneContactsCsv(contacts(2001))).toThrow("phone_contacts_too_many");
  });
});

describe("#4764 batched import", () => {
  it("2,113 rows go as 2 sequential batches with progress", async () => {
    expect(chunkRows(contacts(2113)).map((b) => b.length)).toEqual([2000, 113]);
    const { deps, calls } = fakeDeps();
    const s = await preparePhoneContactsImport("brand-1", contacts(2113), deps);
    expect(s.batches).toHaveLength(2);
    expect(s.consent).toEqual({ version: "contact-import-attestation-v2", text: "Server consent v2" });
    expect(calls.preview).toBe(1); // only the first batch before consent
    const seen: string[] = [];
    await runPhoneContactsImport(s, deps, (d, t) => seen.push(importProgressLabel(d, t)));
    expect(seen).toEqual(["Adding 0 of 2,113…", "Adding 2,000 of 2,113…", "Adding 2,113 of 2,113…"]);
    expect(calls.execute).toEqual(["key-1", "key-2"]);
    expect(s.people).toHaveLength(2113);
    expect(new Set(s.people.map((p) => p.brandPersonId)).size).toBe(2113);
    // ids map back to the picked contact (row 2 of batch 2 = contact 2001)
    const p = s.people.find((x) => x.brandPersonId === "b-i2-p1");
    expect(p?.sourceIndex).toBe(2001);
    expect(p?.hasPhone).toBe(false); // contact 2001 has an email only
    expect(p?.hasEmail).toBe(true);
    expect(s.people.find((x) => x.brandPersonId === "b-i2-p2")?.hasPhone).toBe(true);
    expect(s.people.filter((x) => x.hasPhone)).toHaveLength(2113 - Math.ceil(2113 / 3));
  });

  it("a failed batch is resumable with the same idempotency key (Try again)", async () => {
    const { deps, calls } = fakeDeps({ failExecuteOnce: 2 });
    const s = await preparePhoneContactsImport("brand-1", contacts(2113), deps);
    await expect(runPhoneContactsImport(s, deps, () => undefined)).rejects.toBeInstanceOf(PhoneContactsImportError);
    expect(s.batches[0].done).toBe(true);
    await runPhoneContactsImport(s, deps, () => undefined);
    expect(calls.execute).toEqual(["key-1", "key-2", "key-2"]);
    expect(s.people).toHaveLength(2113);
  });
});
