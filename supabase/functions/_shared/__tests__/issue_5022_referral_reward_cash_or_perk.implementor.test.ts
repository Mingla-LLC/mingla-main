// #5022 D9: a voucher reward is refused in words, and Ari no longer offers one.
import {
  assert,
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createReferralOfferHandler } from "../../referral-offer-upsert/index.ts";
import { DOMAIN_TOOLS } from "../agentDomainTools.ts";

const BRAND = "50220000-0000-4000-9000-000000000010";
const tool = DOMAIN_TOOLS.find((entry) =>
  entry.name === "create_referral_offer"
)!;

const refuse = async (message: string) => {
  const handler = createReferralOfferHandler({
    actorId: () => Promise.resolve("actor-1"),
    rpc: () => Promise.resolve({ data: null, error: { message } }),
  });
  const res = await handler(
    new Request("https://local.test", {
      method: "POST",
      body: JSON.stringify({
        action: "create",
        payload: { rewardKind: "voucher" },
      }),
    }),
  );
  return { status: res.status, body: await res.json() };
};

Deno.test("#5022 a voucher reward is refused with words a host understands", async () => {
  assertEquals(await refuse("voucher_reward_unavailable"), {
    status: 409,
    body: {
      error: "offer_write_failed",
      detail: "voucher_reward_unavailable",
      message:
        "Voucher rewards aren't available yet. Change the reward to cash or a perk, then save your changes.",
    },
  });
  // Other refusals answer as they did.
  assertEquals((await refuse("tiers_invalid")).body, {
    error: "offer_write_failed",
    detail: "tiers_invalid",
  });
  assertEquals((await refuse("constructor")).status, 500);
});

Deno.test("#5022 Ari can offer cash or a perk, nothing else", () => {
  const schema = JSON.stringify(tool);
  assert(schema.includes('"enum":["cash","perk"]'), schema);
  assert(!schema.includes("voucher_template"), schema);
});

Deno.test("#5022 a voucher proposal from before is refused in Ari's words", async () => {
  const chain: Record<string, unknown> = {};
  for (const step of ["select", "eq", "is", "in", "limit", "order"]) {
    chain[step] = () => chain;
  }
  chain.maybeSingle = () =>
    Promise.resolve({ data: { id: BRAND, account_id: "u1" }, error: null });
  chain.single = chain.maybeSingle;
  let sent: Record<string, unknown> = {};
  const client = {
    from: () => chain,
    rpc: () => Promise.resolve({ data: 60, error: null }),
    functions: {
      invoke: (
        _name: string,
        options: { body: { payload: Record<string, unknown> } },
      ) => {
        sent = options.body.payload;
        return Promise.resolve({
          data: null,
          error: Object.assign(new Error("non-2xx"), {
            context: new Response(
              JSON.stringify({ detail: "voucher_reward_unavailable" }),
              { status: 409 },
            ),
          }),
        });
      },
    },
  };
  const error = await assertRejects(() =>
    tool.executor(
      {
        brand_id: BRAND,
        name: "Bring a friend",
        audience: "buyers",
        scope_kind: "brand",
        reward_kind: "voucher",
        voucher_template: { value_type: "percent" },
        currency: "USD",
      },
      // deno-lint-ignore no-explicit-any
      client as any,
      "u1",
      // deno-lint-ignore no-explicit-any
      {} as any,
    )
  );
  assert(
    String(error).includes(
      "Voucher rewards aren't available yet, so changes to this offer can't be saved. Tell me a cash share or a perk to use as the reward, and ask me again. Nothing was saved.",
    ),
    String(error),
  );
  assert(!("voucherTemplate" in sent));
});
