// #4847 B1 (M30, M31): the host library's server calls. Every read and write is a SECURITY DEFINER function
// (host_library_* / host_file_*) that checks the person has the crm area; the bytes go to the private host-library
// bucket at the path the server names, and are read only through 5-minute signed links (staff only). No image
// transformations (#1643): thumbnails are small JPEGs the browser makes and stores beside the file.
import { supabase } from "../lib/supabase";
import { parseServerError } from "../lib/crmModel";
import { CrmError } from "./crmService";
import { libraryKind, libraryMime, splitTarget } from "../lib/hostLibraryModel";
import { makeThumb } from "../lib/libraryThumbs";

async function call(run) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw new CrmError({ token: "network", message: "" });
  let result;
  try {
    result = await run();
  } catch (err) {
    console.error("[library] request failed:", err?.message || err);
    throw new CrmError(parseServerError(err));
  }
  if (result?.error) throw new CrmError(parseServerError(result.error));
  return result?.data;
}

export const getHostLibrary = (recordId) => call(() => supabase.rpc("host_library_get", { p_record: recordId }));
export const listHostLibrary = ({ query = "", filters = {}, sort = "last_upload", page = 0, pageSize = 60 } = {}) =>
  call(() => supabase.rpc("host_library_list", { p_query: query || null, p_filters: filters, p_sort: sort, p_page: page, p_page_size: pageSize }));
export const renameHostFile = (id, name) => call(() => supabase.rpc("host_file_rename", { p_id: id, p_name: name }));
export const moveHostFile = (id, target) => {
  const { group, sub } = splitTarget(target);
  return call(() => supabase.rpc("host_file_move", { p_id: id, p_group: group, p_sub_label: sub }));
};
export const archiveHostFile = (id, reason) => call(() => supabase.rpc("host_file_archive", { p_id: id, p_reason: reason }));
export const restoreHostFile = (id) => call(() => supabase.rpc("host_file_restore", { p_id: id }));
export const addHostLink = (recordId, url, name, key) => call(() => supabase.rpc("host_file_add_link", { p_record: recordId, p_url: url, p_name: name || null, p_request_key: key || null }));
export const saveChatFileToAssets = (id, sub) => call(() => supabase.rpc("host_file_save_to_assets", { p_id: id, p_sub_label: sub }));
export const listChatFiles = (conversationId) => call(() => supabase.rpc("host_library_chat_files", { p_conversation_id: conversationId }));

async function storageCall(run) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw new CrmError({ token: "network", message: "" });
  let result;
  try { result = await run(); } catch (err) {
    console.error("[library] storage failed:", err?.message || err);
    throw new CrmError({ token: "try_again", message: "The file didn’t reach storage. Check your connection and try again." });
  }
  if (result?.error) {
    if (/exists|duplicate/i.test(String(result.error.message || "")) || String(result.error.statusCode) === "409") {
      throw new CrmError({ token: "duplicate", message: "That file is already in storage." });
    }
    console.error("[library] storage refused:", result.error.message || result.error);
    throw new CrmError({ token: "try_again", message: "Storage didn’t take the file. Try again." });
  }
  return result?.data;
}

/** { id: signedUrl } for the files (source or thumb), 5 minutes. Files that cannot be signed are left out. */
export async function signHostFiles(ids, variant = "source") {
  const list = [...new Set((ids || []).filter(Boolean))];
  if (!list.length) return {};
  const rows = await call(() => supabase.rpc("host_file_sign", { p_ids: list, p_variant: variant }));
  const out = {};
  const byBucket = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (r.url && !r.path) { out[r.id] = r.url; continue; }
    if (!r.path) continue;
    if (!byBucket.has(r.bucket)) byBucket.set(r.bucket, []);
    byBucket.get(r.bucket).push(r);
  }
  for (const [bucket, group] of byBucket) {
    const signed = await storageCall(() => supabase.storage.from(bucket).createSignedUrls(group.map((r) => r.path), 300));
    const byPath = new Map((Array.isArray(signed) ? signed : []).filter((s) => s?.signedUrl).map((s) => [s.path, s.signedUrl]));
    for (const r of group) if (byPath.get(r.path)) out[r.id] = byPath.get(r.path);
  }
  return out;
}

/** A 5-minute link to one file, or "" (a link file returns its own address). */
export async function hostFileUrl(id) {
  const urls = await signHostFiles([id], "source");
  return urls[id] || "";
}

/** A file's bytes as a Blob (for a thumbnail made later). */
export async function hostFileBlob(id) {
  const url = await hostFileUrl(id);
  if (!url) return null;
  const res = await fetch(url);
  return res.ok ? await res.blob() : null;
}

/** Store a thumbnail for a file that has none (an older upload, a Brand group file from the Host app). */
export async function backfillThumb(file) {
  if (!file || !["image", "video"].includes(file.kind) || file.has_thumb) return false;
  const where = await call(() => supabase.rpc("host_file_thumb_prepare", { p_id: file.copy_of || file.id }));
  if (!where?.path) return !!where?.has_thumb;
  const blob = await hostFileBlob(file.id);
  const thumb = blob ? await makeThumb(blob, file.kind) : null;
  if (!thumb) return false;
  await storageCall(() => supabase.storage.from(where.bucket || "host-library").upload(where.path, thumb.blob, { contentType: "image/jpeg", upsert: false }));
  return true;
}

/**
 * One file into a host's library: a thumbnail first (pictures and videos), then the row (type and size are checked
 * again on the server; storage only warns), the bytes to the path it names, the thumbnail beside it, and finish.
 * Returns { file, warnings }.
 */
export async function uploadHostFile(recordId, file, { target, key, onProgress } = {}) {
  const mime = libraryMime(file);
  const kind = libraryKind(mime);
  const thumb = kind === "image" || kind === "video" ? await makeThumb(file, kind) : null;
  const { group, sub } = splitTarget(target);
  const prepared = await call(() => supabase.rpc("host_file_prepare", {
    p_record: recordId, p_group: group, p_sub_label: sub, p_name: String(file?.name || "file").slice(0, 200), p_mime: mime,
    p_size: Number(file?.size) || 0, p_has_thumb: !!thumb, p_request_key: key || null,
    p_width: thumb?.width || null, p_height: thumb?.height || null, p_duration_ms: thumb?.duration_ms || null,
  }));
  onProgress?.(0.1);
  if (prepared?.file?.uploaded_at && prepared?.file?.id && !prepared.path) return { file: prepared.file, warnings: [] };
  try {
    await storageCall(() => supabase.storage.from(prepared.bucket).upload(prepared.path, file, { contentType: mime, upsert: false, cacheControl: "3600" }));
  } catch (err) {
    // A retry of a file whose bytes already arrived (409) goes on to finish.
    if (err?.token !== "duplicate") throw err;
  }
  onProgress?.(0.9);
  if (thumb && prepared.thumb_path) {
    await storageCall(() => supabase.storage.from("host-library").upload(prepared.thumb_path, thumb.blob, { contentType: "image/jpeg", upsert: false })).catch(() => null);
  }
  const done = await call(() => supabase.rpc("host_file_finish", { p_id: prepared.file.id }));
  onProgress?.(1);
  return { file: done?.file || prepared.file, warnings: Array.isArray(prepared.warnings) ? prepared.warnings : [] };
}
export const getHostFile = (id) => call(() => supabase.rpc("host_file_get", { p_id: id }));

/** #4847 M31: a thumbnail for a chat file just shared from Admin (made from the file in hand, no download). */
export async function storeThumbFor(hostFileId, blob, kind) {
  if (!hostFileId || !blob || !["image", "video"].includes(kind)) return false;
  const thumb = await makeThumb(blob, kind);
  if (!thumb) return false;
  const where = await call(() => supabase.rpc("host_file_thumb_prepare", { p_id: hostFileId }));
  if (!where?.path) return !!where?.has_thumb;
  await storageCall(() => supabase.storage.from(where.bucket || "host-library").upload(where.path, thumb.blob, { contentType: "image/jpeg", upsert: false }));
  return true;
}
