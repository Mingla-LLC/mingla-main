// Issue #4847 — the host library storage warning (warnings only).
//
// A fake "database" mirrors host_library_storage_due / _mark_alerted (alerted once until the library drops back under
// the line), and the real runHostLibraryStorageCheck drives it:
//   * under the line nothing is sent;
//   * passing the line sends ONE email (subject names the alert line, body the use of the meter) and is recorded;
//   * a send that reached nobody is not recorded, so the next day retries;
//   * a read failure is an error, never quiet.
//
// FAILS-ON-REVERT: delete the markAlerted call and the "next day" assertion fails (the alert repeats); delete the
// `succeeded <= 0` guard and the retry test fails.
// MINGLA-INVARIANT: I-4847-HOST-LIBRARY-STORAGE-WARNING | issue #4847 | Passing the host library alert line sends one ops alert (warning only, uploads never refused), recorded only after a recipient accepted it.

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { type HostLibraryStorageDeps, runHostLibraryStorageCheck } from "./hostLibraryStorage.ts";

const GIB = 1024 * 1024 * 1024;

function world(usedGb: number) {
  const state = {
    bytes: usedGb * GIB,
    alerted: false,
    marked: [] as number[],
    sent: [] as Array<{ subject: string; paragraphs: string[] }>,
    deliver: true,
  };
  const deps: HostLibraryStorageDeps = {
    due: async () => {
      if (state.bytes < 40 * GIB) state.alerted = false;
      return {
        data: { used_bytes: state.bytes, alert_bytes: 40 * GIB, meter_bytes: 60 * GIB, due: state.bytes >= 40 * GIB && !state.alerted },
        error: null,
      };
    },
    send: async (alert) => {
      if (!state.deliver) return { succeeded: 0 };
      state.sent.push(alert);
      return { succeeded: 1 };
    },
    markAlerted: async (usedBytes) => {
      state.alerted = true;
      state.marked.push(usedBytes);
      return { error: null };
    },
  };
  return { state, deps };
}

Deno.test("#4847 host library under the line is quiet", async () => {
  const { state, deps } = world(12);
  assertEquals((await runHostLibraryStorageCheck(deps)).status, "quiet");
  assertEquals(state.sent.length, 0);
  assertEquals(state.marked.length, 0);
});

Deno.test("#4847 passing 40 GB sends one warning and records it", async () => {
  const { state, deps } = world(40.2);
  const outcome = await runHostLibraryStorageCheck(deps);
  assertEquals(outcome.status, "alerted");
  assertEquals(state.sent.length, 1);
  assertEquals(state.sent[0].subject, "[STORAGE] Host library passed 40 GB");
  assertEquals(state.sent[0].paragraphs, [
    "The host library now holds 40.2 GB of its 60 GB meter.",
    "Uploads are never refused (Seth's decision, 12 Dec): this is a warning only.",
    "Check the Supabase usage page against the spend cap, and clear old files in Work › Library if needed.",
  ]);
  assertEquals(state.marked, [40.2 * GIB]);
  // The next day, still over the line: nothing new.
  assertEquals((await runHostLibraryStorageCheck(deps)).status, "quiet");
  assertEquals(state.sent.length, 1);
});

Deno.test("#4847 a warning nobody received is not recorded and retries the next day", async () => {
  const { state, deps } = world(45);
  state.deliver = false;
  assertEquals((await runHostLibraryStorageCheck(deps)).status, "send_failed");
  assertEquals(state.marked.length, 0);
  state.deliver = true;
  assertEquals((await runHostLibraryStorageCheck(deps)).status, "alerted");
  assertEquals(state.sent.length, 1);
});

Deno.test("#4847 read and record failures are errors, never quiet", async () => {
  let sent = 0;
  const readFail: HostLibraryStorageDeps = {
    due: async () => ({ data: null, error: "permission denied" }),
    send: async () => {
      sent += 1;
      return { succeeded: 1 };
    },
    markAlerted: async () => ({ error: null }),
  };
  const read = await runHostLibraryStorageCheck(readFail);
  assertEquals(read.status === "error" ? read.stage : null, "read");
  assertEquals(sent, 0);
  const { deps } = world(41);
  const record = await runHostLibraryStorageCheck({ ...deps, markAlerted: async () => ({ error: "boom" }) });
  assertEquals(record.status === "error" ? record.stage : null, "record");
});
