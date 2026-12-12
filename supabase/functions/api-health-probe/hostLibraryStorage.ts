// Issue #4847 — host library storage warning (warnings only).
//
// Once a day (the probe's 13:00 UTC tick) the probe asks the database whether the host library has passed its alert
// line (40 GB of a 60 GB meter by default) without an alert yet (host_library_storage_due; the database re-arms the
// alert once the library drops back under the line). A due alert is ONE ops alert email (the existing
// sendOpsAlertEmail rail and the api_health recipients), then recorded (host_library_storage_mark_alerted). A send
// that reaches nobody is not recorded, so the next day tries again; a read or record failure is reported, never
// treated as fine. Uploads are never refused: this is a warning only (Seth's decision, 12 Dec 2026).
//
// Pure: the probe passes in the database calls and the sender, so the Deno test drives it with fakes.

const GIB = 1024 * 1024 * 1024;

export interface HostLibraryStorageDue {
  used_bytes: number;
  alert_bytes: number;
  meter_bytes: number;
  due: boolean;
}

export interface HostLibraryStorageDeps {
  due(): Promise<{ data: HostLibraryStorageDue | null; error: string | null }>;
  send(alert: { subject: string; paragraphs: string[] }): Promise<{ succeeded: number }>;
  markAlerted(usedBytes: number): Promise<{ error: string | null }>;
}

export type HostLibraryStorageOutcome =
  | { status: "quiet"; usedBytes: number }
  | { status: "alerted"; usedBytes: number }
  | { status: "send_failed"; usedBytes: number }
  | { status: "error"; stage: "read" | "record"; error: string };

function gb(bytes: number, digits: number): string {
  const value = Math.max(0, bytes) / GIB;
  return digits === 0 ? String(Math.round(value)) : value.toFixed(digits);
}

export function hostLibraryStorageAlertCopy(usedBytes: number, alertBytes: number, meterBytes: number): {
  subject: string;
  paragraphs: string[];
} {
  return {
    subject: `[STORAGE] Host library passed ${gb(alertBytes, 0)} GB`,
    paragraphs: [
      `The host library now holds ${gb(usedBytes, 1)} GB of its ${gb(meterBytes, 0)} GB meter.`,
      "Uploads are never refused (Seth's decision, 12 Dec): this is a warning only.",
      "Check the Supabase usage page against the spend cap, and clear old files in Work › Library if needed.",
    ],
  };
}

export async function runHostLibraryStorageCheck(deps: HostLibraryStorageDeps): Promise<HostLibraryStorageOutcome> {
  const due = await deps.due();
  if (due.error || !due.data) return { status: "error", stage: "read", error: due.error ?? "no_row" };
  const usedBytes = Number(due.data.used_bytes) || 0;
  if (due.data.due !== true) return { status: "quiet", usedBytes };

  const alertBytes = Number(due.data.alert_bytes) || 0;
  const meterBytes = Number(due.data.meter_bytes) || 0;
  const sent = await deps.send(hostLibraryStorageAlertCopy(usedBytes, alertBytes, meterBytes));
  if (sent.succeeded <= 0) return { status: "send_failed", usedBytes };

  const marked = await deps.markAlerted(usedBytes);
  if (marked.error) return { status: "error", stage: "record", error: marked.error };
  return { status: "alerted", usedBytes };
}
