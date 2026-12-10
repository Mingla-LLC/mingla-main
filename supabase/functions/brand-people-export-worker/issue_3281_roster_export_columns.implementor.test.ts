// #3281 (all-brand roster switch-on): the guest roster file is built from the
// rows biz_offering_guest_roster_export_rows really emits. Before this, the
// worker validated roster rows against the brand book's keys, which roster
// rows never carry, so every non-empty guest roster export failed with
// export_provider_rows_invalid and the host got no file.
// FAILS ON REVERT: validate roster rows against the brand book keys again ->
// R-3281-1 fails (no file, the job fails); print brand book headers for a
// roster -> R-3281-1 fails on the header; accept any key -> R-3281-3 fails.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handleExportWorkerRequest, ROSTER_COLUMNS } from "./index.ts";

const KEY = "service-key";

function service(
  kind: "offering_guest_roster" | "brand_book",
  rows: Record<string, unknown>[],
) {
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
    eq() {
      return this;
    },
    maybeSingle() {
      return Promise.resolve({ data: null, error: null });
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
      if (name === "biz_claim_brand_people_export_jobs") {
        return Promise.resolve({
          data: [{ id: "job-1", brand_id: "brand-a", export_kind: kind }],
          error: null,
        });
      }
      if (name === "biz_brand_people_export_rows") {
        return Promise.resolve({
          data: rows.map((row_data) => ({ row_data })),
          error: null,
        });
      }
      if (name === "brand_form_roster_export_answers") {
        return Promise.resolve({ data: { columns: [], rows: {} }, error: null });
      }
      if (name === "issue_4830_roster_export_free") {
        return Promise.resolve({ data: { "p-ada": { free: 1, outside_capacity: 0 } }, error: null });
      }
      if (name === "biz_retry_or_fail_brand_people_export") {
        failedWith = String(args.p_safe_error_code ?? "failed");
        return Promise.resolve({ data: "failed", error: null });
      }
      return Promise.resolve({ data: true, error: null });
    },
  };
  return { svc, csv: () => uploaded, failed: () => failedWith };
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

// The exact keys the 20290111043281 export rows emit.
const ADA = {
  personId: "p-ada",
  name: "Ada Guest",
  contact: "ada@example.test",
  status: "Bought ticket",
  invitation: "",
  partySize: 2,
  tickets: 2,
  checkedIn: 1,
  paymentMethod: "Cash",
  bookedStart: "",
  day: "Sat 12 Sept; Sun 13 Sept",
  lastActivityAt: "2026-12-10T10:00:00Z",
};

Deno.test("R-3281-1: a guest roster export writes its own columns, day and payment method included", async () => {
  const s = service("offering_guest_roster", [ADA]);
  const res = await run(s);
  assertEquals((await res.json()).ready, 1);
  assertEquals(s.failed(), null);
  const [header, line] = s.csv().trim().split("\r\n");
  assertEquals(
    header,
    [...ROSTER_COLUMNS.map(([, h]) => h), "Free", "Outside capacity"]
      .map((h) => `"${h}"`).join(","),
  );
  assert(header.startsWith(`"Name","Contact","Status"`), header);
  assert(header.includes(`"Payment method","Booked start","Day"`), header);
  assertEquals(
    line,
    `"Ada Guest","ada@example.test","Bought ticket","","2","2","1","Cash","","Sat 12 Sept; Sun 13 Sept","2026-12-10T10:00:00Z","1","0"`,
  );
});

Deno.test("R-3281-2: a brand book export still refuses roster keys", async () => {
  const s = service("brand_book", [ADA]);
  await run(s);
  assertEquals(s.failed(), "export_provider_rows_invalid");
  assertEquals(s.csv(), "");
});

Deno.test("R-3281-3: a roster row with a key outside the roster columns fails the export", async () => {
  const s = service("offering_guest_roster", [{ ...ADA, primaryEmail: "x@example.test" }]);
  await run(s);
  assertEquals(s.failed(), "export_provider_rows_invalid");
  assertEquals(s.csv(), "");
});
