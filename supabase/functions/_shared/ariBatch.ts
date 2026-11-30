// Issue #4637 — one protected confirmation for several equivalent writes.
//
// Batch is deliberately an allowlist, not a generic executor. The current
// shipped class is discount-code creation: it is reversible, does not move
// money, and already uses the normal Host discount authorization path. Never
// add refunds, payouts, deletes, cancellations, publishing, door sales, or a
// type-to-confirm tool here.

export const ARI_BATCH_TOOL = "propose_batch" as const;
export const ARI_BATCH_MIN_ITEMS = 2;
export const ARI_BATCH_MAX_ITEMS = 20;

export const ARI_BATCH_TOOL_NAMES = ["create_discount"] as const;

export type AriBatchToolName = typeof ARI_BATCH_TOOL_NAMES[number];

const ALLOWLIST = new Set<string>(ARI_BATCH_TOOL_NAMES);
const PERMISSION_CODES = new Set([
  "BRAND_ACCESS_DENIED",
  "FORBIDDEN",
  "INSUFFICIENT_PERMISSION",
  "PERMISSION_DENIED",
  "ROLE_CHECK_UNAVAILABLE",
  "TENANT_SCOPE_UNAVAILABLE",
]);

export interface AriBatchCall {
  name: string;
  args: Record<string, unknown>;
  thoughtSignature?: string;
}

export interface AriBatchProposal {
  tool: AriBatchToolName;
  items: Array<{ index: number; args: Record<string, unknown> }>;
}

export interface AriBatchPresentationField {
  label: string;
  value: string;
}

export interface AriBatchPresentation {
  items: Array<{
    index: number;
    args_summary: AriBatchPresentationField[];
  }>;
  shared: AriBatchPresentationField[];
}

/** Move identical values to the one shared sentence; keep row identity first. */
export function buildAriBatchPresentation(
  rows: readonly AriBatchPresentationField[][],
): AriBatchPresentation {
  const shared: AriBatchPresentationField[] = [];
  const commonLabels = rows.length === 0
    ? []
    : rows[0].map((field) => field.label).filter((label) =>
      rows.every((row) => row.some((field) => field.label === label))
    );
  for (const label of commonLabels) {
    const values = rows.map((row) =>
      row.find((field) => field.label === label)?.value
    );
    if (values[0] && values.every((value) => value === values[0])) {
      shared.push({ label, value: values[0] });
    }
  }
  const sharedLabels = new Set(shared.map((field) => field.label));
  return {
    items: rows.map((row, index) => ({
      index,
      args_summary: row.filter((field) => !sharedLabels.has(field.label)),
    })),
    shared,
  };
}

export interface AriBatchStoredItem {
  index: number;
  args: Record<string, unknown>;
  status?: "done" | "not_done";
  result?: unknown;
  reason?: string;
}

export interface AriBatchExecutionItem {
  index: number;
  status: "done" | "not_done";
  result?: unknown;
  reason?: string;
}

export const ARI_BATCH_DECLARATION = Object.freeze({
  name: ARI_BATCH_TOOL,
  description:
    "Propose one confirmation card for 2-20 discount codes requested together. Use only create_discount with kind code. Put each complete create_discount argument object in items[]. Never use this for refunds, payouts, deletes, cancellations, publishing, door sales, automatic discounts, sale prices, or cash referral offers.",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      tool: { type: "string", enum: [...ARI_BATCH_TOOL_NAMES] },
      items: {
        type: "array",
        minItems: ARI_BATCH_MIN_ITEMS,
        maxItems: ARI_BATCH_MAX_ITEMS,
        items: {
          type: "object",
          additionalProperties: false,
          properties: { args: { type: "object" } },
          required: ["args"],
        },
      },
    },
    required: ["tool", "items"],
  },
});

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function isAriBatchToolName(value: unknown): value is AriBatchToolName {
  return typeof value === "string" && ALLOWLIST.has(value);
}

/**
 * The allowlist alone is not enough: create_discount also owns automatic and
 * sale-price writes. A batch is code-only so every row remains individually
 * reversible and stays in the marketing-manager authorization class.
 */
export function ariBatchArgsIssue(
  tool: string,
  args: Record<string, unknown>,
): string | null {
  if (!isAriBatchToolName(tool)) return "That action cannot be batched.";
  if (tool === "create_discount") {
    if (args.kind !== "code") {
      return "Only discount codes can share one confirmation.";
    }
    if (typeof args.code !== "string" || !args.code.trim()) {
      return "Every discount in a batch needs its own code.";
    }
  }
  return null;
}

function parsedItems(
  tool: AriBatchToolName,
  value: unknown,
): AriBatchProposal | null {
  if (
    !Array.isArray(value) || value.length < ARI_BATCH_MIN_ITEMS ||
    value.length > ARI_BATCH_MAX_ITEMS
  ) return null;
  const items: AriBatchProposal["items"] = [];
  for (let offset = 0; offset < value.length; offset += 1) {
    const wrapper = record(value[offset]);
    const itemArgs = record(wrapper?.args);
    if (!itemArgs || ariBatchArgsIssue(tool, itemArgs)) return null;
    items.push({ index: offset, args: itemArgs });
  }
  return { tool, items };
}

/** Accept Gemini's virtual call or several same-name function calls. */
export function parseAriBatchProposal(
  calls: readonly AriBatchCall[],
): AriBatchProposal | null {
  if (calls.length === 1 && calls[0].name === ARI_BATCH_TOOL) {
    const tool = calls[0].args.tool;
    return isAriBatchToolName(tool)
      ? parsedItems(tool, calls[0].args.items)
      : null;
  }
  if (
    calls.length < ARI_BATCH_MIN_ITEMS || calls.length > ARI_BATCH_MAX_ITEMS ||
    !isAriBatchToolName(calls[0]?.name) ||
    calls.some((call) => call.name !== calls[0].name)
  ) return null;
  const tool = calls[0].name;
  const items = calls.map((call, index) => ({ index, args: call.args }));
  return items.some((item) => ariBatchArgsIssue(tool, item.args))
    ? null
    : { tool, items };
}

export function ariBatchVirtualCall(
  batch: AriBatchProposal,
): AriBatchCall {
  return {
    name: ARI_BATCH_TOOL,
    args: {
      tool: batch.tool,
      items: batch.items.map((item) => ({ args: item.args })),
    },
  };
}

export function parseStoredAriBatchItems(
  value: unknown,
): AriBatchStoredItem[] | null {
  if (
    !Array.isArray(value) || value.length < ARI_BATCH_MIN_ITEMS ||
    value.length > ARI_BATCH_MAX_ITEMS
  ) return null;
  const items: AriBatchStoredItem[] = [];
  for (let offset = 0; offset < value.length; offset += 1) {
    const raw = record(value[offset]);
    const itemArgs = record(raw?.args);
    const index = raw?.index === undefined ? offset : raw.index;
    if (!itemArgs || !Number.isInteger(index) || index !== offset) return null;
    const status = raw?.status;
    if (status !== undefined && status !== "done" && status !== "not_done") {
      return null;
    }
    items.push({
      index: offset,
      args: itemArgs,
      ...(status ? { status } : {}),
      ...(raw && Object.hasOwn(raw, "result") ? { result: raw.result } : {}),
      ...(typeof raw?.reason === "string" ? { reason: raw.reason } : {}),
    });
  }
  return items;
}

export function ariBatchOperationKey(pendingId: string, index: number): string {
  return `${pendingId}:${index}`;
}

const BATCH_SELECTION_CONTEXT_KEY = "ari_batch_selected_indexes";

/**
 * Bind the owner's exact switch selection to the pending -> executing claim.
 * A process retry must read this value instead of trusting a second request.
 */
export function withAriBatchSelection(
  toolArgs: Record<string, unknown>,
  selectedIndexes: readonly number[],
): Record<string, unknown> {
  const context = record(toolArgs.__proposal_context) ?? {};
  return {
    ...toolArgs,
    __proposal_context: {
      ...context,
      [BATCH_SELECTION_CONTEXT_KEY]: [...selectedIndexes].sort((a, b) => a - b),
    },
  };
}

export function readAriBatchSelection(
  toolArgs: unknown,
  itemCount: number,
): number[] | null {
  const args = record(toolArgs);
  const context = record(args?.__proposal_context);
  const indexes = context?.[BATCH_SELECTION_CONTEXT_KEY];
  if (
    !Array.isArray(indexes) || indexes.length === 0 ||
    new Set(indexes).size !== indexes.length ||
    indexes.some((index) =>
      !Number.isInteger(index) || index < 0 || index >= itemCount
    )
  ) return null;
  return [...indexes].sort((a, b) => a - b) as number[];
}

function errorCode(error: unknown): string {
  if (!error || typeof error !== "object") return "EXECUTION_FAILED";
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : "EXECUTION_FAILED";
}

function safeReason(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim().slice(0, 180);
  }
  return "That item could not be saved.";
}

/**
 * Ordered, resumable execution. A caller persists `onProgress` after every
 * row; a retry skips durable `done` rows and reuses `<pending_id>:<index>`.
 */
export async function executeAriBatchItems(args: {
  pendingId: string;
  items: readonly AriBatchStoredItem[];
  selectedIndexes?: readonly number[];
  authorize: (item: AriBatchStoredItem) => Promise<void>;
  execute: (
    item: AriBatchStoredItem,
    operationKey: string,
  ) => Promise<unknown>;
  isAmbiguousFailure?: (error: unknown) => boolean;
  onProgress?: (items: readonly AriBatchStoredItem[]) => Promise<void>;
}): Promise<{
  items: AriBatchStoredItem[];
  receipt: AriBatchExecutionItem[];
  permissionFailure: string | null;
}> {
  const selected = new Set(
    args.selectedIndexes ?? args.items.map((item) => item.index),
  );
  if (
    [...selected].some((index) =>
      !Number.isInteger(index) || index < 0 || index >= args.items.length
    )
  ) throw new TypeError("BATCH_SELECTION_INVALID");

  const working = args.items.map((item) => ({ ...item }));
  for (const item of working) {
    if (!selected.has(item.index) || item.status) continue;
    await args.authorize(item);
  }

  let permissionFailure: string | null = null;
  for (const item of working) {
    // Any durable outcome is terminal for this confirmation. In particular,
    // a retry cannot turn a row the owner unticked into a newly approved write.
    if (item.status) continue;
    if (!selected.has(item.index)) {
      item.status = "not_done";
      item.reason = "Skipped before confirmation.";
      continue;
    }
    if (permissionFailure) {
      item.status = "not_done";
      item.reason = "Stopped because access changed.";
      continue;
    }
    try {
      item.result = await args.execute(
        item,
        ariBatchOperationKey(args.pendingId, item.index),
      );
      item.status = "done";
      delete item.reason;
    } catch (error) {
      // A transport-shaped failure may have committed the receipt-backed
      // writer. Leave this row unresolved so a retry replays the same key.
      if (args.isAmbiguousFailure?.(error)) throw error;
      const code = errorCode(error);
      item.status = "not_done";
      item.reason = safeReason(error);
      if (PERMISSION_CODES.has(code)) permissionFailure = code;
    }
    await args.onProgress?.(working);
  }
  await args.onProgress?.(working);
  return {
    items: working,
    receipt: working.map((item) => ({
      index: item.index,
      status: item.status ?? "not_done",
      ...(Object.hasOwn(item, "result") ? { result: item.result } : {}),
      ...(item.reason ? { reason: item.reason } : {}),
    })),
    permissionFailure,
  };
}
