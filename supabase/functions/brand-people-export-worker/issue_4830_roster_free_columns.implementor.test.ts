// #4830 F4: the server guest roster CSV (brand-people-export-worker) carries
// "Free" and "Outside capacity" per person, read from
// issue_4830_roster_export_free (proven in issue_4830_rework1 R4). Hermetic:
// the real worker over an in-memory service.
// FAILS ON REVERT: drop the rosterFreeTickets merge or the two columns from
// index.ts -> R-CSV-1 fails; read it for a brand book -> R-CSV-2 fails; accept
// a failed read -> R-CSV-3 fails.
import {
  assert,
  assertEquals,
  assertFalse,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handleExportWorkerRequest, rosterFreeTickets } from "./index.ts";

const KEY = "service-key";

function service(kind: "offering_guest_roster" | "brand_book", free: {
  data: unknown;
  error: { message: string } | null;
}) {
  const calls: string[] = [];
  let uploaded = "";
  let failedWith: string | null = null;
  const empty = {
    select() {
      return this;
    },
    in() {
      return this;
    },
    or() {
      return this;
    },
    limit() {
      return Promise.resolve({ data: [], error: null });
    },
  };
  const svc = {
    from() {
      return empty;
    },
    storage: {
      from() {
        return {
          upload(_path: string, bytes: Uint8Array) {
            uploaded = new TextDecoder().decode(bytes);
            return Promise.resolve({ data: {}, error: null });
          },
        };
      },
    },
    rpc(name: string, args: Record<string, unknown>) {
      calls.push(name);
      if (name === "biz_claim_brand_people_export_jobs") {
        return Promise.resolve({
          data: [{ id: "job-1", brand_id: "brand-a", export_kind: kind }],
          error: null,
        });
      }
      if (name === "issue_3281_roster_export_rows_keyed") {
        // #3281 export follow-ups: this harness plays the database from
        // before 20290312003281, where the keyed feed does not exist.
        return Promise.resolve({
          data: null,
          error: { message: "Could not find the function", code: "PGRST202" },
        });
      }
      if (name === "biz_brand_people_export_rows") {
        return Promise.resolve({
          data: [
            { row_data: { personId: "p-wes", name: "Wes Answer" } },
            { row_data: { personId: "p-val", name: "Val Waiting" } },
          ],
          error: null,
        });
      }
      if (name === "issue_3281_roster_export_omitted") {
        // #3281 harness: the roster omitted count (nobody left out).
        return Promise.resolve({ data: 0, error: null });
      }
      if (name === "brand_form_roster_export_answers") {
        return Promise.resolve({
          data: {
            formId: "form-w",
            columns: [{ key: "1:q1", header: "Free" }], // collides: made unique
            rows: { "p-wes": { "1:q1": "Yes" } },
          },
          error: null,
        });
      }
      if (name === "issue_4830_roster_export_free") {
        return Promise.resolve(free);
      }
      if (name === "biz_retry_or_fail_brand_people_export") {
        failedWith = String(
          args.p_safe_error_code ?? args.p_error_code ?? "failed",
        );
        return Promise.resolve({ data: "failed", error: null });
      }
      return Promise.resolve({ data: true, error: null });
    },
  };
  return {
    svc,
    calls,
    csv: () => uploaded,
    failed: () => failedWith,
  };
}

async function run(s: ReturnType<typeof service>) {
  return await handleExportWorkerRequest(
    new Request("https://x/worker", {
      method: "POST",
      headers: { authorization: `Bearer ${KEY}` },
    }),
    {
      createService: () => s.svc,
      envGet: (n) => n === "SUPABASE_URL" ? "https://db" : KEY,
      randomUUID: () => "worker-1",
    },
  );
}

Deno.test("R-CSV-1: a guest roster export gains Free and Outside capacity per person, before the form answers", async () => {
  const s = service("offering_guest_roster", {
    data: { "p-wes": { free: 2, outside_capacity: 1 } },
    error: null,
  });
  const res = await run(s);
  assertEquals(res.status, 200);
  const [header, ...lines] = s.csv().trim().split("\r\n");
  assert(header.endsWith(`"Last activity","Free","Outside capacity","Free (2)"`), header);
  const wes = lines.find((l) => l.startsWith(`"Wes Answer"`)) ?? "";
  const val = lines.find((l) => l.startsWith(`"Val Waiting"`)) ?? "";
  assert(wes.endsWith(`2,1,"Yes"`) || wes.endsWith(`"2","1","Yes"`), wes);
  assert(val.endsWith(`0,0,""`) || val.endsWith(`"0","0",""`), val);
});

Deno.test("R-CSV-2: a brand book export has no free columns and never reads them", async () => {
  const s = service("brand_book", { data: {}, error: null });
  await run(s);
  assertFalse(s.calls.includes("issue_4830_roster_export_free"));
  assertFalse(s.csv().includes("Outside capacity"));
});

Deno.test("R-CSV-3: a failed free-tickets read fails the export instead of guessing counts", async () => {
  const s = service("offering_guest_roster", { data: null, error: { message: "boom" } });
  await run(s);
  assertEquals(s.csv(), "");
  assert(s.failed() !== null);
});

Deno.test("rosterFreeTickets: refuses a malformed count", async () => {
  let threw = false;
  try {
    await rosterFreeTickets({
      rpc: () => Promise.resolve({ data: { p: { free: -1, outside_capacity: 0 } }, error: null }),
    }, "job");
  } catch (e) {
    threw = (e as Error).message === "export_free_tickets_failed";
  }
  assert(threw);
});
