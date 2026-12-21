// Issue #4969 — chat-file-verify reads a chat file's first bytes before anyone
// else may see it.
//
// Drives the real sniffer and handler with in-memory fakes for the database and
// storage:
//   * each document type passes on its own signature (PDF, legacy Office,
//     OOXML with the matching part, UTF-8 text and CSV);
//   * a renamed program, an OOXML zip without the Office part, a docx sent as a
//     spreadsheet, an empty or truncated file, text with NUL bytes or broken
//     UTF-8, and any type off the list are refused;
//   * a refused file's object and preview are deleted; ok deletes nothing;
//   * a failed or slow download leaves the file pending (nothing written);
//   * only the sender (or a brand post's team author) may ask; others get 404,
//     no user 401; the sweep runs only for the cron caller and re-checks
//     files pending for over 60 seconds.
//
// Enforces I-4969-CHAT-FILE-CHECKED (declared in supabase/migrations/__tests__/issue_4969_gif_and_chat_files.implementor.pg17.test.sql): chat-file-verify marks a chat file ok only when its first bytes match its declared document type (PDF, legacy Office, OOXML with the matching part, clean UTF-8 text/CSV) and its size is 1 byte..25 MB; anything else is refused and its object deleted; read errors and timeouts leave it pending
// FAILS-ON-REVERT: make sniffChatDocument return "ok" for OOXML without the
// part check and OOXML-NO-PART fails; drop the sender check in the handler and
// H-NOT-SENDER fails; treat a download error as refused and H-DOWNLOAD-ERROR fails;
// go back to `%PDF-` anywhere in the first KB and the PDF test fails; drop the
// last-try refusal and H-SWEEP-LAST-TRY fails; drop announceChecked and H-OK fails.

import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  CHAT_DOCUMENT_MIME_TYPES,
  type ChatFileMessage,
  type ChatFileVerifyDeps,
  createChatFileVerifyHandler,
  sniffChatDocument,
  zipEntryNames,
} from "../verify.ts";

const PDF = "application/pdf";
const DOC = "application/msword";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

const enc = new TextEncoder();
const bytes = (text: string): Uint8Array => enc.encode(text);

/** A stored (uncompressed) zip with these entry names. */
function zip(names: string[]): Uint8Array {
  const parts: number[] = [];
  const central: number[] = [];
  const le16 = (n: number) => [n & 0xff, (n >> 8) & 0xff];
  const le32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
  for (const name of names) {
    const nameBytes = [...enc.encode(name)];
    const data = [...enc.encode("<x/>")];
    const offset = parts.length;
    parts.push(...le32(0x04034b50), ...le16(20), ...le16(0), ...le16(0), ...le16(0), ...le16(0),
      ...le32(0), ...le32(data.length), ...le32(data.length), ...le16(nameBytes.length), ...le16(0), ...nameBytes, ...data);
    central.push(...le32(0x02014b50), ...le16(20), ...le16(20), ...le16(0), ...le16(0), ...le16(0), ...le16(0),
      ...le32(0), ...le32(data.length), ...le32(data.length), ...le16(nameBytes.length), ...le16(0), ...le16(0),
      ...le16(0), ...le16(0), ...le32(0), ...le32(offset), ...nameBytes);
  }
  const cdOffset = parts.length;
  const eocd = [...le32(0x06054b50), ...le16(0), ...le16(0), ...le16(names.length), ...le16(names.length),
    ...le32(central.length), ...le32(cdOffset), ...le16(0)];
  return new Uint8Array([...parts, ...central, ...eocd]);
}
const OLE = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
const EXE = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);

Deno.test("the edge function's list is the one chat document list", () => {
  assertEquals(CHAT_DOCUMENT_MIME_TYPES.length, 9);
  assert(!CHAT_DOCUMENT_MIME_TYPES.includes("application/zip"));
});

Deno.test("PDF: %PDF- at byte 0 passes; anything before it, or a renamed program, is refused", () => {
  assertEquals(sniffChatDocument(bytes("%PDF-1.7\n%âãÏÓ\n1 0 obj"), PDF), "ok");
  // Rework 1 (P2-4): the signature must be at byte 0, like OLE and zip. The spec names
  // "PDF signature" with no allowance, so whitespace, a BOM or HTML before it is refused.
  assertEquals(sniffChatDocument(bytes("\n\n  %PDF-1.4 junk before the header"), PDF), "refused");
  assertEquals(sniffChatDocument(new Uint8Array([0xef, 0xbb, 0xbf, ...bytes("%PDF-1.7")]), PDF), "refused");
  assertEquals(sniffChatDocument(bytes("<html><body>%PDF-1.4<script>x()</script>"), PDF), "refused");
  assertEquals(sniffChatDocument(bytes("%PDF"), PDF), "refused");
  assertEquals(sniffChatDocument(EXE, PDF), "refused");
  assertEquals(sniffChatDocument(bytes("<html><script>alert(1)</script>"), PDF), "refused");
});

Deno.test("legacy Office: the compound-file signature passes for doc, xls, ppt", () => {
  assertEquals(sniffChatDocument(OLE, DOC), "ok");
  assertEquals(sniffChatDocument(OLE, "application/vnd.ms-excel"), "ok");
  assertEquals(sniffChatDocument(OLE, "application/vnd.ms-powerpoint"), "ok");
  assertEquals(sniffChatDocument(bytes("%PDF-1.7"), DOC), "refused");
});

Deno.test("OOXML: a zip with [Content_Types].xml and the matching part passes", () => {
  const docx = zip(["[Content_Types].xml", "_rels/.rels", "word/document.xml"]);
  assertEquals(zipEntryNames(docx), ["[Content_Types].xml", "_rels/.rels", "word/document.xml"]);
  assertEquals(sniffChatDocument(docx, DOCX), "ok");
  assertEquals(sniffChatDocument(zip(["[Content_Types].xml", "xl/workbook.xml"]), XLSX), "ok");
  assertEquals(sniffChatDocument(zip(["[Content_Types].xml", "ppt/presentation.xml"]), PPTX), "ok");
});

Deno.test("OOXML-NO-PART: a zip without the Office part, or the wrong part, is refused", () => {
  assertEquals(sniffChatDocument(zip(["payload.exe", "readme.txt"]), DOCX), "refused");
  assertEquals(sniffChatDocument(zip(["[Content_Types].xml", "evil.js"]), DOCX), "refused");
  // A Word file declared as a spreadsheet.
  assertEquals(sniffChatDocument(zip(["[Content_Types].xml", "word/document.xml"]), XLSX), "refused");
  // An empty folder name only.
  assertEquals(sniffChatDocument(zip(["[Content_Types].xml", "word/"]), DOCX), "refused");
});

Deno.test("truncated and empty files are refused", () => {
  const docx = zip(["[Content_Types].xml", "word/document.xml"]);
  assertEquals(sniffChatDocument(docx.subarray(0, docx.length - 10), DOCX), "refused");
  assertEquals(sniffChatDocument(new Uint8Array(0), PDF), "refused");
  assertEquals(sniffChatDocument(new Uint8Array(0), "text/plain"), "refused");
});

Deno.test("text and CSV: clean UTF-8 passes; NUL bytes or broken UTF-8 are refused", () => {
  assertEquals(sniffChatDocument(bytes("name,table\nAda,4\nÉmile,7\n"), "text/csv"), "ok");
  assertEquals(sniffChatDocument(bytes("Doors at 8 🎉"), "text/plain; charset=utf-8"), "ok");
  assertEquals(sniffChatDocument(new Uint8Array([0x61, 0x00, 0x62]), "text/plain"), "refused");
  assertEquals(sniffChatDocument(new Uint8Array([0x61, 0xc3, 0x28]), "text/csv"), "refused");
  assertEquals(sniffChatDocument(EXE, "text/plain"), "refused");
  // A multi-byte character cut by the 8 KB window is not a fault.
  const long = new Uint8Array(8 * 1024 + 4);
  long.fill(0x61);
  long.set(enc.encode("é"), 8 * 1024 - 1);
  assertEquals(sniffChatDocument(long, "text/plain"), "ok");
});

Deno.test("a type off the list is refused whatever its bytes", () => {
  assertEquals(sniffChatDocument(zip(["a.txt"]), "application/zip"), "refused");
  assertEquals(sniffChatDocument(bytes("<svg onload=x>"), "image/svg+xml"), "refused");
  assertEquals(sniffChatDocument(bytes("%PDF-1.7"), "text/html"), "refused");
  assertEquals(sniffChatDocument(bytes("%PDF-1.7"), null), "refused");
});

// ── Handler ─────────────────────────────────────────────────────────────────

const CONV = "11111111-1111-4111-8111-111111111111";
const MSG = "22222222-2222-4222-8222-222222222222";
const SENDER = "33333333-3333-4333-8333-333333333333";
const FRIEND = "44444444-4444-4444-8444-444444444444";
const FILE = `${CONV}/55555555-5555-4555-8555-555555555555.pdf`;
const THUMB = `${CONV}/55555555-5555-4555-8555-555555555555_thumb.jpg`;

interface World {
  message: ChatFileMessage;
  object: { bytes: Uint8Array; mimeType: string | null } | "error" | "slow";
  authors: Set<string>;
  statusWrites: Array<{ id: string; status: string }>;
  removed: string[][];
  pendingList: ChatFileMessage[];
  claimedLimit: number | null;
  announced: string[];
}

function world(over: Partial<World> = {}): World {
  return {
    message: {
      id: MSG, conversation_id: CONV, sender_id: SENDER, message_type: "file",
      file_url: FILE, thumb_path: THUMB, file_check_status: "pending", deleted_at: null,
    },
    object: { bytes: bytes("%PDF-1.7 ok"), mimeType: PDF },
    authors: new Set(),
    statusWrites: [],
    removed: [],
    pendingList: [],
    claimedLimit: null,
    announced: [],
    ...over,
  };
}

function deps(w: World): ChatFileVerifyDeps {
  return {
    userIdFor: (authorization) => Promise.resolve(authorization?.replace("Bearer ", "") || null),
    isCronCaller: (authorization) => Promise.resolve(authorization === "Bearer cron"),
    loadMessage: (id) => Promise.resolve({ data: id === w.message.id ? w.message : null, error: null }),
    isBrandPostAuthor: (_id, userId) => Promise.resolve({ data: w.authors.has(userId), error: null }),
    claimPending: (limit) => {
      w.claimedLimit = limit;
      return Promise.resolve({ data: w.pendingList, error: null });
    },
    download: () => {
      if (w.object === "error") return Promise.resolve({ data: null, error: "storage_down" });
      if (w.object === "slow") return new Promise(() => {});
      return Promise.resolve({ data: w.object, error: null });
    },
    setStatus: (id, status) => {
      w.statusWrites.push({ id, status });
      return Promise.resolve({ data: true, error: null });
    },
    removeObjects: (paths) => {
      w.removed.push(paths);
      return Promise.resolve({ data: true, error: null });
    },
    announceChecked: (id) => {
      w.announced.push(id);
      return Promise.resolve({ data: true, error: null });
    },
    now: () => Date.parse("2026-12-19T12:00:00Z"),
    timeoutMs: 20,
  };
}

function post(body: unknown, token: string | null = SENDER): Request {
  return new Request("http://x/chat-file-verify", {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: JSON.stringify(body),
  });
}

Deno.test("H-OK the sender's real PDF is marked ok and nothing is deleted", async () => {
  const w = world();
  const res = await createChatFileVerifyHandler(deps(w))(post({ messageId: MSG }));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { status: "ok" });
  assertEquals(w.statusWrites, [{ id: MSG, status: "ok" }]);
  assertEquals(w.removed, []);
  // Rework 1 (P2-3): the writer that flipped it to ok announces it, once.
  assertEquals(w.announced, [MSG]);
});

Deno.test("H-REFUSED a program renamed .pdf is refused and its object and preview deleted", async () => {
  const w = world({ object: { bytes: EXE, mimeType: PDF } });
  const res = await createChatFileVerifyHandler(deps(w))(post({ messageId: MSG }));
  assertEquals(await res.json(), { status: "refused" });
  assertEquals(w.statusWrites, [{ id: MSG, status: "refused" }]);
  assertEquals(w.removed, [[FILE, THUMB]]);
  assertEquals(w.announced, [], "a refused file is never announced");
});

Deno.test("H-DOWNLOAD-ERROR and H-TIMEOUT leave the file pending with nothing written", async () => {
  for (const object of ["error", "slow"] as const) {
    const w = world({ object });
    const res = await createChatFileVerifyHandler(deps(w))(post({ messageId: MSG }));
    assertEquals(await res.json(), { status: "pending" }, object);
    assertEquals(w.statusWrites, [], object);
    assertEquals(w.removed, [], object);
  }
});

Deno.test("H-NOT-SENDER someone else cannot ask, and learns nothing", async () => {
  const w = world();
  const res = await createChatFileVerifyHandler(deps(w))(post({ messageId: MSG }, FRIEND));
  assertEquals(res.status, 404);
  assertEquals(w.statusWrites, []);
  const none = await createChatFileVerifyHandler(deps(w))(post({ messageId: MSG }, null));
  assertEquals(none.status, 401);
  const bad = await createChatFileVerifyHandler(deps(w))(post({ messageId: "nope" }));
  assertEquals(bad.status, 400);
});

Deno.test("H-TEAM-AUTHOR a brand post (no sender) may be checked by its team author only", async () => {
  const w = world({ authors: new Set([FRIEND]) });
  w.message.sender_id = null;
  const res = await createChatFileVerifyHandler(deps(w))(post({ messageId: MSG }, FRIEND));
  assertEquals(await res.json(), { status: "ok" });
  const other = await createChatFileVerifyHandler(deps(world({ message: { ...w.message, file_check_status: "pending" } })))(
    post({ messageId: MSG }, SENDER),
  );
  assertEquals(other.status, 404);
});

Deno.test("H-ALREADY a checked file is not re-read", async () => {
  const w = world();
  w.message.file_check_status = "ok";
  const res = await createChatFileVerifyHandler(deps(w))(post({ messageId: MSG }));
  assertEquals(await res.json(), { status: "ok" });
  assertEquals(w.statusWrites, []);
});

Deno.test("H-PATH a file outside its chat's folder is refused without a read", async () => {
  const w = world();
  w.message.file_url = `99999999-9999-4999-8999-999999999999/55555555-5555-4555-8555-555555555555.pdf`;
  const res = await createChatFileVerifyHandler(deps(w))(post({ messageId: MSG }));
  assertEquals(await res.json(), { status: "refused" });
});

Deno.test("H-SWEEP runs only for the cron caller and re-checks the batch it claimed", async () => {
  const w = world();
  w.pendingList = [w.message, { ...w.message, id: "66666666-6666-4666-8666-666666666666" }];
  const forbidden = await createChatFileVerifyHandler(deps(w))(post({ action: "sweep" }, SENDER));
  assertEquals(forbidden.status, 403);
  assertEquals(w.claimedLimit, null, "a refused caller claims nothing");
  const res = await createChatFileVerifyHandler(deps(w))(post({ action: "sweep" }, "cron"));
  assertEquals(await res.json(), { checked: 2, pending: 0, ok: 2, refused: 0 });
  assertEquals(w.claimedLimit, 25);
  // Rework 1 (P2-3): a file the retry marks ok is announced like an immediate one.
  assertEquals(w.announced, [MSG, "66666666-6666-4666-8666-666666666666"]);
});

Deno.test("H-SWEEP-LAST-TRY an unreadable file is refused on its last claimed try, kept before it", async () => {
  const created = "2026-12-19T11:50:00Z";
  for (const object of ["error", "slow"] as const) {
    const early = world({ object });
    early.pendingList = [{ ...early.message, created_at: created, file_check_attempts: 4 }];
    const kept = await createChatFileVerifyHandler(deps(early))(post({ action: "sweep" }, "cron"));
    assertEquals(await kept.json(), { checked: 1, pending: 1, ok: 0, refused: 0 }, object);
    assertEquals(early.statusWrites, [], object);

    const last = world({ object });
    last.pendingList = [{ ...last.message, created_at: created, file_check_attempts: 5 }];
    const refused = await createChatFileVerifyHandler(deps(last))(post({ action: "sweep" }, "cron"));
    assertEquals(await refused.json(), { checked: 1, pending: 0, ok: 0, refused: 1 }, object);
    assertEquals(last.statusWrites, [{ id: MSG, status: "refused" }], object);
    assertEquals(last.removed, [[FILE, THUMB]], object);
    assertEquals(last.announced, [], object);
  }
  // An hour pending is the last try whatever the count.
  const old = world({ object: "error" });
  old.pendingList = [{ ...old.message, created_at: "2026-12-19T10:59:59Z", file_check_attempts: 1 }];
  const aged = await createChatFileVerifyHandler(deps(old))(post({ action: "sweep" }, "cron"));
  assertEquals(await aged.json(), { checked: 1, pending: 0, ok: 0, refused: 1 });
});

Deno.test("H-SENDER-NEVER-FINAL the sender's own call never refuses an unreadable file", async () => {
  const w = world({ object: "error" });
  w.message = { ...w.message, created_at: "2026-12-19T09:00:00Z", file_check_attempts: 9 };
  const res = await createChatFileVerifyHandler(deps(w))(post({ messageId: MSG }));
  assertEquals(await res.json(), { status: "pending" });
  assertEquals(w.statusWrites, []);
});

Deno.test("H-ANNOUNCE-ONCE a row another writer already settled is not announced again", async () => {
  const w = world();
  const d = deps(w);
  d.setStatus = (id, status) => {
    w.statusWrites.push({ id, status });
    return Promise.resolve({ data: false, error: null });
  };
  const res = await createChatFileVerifyHandler(d)(post({ messageId: MSG }));
  assertEquals(await res.json(), { status: "ok" });
  assertEquals(w.announced, []);
});
