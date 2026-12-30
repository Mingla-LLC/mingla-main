/**
 * Shared Paystack refund adapter for issue #1175.
 *
 * Paystack does not accept a caller supplied idempotency key for refunds. We
 * therefore reconcile by transaction + an immutable merchant_note before every
 * POST. That closes the lost-response retry window for both partial and full
 * refunds. A full-refund `transaction_reversed` response is also an accepted
 * replay, matching the empirically verified Paystack test-mode behaviour.
 *
 * API contract: https://paystack.com/docs/api/refund/
 */
import { PAYSTACK_MIN_REFUND_SUBUNITS } from "../../../packages/offering-rendering/paystackRefundMinimum.ts";
import {
  PAYSTACK_BASE_URL,
  PaystackApiError,
  resolvePaystackSecretKey,
} from "./paystack.ts";

export interface PaystackRefundResult {
  id: string;
  amount: number;
  status: string;
  currency: string | null;
  integration: string | null;
  transaction: string | null;
  /** The payment's reference, where Paystack gives it beside its number. */
  transactionReference?: string | null;
  replayed: boolean;
}

export type PaystackRefundOutcomeStatus =
  | "accepted"
  | "processed"
  | "failed";

export type PaystackRefundCanonicalState =
  | "provider_pending"
  | "needs_attention"
  | "processed"
  | "failed_retryable"
  | "failed_terminal";

interface PaystackRefundOutcomeWriteResult {
  error: { message?: string } | null;
}

export { PAYSTACK_MIN_REFUND_SUBUNITS };

interface RefundRecord {
  id?: string | number;
  amount?: number;
  status?: string;
  merchant_note?: string;
  currency?: string;
  integration?: unknown;
  transaction?: unknown;
  transaction_reference?: unknown;
  createdAt?: string;
  created_at?: string;
}

interface VerifiedTransactionIdentity {
  id: number;
  amount: number;
  state: PaystackRefundReconciliationState;
}

type PaystackRefundReconciliationState =
  | "success"
  | "reversal-pending"
  | "reversed";

const PAYSTACK_REFUND_RECONCILIATION_STATES = new Set<
  PaystackRefundReconciliationState
>(["success", "reversal-pending", "reversed"]);

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? value as Record<string, unknown>
    : {};
}

function refundRecord(value: unknown): RefundRecord {
  return asRecord(value) as RefundRecord;
}

function providerIdentity(value: unknown): string | null {
  if (typeof value === "string" || typeof value === "number") {
    const normalized = String(value);
    return normalized.length > 0 && normalized.length <= 128
      ? normalized
      : null;
  }
  const record = asRecord(value);
  for (const key of ["id", "reference", "transaction_reference"]) {
    if (typeof record[key] === "string" || typeof record[key] === "number") {
      const normalized = String(record[key]);
      if (normalized.length > 0 && normalized.length <= 128) return normalized;
    }
  }
  return null;
}

function providerTransactionId(value: unknown): number | null {
  const candidate = typeof value === "number" ? value : asRecord(value).id;
  return typeof candidate === "number" &&
      Number.isSafeInteger(candidate) &&
      candidate > 0
    ? candidate
    : null;
}

function resultFromRecord(
  row: RefundRecord,
  replayed: boolean,
): PaystackRefundResult {
  return {
    id: row.id === undefined ? "" : String(row.id),
    amount: Number(row.amount ?? NaN),
    status: typeof row.status === "string" ? row.status : "",
    currency: typeof row.currency === "string"
      ? row.currency.toUpperCase()
      : null,
    integration: providerIdentity(row.integration),
    transaction: providerIdentity(row.transaction),
    transactionReference: providerIdentity(
      row.transaction_reference ?? asRecord(row.transaction).reference,
    ),
    replayed,
  };
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  try {
    return asRecord(await res.json());
  } catch {
    return {};
  }
}

async function resolveTransactionIdentity(params: {
  reference: string;
  currency?: string;
}): Promise<VerifiedTransactionIdentity> {
  const secret = resolvePaystackSecretKey();
  const res = await fetch(
    `${PAYSTACK_BASE_URL}/transaction/verify/${
      encodeURIComponent(params.reference)
    }`,
    { headers: { Authorization: `Bearer ${secret}` } },
  );
  const json = await readJson(res);
  if (!res.ok || json.status !== true) {
    throw new PaystackApiError(
      "Paystack transaction identity verification failed",
      res.status,
    );
  }
  const row = asRecord(json.data);
  const id = providerTransactionId(row.id);
  const amount = row.amount;
  const currency = typeof row.currency === "string"
    ? row.currency.toUpperCase()
    : null;
  const state = typeof row.status === "string" ? row.status : null;
  if (
    row.reference !== params.reference ||
    id === null ||
    typeof amount !== "number" ||
    !Number.isSafeInteger(amount) ||
    amount < 0 ||
    state === null ||
    !PAYSTACK_REFUND_RECONCILIATION_STATES.has(
      state as PaystackRefundReconciliationState,
    ) ||
    (params.currency !== undefined &&
      currency !== params.currency.toUpperCase())
  ) {
    throw new PaystackApiError(
      "Paystack transaction identity mismatch",
      502,
    );
  }
  return {
    id,
    amount,
    state: state as PaystackRefundReconciliationState,
  };
}

/** The transaction's refund list (as Paystack returns it) plus this claim's match. */
async function findExistingRefund(params: {
  transactionId: number;
  merchantNote: string;
  amountSubunits: number;
  providerRefundId?: string | null;
}): Promise<{ existing: PaystackRefundResult | null; rows: RefundRecord[] }> {
  const secret = resolvePaystackSecretKey();
  const query = new URLSearchParams({
    transaction: String(params.transactionId),
    perPage: "100",
  });
  const res = await fetch(`${PAYSTACK_BASE_URL}/refund?${query.toString()}`, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  const json = await readJson(res);
  if (!res.ok || json.status !== true) {
    throw new PaystackApiError(
      "Paystack refund reconciliation failed",
      res.status,
    );
  }
  const rows = Array.isArray(json.data) ? json.data.map(refundRecord) : [];
  const match = rows.find((row) => {
    const refundId = row.id === undefined ? "" : String(row.id);
    return providerTransactionId(row.transaction) === params.transactionId &&
      row.merchant_note === params.merchantNote &&
      Number(row.amount ?? NaN) === params.amountSubunits &&
      (params.providerRefundId == null ||
        refundId === params.providerRefundId);
  });
  return { existing: match ? resultFromRecord(match, true) : null, rows };
}

/**
 * #4430 P-3: after any partial refund Paystack reports the transaction as
 * `reversed` or `reversal-pending`, so a later partial refund on the same
 * payment (a counter-offer difference after a dispute split) was refused for
 * good. A PARTIAL refund on such a transaction is allowed only when the refund
 * list was read, no refund matches this claim, and every non-failed refund
 * plus this one stays within the transaction amount. A full refund, an
 * unreadable list, a list with no live refund to explain the reversal (#1430)
 * or an over-refund stays ambiguous. `success` is untouched.
 */
function partialRefundFitsReversedTransaction(
  identity: VerifiedTransactionIdentity,
  rows: RefundRecord[] | null,
  amountSubunits: number | undefined,
): boolean {
  if (identity.state === "success") return false;
  if (amountSubunits === undefined || rows === null) return false;
  if (
    !Number.isSafeInteger(amountSubunits) || amountSubunits <= 0 ||
    amountSubunits >= identity.amount
  ) return false;
  let refunded = 0;
  let known = 0;
  for (const row of rows) {
    if (providerTransactionId(row.transaction) !== identity.id) continue;
    if (
      paystackRefundOutcomeStatus(
        typeof row.status === "string" ? row.status : null,
      ) === "failed"
    ) continue;
    const amount = Number(row.amount ?? NaN);
    if (!Number.isSafeInteger(amount) || amount < 0) return false;
    refunded += amount;
    known += 1;
  }
  // #1430: the reversal must be explained by a refund on the list. A reversed
  // transaction whose list shows no live refund (a lagging list, or a lost
  // response) stays ambiguous, exactly as before.
  if (known === 0) return false;
  return refunded + amountSubunits <= identity.amount;
}

async function resolveAndFindExistingRefund(params: {
  transaction: string;
  expectedTransactionId?: number;
  merchantNote: string;
  amountSubunits?: number;
  currency?: string;
  providerRefundId?: string | null;
}, options: { tolerateUnreadableListWhenReversed?: boolean } = {}): Promise<{
  identity: VerifiedTransactionIdentity;
  existing: PaystackRefundResult | null;
  /** The refund list; null only when it could not be read on a non-success transaction. */
  rows: RefundRecord[] | null;
}> {
  const identity = await resolveTransactionIdentity({
    reference: params.transaction,
    currency: params.currency,
  });
  if (
    params.expectedTransactionId !== undefined &&
    identity.id !== params.expectedTransactionId
  ) {
    throw new PaystackApiError("Paystack transaction identity mismatch", 502);
  }
  const lookup = {
    transactionId: identity.id,
    merchantNote: params.merchantNote,
    amountSubunits: params.amountSubunits ?? identity.amount,
    providerRefundId: params.providerRefundId,
  };
  if (
    identity.state === "success" || !options.tolerateUnreadableListWhenReversed
  ) {
    const { existing, rows } = await findExistingRefund({ ...lookup });
    return { identity, existing, rows };
  }
  // #4430 P-3 (partial refunds only): on a reversed transaction an
  // unreadable list is returned as rows=null, which the caller treats as
  // ambiguous, never as "no refunds yet".
  try {
    const { existing, rows } = await findExistingRefund({ ...lookup });
    return { identity, existing, rows };
  } catch (error) {
    if (error instanceof PaystackApiError) {
      return { identity, existing: null, rows: null };
    }
    throw error;
  }
}

/**
 * issue #4522 (T4-1): every refund Paystack lists on one transaction, so the
 * overpayment lane can adopt refunds that already exist before it creates
 * one. Null when the list cannot be trusted as complete (a full page).
 */
export async function listPaystackTransactionRefunds(params: {
  transaction: string;
  currency?: string;
}): Promise<
  Array<{ id: string; amount: number; status: string; merchantNote: string; createdAt: string }> | null
> {
  const identity = await resolveTransactionIdentity({ reference: params.transaction, currency: params.currency });
  const { rows } = await findExistingRefund({ transactionId: identity.id, merchantNote: "", amountSubunits: -1 });
  if (rows.length >= 100) return null;
  return rows.filter((row) => providerTransactionId(row.transaction) === identity.id).map((row) => ({
    id: row.id === undefined ? "" : String(row.id),
    amount: Number(row.amount ?? NaN),
    status: typeof row.status === "string" ? row.status : "",
    merchantNote: typeof row.merchant_note === "string" ? row.merchant_note : "",
    createdAt: String(row.createdAt ?? row.created_at ?? ""),
  }));
}

export async function reconcilePaystackRefund(params: {
  transaction: string;
  expectedTransactionId?: number;
  merchantNote: string;
  amountSubunits?: number;
  currency?: string;
  providerRefundId?: string | null;
}): Promise<PaystackRefundResult | null> {
  return (await resolveAndFindExistingRefund(params)).existing;
}

function isDuplicateRefundSignal(
  responseStatus: number,
  providerCode: string,
  message: string,
): boolean {
  if (responseStatus !== 400) return false;
  const signal = `${providerCode} ${message}`.trim().toLowerCase();
  return signal.includes("already exist") ||
    signal.includes("already_exists") ||
    signal.includes("duplicate");
}

/**
 * issue #4522 pass 9 (P9-5): errors createPaystackRefund raised BEFORE it
 * asked Paystack to make the refund (its minimum check, the transaction
 * verify, the refund-list read, a state it will not send on). Nothing was
 * sent. The error itself is unchanged for every caller; only callers that ask
 * (paystackRefundNotSent) can tell "not sent" from "sent, no answer".
 */
const notSentErrors = new WeakSet<object>();

export function paystackRefundNotSent(error: unknown): boolean {
  return typeof error === "object" && error !== null && notSentErrors.has(error);
}

export async function createPaystackRefund(params: {
  transaction: string;
  expectedTransactionId?: number;
  merchantNote: string;
  amountSubunits?: number;
  currency?: string;
}): Promise<PaystackRefundResult> {
  let secret: string;
  try {
    const before = await paystackRefundPreSend(params);
    if ("existing" in before) return before.existing;
    secret = resolvePaystackSecretKey();
  } catch (error) {
    if (typeof error === "object" && error !== null) notSentErrors.add(error);
    throw error;
  }
  return await sendPaystackRefund(params, secret);
}

/** Everything createPaystackRefund checks before it asks Paystack (P9-5). */
async function paystackRefundPreSend(params: {
  transaction: string;
  expectedTransactionId?: number;
  merchantNote: string;
  amountSubunits?: number;
  currency?: string;
}): Promise<
  | { existing: PaystackRefundResult }
  | { sendable: true }
> {
  if (
    params.amountSubunits !== undefined &&
    params.amountSubunits < PAYSTACK_MIN_REFUND_SUBUNITS
  ) {
    throw new PaystackApiError(
      "Paystack partial refunds must be at least NGN 50",
      422,
    );
  }
  const partialOnly = {
    tolerateUnreadableListWhenReversed: params.amountSubunits !== undefined,
  };
  const reconciliation = await resolveAndFindExistingRefund(
    params,
    partialOnly,
  );
  if (reconciliation.existing) return { existing: reconciliation.existing };
  if (
    reconciliation.identity.state !== "success" &&
    !partialRefundFitsReversedTransaction(
      reconciliation.identity,
      reconciliation.rows,
      params.amountSubunits,
    )
  ) {
    throw new PaystackApiError(
      "paystack_refund_transaction_state_ambiguous",
      409,
    );
  }
  return { sendable: true };
}

async function sendPaystackRefund(
  params: {
    transaction: string;
    expectedTransactionId?: number;
    merchantNote: string;
    amountSubunits?: number;
    currency?: string;
  },
  secret: string,
): Promise<PaystackRefundResult> {
  const partialOnly = {
    tolerateUnreadableListWhenReversed: params.amountSubunits !== undefined,
  };
  const res = await fetch(`${PAYSTACK_BASE_URL}/refund`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      transaction: params.transaction,
      ...(params.amountSubunits === undefined
        ? {}
        : { amount: params.amountSubunits }),
      currency: params.currency ?? "NGN",
      merchant_note: params.merchantNote,
    }),
  });
  const json = await readJson(res);
  const message = typeof json.message === "string" ? json.message : "";
  const providerCode = typeof json.code === "string" ? json.code : "";
  const replaySignal = `${providerCode} ${message}`.toLowerCase();
  if (!res.ok || json.status !== true) {
    // #3645 (audit item 5): Paystack's own answer, so ops can tell a low
    // balance from any other refusal. Its status, code and message only:
    // never the request, the key or the buyer. The thrown errors are unchanged.
    console.warn("[paystack-refund] refused", {
      status: res.status,
      code: providerCode.slice(0, 80),
      message: message.slice(0, 200),
    });
    if (isDuplicateRefundSignal(res.status, providerCode, message)) {
      const duplicateReconciliation = await resolveAndFindExistingRefund(
        params,
        partialOnly,
      );
      if (duplicateReconciliation.existing) {
        return duplicateReconciliation.existing;
      }
      if (
        duplicateReconciliation.identity.state !== "success" &&
        !partialRefundFitsReversedTransaction(
          duplicateReconciliation.identity,
          duplicateReconciliation.rows,
          params.amountSubunits,
        )
      ) {
        throw new PaystackApiError(
          "paystack_refund_transaction_state_ambiguous",
          409,
        );
      }
      throw new PaystackApiError(
        "paystack_refund_duplicate_ambiguous",
        409,
      );
    }
    if (
      params.amountSubunits === undefined &&
      res.status === 400 &&
      (replaySignal.includes("transaction_reversed") ||
        replaySignal.includes("already reversed"))
    ) {
      return {
        id: `paystack:transaction_reversed:${params.transaction}`,
        amount: 0,
        status: "processed",
        currency: params.currency?.toUpperCase() ?? "NGN",
        integration: null,
        transaction: params.transaction,
        replayed: true,
      };
    }
    throw new PaystackApiError(
      "Paystack refund failed",
      res.status,
    );
  }

  const row = refundRecord(json.data);
  const result = resultFromRecord(row, false);
  return {
    ...result,
    id: result.id || `paystack-refund:${params.merchantNote}`,
    amount: Number.isFinite(result.amount)
      ? result.amount
      : params.amountSubunits ?? 0,
    status: result.status || "pending",
    currency: result.currency ?? params.currency?.toUpperCase() ?? "NGN",
    transaction: result.transaction ?? params.transaction,
  };
}

export function paystackRefundOutcomeStatus(
  providerStatus: string | null,
): PaystackRefundOutcomeStatus {
  const normalized = (providerStatus ?? "").trim().toLowerCase();
  if (normalized === "processed") return "processed";
  if (normalized === "failed" || normalized === "canceled") return "failed";
  return "accepted";
}

export function paystackRefundCanonicalState(
  providerStatus: string | null,
): PaystackRefundCanonicalState {
  switch ((providerStatus ?? "").trim().toLowerCase()) {
    case "processed":
      return "processed";
    case "needs-attention":
    case "needs_attention":
      return "needs_attention";
    case "failed":
    case "canceled":
      return "failed_terminal";
    case "pending":
    case "processing":
    case "accepted":
      return "provider_pending";
    default:
      return "failed_retryable";
  }
}

export async function retryPaystackRefundWithCustomerDetails(params: {
  refundId: string;
  currency: string;
  accountNumber: string;
  bankId: string;
}): Promise<PaystackRefundResult> {
  if (params.currency !== "NGN") {
    throw new PaystackApiError("invalid_currency", 422);
  }
  if (!/^[0-9]{10}$/.test(params.accountNumber)) {
    throw new PaystackApiError("invalid_account_number", 422);
  }
  if (!/^[0-9]{1,10}$/.test(params.bankId)) {
    throw new PaystackApiError("invalid_bank_id", 422);
  }
  const secret = resolvePaystackSecretKey();
  const res = await fetch(
    `${PAYSTACK_BASE_URL}/refund/retry_with_customer_details/${
      encodeURIComponent(params.refundId)
    }`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        refund_account_details: {
          currency: "NGN",
          account_number: params.accountNumber,
          bank_id: params.bankId,
        },
      }),
    },
  );
  const json = await readJson(res);
  if (res.status !== 200 || json.status !== true) {
    throw new PaystackApiError(
      "Paystack attention recovery failed",
      res.status,
    );
  }
  const row = refundRecord(json.data);
  const result = resultFromRecord(row, true);
  if (
    result.id !== params.refundId ||
    !Number.isSafeInteger(result.amount) ||
    result.amount < 0 ||
    result.currency !== "NGN" ||
    !result.integration ||
    !result.transaction ||
    !["pending", "processing", "processed"].includes(
      result.status.trim().toLowerCase(),
    )
  ) {
    throw new PaystackApiError("Paystack attention recovery mismatch", 502);
  }
  return result;
}

export async function getPaystackRefund(
  refundId: string,
): Promise<PaystackRefundResult> {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(refundId)) {
    throw new PaystackApiError("invalid_refund_id", 422);
  }
  const secret = resolvePaystackSecretKey();
  const res = await fetch(
    `${PAYSTACK_BASE_URL}/refund/${encodeURIComponent(refundId)}`,
    { headers: { Authorization: `Bearer ${secret}` } },
  );
  const json = await readJson(res);
  if (!res.ok || json.status !== true) {
    throw new PaystackApiError("Paystack refund lookup failed", res.status);
  }
  const row = refundRecord(json.data);
  return resultFromRecord(row, true);
}

export async function persistPaystackRefundOutcome(
  writeOutcome: () => PromiseLike<PaystackRefundOutcomeWriteResult>,
  context: string,
): Promise<void> {
  const { error } = await writeOutcome();
  if (error) {
    throw new Error(
      `paystack_refund_outcome_persist_failed:${context}:${
        error.message ?? "unknown error"
      }`,
    );
  }
}

/**
 * Seventh pass (H-7): the transaction a refund names. The refund helper
 * verifies it first, and Paystack's verify takes the transaction REFERENCE
 * (GET /transaction/verify/:reference), so with referenceFirst the reference
 * comes first and the numeric transaction id (kept in stripe_charge_id) is
 * only the identity check (paystackExpectedTransactionId), as the
 * source-refund lane and the duplicate-payment refund (F-3) do. Before, the
 * numeric id went first and every host or Admin refund of a second-provider
 * order was refused at verify (same on main). Callers pass referenceFirst
 * only with the #4522 schema (planV2SchemaAvailable): on main's database
 * the refund commit cannot yet record a second-provider refund, so there the
 * lookup stays exactly as before (refused before any money moves).
 */
export function paystackRefundTransaction(
  primaryReference: string | null,
  chargeId: string | null,
  referenceFirst = false,
): string | null {
  if (referenceFirst && primaryReference && primaryReference.length > 0) {
    return primaryReference;
  }
  if (chargeId && chargeId.length > 0) return chargeId;
  if (primaryReference && primaryReference.length > 0) return primaryReference;
  return null;
}

/** Seventh pass (H-7): the numeric transaction id as the identity check, when the reference is named. */
export function paystackExpectedTransactionId(
  primaryReference: string | null,
  chargeId: string | null,
  referenceFirst = false,
): { expectedTransactionId?: number } {
  if (!referenceFirst || !primaryReference || primaryReference.length === 0) return {};
  const id = Number(chargeId ?? NaN);
  return Number.isSafeInteger(id) && id > 0 && String(id) === chargeId
    ? { expectedTransactionId: id }
    : {};
}

export function isRetryablePaystackRefundError(error: unknown): boolean {
  if (!(error instanceof PaystackApiError)) return true;
  return error.status === 408 ||
    error.status === 409 ||
    error.status === 429 ||
    error.status >= 500;
}

export function isPaystackRefundBelowMinimumError(error: unknown): boolean {
  return error instanceof PaystackApiError && error.status === 422;
}
