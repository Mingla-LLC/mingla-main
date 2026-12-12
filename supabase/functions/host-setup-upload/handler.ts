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
  const token = tokenFrom(req, body);
  if (!token) {
    return reply(404, {
      ok: false,
      code: "not_found",
      message: "This link is not valid.",
    });
  }
  const hash = await sha256Hex(token);

  const now = deps.now?.() ?? Date.now();
  const limiter = deps.limiter ?? limiterDefault;
  const recent = (limiter.get(hash) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= 60) {
    return reply(429, {
      ok: false,
      code: "rate_limited",
      message: "Slow down a little, then try again.",
    });
  }
  recent.push(now);
  limiter.set(hash, recent);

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
