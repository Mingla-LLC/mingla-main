import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { csvFromRows } from "../brand-people-export/csv.ts";

const BRAND_BOOK_COLUMNS = [
  "personId",
  "name",
  "primaryEmail",
  "alternateEmails",
  "primaryPhone",
  "alternatePhones",
  "firstSource",
  "lastSource",
  "sourceTypes",
  "suppressedEmail",
  "suppressedSms",
] as const;
const ALLOWED_COLUMNS = new Set<string>(BRAND_BOOK_COLUMNS);

/**
 * #3281: the guest roster file's columns, in order: [row key, CSV header].
 * biz_offering_guest_roster_export_rows (20290113003281) emits these keys plus
 * personId, which keys the Free and form-answer columns and is not printed
 * (and, since 20290312003281, rosterKey and ord, also not printed).
 * Before this the roster rows were validated against the brand book's keys,
 * which they never carry, so every roster export failed with
 * export_provider_rows_invalid.
 */
export const ROSTER_COLUMNS = [
  ["name", "Name"],
  ["contact", "Contact"],
  ["status", "Status"],
  ["invitation", "Invitation"],
  ["partySize", "Party size"],
  ["tickets", "Tickets"],
  ["checkedIn", "Checked in"],
  ["paymentMethod", "Payment method"],
  ["bookedStart", "Booked start"],
  ["day", "Day"],
  ["lastActivityAt", "Last activity"],
] as const;
const ROSTER_HEADERS = ROSTER_COLUMNS.map(([, header]) => header);
// #3281 (decision 1a): free and outsideCapacity carry the offer's free
// tickets of a guest with no person record, from the row's own orders.
// #3281 export follow-ups (20290312003281): rosterKey joins the form answers
// of a guest with no person record, and ord is the row's place in the sort
// the host chose. Neither is printed. They arrive from
// issue_3281_roster_export_rows_keyed (see exportRows).
const ROSTER_ALLOWED = new Set<string>([
  "personId",
  "free",
  "outsideCapacity",
  "rosterKey",
  "ord",
  ...ROSTER_COLUMNS.map(([key]) => key),
]);

/**
 * #3281: the guest file keeps the sort the host chose. The database numbers
 * each row (ord, 1..n) by the list's own rules; when every row carries a whole
 * number and no two share one, the file follows it. Otherwise (the database
 * function from before 20290312003281, or a numbering that cannot be trusted)
 * the rows stay in the order the database returned them. Before this, every
 * roster row was re-sorted by person id, so no chosen sort survived.
 */
export function rosterRowsInOrder(
  rows: Record<string, unknown>[],
): Record<string, unknown>[] {
  const seen = new Set<number>();
  for (const row of rows) {
    const ord = row.ord;
    if (
      typeof ord !== "number" || !Number.isSafeInteger(ord) || ord < 1 ||
      seen.has(ord)
    ) {
      return rows;
    }
    seen.add(ord);
  }
  return [...rows].sort((left, right) =>
    (left.ord as number) - (right.ord as number)
  );
}

/**
 * #3281 (decision 1a): how many people the roster file leaves out, from
 * issue_3281_roster_export_omitted (the job's matched roster rows that are not
 * in the file). A failed read fails the export rather than claiming 0.
 */
// deno-lint-ignore no-explicit-any -- Edge client has no generated database types.
export async function rosterOmittedCount(service: any, jobId: string): Promise<number> {
  const { data, error } = await service.rpc("issue_3281_roster_export_omitted", {
    p_job_id: jobId,
  });
  if (error || typeof data !== "number" || !Number.isInteger(data) || data < 0) {
    throw new Error("export_omitted_count_failed");
  }
  return data;
}

interface ExportClaim {
  id: string;
  brand_id: string;
  export_kind: "brand_book" | "offering_guest_roster";
  prepared_storage_path: string | null;
  prepared_row_count: number | null;
  prepared_checksum: string | null;
}

interface ExportJobState {
  status: "queued" | "running" | "ready" | "failed" | "expired";
  storage_path: string | null;
  prepared_storage_path: string | null;
  prepared_checksum: string | null;
  safe_error_code: string | null;
}

export interface ExportWorkerDeps {
  // deno-lint-ignore no-explicit-any -- test seam for the Edge client.
  createService: (url: string, serviceKey: string) => any;
  envGet: (name: string) => string | undefined;
  randomUUID: () => string;
}

const DEFAULT_DEPS: ExportWorkerDeps = {
  createService: (url, serviceKey) =>
    createClient(url, serviceKey, { auth: { persistSession: false } }),
  envGet: (name) =>
    name === "SUPABASE_URL"
      ? Deno.env.get("SUPABASE_URL")
      : name === "SUPABASE_SERVICE_ROLE_KEY"
      ? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
      : undefined,
  randomUUID: () => crypto.randomUUID(),
};

function response(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes).buffer),
  );
  return Array.from(digest, (value) => value.toString(16).padStart(2, "0"))
    .join(
      "",
    );
}

function validateRows(
  value: unknown,
  allowed: ReadonlySet<string> = ALLOWED_COLUMNS,
  roster = false,
): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error("export_provider_rows_invalid");
  const rows = value.map((entry) => {
    const row = (entry as { row_data?: unknown })?.row_data;
    if (typeof row !== "object" || row === null || Array.isArray(row)) {
      throw new Error("export_provider_rows_invalid");
    }
    for (const key of Object.keys(row)) {
      if (!allowed.has(key)) {
        throw new Error("export_provider_rows_invalid");
      }
    }
    return row as Record<string, unknown>;
  });
  // The brand book has no chosen sort: it stays in person id order.
  if (roster) return rosterRowsInOrder(rows);
  return rows.sort((left, right) =>
    String(left.personId ?? "").localeCompare(String(right.personId ?? ""))
  );
}

/**
 * #4514 wave 3: the guest roster CSV gains one column per question of the page's
 * brand form (§4.9, "the existing roster CSV plus one column per question and
 * version"), from brand_form_roster_export_answers. Headers are the question
 * labels (with the version when the form has more than one), made unique against
 * the roster columns; values are display text. A page with no form adds nothing.
 * A failed read fails the export rather than shipping a CSV without its answers.
 */
// deno-lint-ignore no-explicit-any -- Edge client has no generated database types.
export async function rosterFormAnswers(service: any, jobId: string): Promise<{
  headers: string[];
  byPerson: Map<string, Record<string, string>>;
  /** #3281: answers of guests with no person record, by roster key. */
  byRosterKey: Map<string, Record<string, string>>;
}> {
  const { data, error } = await service.rpc(
    "brand_form_roster_export_answers",
    { p_job_id: jobId },
  );
  if (error || data === null || typeof data !== "object") {
    throw new Error("export_form_answers_failed");
  }
  const value = data as {
    columns?: unknown;
    rows?: unknown;
    unlinked?: unknown;
  };
  const columns = Array.isArray(value.columns) ? value.columns : [];
  const used = new Set<string>([
    ...ROSTER_HEADERS,
    ...ROSTER_FREE_COLUMNS,
  ]);
  const headerByKey = new Map<string, string>();
  for (const column of columns) {
    const key = (column as { key?: unknown })?.key;
    const label = (column as { header?: unknown })?.header;
    if (typeof key !== "string" || typeof label !== "string") {
      throw new Error("export_form_answers_failed");
    }
    let header = label.trim() || "Question";
    for (let n = 2; used.has(header); n++) header = `${label.trim()} (${n})`;
    used.add(header);
    headerByKey.set(key, header);
  }
  const answersBy = (
    source: unknown,
  ): Map<string, Record<string, string>> => {
    const byKey = new Map<string, Record<string, string>>();
    const rows = source && typeof source === "object" && !Array.isArray(source)
      ? source as Record<string, unknown>
      : {};
    for (const [id, answers] of Object.entries(rows)) {
      if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
        continue;
      }
      const out: Record<string, string> = {};
      for (const [key, text] of Object.entries(answers)) {
        const header = headerByKey.get(key);
        if (header !== undefined && typeof text === "string") {
          out[header] = text;
        }
      }
      byKey.set(id, out);
    }
    return byKey;
  };
  // #3281 export follow-ups: "unlinked" is absent before 20290312003281 (no
  // answers for guests with no record, as before). Present, it must be an
  // object: anything else fails the export rather than dropping answers.
  if (
    value.unlinked !== undefined && value.unlinked !== null &&
    (typeof value.unlinked !== "object" || Array.isArray(value.unlinked))
  ) {
    throw new Error("export_form_answers_failed");
  }
  return {
    headers: [...headerByKey.values()],
    byPerson: answersBy(value.rows),
    byRosterKey: answersBy(value.unlinked),
  };
}

/**
 * #4830 F4: the guest roster CSV gains "Free" and "Outside capacity" — the
 * offer's free tickets each person holds for the event, and how many of them
 * sit outside capacity — from issue_4830_roster_export_free. Same rule as the
 * Host's own CSV (guestCsvExport.ts). A person with none reads 0. A failed
 * read fails the export rather than shipping a CSV with guessed counts.
 */
export const ROSTER_FREE_COLUMNS = ["Free", "Outside capacity"] as const;

// deno-lint-ignore no-explicit-any -- Edge client has no generated database types.
export async function rosterFreeTickets(service: any, jobId: string): Promise<
  Map<string, Record<string, string>>
> {
  const { data, error } = await service.rpc("issue_4830_roster_export_free", {
    p_job_id: jobId,
  });
  if (
    error || data === null || typeof data !== "object" || Array.isArray(data)
  ) {
    throw new Error("export_free_tickets_failed");
  }
  const count = (value: unknown): string => {
    const n = typeof value === "number" ? value : Number(value);
    if (!Number.isInteger(n) || n < 0) {
      throw new Error("export_free_tickets_failed");
    }
    return String(n);
  };
  const byPerson = new Map<string, Record<string, string>>();
  for (const [personId, entry] of Object.entries(data as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("export_free_tickets_failed");
    }
    const e = entry as { free?: unknown; outside_capacity?: unknown };
    byPerson.set(personId, {
      [ROSTER_FREE_COLUMNS[0]]: count(e.free),
      [ROSTER_FREE_COLUMNS[1]]: count(e.outside_capacity),
    });
  }
  return byPerson;
}

// deno-lint-ignore no-explicit-any -- Edge client has no generated database types.
export async function expireFiles(service: any): Promise<number> {
  const now = new Date().toISOString();
  const { data, error } = await service.from("brand_people_export_jobs")
    .select(
      "id,status,storage_path,prepared_storage_path,safe_error_code,expires_at",
    ).in("status", ["ready", "expired"])
    .or(`safe_error_code.eq.privacy_erasure,expires_at.lte.${now}`)
    .limit(100);
  if (error || !Array.isArray(data) || data.length === 0) return 0;
  const references = new Map<string, Set<string>>();
  for (const row of data) {
    for (const path of [row.storage_path, row.prepared_storage_path]) {
      if (typeof path !== "string" || path.length === 0) continue;
      const jobs = references.get(path) ?? new Set<string>();
      jobs.add(String(row.id));
      references.set(path, jobs);
    }
  }
  const expiredJobs = new Set<string>();
  for (const [path, jobs] of references) {
    const paths = [path];
    const { error: removeError } = await service.storage.from(
      "brand-people-exports",
    ).remove(paths);
    if (removeError) continue;
    for (const jobId of jobs) {
      const { data: marked } = await service.rpc(
        "biz_expire_brand_people_export",
        { p_job_id: jobId, p_storage_path: path },
      );
      if (marked === true) expiredJobs.add(jobId);
    }
  }
  return expiredJobs.size;
}

// deno-lint-ignore no-explicit-any -- Edge client has no generated database types.
async function readExportJobState(
  service: any,
  jobId: string,
): Promise<ExportJobState | null> {
  const { data, error } = await service.from("brand_people_export_jobs")
    .select(
      "status,storage_path,prepared_storage_path,prepared_checksum,safe_error_code",
    ).eq("id", jobId).maybeSingle();
  return error || data === null ? null : data as ExportJobState;
}

// deno-lint-ignore no-explicit-any -- Edge client has no generated database types.
async function removeAndClearExactPath(
  service: any,
  jobId: string,
  path: string,
): Promise<boolean> {
  const paths = [path];
  const { error: removeError } = await service.storage.from(
    "brand-people-exports",
  ).remove(paths);
  if (removeError) {
    return false;
  }
  const { data: marked } = await service.rpc(
    "biz_expire_brand_people_export",
    { p_job_id: jobId, p_storage_path: path },
  );
  return marked === true;
}

// deno-lint-ignore no-explicit-any -- Edge client has no generated database types.
async function persistExportFailure(
  service: any,
  jobId: string,
  workerId: string,
  safeCode: string,
  retryable: boolean,
): Promise<"queued" | "failed" | null> {
  for (let retry = 0; retry < 2; retry += 1) {
    const { data, error } = await service.rpc(
      "biz_retry_or_fail_brand_people_export",
      {
        p_job_id: jobId,
        p_worker_id: workerId,
        p_safe_error_code: safeCode,
        p_retryable: retryable,
      },
    );
    if (!error && (data === "queued" || data === "failed")) return data;
  }
  const { data, error } = await service.from("brand_people_export_jobs")
    .select("status,safe_error_code,locked_by").eq("id", jobId).maybeSingle();
  return !error && data !== null &&
      (data.status === "queued" || data.status === "failed") &&
      data.safe_error_code === safeCode && data.locked_by === null
    ? data.status
    : null;
}

/**
 * #3281 export follow-ups: where a job's rows come from. A guest roster job
 * reads issue_3281_roster_export_rows_keyed (20290312003281), whose rows
 * carry rosterKey and ord. While that migration is not applied the function
 * does not exist (PostgREST PGRST202, Postgres 42883), and the job reads the
 * feed it always did, so this worker and the migration are safe in either
 * order. Any other error from the keyed feed is the job's error: falling
 * back then would hide it and ship a file without its sort.
 */
export async function exportRows(
  // deno-lint-ignore no-explicit-any -- Edge client has no generated database types.
  service: any,
  job: { id: string; export_kind: string },
): Promise<{ data: unknown; error: { message: string; code?: string } | null }> {
  if (job.export_kind === "offering_guest_roster") {
    const keyed = await service.rpc("issue_3281_roster_export_rows_keyed", {
      p_job_id: job.id,
    });
    const code = String(keyed.error?.code ?? "");
    if (!(keyed.error && (code === "PGRST202" || code === "42883"))) {
      return keyed;
    }
  }
  return await service.rpc("biz_brand_people_export_rows", {
    p_job_id: job.id,
  });
}

export async function handleExportWorkerRequest(
  request: Request,
  deps: ExportWorkerDeps = DEFAULT_DEPS,
): Promise<Response> {
  if (request.method !== "POST") {
    return response({ error: "method_not_allowed" }, 405);
  }
  const url = deps.envGet("SUPABASE_URL") ?? "";
  const serviceKey = deps.envGet("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (
    url.length === 0 || serviceKey.length === 0 ||
    request.headers.get("authorization") !== `Bearer ${serviceKey}`
  ) return response({ error: "forbidden" }, 403);
  const service = deps.createService(url, serviceKey);
  const workerId = deps.randomUUID();
  const expired = await expireFiles(service);
  const { data: claimed, error: claimError } = await service.rpc(
    "biz_claim_brand_people_export_jobs",
    { p_worker_id: workerId, p_limit: 1 },
  );
  if (claimError) {
    return response({ error: "export_claim_failed", expired }, 500);
  }
  const jobs = (claimed ?? []) as ExportClaim[];
  if (jobs.length === 0) {
    return response({ claimed: 0, ready: 0, failed: 0, expired });
  }
  const job = jobs[0];
  try {
    const { data: providerRows, error: providerError } = await exportRows(
      service,
      job,
    );
    if (providerError) {
      const code = providerError.message.includes("export_provider_not_ready")
        ? "export_provider_not_ready"
        : "export_provider_failed";
      const persisted = await persistExportFailure(
        service,
        job.id,
        workerId,
        code,
        code !== "export_provider_not_ready",
      );
      if (persisted === null) {
        return response({
          error: "export_failure_persistence_unproven",
          claimed: 1,
          ready: 0,
          failed: 0,
          state: "unknown",
          expired,
        }, 503);
      }
      return response({ claimed: 1, ready: 0, failed: 1, expired });
    }
    const roster = job.export_kind === "offering_guest_roster";
    const rows = validateRows(
      providerRows,
      roster ? ROSTER_ALLOWED : ALLOWED_COLUMNS,
      roster,
    );
    const { data: heartbeat, error: heartbeatError } = await service.rpc(
      "biz_heartbeat_brand_people_export",
      {
        p_job_id: job.id,
        p_worker_id: workerId,
      },
    );
    if (heartbeatError || heartbeat !== true) {
      throw new Error("export_lease_unproven");
    }
    const answers = roster
      ? await rosterFormAnswers(service, job.id)
      : {
        headers: [] as string[],
        byPerson: new Map<string, Record<string, string>>(),
        byRosterKey: new Map<string, Record<string, string>>(),
      };
    const free = roster
      ? await rosterFreeTickets(service, job.id)
      : new Map<string, Record<string, string>>();
    const omitted = roster ? await rosterOmittedCount(service, job.id) : 0;
    // A guest with no person record carries its own free-ticket counts.
    const rowFree = (row: Record<string, unknown>): Record<string, string> => ({
      [ROSTER_FREE_COLUMNS[0]]: String(Number(row.free ?? 0)),
      [ROSTER_FREE_COLUMNS[1]]: String(Number(row.outsideCapacity ?? 0)),
    });
    const csv = csvFromRows(
      !roster ? rows : rows.map((row) => ({
        ...Object.fromEntries(
          ROSTER_COLUMNS.map(([key, header]) => [header, row[key]]),
        ),
        ...(typeof row.personId === "string" && row.personId.length > 0
          ? (free.get(row.personId) ?? rowFree(row))
          : rowFree(row)),
        // #3281: a guest with a person record reads answers by person; a
        // guest with none reads their own RSVP's or order's, by roster key.
        ...(typeof row.personId === "string" && row.personId.length > 0
          ? (answers.byPerson.get(row.personId) ?? {})
          : (typeof row.rosterKey === "string"
            ? (answers.byRosterKey.get(row.rosterKey) ?? {})
            : {})),
      })),
      roster
        ? [...ROSTER_HEADERS, ...ROSTER_FREE_COLUMNS, ...answers.headers]
        : [...BRAND_BOOK_COLUMNS],
    );
    const bytes = new TextEncoder().encode(csv);
    const checksum = await sha256Hex(bytes);
    const storagePath = `brand/${job.brand_id}/${job.id}.csv`;
    const { error: prepareError } = await service.rpc(
      "biz_prepare_brand_people_export_upload",
      {
        p_job_id: job.id,
        p_worker_id: workerId,
        p_storage_path: storagePath,
        p_row_count: rows.length,
        p_checksum: checksum,
      },
    );
    if (prepareError) throw new Error("export_prepare_failed");
    const { error: uploadError } = await service.storage.from(
      "brand-people-exports",
    ).upload(storagePath, bytes, {
      contentType: "text/csv; charset=utf-8",
      upsert: false,
    });
    if (uploadError) {
      const { data: prior, error: downloadError } = await service.storage.from(
        "brand-people-exports",
      ).download(storagePath);
      if (downloadError || prior === null) {
        throw new Error("export_storage_failed");
      }
      const priorChecksum = await sha256Hex(
        new Uint8Array(await prior.arrayBuffer()),
      );
      if (priorChecksum !== checksum) {
        throw new Error("export_prepared_checksum_conflict");
      }
    }
    const { error: completeError } = await service.rpc(
      "biz_complete_brand_people_export",
      {
        p_job_id: job.id,
        p_worker_id: workerId,
        p_storage_path: storagePath,
        p_row_count: rows.length,
        p_omitted_person_count: omitted,
        p_omitted_field_count: 0,
        p_checksum: checksum,
      },
    );
    if (completeError) {
      const observed = await readExportJobState(service, job.id);
      if (
        observed?.status === "ready" &&
        observed.storage_path === storagePath
      ) {
        return response({ claimed: 1, ready: 1, failed: 0, expired });
      }
      if (
        observed?.status === "expired" &&
        observed.safe_error_code === "privacy_erasure"
      ) {
        const cleared = await removeAndClearExactPath(
          service,
          job.id,
          storagePath,
        );
        return response({
          claimed: 1,
          ready: 0,
          failed: 0,
          expired: expired + (cleared ? 1 : 0),
        });
      }
      throw new Error("export_completion_failed");
    }
    return response({ claimed: 1, ready: 1, failed: 0, expired });
  } catch (error) {
    const code = error instanceof Error &&
        ["export_provider_rows_invalid", "export_prepared_checksum_conflict"]
          .includes(
            error.message,
          )
      ? error.message
      : "export_worker_transient_failure";
    const persisted = await persistExportFailure(
      service,
      job.id,
      workerId,
      code,
      code === "export_worker_transient_failure",
    );
    if (persisted === null) {
      return response({
        error: "export_failure_persistence_unproven",
        claimed: 1,
        ready: 0,
        failed: 0,
        state: "unknown",
        expired,
      }, 503);
    }
    return response({ claimed: 1, ready: 0, failed: 1, expired });
  }
}

if (import.meta.main) {
  serve((request) => handleExportWorkerRequest(request));
}
