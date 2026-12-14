// #4847 E12 host-setup-upload — the "What we need" upload page's server (S10; SC-51).
// No sign-in: the token in the link is the key. Only its sha256 is looked up; a token only ever
// reads or writes its own card. It reveals nothing from the card but the brand name.
//   GET  ?token=…                               the five items and progress (410 once expired)
//   POST {token, action:"file", item, name, mime, size}   a signed upload link for one file
//   POST {token, action:"file_done", item, file_id}       the file is in (the database checks it landed)
//   POST {token, action:"answer", item, value}            team emails, first paid date
// Same size and type limits as the card's files (25 MB; pictures, PDFs). 60 actions a minute per
// token here, 300 in all in the database. Bank details are never collected (the page says so).
//
// #4847 B2 setup requests (spec Part 2 M): a 12-character code from host.usemingla.com/s/<code> works the same way
// (only its sha256 is looked up). The GET answers the pack-driven page (version 2) with 5-minute thumbnail links for
// the host's own uploads. Version 2 actions carry v: 2:
//   POST {token, v:2, action:"answer", item, value}             any typed answer (JSON), saved as the host types
//   POST {token, v:2, action:"skip", item, skip}                an optional item skipped (or back)
//   POST {token, v:2, action:"file", item, name, mime, size, thumb}  signed upload links (file and thumbnail)
//   POST {token, v:2, action:"file_done", item, file_id}        the file joins the item (the database checks the bytes)
//   POST {token, v:2, action:"file_remove", item, file_id}      the host takes an upload back (archived)
//   POST {token, v:2, action:"finish"}                          only once every needed item is in
// A replaced link answers 410 "revoked".
//
// #4847 B3 upload links (host.usemingla.com/u/<code>, spec Part 3 T): the same 12-character code rules, upload only.
//   GET  ?drop=<code>                                          the page: business, who asked, the note, limits
//   POST {drop, action:"file", name, mime, size, thumb, batch}  signed upload links (file and thumbnail)
//   POST {drop, action:"file_done", file_id, batch}             the file is in (the database checks the bytes)
//   POST {drop, action:"sent", batch}                           the batch is finished: History and one push to the
//                                                               card's followers
// #4847 B3 share links (files.usemingla.com/f/<code>, M35): read only, for the Host web page server that streams them.
//   GET  ?share=<code>                                         the title and the files (names, types, sizes)
//   GET  ?share=<code>&file=<id>&variant=source|thumb           a 5-minute link to one shared file's bytes, for the
//                                                               page server to stream (never shown to the person)
// A stopped or expired upload or share link answers 410 "stopped" / "expired".
import { json, sha256Hex } from "../_shared/outreachHttp.ts";

export type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message?: string } | null }>;

export interface UploadDeps {
  rpc: Rpc;
  signUpload: (
    bucket: string,
    path: string,
  ) => Promise<{ url: string; token: string } | null>;
  /** A 5-minute read link (the page's own thumbnails). Optional: without it the page shows file names only. */
  signRead?: (bucket: string, path: string) => Promise<string | null>;
  now?: () => number;
  limiter?: Map<string, number[]>;
  log?: (line: string) => void;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "content-type, apikey, authorization, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const reply = (status: number, body: unknown) => json(status, body, CORS);
const limiterDefault = new Map<string, number[]>();

function fromError(message: string | undefined): Response {
  const m = message ?? "";
  const code = m.split(":")[0];
  const words = m.split(":").slice(1).join(":").trim();
  if (code === "expired") {
    return reply(410, { ok: false, code, message: "This link has expired" });
  }
  if (code === "revoked") {
    return reply(410, {
      ok: false,
      code,
      message: "This link was replaced by a newer one",
    });
  }
  if (code === "stopped") {
    return reply(410, { ok: false, code, message: "This link is closed" });
  }
  if (code === "not_found") {
    return reply(404, {
      ok: false,
      code,
      message: words || "This link is not valid.",
    });
  }
  if (code === "rate_limited") {
    return reply(429, { ok: false, code, message: words });
  }
  if (
    [
      "invalid_item",
      "invalid_file",
      "file_too_big",
      "invalid_answer",
      "too_many_files",
      "not_uploaded",
      "not_finished",
      "invalid_variant",
    ].includes(code)
  ) {
    return reply(400, { ok: false, code, message: words });
  }
  return reply(500, {
    ok: false,
    code: "failed",
    message: "Something went wrong on our side. Try again in a minute.",
  });
}

const CODE = /^[A-Za-z0-9]{12}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 60 actions a minute per link (by its hash). True when this one is over. */
function limited(hash: string, deps: UploadDeps): boolean {
  const now = deps.now?.() ?? Date.now();
  const limiter = deps.limiter ?? limiterDefault;
  const recent = (limiter.get(hash) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= 60) return true;
  recent.push(now);
  limiter.set(hash, recent);
  return false;
}

export function tokenFrom(
  req: Request,
  body: Record<string, unknown> | null,
): string | null {
  const u = new URL(req.url);
  const seg = u.pathname.split("/").filter(Boolean);
  const i = seg.indexOf("host-setup-upload");
  const t = (body?.token as string | undefined) ??
    u.searchParams.get("token") ?? (i >= 0 ? seg[i + 1] : undefined);
  // A setup link's 12-character code, or an older "What we need" token (20 to 100 characters).
  return typeof t === "string" &&
      (/^[A-Za-z0-9]{12}$/.test(t) || /^[A-Za-z0-9_-]{20,100}$/.test(t))
    ? t
    : null;
}

export async function handleUpload(
  req: Request,
  deps: UploadDeps,
): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "GET" && req.method !== "POST") {
    return reply(405, {
      ok: false,
      code: "method",
      message: "GET or POST only.",
    });
  }
  let body: Record<string, unknown> | null = null;
  if (req.method === "POST") {
    try {
      body = await req.json();
    } catch {
      return reply(400, { ok: false, code: "bad_json", message: "Send JSON." });
    }
  }
  const u = new URL(req.url);
  const drop = typeof body?.drop === "string"
    ? body.drop
    : u.searchParams.get("drop");
  const share = u.searchParams.get("share");
  if (drop !== null || share !== null) {
    const code = String(drop ?? share);
    if (!CODE.test(code)) {
      return reply(404, {
        ok: false,
        code: "not_found",
        message: "This link is not valid.",
      });
    }
    const codeHash = await sha256Hex(code);
    if (limited(codeHash, deps)) {
      return reply(429, {
        ok: false,
        code: "rate_limited",
        message: "Slow down a little, then try again.",
      });
    }
    return drop !== null
      ? await dropAction(codeHash, req.method, body, deps)
      : await shareAction(codeHash, req.method, u, deps);
  }
  const token = tokenFrom(req, body);
  if (!token) {
    return reply(404, {
      ok: false,
      code: "not_found",
      message: "This link is not valid.",
    });
  }
  const hash = await sha256Hex(token);
  if (limited(hash, deps)) {
    return reply(429, {
      ok: false,
      code: "rate_limited",
      message: "Slow down a little, then try again.",
    });
  }

  if (req.method === "GET") {
    const r = await deps.rpc("crm_upload_get", { p_hash: hash });
    if (r.error) return fromError(r.error.message);
    const view = r.data as Record<string, unknown>;
    if (view.version === 2) {
      return reply(200, {
        ok: true,
        ...view,
        thumbs: await thumbs(hash, deps),
      });
    }
    return reply(200, { ok: true, ...view });
  }
  const action = body?.action;
  if (body?.v === 2) {
    return await setupAction(hash, String(action ?? ""), body!, deps);
  }
  if (action === "file") {
    const r = await deps.rpc("crm_upload_file_add", {
      p_hash: hash,
      p_item: body?.item,
      p_name: body?.name,
      p_mime: body?.mime,
      p_size: body?.size,
    });
    if (r.error) return fromError(r.error.message);
    const f = r.data as { file_id: string; bucket: string; path: string };
    const signed = await deps.signUpload(f.bucket, f.path);
    if (!signed) {
      return reply(502, {
        ok: false,
        code: "sign_failed",
        message: "Could not start the upload. Try again.",
      });
    }
    return reply(200, {
      ok: true,
      file_id: f.file_id,
      upload_url: signed.url,
      upload_token: signed.token,
      path: f.path,
    });
  }
  if (action === "file_done") {
    const r = await deps.rpc("crm_upload_file_done", {
      p_hash: hash,
      p_item: body?.item,
      p_file: body?.file_id,
    });
    return r.error
      ? fromError(r.error.message)
      : reply(200, { ok: true, ...(r.data as Record<string, unknown>) });
  }
  if (action === "answer") {
    const r = await deps.rpc("crm_upload_answer", {
      p_hash: hash,
      p_item: body?.item,
      p_value: body?.value,
    });
    return r.error
      ? fromError(r.error.message)
      : reply(200, { ok: true, ...(r.data as Record<string, unknown>) });
  }
  return reply(400, {
    ok: false,
    code: "bad_action",
    message: "file, file_done or answer.",
  });
}

/** 5-minute links to the host's own thumbnails on this link (id -> url). */
async function thumbs(
  hash: string,
  deps: UploadDeps,
): Promise<Record<string, string>> {
  if (!deps.signRead) return {};
  const r = await deps.rpc("setup_page_thumbs", { p_hash: hash });
  if (r.error || !Array.isArray(r.data)) return {};
  const out: Record<string, string> = {};
  for (
    const t of (r.data as { id: string; bucket: string; path: string | null }[])
      .slice(0, 200)
  ) {
    if (!t.path) continue;
    const url = await deps.signRead(t.bucket, t.path);
    if (url) out[t.id] = url;
  }
  return out;
}

/** Version 2 (a setup request): one RPC per action; the database checks the item, the type, the size and the bytes. */
async function setupAction(
  hash: string,
  action: string,
  body: Record<string, unknown>,
  deps: UploadDeps,
): Promise<Response> {
  const item = typeof body.item === "string" ? body.item : "";
  const view = async (name: string, args: Record<string, unknown>) => {
    const r = await deps.rpc(name, { p_hash: hash, ...args });
    if (r.error) return fromError(r.error.message);
    return reply(200, {
      ok: true,
      ...(r.data as Record<string, unknown>),
      thumbs: await thumbs(hash, deps),
    });
  };
  if (action === "answer") {
    return await view("setup_answer", {
      p_item: item,
      p_value: body.value ?? null,
    });
  }
  if (action === "skip") {
    return await view("setup_skip", {
      p_item: item,
      p_skip: body.skip !== false,
    });
  }
  if (action === "file_done") {
    return await view("setup_file_done", {
      p_item: item,
      p_file: body.file_id,
    });
  }
  if (action === "file_remove") {
    return await view("setup_file_remove", {
      p_item: item,
      p_file: body.file_id,
    });
  }
  if (action === "finish") return await view("setup_finish", {});
  if (action === "file") {
    const r = await deps.rpc("setup_file_add", {
      p_hash: hash,
      p_item: item,
      p_name: body.name,
      p_mime: body.mime,
      p_size: body.size,
      p_has_thumb: body.thumb === true,
    });
    if (r.error) return fromError(r.error.message);
    const f = r.data as {
      file_id: string;
      bucket: string;
      path: string;
      thumb_path: string | null;
    };
    const signed = await deps.signUpload(f.bucket, f.path);
    const thumb = f.thumb_path
      ? await deps.signUpload(f.bucket, f.thumb_path)
      : null;
    if (!signed) {
      return reply(502, {
        ok: false,
        code: "sign_failed",
        message: "Could not start the upload. Try again.",
      });
    }
    return reply(200, {
      ok: true,
      file_id: f.file_id,
      upload_url: signed.url,
      upload_token: signed.token,
      path: f.path,
      thumb_upload_url: thumb?.url ?? null,
    });
  }
  return reply(400, {
    ok: false,
    code: "bad_action",
    message: "answer, skip, file, file_done, file_remove or finish.",
  });
}

/** #4847 B3: an upload link (upload only; the page never sees a file). */
async function dropAction(
  hash: string,
  method: string,
  body: Record<string, unknown> | null,
  deps: UploadDeps,
): Promise<Response> {
  const batch = typeof body?.batch === "string" && UUID.test(body.batch)
    ? body.batch
    : null;
  if (method === "GET") {
    const r = await deps.rpc("host_upload_link_get", { p_hash: hash });
    if (r.error) return fromError(r.error.message);
    return reply(200, { ok: true, ...(r.data as Record<string, unknown>) });
  }
  const action = String(body?.action ?? "");
  if (action === "file") {
    const r = await deps.rpc("host_upload_file_add", {
      p_hash: hash,
      p_name: body?.name,
      p_mime: body?.mime,
      p_size: body?.size,
      p_has_thumb: body?.thumb === true,
      p_batch: batch,
    });
    if (r.error) return fromError(r.error.message);
    const f = r.data as {
      file_id: string;
      bucket: string;
      path: string;
      thumb_path: string | null;
    };
    const signed = await deps.signUpload(f.bucket, f.path);
    if (!signed) {
      return reply(502, {
        ok: false,
        code: "sign_failed",
        message: "Could not start the upload. Try again.",
      });
    }
    const thumb = f.thumb_path
      ? await deps.signUpload(f.bucket, f.thumb_path)
      : null;
    return reply(200, {
      ok: true,
      file_id: f.file_id,
      upload_url: signed.url,
      upload_token: signed.token,
      thumb_upload_url: thumb?.url ?? null,
    });
  }
  if (action === "file_done") {
    if (typeof body?.file_id !== "string" || !UUID.test(body.file_id)) {
      return reply(400, {
        ok: false,
        code: "invalid_file",
        message: "That upload is not on this link.",
      });
    }
    const r = await deps.rpc("host_upload_file_done", {
      p_hash: hash,
      p_file: body.file_id,
      p_batch: batch,
    });
    return r.error
      ? fromError(r.error.message)
      : reply(200, { ok: true, ...(r.data as Record<string, unknown>) });
  }
  if (action === "sent") {
    if (!batch) {
      return reply(400, {
        ok: false,
        code: "bad_batch",
        message: "Send the batch id.",
      });
    }
    const r = await deps.rpc("host_upload_batch_sent", {
      p_hash: hash,
      p_batch: batch,
    });
    return r.error
      ? fromError(r.error.message)
      : reply(200, { ok: true, ...(r.data as Record<string, unknown>) });
  }
  return reply(400, {
    ok: false,
    code: "bad_action",
    message: "file, file_done or sent.",
  });
}

/** #4847 B3: a share link, read only, for the page server on files.usemingla.com (it streams the bytes itself). */
async function shareAction(
  hash: string,
  method: string,
  u: URL,
  deps: UploadDeps,
): Promise<Response> {
  if (method !== "GET") {
    return reply(405, {
      ok: false,
      code: "method",
      message: "A share link is read only.",
    });
  }
  const file = u.searchParams.get("file");
  if (file === null) {
    const r = await deps.rpc("host_file_share_get", { p_hash: hash });
    if (r.error) return fromError(r.error.message);
    return reply(200, { ok: true, ...(r.data as Record<string, unknown>) });
  }
  if (!UUID.test(file)) {
    return reply(404, {
      ok: false,
      code: "not_found",
      message: "That file is not on this link.",
    });
  }
  const variant = u.searchParams.get("variant") ?? "source";
  const r = await deps.rpc("host_file_share_file", {
    p_hash: hash,
    p_file: file,
    p_variant: variant,
  });
  if (r.error) return fromError(r.error.message);
  const f = r.data as {
    bucket: string;
    path: string;
    name: string;
    mime: string;
    size_bytes?: number;
  };
  const url = deps.signRead ? await deps.signRead(f.bucket, f.path) : null;
  if (!url) {
    return reply(502, {
      ok: false,
      code: "sign_failed",
      message: "That file can't be opened right now. Try again.",
    });
  }
  return reply(200, {
    ok: true,
    url,
    name: f.name,
    mime: f.mime,
    size_bytes: f.size_bytes ?? null,
  });
}
