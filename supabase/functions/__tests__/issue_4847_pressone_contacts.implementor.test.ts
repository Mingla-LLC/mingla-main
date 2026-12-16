// #4847 M50 pressone-backfill action contacts: PressOne's saved names, synced whole or not at all.
// Hermetic: the real handler over scripted rpc, settings and fetch. Fake ids and numbers only.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  handleBackfill,
  MAX_CONTACT_PAGES,
} from "../pressone-backfill/handler.ts";

type Call = { name: string; args: Record<string, unknown> };
const post = (auth: string | null = "Bearer user") =>
  new Request("https://x.test/functions/v1/pressone-backfill", {
    method: "POST",
    headers: auth
      ? { authorization: auth, "content-type": "application/json" }
      : { "content-type": "application/json" },
    body: JSON.stringify({ action: "contacts" }),
  });

function deps(opts: {
  admin?: boolean;
  cron?: boolean;
  pages?: unknown[];
  failPage?: number;
}) {
  const calls: Call[] = [];
  const urls: string[] = [];
  let n = 0;
  return {
    calls,
    urls,
    d: {
      apiKey: () => "pk",
      isCron: (a: string | null) =>
        Promise.resolve(!!opts.cron && a === "Bearer service"),
      userRpc: (_a: string) => (name: string) =>
        Promise.resolve(
          name === "outreach_admin_check" && opts.admin
            ? { data: { email: "seth@example.test" }, error: null }
            : { data: null, error: { message: "forbidden" } },
        ),
      rpc: (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        return Promise.resolve({
          data: { contacts: 3, named: 2, removed: 0 },
          error: null,
        });
      },
      settings: () => Promise.resolve({ account_id: "acc_test" }),
      fetcher: ((u: string | URL | Request) => {
        urls.push(String(u));
        n++;
        if (opts.failPage === n) {
          return Promise.resolve(new Response("{}", { status: 500 }));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify(
              (opts.pages ?? [])[n - 1] ?? { items: [], totalPages: 1 },
            ),
          ),
        );
      }) as typeof fetch,
    },
  };
}

const page1 = {
  items: [
    { id: "ct_1", phoneNumber: "08000000501", displayName: "Harmattan Club" },
    { id: "ct_2", phoneNumber: "+2348000000502", displayName: "  " },
    { id: "ct_3", phoneNumber: "", displayName: "No number" },
  ],
  page: 1,
  totalPages: 2,
};
const page2 = {
  items: [{
    id: "ct_4",
    phoneNumber: "2348000000503",
    displayName: "Lantern Room",
  }],
  page: 2,
  totalPages: 2,
};

Deno.test("M50: the scheduled caller syncs every page; local numbers become +234, blank names null", async () => {
  const t = deps({ cron: true, pages: [page1, page2] });
  const res = await handleBackfill(post("Bearer service"), t.d);
  assertEquals(res.status, 200);
  assertEquals(t.urls, [
    "https://api.bedrock.pressone.co/accounts/acc_test/crm/contacts?page=1&pageSize=100",
    "https://api.bedrock.pressone.co/accounts/acc_test/crm/contacts?page=2&pageSize=100",
  ]);
  const sync = t.calls.find((c) => c.name === "crm_pressone_contacts_sync")!;
  assertEquals(sync.args.p_contacts, [
    { e164: "+2348000000501", name: "Harmattan Club", contact_id: "ct_1" },
    { e164: "+2348000000502", name: null, contact_id: "ct_2" },
    { e164: "+2348000000503", name: "Lantern Room", contact_id: "ct_4" },
  ]);
});

Deno.test("M50: an admin may run it; anyone else is refused and PressOne is not read", async () => {
  const ok = deps({
    admin: true,
    pages: [{ items: [page1.items[0]], totalPages: 1 }],
  });
  assertEquals((await handleBackfill(post(), ok.d)).status, 200);
  const no = deps({ pages: [page1] });
  assertEquals((await handleBackfill(post(), no.d)).status, 403);
  assertEquals(no.urls.length, 0);
  assertEquals((await handleBackfill(post(null), no.d)).status, 401);
});

Deno.test("M50: a failed page saves nothing (a partial list would remove names)", async () => {
  const t = deps({ cron: true, pages: [page1, page2], failPage: 2 });
  const res = await handleBackfill(post("Bearer service"), t.d);
  assertEquals(res.status, 502);
  assertEquals(
    t.calls.some((c) => c.name === "crm_pressone_contacts_sync"),
    false,
  );
});

Deno.test("M50: more pages than the cap saves nothing", async () => {
  const many = { items: [page1.items[0]], totalPages: MAX_CONTACT_PAGES + 1 };
  const t = deps({
    cron: true,
    pages: Array.from({ length: MAX_CONTACT_PAGES }, () => many),
  });
  const res = await handleBackfill(post("Bearer service"), t.d);
  assertEquals(res.status, 502);
  assertEquals(
    t.calls.some((c) => c.name === "crm_pressone_contacts_sync"),
    false,
  );
});

Deno.test("M50: the back-fill itself still needs an admin (the cron cannot run it)", async () => {
  const t = deps({ cron: true });
  const req = new Request("https://x.test/functions/v1/pressone-backfill", {
    method: "POST",
    headers: { authorization: "Bearer service" },
  });
  assertEquals((await handleBackfill(req, t.d)).status, 403);
});
