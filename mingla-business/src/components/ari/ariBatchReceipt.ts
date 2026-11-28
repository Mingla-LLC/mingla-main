// Issue #4637 — owner-safe rendering model for the atomic terminal batch row.

export interface AriBatchReceiptCard {
  title: string;
  rows: { label: string; value: string }[];
}

export function ariBatchReceiptCard(
  toolResults: unknown,
): AriBatchReceiptCard | null {
  const tr = toolResults as
    | {
        tool_name?: unknown;
        outcome?: unknown;
        result?: {
          batch?: {
            total?: unknown;
            succeeded?: unknown;
            failed?: unknown;
            skipped?: unknown;
            items?: unknown;
          };
        };
      }
    | null
    | undefined;
  const batch = tr?.result?.batch;
  if (
    tr?.tool_name !== "create_discount" ||
    (tr.outcome ?? "executed") !== "executed" ||
    !batch ||
    !Number.isInteger(batch.total) ||
    !Number.isInteger(batch.succeeded) ||
    !Number.isInteger(batch.failed) ||
    !Number.isInteger(batch.skipped) ||
    !Array.isArray(batch.items)
  ) {
    return null;
  }
  const total = Number(batch.total);
  const succeeded = Number(batch.succeeded);
  const failedItems = batch.items.flatMap((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
    const item = raw as Record<string, unknown>;
    if (
      item.status !== "not_done" ||
      item.reason === "Skipped before confirmation."
    ) {
      return [];
    }
    const code =
      typeof item.code === "string"
        ? item.code.replace(/[<>]/g, "").slice(0, 40)
        : `Item ${Number(item.index) + 1}`;
    const reason =
      typeof item.reason === "string"
        ? item.reason.replace(/[<>]/g, "").slice(0, 180)
        : "Not created";
    return [`${code}: ${reason}`];
  });
  const rows = [{ label: "Created", value: `${succeeded} of ${total}` }];
  if (failedItems.length > 0) {
    rows.push({ label: "Not created", value: failedItems.join("; ") });
  }
  if (Number(batch.skipped) > 0) {
    rows.push({ label: "Skipped", value: String(batch.skipped) });
  }
  return {
    title: `Created ${succeeded} of ${total} discount codes`,
    rows,
  };
}
