// #5022: the page where a guest gives bank details for a Paystack refund
// answered provider_identity_mismatch to every refund that has no Paystack
// integration stored, which is every venue refund.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  getPaystackRefund,
  retryPaystackRefundWithCustomerDetails,
} from "../../_shared/paystackRefunds.ts";
import { exactPaystackIdentity } from "../paystackIdentity.ts";

const STORED = {
  provider: "paystack",
  currency: "NGN",
  providerRefundId: "7001",
  providerReference: "vo_ref_1",
  providerAccountReference: null,
  integrationFingerprint: null,
  amountCents: 450000,
  attemptNo: 1,
  generation: 1,
};
// The two answers as Paystack documents them: the payment's number, and beside
// it the reference when a refund is read but not when bank details are sent.
const READ = {
  id: 7001,
  integration: 463433,
  domain: "test",
  transaction: 1004723697,
  transaction_reference: "vo_ref_1",
  currency: "NGN",
  amount: 450000,
  status: "needs-attention",
};
const { transaction_reference: _reference, ...SENT } = {
  ...READ,
  status: "processing",
};

async function answers(read: unknown, sent: unknown = SENT) {
  const before = globalThis.fetch;
  const key = Deno.env.get("PAYSTACK_SECRET_KEY_TEST");
  const mode = Deno.env.get("PAYSTACK_MODE");
  Deno.env.set("PAYSTACK_SECRET_KEY_TEST", "sk_test_local");
  Deno.env.set("PAYSTACK_MODE", "test");
  globalThis.fetch = ((_url: string, init?: RequestInit) =>
    Promise.resolve(
      Response.json({
        status: true,
        data: init?.method === "POST" ? sent : read,
      }),
    )) as typeof fetch;
  try {
    return {
      read: await getPaystackRefund("7001"),
      sent: await retryPaystackRefundWithCustomerDetails({
        refundId: "7001",
        currency: "NGN",
        accountNumber: "0123456789",
        bankId: "9",
      }),
    };
  } finally {
    globalThis.fetch = before;
    for (
      const [name, value] of [["PAYSTACK_SECRET_KEY_TEST", key], [
        "PAYSTACK_MODE",
        mode,
      ]] as const
    ) value === undefined ? Deno.env.delete(name) : Deno.env.set(name, value);
  }
}

Deno.test("no integration stored: the refund that is ours is accepted, read and sent", async () => {
  const { read, sent } = await answers(READ);
  assertEquals(exactPaystackIdentity(STORED, read), true);
  assertEquals(exactPaystackIdentity(STORED, sent, read), true);
  // The other forms Paystack has used for the payment.
  for (
    const transaction of ["vo_ref_1", { id: 1004723697, reference: "vo_ref_1" }]
  ) {
    const other = await answers({
      ...READ,
      transaction,
      transaction_reference: undefined,
    });
    assertEquals(exactPaystackIdentity(STORED, other.read), true);
  }
});

Deno.test("an integration that is stored must be the same one", async () => {
  const { read } = await answers(READ);
  for (const key of ["integrationFingerprint", "providerAccountReference"]) {
    assertEquals(
      exactPaystackIdentity({ ...STORED, [key]: "463433" }, read),
      true,
    );
    for (const other of ["463434", "acct_1", ""]) {
      assertEquals(
        exactPaystackIdentity({ ...STORED, [key]: other }, read),
        false,
        `${key} ${other}`,
      );
    }
  }
});

Deno.test("everything else must still match, with or without an integration", async () => {
  const { read, sent } = await answers(READ);
  for (const integrationFingerprint of [null, "463433"]) {
    const stored = { ...STORED, integrationFingerprint };
    assertEquals(exactPaystackIdentity(stored, read), true);
    for (
      const wrong of [
        { provider: "stripe" },
        { currency: "USD" },
        { providerRefundId: "7002" },
        { providerReference: "vo_ref_2" },
        { providerReference: null },
        { amountCents: 449999 },
        { attemptNo: 0 },
        { generation: 0 },
      ]
    ) {
      assertEquals(
        exactPaystackIdentity({ ...stored, ...wrong }, read),
        false,
        JSON.stringify(wrong),
      );
    }
    for (
      const wrong of [
        { id: "7002" },
        { currency: "GHS" },
        { amount: 1 },
        { transactionReference: "vo_ref_2" },
        { transactionReference: null, transaction: null },
      ]
    ) {
      assertEquals(
        exactPaystackIdentity(stored, { ...read, ...wrong }),
        false,
        JSON.stringify(wrong),
      );
    }
  }
  // The answer to the bank details names another payment, or was never proved.
  assertEquals(
    exactPaystackIdentity(STORED, { ...sent, transaction: "5" }, read),
    false,
  );
  assertEquals(
    exactPaystackIdentity(
      STORED,
      { ...sent, transactionReference: "vo_ref_2" },
      read,
    ),
    false,
  );
  assertEquals(exactPaystackIdentity(STORED, sent), false);
});
