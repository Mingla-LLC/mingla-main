// #4636 build 2 — the RPC contract the Website pages editor (build 3) calls,
// in one place. Pages keep the #4452 calls in websitePagesService.js (draft,
// publish, history, restore, preview token); this adds block-list pages,
// staff-made pages, the site-wide nav and footer, and the media library.
//
// No Supabase import: the page passes its client (siteCms(supabase)), so the
// module runs under node:test. Every call throws SiteCmsError with the
// database's code (42501 not allowed, PT409 conflict / address taken,
// 22023 invalid, P0002 not found) and a plain-English message.
//
// Media library uploads (the browser resizes images first; no Supabase Image
// Transformations, hold #1643):
//   image  site-media/library/<id>.jpg   + site-media/library/<id>_thumb.jpg
//   video  site-video/library/<id>.mp4   + site-media/library/<id>_poster.jpg   (MP4, at most 50 MB and 60 s)
// then registerMedia(id, …) records it (the bytes are read from storage).
// The database refuses every upload into these buckets once usage reaches 90 %
// of 5 GB; mediaUsage() drives the meter (warn at 70 %).

export const SITE_SETTINGS_KEY = "site-settings";
export const PAGE_FORMATS = Object.freeze(["landing", "host-type", "programme", "story", "blank"]);
export const VIDEO_MAX_BYTES = 52428800;
export const VIDEO_MAX_SECONDS = 60;
export const IMAGE_MAX_BYTES = 5242880;

const MESSAGES = Object.freeze({
  "42501": "You can view this page. Ask a website editor to change it.",
  page_draft_conflict: "Someone else changed this page. Reload to see their version.",
  page_conflict: "Someone else published this page first. Reload to see their version.",
  path_reserved: "That address is already used.",
  path_taken: "That address is already used.",
  path_locked: "A published page keeps its address.",
  bad_path: "Use lowercase letters, numbers and hyphens, at most two parts (like /summer-socials).",
  invalid_content: "Something on this page isn't allowed. Check the highlighted section.",
  no_draft: "There's nothing new to publish.",
  version_not_found: "That version no longer exists.",
  not_custom_page: "Only pages made here can be renamed or deleted.",
  bad_name: "Give the page a name (up to 70 characters).",
  bad_description: "Keep the description under 160 characters, plain words only.",
  bad_share_image: "Pick a picture (not a video) for sharing.",
  bad_media: "That file isn't a picture or an MP4 video.",
  media_empty: "That file is empty.",
  media_not_found: "That file is no longer in the library.",
  bad_size: "That file's size couldn't be read. Try again.",
  bad_duration: "That video's length couldn't be read. Try another MP4.",
  media_in_use: "A page uses this file. Remove it from the page first.",
  media_not_archived: "Archive the file first, then delete it.",
  media_not_uploaded: "The upload didn't finish. Try again.",
  media_too_large: "That file is too large.",
  video_too_long: "Videos can be at most 60 seconds.",
  bad_alt: "Describe the picture in plain words (up to 200 characters).",
  redirect_to_self: "A page can't send visitors to itself.",
  redirect_loop: "That page already sends visitors back here, so they'd go round in circles. Pick another page.",
  redirect_chain_too_long: "That page sends visitors on through too many deleted pages. Pick the page they end up on.",
  bad_redirect: "Send visitors to a page on usemingla.com.",
});

export class SiteCmsError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = "SiteCmsError";
    this.code = code;
    this.detail = detail;
  }
}

/** The database error as { code, message, detail }: the RAISE word (path_taken…) wins over the SQLSTATE. */
export function siteCmsError(error) {
  const word = typeof error?.message === "string" && /^[a-z_]+$/.test(error.message) ? error.message : null;
  let detail = error?.details ?? null;
  try {
    detail = typeof detail === "string" && /^[[{]/.test(detail) ? JSON.parse(detail) : detail;
  } catch {
    /* keep the raw detail */
  }
  const code = word ?? error?.code ?? "server";
  const message = MESSAGES[word] ?? MESSAGES[error?.code] ?? "Something on the server failed. Try again.";
  // A fetch that never reached the server (offline, DNS, CORS): say so plainly (no silent failure).
  if (!error?.code && /failed to fetch|network|load failed/i.test(String(error?.message ?? ""))) {
    return new SiteCmsError("offline", "Couldn't reach the server. Check your connection and try again.", null);
  }
  return new SiteCmsError(code, message, detail);
}

/** Storage paths for a library item (the database expects exactly these). */
export function libraryPaths(id, kind) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(String(id))) throw new SiteCmsError("bad_media", "Not a media id.");
  if (kind === "image") {
    return { file: { bucket: "site-media", path: `library/${id}.jpg`, contentType: "image/jpeg" }, still: { bucket: "site-media", path: `library/${id}_thumb.jpg`, contentType: "image/jpeg" } };
  }
  if (kind === "video") {
    return { file: { bucket: "site-video", path: `library/${id}.mp4`, contentType: "video/mp4" }, still: { bucket: "site-media", path: `library/${id}_poster.jpg`, contentType: "image/jpeg" } };
  }
  throw new SiteCmsError("bad_media", "Pick a picture or a video.");
}

/** A refusal before any network call: wrong type, too large or too long. null = fine. */
export function mediaPickProblem({ kind, type, bytes, seconds }) {
  if (kind === "video") {
    if (type !== "video/mp4") return "Videos must be MP4.";
    if (bytes > VIDEO_MAX_BYTES) return "Videos can be at most 50 MB.";
    if (!(seconds > 0) || seconds > VIDEO_MAX_SECONDS) return MESSAGES.video_too_long;
    return null;
  }
  if (kind === "image") return bytes > IMAGE_MAX_BYTES ? "Pictures can be at most 5 MB after resizing." : null;
  return "Pick a picture or a video.";
}

/** The RPC calls, bound to a Supabase client. */
export function siteCms(client) {
  const rpc = async (name, args = {}) => {
    const { data, error } = await client.rpc(name, args);
    if (error) throw siteCmsError(error);
    return data;
  };
  return {
    // #4452 calls, block-aware since #4636 (draft, publish, history, restore, preview token).
    pagesState: () => rpc("admin_site_pages_state"),
    getPage: (pageKey) => rpc("admin_site_page_get", { p_page_key: pageKey }),
    saveDraft: (pageKey, expectedRev, content) => rpc("admin_site_page_save_draft", { p_page_key: pageKey, p_expected_rev: expectedRev, p_content: content }),
    publish: (pageKey, expectedLiveVersion, note = null) => rpc("admin_site_page_publish", { p_page_key: pageKey, p_expected_live_version: expectedLiveVersion, p_note: note }),
    history: (pageKey) => rpc("admin_site_page_history", { p_page_key: pageKey, p_limit: 50 }),
    // #4636 fix 1 (QA P1-3): Restore loads the version into the draft; publishing stays its own step.
    restoreToDraft: (pageKey, version, expectedRev) => rpc("admin_site_page_restore_to_draft", { p_page_key: pageKey, p_version: version, p_expected_rev: expectedRev }),
    discardDraft: (pageKey) => rpc("admin_site_page_discard_draft", { p_page_key: pageKey }),
    previewToken: (pageKey, content) => rpc("admin_site_page_create_preview_token", { p_page_key: pageKey, p_content: content }),
    // Staff-made pages.
    createPage: (path, name, format, sections = null) => rpc("admin_site_page_create", { p_path: path, p_name: name, p_format: format, p_sections: sections }),
    updatePageMeta: (pageKey, patch) => rpc("admin_site_page_update_meta", { p_page_key: pageKey, p_patch: patch }),
    deletePage: (pageKey, redirectTo = "/") => rpc("admin_site_page_delete", { p_page_key: pageKey, p_redirect_to: redirectTo }),
    // Media library.
    mediaList: (kind = null, includeArchived = false) => rpc("admin_site_media_list", { p_kind: kind, p_include_archived: includeArchived, p_limit: 200 }),
    registerMedia: (id, kind, width, height, durationSeconds, alt) =>
      rpc("admin_site_media_register", { p_id: id, p_kind: kind, p_width: width, p_height: height, p_duration_seconds: kind === "video" ? durationSeconds : null, p_alt: alt }),
    updateMediaAlt: (id, alt) => rpc("admin_site_media_update", { p_id: id, p_alt: alt }),
    archiveMedia: (id) => rpc("admin_site_media_archive", { p_id: id }),
    mediaUsage: () => rpc("admin_site_media_usage"),
    // #4636 fix 1 (QA P1-4): delete an archived, unused item for good, then remove its files.
    mediaOrphans: () => rpc("admin_site_media_orphans", { p_recent: false }),
    /**
     * #4636 fix 2 (Retest 1 P1-A): delete an unfinished upload. The list on screen may be stale (the
     * upload may have been registered since), so ask the server again and remove only files it still
     * lists; the storage policy enforces the same rule (no library row, past the grace period).
     */
    async deleteUnfinished(files) {
      const now = await rpc("admin_site_media_orphans", { p_recent: false });
      const still = new Set((Array.isArray(now) ? now : []).map((o) => `${o.bucket}/${o.path}`));
      const go = (files || []).filter((f) => still.has(`${f.bucket}/${f.path}`));
      if (go.length !== (files || []).length) {
        throw new SiteCmsError("media_no_longer_unfinished", "This upload has finished or is still in progress, so it wasn't deleted. Reload the library.");
      }
      return this.removeFiles(go);
    },
    async deleteMedia(id) {
      const res = await rpc("admin_site_media_delete", { p_id: id });
      // The row is gone; a file that fails to go shows up as an unfinished upload (deletable).
      await this.removeFiles(Array.isArray(res?.objects) ? res.objects : []);
      return res;
    },
    /** Remove library files (an unfinished upload, or a deleted item's files) through the Storage API. */
    async removeFiles(objects) {
      const byBucket = new Map();
      for (const o of objects) {
        if (!o || !["site-media", "site-video"].includes(o.bucket) || !/^library\/[0-9a-f-]{36}(_thumb|_poster)?\.(jpg|mp4)$/.test(String(o.path))) continue;
        byBucket.set(o.bucket, [...(byBucket.get(o.bucket) || []), o.path]);
      }
      let removed = 0;
      for (const [bucket, paths] of byBucket) {
        const { data, error } = await client.storage.from(bucket).remove(paths);
        if (error) throw new SiteCmsError("remove_failed", "The file couldn't be removed from storage. It will be listed under Unfinished uploads: try deleting it again there.");
        // Storage skips (without an error) what its policy refuses: say so instead of claiming success.
        const n = Array.isArray(data) ? data.length : paths.length;
        removed += n;
        if (n < paths.length) throw new SiteCmsError("remove_refused", "Storage kept part of this file (it may still be in use or uploading). It will be listed under Unfinished uploads within an hour if nothing uses it.");
      }
      return removed;
    },
    /** Upload one library file (no upsert: a library path is written once). */
    async upload(target, blob) {
      const { error } = await client.storage.from(target.bucket).upload(target.path, blob, { contentType: target.contentType, upsert: false });
      if (error) throw new SiteCmsError(/row-level security|policy/i.test(error.message ?? "") ? "storage_full_or_denied" : "upload_failed",
        /row-level security|policy/i.test(error.message ?? "") ? "Uploads are paused: the site's storage is nearly full, or you can't upload." : "The upload didn't finish. Try again.");
      return target;
    },
    /** Refresh the site after a publish / restore / delete of one page (or 'site-settings'). */
    async revalidate(pageKey) {
      const { data, error } = await client.functions.invoke("admin-blog", { body: { action: "revalidate_page", pageKey } });
      if (error || data?.ok !== true) throw new SiteCmsError("revalidate_failed", "The page did not refresh.");
      return true;
    },
  };
}
