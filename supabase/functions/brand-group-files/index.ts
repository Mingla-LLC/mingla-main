// #3720 Completion Wave 3 — private Brand-group files backed by Shared Drive.
// #4847 M31 — new chat files stay in Supabase (bucket host-library, a host_files row) when
// ops_settings.storage.brand_group_files_provider is 'supabase' (the default); 'drive' keeps the old path. The request
// and response shapes are the same for both providers, so Host app builds that predate M31 keep working. The Drive
// client is built only when a Drive path is really needed, so a Supabase-only deployment needs no Drive credentials.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { DRIVE_READONLY_SCOPE, GoogleDriveClient, parseDriveCredentialBundle } from "./drive.ts";
import { type ImportDrive, importCopy, importScan } from "./driveImport.ts";
import { verifySafeFileMime } from "./fileSafety.ts";

type JsonObject = Record<string, unknown>;
type AdminClient = ReturnType<typeof createClient>;
/** A Drive client, or a lazy getter that builds one (and throws SERVICE_NOT_READY without credentials). */
type DriveSource = GoogleDriveClient | (() => GoogleDriveClient);

export interface BrandGroupFilesDeps {
  admin: AdminClient;
  user: AdminClient;
  serviceRoleKey: string;
  drive?: () => GoogleDriveClient;
  /** #4847 B3: the Drive import's reader (read only). */
  importDrive?: (admin: AdminClient) => ImportDrive | Promise<ImportDrive>;
}

const STAGING_BUCKET = "brand-group-file-staging";
const LIBRARY_BUCKET = "host-library";
const THUMB_FALLBACK_MAX_BYTES = 5 * 1024 * 1024;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, range",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Expose-Headers": "accept-ranges, content-length, content-range, content-type",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function json(status: number, body: JsonObject): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function serverClients(request: Request): { admin: AdminClient; user: AdminClient; serviceRoleKey: string } {
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const authorization = request.headers.get("Authorization") ?? "";
  if (!url || !anon || !serviceRoleKey) throw new Error("SERVER_CONFIG_MISSING");
  return {
    admin: createClient(url, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } }),
    user: createClient(url, anon, {
      global: { headers: { Authorization: authorization } },
      auth: { autoRefreshToken: false, persistSession: false },
    }),
    serviceRoleKey,
  };
}

function driveClient(): GoogleDriveClient {
  let config: ReturnType<typeof parseDriveCredentialBundle>;
  try {
    config = parseDriveCredentialBundle(Deno.env.get("GOOGLE_CALENDAR_KEYS") ?? "");
  } catch {
    throw new Error("SERVICE_NOT_READY");
  }
  return new GoogleDriveClient(config, config.shared_drive_id, config.host_details_folder_id);
}

/**
 * #4847 B3: the Drive reader for the import. Where the host-details folder is and which Workspace user it reads as
 * (domain-wide delegation) are DB settings (ops_settings.storage.drive_import: subject, shared_drive_id,
 * host_details_folder_id; not secrets); the key is the existing service account. It asks for the drive.readonly scope
 * first; if the delegation only allows the full Drive scope, it uses that, and the import still only ever lists and
 * reads (ImportDrive has no write method).
 */
async function importDriveReader(admin: AdminClient): Promise<ImportDrive> {
  let config: ReturnType<typeof parseDriveCredentialBundle>;
  try {
    config = parseDriveCredentialBundle(Deno.env.get("GOOGLE_CALENDAR_KEYS") ?? "");
  } catch {
    throw new Error("SERVICE_NOT_READY");
  }
  const { data } = await admin.from("ops_settings").select("value").eq("key", "storage").maybeSingle();
  const s = ((data?.value as { drive_import?: unknown } | null)?.drive_import ?? {}) as { subject?: unknown; shared_drive_id?: unknown; host_details_folder_id?: unknown };
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const driveId = str(s.shared_drive_id) ?? config.shared_drive_id;
  const folderId = str(s.host_details_folder_id) ?? config.host_details_folder_id;
  const subject = str(s.subject);
  const readonly = new GoogleDriveClient(config, driveId, folderId, fetch, DRIVE_READONLY_SCOPE, subject);
  const full = new GoogleDriveClient(config, driveId, folderId, fetch, undefined, subject);
  let client: GoogleDriveClient = readonly;
  try {
    await readonly.listChildren(folderId);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "DRIVE_AUTH_FAILED") throw error;
    client = full;
  }
  return {
    hostDetailsFolderId: folderId,
    listChildren: (id) => client.listChildren(id),
    dataRoomContent: (file) => client.dataRoomContent(file),
  };
}

/**
 * #4847 B3: the Drive import (staff with the crm area). import_scan is the dry run (reads Drive, writes the review
 * batch); import_copy copies one folder a person matched. Neither ever writes to Drive.
 */
async function importAction(
  request: Request,
  clients: { admin: AdminClient; user: AdminClient },
  body: { action?: unknown; folder_id?: unknown },
  factory: (admin: AdminClient) => ImportDrive | Promise<ImportDrive>,
): Promise<Response> {
  const authorization = request.headers.get("Authorization") ?? "";
  if (!authorization.startsWith("Bearer ")) return json(401, { code: "UNAUTHENTICATED" });
  const who = await clients.user.auth.getUser(authorization.slice(7));
  const email = who.data?.user?.email ?? null;
  if (who.error || !email) return json(401, { code: "UNAUTHENTICATED" });
  const can = await clients.user.rpc("admin_team_can", { p_area: "crm" });
  if (can.error || can.data !== true) return json(403, { code: "FORBIDDEN", message: "Your account cannot use Hosts and Creators." });
  let drive: ImportDrive;
  try {
    drive = await factory(clients.admin);
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    return json(503, { code: code === "DRIVE_NOT_FOUND" ? "DRIVE_NOT_FOUND" : "SERVICE_NOT_READY",
      message: code === "DRIVE_NOT_FOUND" ? "The host details folder isn't visible to the Drive account. An admin sets which folder and account it reads in ops_settings.storage.drive_import." : "Drive isn't connected here." });
  }
  const deps = {
    rpc: async (name: string, args: Record<string, unknown>) => await clients.admin.rpc(name, args),
    upload: async (bucket: string, path: string, blob: Blob, contentType: string) => {
      const { error } = await clients.admin.storage.from(bucket).upload(path, blob, { contentType, upsert: true });
      return !error;
    },
    drive,
  };
  const refusal = (message: string, fallback: string) => {
    const code = message.split(":")[0];
    const words = message.includes(":") ? message.split(":").slice(1).join(":").trim() : "";
    return /^[a-z_]+$/.test(code)
      ? json(409, { code: code.toUpperCase(), message: words || fallback })
      : json(code.startsWith("DRIVE_") ? 503 : 500, { code: /^[A-Z_]+$/.test(code) ? code : "INTERNAL", message: fallback });
  };
  if (body.action === "import_scan") {
    try {
      return json(200, { ok: true, ...(await importScan(deps, email.toLowerCase())) });
    } catch (error) {
      return refusal(error instanceof Error ? error.message : "IMPORT_FAILED", "The dry run didn't finish. Try again.");
    }
  }
  if (typeof body.folder_id !== "string" || !UUID.test(body.folder_id)) return json(400, { code: "BAD_REQUEST" });
  try {
    return json(200, { ok: true, ...(await importCopy(deps, body.folder_id)) });
  } catch (error) {
    return refusal(error instanceof Error ? error.message : "IMPORT_FAILED", "The copy didn't finish. Try again.");
  }
}

/** Builds the Drive client once, on first use. */
function lazyDrive(factory: () => GoogleDriveClient): () => GoogleDriveClient {
  let built: GoogleDriveClient | null = null;
  return () => {
    if (!built) {
      try {
        built = factory();
      } catch {
        throw new Error("SERVICE_NOT_READY");
      }
    }
    return built;
  };
}

function resolveDrive(drive: DriveSource): GoogleDriveClient {
  return typeof drive === "function" ? drive() : drive;
}

function optionalDrive(drive: DriveSource): GoogleDriveClient | null {
  try {
    return resolveDrive(drive);
  } catch {
    return null;
  }
}

/** #4847 M31: 'drive' only when the setting says so; any read problem means the default, 'supabase'. */
async function brandGroupProvider(admin: AdminClient): Promise<"drive" | "supabase"> {
  try {
    const { data, error } = await admin.rpc("issue_4847_brand_group_provider");
    return !error && data === "drive" ? "drive" : "supabase";
  } catch {
    return "supabase";
  }
}

function safeError(error: unknown): string {
  const code = error instanceof Error ? error.message : "INTERNAL";
  return /^[A-Z][A-Z0-9_]{2,79}$/.test(code) ? code : "INTERNAL";
}

interface PurgeRow {
  id: string;
  bucket?: string | null;
  paths?: unknown;
  thumb_bucket?: string | null;
  shared_bytes?: boolean | null;
}

/**
 * #4847: library files whose 30 days are over lose their bytes, then are marked purged. A row whose source bytes are
 * still shared with a live row keeps its objects (source and thumbnail) and is still marked. A row whose removal
 * failed is not marked, so the next minute retries it.
 */
export async function purgeLibrary(admin: AdminClient, limit = 20): Promise<number> {
  const claimed = await admin.rpc("host_library_purge_claim", { p_limit: limit });
  if (claimed.error) throw new Error("LIBRARY_PURGE_CLAIM_FAILED");
  const rows = Array.isArray(claimed.data) ? claimed.data as PurgeRow[] : [];
  const done: string[] = [];
  for (const row of rows) {
    if (!row || typeof row.id !== "string") continue;
    const paths = Array.isArray(row.paths) ? row.paths.filter((p): p is string => typeof p === "string" && p !== "") : [];
    const thumbs = paths.filter((p) => p.endsWith("/thumb.jpg"));
    const sources = paths.filter((p) => !p.endsWith("/thumb.jpg"));
    if (row.shared_bytes !== true) {
      let ok = true;
      if (sources.length > 0 && row.bucket) {
        const removed = await admin.storage.from(row.bucket).remove(sources);
        if (removed.error) ok = false;
      }
      if (ok && thumbs.length > 0) {
        const removed = await admin.storage.from(row.thumb_bucket || LIBRARY_BUCKET).remove(thumbs);
        if (removed.error) ok = false;
      }
      if (!ok) continue;
    }
    done.push(row.id);
  }
  if (done.length === 0) return 0;
  const marked = await admin.rpc("host_library_purge_done", { p_ids: done });
  if (marked.error) throw new Error("LIBRARY_PURGE_DONE_FAILED");
  return typeof marked.data === "number" ? marked.data : done.length;
}

async function provisionPending(admin: AdminClient, driveSource: DriveSource): Promise<Response> {
  let completed = 0;
  let failed = 0;
  let discarded = 0;
  for (let index = 0; index < 20; index += 1) {
    const claimed = await admin.rpc("issue_3720_claim_stale_brand_group_file");
    if (claimed.error) throw new Error("STAGING_SWEEP_CLAIM_FAILED");
    if (!claimed.data) break;
    const stale = claimed.data as { file_id: string; storage_path: string };
    const removed = await admin.storage.from("brand-group-file-staging").remove([stale.storage_path]);
    if (removed.error) {
      await admin.rpc("issue_3720_fail_brand_group_file", {
        p_file_id: stale.file_id,
        p_error_code: "STAGING_SWEEP_FAILED",
      });
      failed += 1;
      continue;
    }
    const finished = await admin.rpc("issue_3720_complete_stale_brand_group_file", {
      p_file_id: stale.file_id,
    });
    if (finished.error) throw new Error("STAGING_SWEEP_COMPLETE_FAILED");
    discarded += 1;
  }
  // #4847: the library purge sweep. Its failure never breaks the action.
  let purged = 0;
  try {
    purged = await purgeLibrary(admin, 20);
  } catch (error) {
    console.warn("#4847 host library purge sweep skipped", safeError(error));
  }
  // Drive bindings only when Drive credentials are there; a Supabase-only deployment skips them silently.
  const drive = optionalDrive(driveSource);
  for (let index = 0; drive !== null && index < 8; index += 1) {
    const { data, error } = await admin.rpc("issue_3720_claim_drive_binding");
    if (error) throw new Error("BINDING_CLAIM_FAILED");
    if (!data) break;
    const binding = data as {
      conversation_id: string;
      brand_id: string;
      canonical_host_folder_name: string;
      host_folder_id?: string | null;
      media_packet_folder_id?: string | null;
      host_uploads_folder_id?: string | null;
      staff_sharing_folder_id?: string | null;
    };
    try {
      const folders = await drive.ensureBinding({
        brandId: binding.brand_id,
        canonicalName: binding.canonical_host_folder_name,
        hostFolderId: binding.host_folder_id,
        mediaPacketFolderId: binding.media_packet_folder_id,
        hostUploadsFolderId: binding.host_uploads_folder_id,
        staffSharingFolderId: binding.staff_sharing_folder_id,
      });
      const result = await admin.rpc("issue_3720_complete_drive_binding", {
        p_conversation_id: binding.conversation_id,
        p_shared_drive_id: drive.sharedDriveId,
        p_host_folder_id: folders.hostFolderId,
        p_media_packet_folder_id: folders.mediaPacketFolderId,
        p_host_uploads_folder_id: folders.hostUploadsFolderId,
        p_staff_sharing_folder_id: folders.staffSharingFolderId,
      });
      if (result.error) throw new Error("BINDING_COMPLETE_FAILED");
      completed += 1;
    } catch (error) {
      const code = safeError(error);
      await admin.rpc("issue_3720_fail_drive_binding", {
        p_conversation_id: binding.conversation_id,
        p_error_code: code,
      });
      failed += 1;
    }
  }
  return json(200, { ok: true, completed, failed, discarded, purged });
}

async function userIdFor(request: Request, user: AdminClient): Promise<string | null> {
  const authorization = request.headers.get("Authorization") ?? "";
  if (!authorization.startsWith("Bearer ")) return null;
  const { data, error } = await user.auth.getUser(authorization.slice(7));
  return error || !data.user ? null : data.user.id;
}

export async function finalize(
  admin: AdminClient,
  drive: GoogleDriveClient,
  fileId: string,
  userId: string,
): Promise<Response> {
  const { data, error } = await admin.rpc("issue_3720_claim_brand_group_file", {
    p_file_id: fileId,
    p_user_id: userId,
  });
  if (error) {
    const message = String(error.message ?? "");
    if (message.includes("drive_not_ready")) return json(409, { code: "DRIVE_NOT_READY", retryable: true });
    if (message.includes("upload_incomplete")) return json(409, { code: "UPLOAD_INCOMPLETE", retryable: true });
    return json(403, { code: "FILE_UNAVAILABLE" });
  }
  const claim = data as {
    state: string;
    file_id: string;
    message_id?: string | null;
    name?: string;
    mime_type?: string;
    size_bytes?: number;
    storage_path?: string;
    target_folder_id?: string;
  };
  if (claim.state === "ready") return json(200, { ok: true, file_id: fileId, message_id: claim.message_id });
  if (claim.state !== "transferring" || !claim.storage_path || !claim.target_folder_id || !claim.name || !claim.mime_type) {
    return json(202, { ok: true, file_id: fileId, state: "transferring" });
  }

  let providerFileId: string | null = null;
  try {
    const downloaded = await admin.storage.from("brand-group-file-staging").download(claim.storage_path);
    if (downloaded.error || !downloaded.data) throw new Error("STAGING_READ_FAILED");
    if (downloaded.data.size !== Number(claim.size_bytes)) throw new Error("UPLOAD_SIZE_MISMATCH");
    const verifiedMime = await verifySafeFileMime(downloaded.data, claim.mime_type);
    const uploaded = await drive.upload({
      folderId: claim.target_folder_id,
      minglaUploadId: fileId,
      name: claim.name,
      mimeType: verifiedMime,
      body: downloaded.data,
    });
    providerFileId = uploaded.id;
    if (!uploaded.id || Number(uploaded.size) !== Number(claim.size_bytes)) {
      throw new Error("DRIVE_VERIFY_FAILED");
    }
    const completed = await admin.rpc("issue_3720_complete_brand_group_file", {
      p_file_id: fileId,
      p_provider_file_id: uploaded.id,
      p_verified_mime: uploaded.mimeType || verifiedMime,
      p_verified_size: Number(uploaded.size),
    });
    if (completed.error) {
      if (String(completed.error.message).includes("file_access_removed")) {
        await drive.remove(uploaded.id);
        providerFileId = null;
        throw new Error("FILE_ACCESS_REMOVED");
      }
      throw new Error("FILE_COMMIT_FAILED");
    }
    const completedMime = uploaded.mimeType || verifiedMime;
    try {
      if (completedMime.startsWith("image/") || completedMime.startsWith("video/")) {
        const media = await drive.mediaInfo(uploaded.id);
        const updated = await admin.rpc("issue_3988_set_brand_group_file_media", {
          p_file_id: fileId,
          p_width: media.width,
          p_height: media.height,
          p_duration_ms: media.durationMs,
          p_thumb_state: media.hasThumbnail && media.thumbnailLink ? "ready" : "pending",
        });
        if (updated.error) throw new Error("MEDIA_METADATA_WRITE_FAILED");
      } else {
        const updated = await admin.rpc("issue_3988_set_brand_group_file_media", {
          p_file_id: fileId,
          p_width: null,
          p_height: null,
          p_duration_ms: null,
          p_thumb_state: "none",
        });
        if (updated.error) throw new Error("MEDIA_METADATA_WRITE_FAILED");
      }
    } catch (mediaError) {
      console.warn("#3988 Brand-group media metadata remains pending", safeError(mediaError));
    }
    await admin.storage.from("brand-group-file-staging").remove([claim.storage_path]);
    return json(200, { ok: true, file_id: fileId, message_id: completed.data });
  } catch (cause) {
    const code = safeError(cause);
    await admin.rpc("issue_3720_fail_brand_group_file", { p_file_id: fileId, p_error_code: code });
    return json(code === "FILE_ACCESS_REMOVED" ? 403 : 503, {
      code,
      retryable: code !== "FILE_ACCESS_REMOVED",
      provider_object_committed: providerFileId !== null,
    });
  }
}

/**
 * #4847 M31: finalize by the provider setting. 'drive' runs the Drive path unchanged (and needs Drive credentials,
 * checked before the claim so no lease is taken without them); 'supabase' keeps the bytes in host-library.
 */
export async function finalizeFile(
  admin: AdminClient,
  drive: DriveSource,
  fileId: string,
  userId: string,
): Promise<Response> {
  const provider = await brandGroupProvider(admin);
  if (provider === "drive") return await finalize(admin, resolveDrive(drive), fileId, userId);
  return await finalizeLibrary(admin, fileId, userId);
}

function alreadyExists(error: unknown): boolean {
  const e = error as { statusCode?: unknown; status?: unknown; message?: unknown } | null;
  const status = String(e?.statusCode ?? e?.status ?? "");
  return status === "409" || /already exists|duplicate/i.test(String(e?.message ?? ""));
}

/** #4847 M31: the chat file moves from staging to host-library at b/<brand>/<host_file_id>/source. */
export async function finalizeLibrary(admin: AdminClient, fileId: string, userId: string): Promise<Response> {
  const { data, error } = await admin.rpc("issue_4847_claim_brand_group_file_library", {
    p_file_id: fileId,
    p_user_id: userId,
  });
  if (error) {
    const message = String(error.message ?? "");
    if (message.includes("upload_incomplete")) return json(409, { code: "UPLOAD_INCOMPLETE", retryable: true });
    return json(403, { code: "FILE_UNAVAILABLE" });
  }
  const claim = (data ?? {}) as {
    state?: string;
    message_id?: string | null;
    host_file_id?: string | null;
    mime_type?: string;
    size_bytes?: number;
    storage_path?: string;
    library_bucket?: string;
    library_path?: string;
  };
  if (claim.state === "ready") {
    return json(200, { ok: true, file_id: fileId, message_id: claim.message_id, host_file_id: claim.host_file_id });
  }
  if (claim.state !== "transferring" || !claim.storage_path || !claim.library_path || !claim.mime_type) {
    return json(202, { ok: true, file_id: fileId, state: "transferring" });
  }
  const libraryBucket = claim.library_bucket || LIBRARY_BUCKET;

  let committed = false;
  try {
    const downloaded = await admin.storage.from(STAGING_BUCKET).download(claim.storage_path);
    if (downloaded.error || !downloaded.data) throw new Error("STAGING_READ_FAILED");
    if (downloaded.data.size !== Number(claim.size_bytes)) throw new Error("UPLOAD_SIZE_MISMATCH");
    const verifiedMime = await verifySafeFileMime(downloaded.data, claim.mime_type);
    const uploaded = await admin.storage.from(libraryBucket).upload(claim.library_path, downloaded.data, {
      contentType: verifiedMime,
      upsert: false,
    });
    if (uploaded.error && !alreadyExists(uploaded.error)) throw new Error("LIBRARY_WRITE_FAILED");
    committed = true;
    const completed = await admin.rpc("issue_4847_complete_brand_group_file_library", {
      p_file_id: fileId,
      p_verified_mime: verifiedMime,
      p_verified_size: downloaded.data.size,
      p_width: null,
      p_height: null,
      p_duration_ms: null,
      p_has_thumb: false,
    });
    if (completed.error) {
      if (String(completed.error.message).includes("file_access_removed")) {
        await admin.storage.from(libraryBucket).remove([claim.library_path]);
        committed = false;
        throw new Error("FILE_ACCESS_REMOVED");
      }
      throw new Error("FILE_COMMIT_FAILED");
    }
    // The staging copy goes only once the library row is in: a failed commit can be retried from staging.
    await admin.storage.from(STAGING_BUCKET).remove([claim.storage_path]);
    const result = (completed.data ?? {}) as { message_id?: string | null; host_file_id?: string | null };
    return json(200, {
      ok: true,
      file_id: fileId,
      message_id: result.message_id ?? null,
      host_file_id: result.host_file_id ?? claim.host_file_id ?? null,
    });
  } catch (cause) {
    const code = safeError(cause);
    await admin.rpc("issue_3720_fail_brand_group_file", { p_file_id: fileId, p_error_code: code });
    return json(code === "FILE_ACCESS_REMOVED" ? 403 : 503, {
      code,
      retryable: code !== "FILE_ACCESS_REMOVED",
      provider_object_committed: committed,
    });
  }
}

interface AuthorizedFile {
  provider_file_id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  provider?: string | null;
  bucket?: string | null;
  path?: string | null;
  thumb_path?: string | null;
  archived?: boolean | null;
}

/** Parses a single `bytes=a-b` range against a known size; null means "send it all", "bad" means 416. */
function parseRange(header: string | null, size: number): { start: number; end: number } | null | "bad" {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === "" && match[2] === "")) return null;
  let start: number;
  let end: number;
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (suffix <= 0) return "bad";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (start >= size || start > end) return "bad";
  return { start, end };
}

/** #4847 M31: a library file streams from storage (never a redirect: the Host app sends its auth headers). */
async function openLibraryFile(request: Request, admin: AdminClient, file: AuthorizedFile): Promise<Response> {
  if (file.archived === true || !file.bucket || !file.path) return json(404, { code: "FILE_UNAVAILABLE" });
  const downloaded = await admin.storage.from(file.bucket).download(file.path);
  if (downloaded.error || !downloaded.data) return json(404, { code: "FILE_UNAVAILABLE" });
  const blob = downloaded.data;
  const headers = new Headers(cors);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Content-Type", file.mime_type || blob.type || "application/octet-stream");
  headers.set("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`);
  headers.set("accept-ranges", "bytes");
  const range = parseRange(request.headers.get("Range"), blob.size);
  if (range === "bad") {
    headers.set("content-range", `bytes */${blob.size}`);
    return new Response(null, { status: 416, headers });
  }
  if (range) {
    headers.set("content-range", `bytes ${range.start}-${range.end}/${blob.size}`);
    headers.set("content-length", String(range.end - range.start + 1));
    return new Response(blob.slice(range.start, range.end + 1).stream(), { status: 206, headers });
  }
  headers.set("content-length", String(blob.size));
  return new Response(blob.stream(), { status: 200, headers });
}

/** #4847 M31: the stored thumbnail, else a small picture's own bytes, else no thumbnail. */
async function openLibraryThumbnail(admin: AdminClient, fileId: string, file: AuthorizedFile): Promise<Response> {
  if (file.archived === true) return json(404, { code: "FILE_UNAVAILABLE" });
  const headers = new Headers(cors);
  headers.set("Cache-Control", "private, max-age=86400");
  if (file.thumb_path) {
    const thumb = await admin.storage.from(LIBRARY_BUCKET).download(file.thumb_path);
    if (!thumb.error && thumb.data) {
      let readyError: unknown = null;
      try {
        readyError = (await admin.rpc("issue_4847_brand_group_thumb_ready", { p_file_id: fileId })).error;
      } catch (cause) {
        readyError = cause;
      }
      if (readyError) console.warn("#4847 Brand-group thumbnail state write skipped", "THUMB_STATE_WRITE_FAILED");
      headers.set("Content-Type", "image/jpeg");
      headers.set("Content-Length", String(thumb.data.size));
      return new Response(thumb.data.stream(), { status: 200, headers });
    }
  }
  if (
    file.mime_type?.startsWith("image/") && Number(file.size_bytes) <= THUMB_FALLBACK_MAX_BYTES &&
    file.bucket && file.path
  ) {
    const source = await admin.storage.from(file.bucket).download(file.path);
    if (!source.error && source.data) {
      headers.set("Content-Type", file.mime_type);
      headers.set("Content-Length", String(source.data.size));
      return new Response(source.data.stream(), { status: 200, headers });
    }
  }
  return json(404, { code: "THUMB_UNAVAILABLE" });
}

export async function openThumbnail(
  admin: AdminClient,
  driveSource: DriveSource,
  userId: string,
  fileId: string,
): Promise<Response> {
  const authorized = await admin.rpc("issue_3720_authorize_brand_group_file", {
    p_file_id: fileId,
    p_user_id: userId,
  });
  if (authorized.error || !authorized.data) return json(404, { code: "FILE_UNAVAILABLE" });
  const file = authorized.data as AuthorizedFile;
  if (file.provider === "supabase" && file.archived === true) return json(404, { code: "FILE_UNAVAILABLE" });
  if (!file.mime_type?.startsWith("image/") && !file.mime_type?.startsWith("video/")) {
    return json(404, { code: "THUMB_UNAVAILABLE" });
  }
  if (file.provider === "supabase") return await openLibraryThumbnail(admin, fileId, file);
  const drive = resolveDrive(driveSource);

  const currentResult = await admin.rpc("issue_3988_file_thumb_state", { p_file_id: fileId });
  const current = !currentResult.error && currentResult.data
    ? currentResult.data as {
      thumbState?: unknown;
      thumbCheckedAt?: unknown;
      width?: unknown;
      height?: unknown;
      durationMs?: unknown;
    }
    : null;
  const media = await drive.mediaInfo(file.provider_file_id);
  const nextThumbState = media.hasThumbnail && media.thumbnailLink ? "ready" : "pending";
  const lastChecked = typeof current?.thumbCheckedAt === "string"
    ? Date.parse(current.thumbCheckedAt)
    : Number.NaN;
  const setterAllowed = !Number.isFinite(lastChecked) || Date.now() - lastChecked >= 60_000;
  const metadataChanged = current?.thumbState !== nextThumbState ||
    current?.width !== media.width ||
    current?.height !== media.height ||
    current?.durationMs !== media.durationMs;
  // A pending-to-ready transition is terminal progress and must not leave the
  // gallery stuck. Already-ready rows still honor the 60-second setter limit,
  // including requests whose Drive response is unchanged.
  const shouldPersistMetadata =
    (current?.thumbState === "pending" && nextThumbState === "ready") ||
    (setterAllowed && (current?.thumbState === "pending" || metadataChanged));
  if (shouldPersistMetadata) {
    const updated = await admin.rpc("issue_3988_set_brand_group_file_media", {
      p_file_id: fileId,
      p_width: media.width,
      p_height: media.height,
      p_duration_ms: media.durationMs,
      p_thumb_state: nextThumbState,
    });
    if (updated.error) {
      console.warn("#3988 Brand-group thumbnail metadata write skipped", "MEDIA_METADATA_WRITE_FAILED");
    }
  }
  if (!media.hasThumbnail || !media.thumbnailLink) {
    return json(404, { code: "THUMB_UNAVAILABLE" });
  }

  const upstream = await drive.thumbnail(media.thumbnailLink);
  if (!upstream.ok) {
    await upstream.arrayBuffer().catch(() => null);
    return json(upstream.status === 404 ? 404 : 503, { code: "THUMB_UNAVAILABLE" });
  }
  const headers = new Headers(cors);
  headers.set("Cache-Control", "private, max-age=86400");
  headers.set("Content-Type", upstream.headers.get("content-type") || "image/jpeg");
  const contentLength = upstream.headers.get("content-length");
  if (contentLength) headers.set("Content-Length", contentLength);
  return new Response(upstream.body, { status: 200, headers });
}

export async function openFile(
  request: Request,
  admin: AdminClient,
  driveSource: DriveSource,
  userId: string,
  fileId: string,
): Promise<Response> {
  const { data, error } = await admin.rpc("issue_3720_authorize_brand_group_file", {
    p_file_id: fileId,
    p_user_id: userId,
  });
  if (error || !data) return json(404, { code: "FILE_UNAVAILABLE" });
  const file = data as AuthorizedFile;
  if (file.provider === "supabase") return await openLibraryFile(request, admin, file);
  const drive = resolveDrive(driveSource);
  const upstream = await drive.media(file.provider_file_id, request.headers.get("Range"));
  if (!upstream.ok && upstream.status !== 206) {
    await upstream.arrayBuffer().catch(() => null);
    return json(upstream.status === 404 ? 404 : 503, { code: "FILE_UNAVAILABLE" });
  }
  const headers = new Headers(cors);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Content-Type", file.mime_type || upstream.headers.get("content-type") || "application/octet-stream");
  headers.set("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`);
  for (const name of ["accept-ranges", "content-length", "content-range"]) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}

export async function handleBrandGroupFiles(request: Request, deps?: BrandGroupFilesDeps): Promise<Response> {
  if (request.method === "OPTIONS") return new Response("ok", { headers: cors });
  let clients: { admin: AdminClient; user: AdminClient; serviceRoleKey: string };
  try {
    clients = deps ? { admin: deps.admin, user: deps.user, serviceRoleKey: deps.serviceRoleKey } : serverClients(request);
    if (!clients.serviceRoleKey) throw new Error("SERVER_CONFIG_MISSING");
  } catch {
    return json(503, { code: "SERVICE_NOT_READY" });
  }
  // #4847 M31: built only when a Drive path needs it (SERVICE_NOT_READY then, never for Supabase files).
  const drive = lazyDrive(deps?.drive ?? driveClient);
  try {
    if (request.method === "POST") {
      const body = await request.json().catch(() => null) as { action?: unknown; file_id?: unknown } | null;
      if (body?.action === "provision_pending") {
        const authorization = request.headers.get("Authorization") ?? "";
        if (authorization !== `Bearer ${clients.serviceRoleKey}`) return json(403, { code: "FORBIDDEN" });
        return await provisionPending(clients.admin, drive);
      }
      if (body?.action === "import_scan" || body?.action === "import_copy") {
        return await importAction(request, clients, body as { action?: unknown; folder_id?: unknown }, deps?.importDrive ?? importDriveReader);
      }
      if (body?.action !== "finalize" || typeof body.file_id !== "string" || !UUID.test(body.file_id)) {
        return json(400, { code: "BAD_REQUEST" });
      }
      const userId = await userIdFor(request, clients.user);
      if (!userId) return json(401, { code: "UNAUTHENTICATED" });
      return await finalizeFile(clients.admin, drive, body.file_id, userId);
    }
    if (request.method === "GET") {
      const requestUrl = new URL(request.url);
      const fileId = requestUrl.searchParams.get("file_id") ?? "";
      if (!UUID.test(fileId)) return json(400, { code: "BAD_REQUEST" });
      const variant = requestUrl.searchParams.get("variant");
      if (variant !== null && variant !== "thumb") return json(400, { code: "BAD_VARIANT" });
      const userId = await userIdFor(request, clients.user);
      if (!userId) return json(401, { code: "UNAUTHENTICATED" });
      if (variant === "thumb") return await openThumbnail(clients.admin, drive, userId, fileId);
      return await openFile(request, clients.admin, drive, userId, fileId);
    }
    return json(405, { code: "METHOD_NOT_ALLOWED" });
  } catch (error) {
    const code = safeError(error);
    return json(code === "DRIVE_FORBIDDEN" || code === "SERVICE_NOT_READY" ? 503 : 500, {
      code: code === "INTERNAL" ? "INTERNAL" : code,
    });
  }
}

if (import.meta.main) Deno.serve((request) => handleBrandGroupFiles(request));
