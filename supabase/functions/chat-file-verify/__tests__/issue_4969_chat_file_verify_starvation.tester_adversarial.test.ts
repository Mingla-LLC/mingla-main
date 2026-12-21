// Issue #4969 Rework 1 — the tester's adversarial cases (ADV-V2, ADV-V3), kept
// as regression tests now that they must FAIL to reproduce.
//
//   ADV-V3: a client plants file rows whose stored object does not exist. With
//   the old "oldest 25 pending" list they stayed pending forever and every
//   newer file waited behind them. Now the retry claims its batch through
//   issue_4969_claim_pending_file_checks (never-tried first, newest first, at
//   most two per sender, a try counted on each claim, not re-claimed within
//   SWEEP_RETRY_AFTER_SECONDS) and refuses a still-unreadable file on its
//   MAX_CHECK_ATTEMPTS-th try. The fake below is that RPC's contract; the SQL
//   suite proves the RPC itself (F-CLAIM-*).
//   ADV-V2: HTML carrying `%PDF-` after other bytes passed the PDF sniff.
//
// FAILS-ON-REVERT: claim oldest-first without the try count, or drop the
// last-try refusal, and ADV-V3 leaves the good file (or the ghosts) pending;
// accept `%PDF-` anywhere in the first KB and ADV-V2 fails.

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  type ChatFileMessage,
  type ChatFileVerifyDeps,
  createChatFileVerifyHandler,
  MAX_CHECK_ATTEMPTS,
  sniffChatDocument,
  SWEEP_MIN_AGE_SECONDS,
  SWEEP_RETRY_AFTER_SECONDS,
} from "../verify.ts";

const CONV = "11111111-1111-4111-8111-111111111111";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sender = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
const path = (n: number) => `${CONV}/${id(n)}.pdf`;

interface Row extends ChatFileMessage {
  createdMs: number;
  claimedMs: number | null;
  attempts: number;
}

function row(n: number, createdMs: number, from: string): Row {
  return {
    id: id(n), conversation_id: CONV, sender_id: from, message_type: "file", file_url: path(n),
    thumb_path: null, file_check_status: "pending", deleted_at: null,
    createdMs, claimedMs: null, attempts: 0,
  };
}

function world(rows: Row[], objects: Map<string, Uint8Array>) {
  let nowMs = Date.parse("2026-12-19T12:00:00Z");
  const announced: string[] = [];
  const deps: ChatFileVerifyDeps = {
    userIdFor: () => Promise.resolve(null),
    isCronCaller: () => Promise.resolve(true),
    loadMessage: (mid) => Promise.resolve({ data: rows.find((r) => r.id === mid) ?? null, error: null }),
    isBrandPostAuthor: () => Promise.resolve({ data: false, error: null }),
    // The RPC's contract (issue_4969_claim_pending_file_checks).
    claimPending: (limit) => {
      const eligible = rows.filter((r) =>
        r.file_check_status === "pending" && r.deleted_at === null &&
        r.createdMs < nowMs - SWEEP_MIN_AGE_SECONDS * 1000 &&
        (r.claimedMs === null || r.claimedMs < nowMs - SWEEP_RETRY_AFTER_SECONDS * 1000)
      ).sort((a, b) =>
        (a.claimedMs === null ? -Infinity : a.claimedMs) - (b.claimedMs === null ? -Infinity : b.claimedMs) ||
        b.createdMs - a.createdMs
      );
      const perSender = new Map<string, number>();
      const picked: Row[] = [];
      for (const r of eligible) {
        const key = r.sender_id ?? r.conversation_id;
        const seen = perSender.get(key) ?? 0;
        if (seen >= 2) continue;
        perSender.set(key, seen + 1);
        picked.push(r);
        if (picked.length === limit) break;
      }
      for (const r of picked) {
        r.attempts += 1;
        r.claimedMs = nowMs;
      }
      return Promise.resolve({
        data: picked.map((r) => ({
          ...r,
          created_at: new Date(r.createdMs).toISOString(),
          file_check_attempts: r.attempts,
        })),
        error: null,
      });
    },
    download: (p) => Promise.resolve(objects.has(p)
      ? { data: { bytes: objects.get(p)!, mimeType: "application/pdf" }, error: null }
      : { data: null, error: "Object not found" }),
    setStatus: (mid, status) => {
      const r = rows.find((x) => x.id === mid)!;
      if (r.file_check_status !== "pending") return Promise.resolve({ data: false, error: null });
      r.file_check_status = status;
      return Promise.resolve({ data: true, error: null });
    },
    removeObjects: () => Promise.resolve({ data: true, error: null }),
    announceChecked: (mid) => {
      announced.push(mid);
      return Promise.resolve({ data: true, error: null });
    },
    now: () => nowMs,
  };
  const tick = () => { nowMs += 120_000; }; // the 2-minute cron
  return { deps, announced, tick };
}

const sweep = () => new Request("http://x", { method: "POST", body: JSON.stringify({ action: "sweep" }), headers: { Authorization: "Bearer k" } });

Deno.test("ADV-V3 one sender's 25 ghost rows (no stored object) cannot hold the queue", async () => {
  const t0 = Date.parse("2026-12-19T11:58:00Z");
  const ghosts = Array.from({ length: 25 }, (_, i) => row(i + 1, t0 + i, sender(1)));
  const good = row(99, t0 + 1000, sender(2));
  const objects = new Map([[path(99), new TextEncoder().encode("%PDF-1.7")]]);
  const { deps, announced, tick } = world([...ghosts, good], objects);
  await createChatFileVerifyHandler(deps)(sweep());
  assertEquals(good.file_check_status, "ok", "the newer real file is checked on the first retry");
  assertEquals(announced, [good.id], "and its recipients are told");
  assertEquals(ghosts.filter((g) => g.attempts > 0).length, 2, "one sender gets at most two slots a run");
  for (let run = 0; run < 100; run += 1) { tick(); await createChatFileVerifyHandler(deps)(sweep()); }
  assertEquals(ghosts.filter((g) => g.file_check_status === "pending").length, 0, "every ghost ends refused");
  // Two slots a run for this sender, so the hour limit (not the try count) ends most of them.
  assertEquals(ghosts.every((g) => g.attempts >= 1 && g.attempts <= MAX_CHECK_ATTEMPTS), true, "after a bounded number of tries");
});

Deno.test("ADV-V3b ghosts from 30 senders, newer than a real file, still let it through on the next run", async () => {
  const t0 = Date.parse("2026-12-19T11:58:00Z");
  const good = row(99, t0, sender(99));
  const ghosts = Array.from({ length: 30 }, (_, i) => row(i + 1, t0 + 1000 + i, sender(i + 1)));
  const objects = new Map([[path(99), new TextEncoder().encode("%PDF-1.7")]]);
  const { deps, tick } = world([good, ...ghosts], objects);
  await createChatFileVerifyHandler(deps)(sweep());
  assertEquals(good.file_check_status, "pending", "25 newer, never-tried rows go first");
  tick();
  await createChatFileVerifyHandler(deps)(sweep());
  assertEquals(good.file_check_status, "ok", "never-tried rows go before re-tries, so it is reached on run two");
  for (let run = 0; run < 100; run += 1) { tick(); await createChatFileVerifyHandler(deps)(sweep()); }
  assertEquals(ghosts.every((g) => g.file_check_status === "refused" && g.attempts === MAX_CHECK_ATTEMPTS), true);
});

Deno.test("ADV-V2 polyglot: HTML carrying %PDF- after other bytes is refused", () => {
  assertEquals(sniffChatDocument(new TextEncoder().encode("<html><body>%PDF-1.4<script>x()</script>"), "application/pdf"), "refused");
  assertEquals(sniffChatDocument(new TextEncoder().encode(" %PDF-1.4"), "application/pdf"), "refused");
});
