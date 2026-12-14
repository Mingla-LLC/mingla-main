// Issue #4847 M31 — Brand group chat files stay in Supabase (host-library) with the same function API.
//
// Fake admin/user clients (rpc + storage) drive the real handler through handleBrandGroupFiles(request, deps):
//   * provider 'supabase' finalize: staging read, upload to host-library at library_path, staging removed after the
//     library commit, 200 with host_file_id; a size mismatch fails the file and answers 503;
//   * provider 'drive' finalize still uses Drive and never touches host-library;
//   * GET file streams from storage (no redirect) with the file's content type; Range answers 206;
//   * GET thumb: a stored thumb streams and marks the thumb ready; a small picture streams itself; a large video
//     without a thumb is THUMB_UNAVAILABLE; an archived library row is FILE_UNAVAILABLE;
//   * provision_pending: the library purge sweep removes objects and marks them, with no Drive credentials; any caller
//     other than the service role is refused.
//
// FAILS-ON-REVERT: route finalize back to the Drive-only path and the supabase finalize test fails (no host-library
// upload); build the Drive client eagerly again and the no-Drive-credentials tests answer 503.

import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { GoogleDriveClient } from "./drive.ts";
import { type BrandGroupFilesDeps, handleBrandGroupFiles } from "./index.ts";

const SERVICE_KEY = "service-role-test-key";
const USER_ID = "48470000-0000-4000-8000-000000000001";
const FILE_ID = "48470000-0000-4000-8000-0000000000f1";
const HOST_FILE_ID = "48470000-0000-4000-8000-0000000000a1";
const BRAND_ID = "48470000-0000-4000-8000-0000000000b1";
const MESSAGE_ID = "48470000-0000-4000-8000-0000000000c1";
const LIBRARY_PATH = `b/${BRAND_ID}/${HOST_FILE_ID}/source`;
const THUMB_PATH = `b/${BRAND_ID}/${HOST_FILE_ID}/thumb.jpg`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

type Rpc = (args: Record<string, unknown>) => { data: unknown; error: { message: string } | null };

function world(rpcs: Record<string, Rpc>, objects: Record<string, Blob> = {}) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const storageOps: string[] = [];
  const store = new Map<string, Blob>(Object.entries(objects));
  const admin = {
    rpc: async (name: string, args: Record<string, unknown> = {}) => {
      calls.push({ name, args });
      const fn = rpcs[name];
      if (!fn) throw new Error(`unexpected rpc ${name}`);
      return fn(args);
    },
    storage: {
      from: (bucket: string) => ({
        download: async (path: string) => {
          storageOps.push(`download:${bucket}/${path}`);
          const blob = store.get(`${bucket}/${path}`);
          return blob ? { data: blob, error: null } : { data: null, error: { message: "Object not found" } };
        },
        upload: async (path: string, body: Blob, options: { contentType?: string; upsert?: boolean }) => {
          storageOps.push(`upload:${bucket}/${path}:${options.contentType}:${options.upsert}`);
          if (store.has(`${bucket}/${path}`)) return { data: null, error: { message: "The resource already exists", statusCode: "409" } };
          store.set(`${bucket}/${path}`, body);
          return { data: { path }, error: null };
        },
        remove: async (paths: string[]) => {
          for (const path of paths) {
            storageOps.push(`remove:${bucket}/${path}`);
            store.delete(`${bucket}/${path}`);
          }
          return { data: [], error: null };
        },
      }),
    },
  };
  const user = {
    auth: {
      getUser: async (token: string) =>
        token === "user-token" ? { data: { user: { id: USER_ID } }, error: null } : { data: { user: null }, error: { message: "bad" } },
    },
  };
  let driveBuilds = 0;
  const deps = (drive?: () => GoogleDriveClient): BrandGroupFilesDeps => ({
    admin: admin as never,
    user: user as never,
    serviceRoleKey: SERVICE_KEY,
    drive: drive ?? (() => {
      driveBuilds += 1;
      throw new Error("no Drive credentials in this test");
    }),
  });
  return { calls, storageOps, store, deps, driveBuilds: () => driveBuilds, names: () => calls.map((c) => c.name) };
}

function finalizeRequest(): Request {
  return new Request("http://local/brand-group-files", {
    method: "POST",
    headers: { Authorization: "Bearer user-token", "Content-Type": "application/json" },
    body: JSON.stringify({ action: "finalize", file_id: FILE_ID }),
  });
}

function getRequest(variant?: string, headers: Record<string, string> = {}): Request {
  const query = variant ? `&variant=${variant}` : "";
  return new Request(`http://local/brand-group-files?file_id=${FILE_ID}${query}`, {
    headers: { Authorization: "Bearer user-token", ...headers },
  });
}

const libraryClaim: Rpc = () => ({
  data: {
    state: "transferring",
    file_id: FILE_ID,
    brand_id: BRAND_ID,
    name: "flyer.png",
    mime_type: "image/png",
    size_bytes: PNG.length,
    storage_path: "staging/flyer.png",
    host_file_id: HOST_FILE_ID,
    library_bucket: "host-library",
    library_path: LIBRARY_PATH,
    thumb_path: THUMB_PATH,
  },
  error: null,
});

function authorized(overrides: Record<string, unknown> = {}): Rpc {
  return () => ({
    data: {
      file_id: FILE_ID,
      provider_file_id: `sb:${HOST_FILE_ID}`,
      name: "Harmattan Club flyer.png",
      mime_type: "image/png",
      size_bytes: PNG.length,
      provider: "supabase",
      host_file_id: HOST_FILE_ID,
      bucket: "host-library",
      path: LIBRARY_PATH,
      thumb_path: null,
      archived: false,
      ...overrides,
    },
    error: null,
  });
}

Deno.test("#4847 M31 supabase finalize moves staging bytes into host-library and answers host_file_id", async () => {
  const w = world({
    issue_4847_brand_group_provider: () => ({ data: "supabase", error: null }),
    issue_4847_claim_brand_group_file_library: libraryClaim,
    issue_4847_complete_brand_group_file_library: () => ({
      data: { message_id: MESSAGE_ID, host_file_id: HOST_FILE_ID },
      error: null,
    }),
  }, { "brand-group-file-staging/staging/flyer.png": new Blob([PNG], { type: "image/png" }) });

  const response = await handleBrandGroupFiles(finalizeRequest(), w.deps());
  assertEquals(response.status, 200);
  assertEquals(await response.json(), { ok: true, file_id: FILE_ID, message_id: MESSAGE_ID, host_file_id: HOST_FILE_ID });
  assertEquals(w.storageOps, [
    "download:brand-group-file-staging/staging/flyer.png",
    `upload:host-library/${LIBRARY_PATH}:image/png:false`,
    "remove:brand-group-file-staging/staging/flyer.png",
  ]);
  assert(w.store.has(`host-library/${LIBRARY_PATH}`));
  const complete = w.calls.find((c) => c.name === "issue_4847_complete_brand_group_file_library");
  assertEquals(complete?.args.p_verified_mime, "image/png");
  assertEquals(complete?.args.p_verified_size, PNG.length);
  assert(!w.names().includes("issue_3720_fail_brand_group_file"));
  assertEquals(w.driveBuilds(), 0);
});

Deno.test("#4847 M31 a ready supabase file answers 200 again with its host_file_id", async () => {
  const w = world({
    issue_4847_brand_group_provider: () => ({ data: "supabase", error: null }),
    issue_4847_claim_brand_group_file_library: () => ({
      data: { state: "ready", file_id: FILE_ID, message_id: MESSAGE_ID, host_file_id: HOST_FILE_ID },
      error: null,
    }),
  });
  const response = await handleBrandGroupFiles(finalizeRequest(), w.deps());
  assertEquals(response.status, 200);
  assertEquals(await response.json(), { ok: true, file_id: FILE_ID, message_id: MESSAGE_ID, host_file_id: HOST_FILE_ID });
});

Deno.test("#4847 M31 supabase finalize maps claim errors like the Drive path", async () => {
  for (const [message, status, code] of [["upload_incomplete", 409, "UPLOAD_INCOMPLETE"], ["file_unavailable", 403, "FILE_UNAVAILABLE"]] as const) {
    const w = world({
      issue_4847_brand_group_provider: () => ({ data: "supabase", error: null }),
      issue_4847_claim_brand_group_file_library: () => ({ data: null, error: { message } }),
    });
    const response = await handleBrandGroupFiles(finalizeRequest(), w.deps());
    assertEquals(response.status, status);
    assertEquals((await response.json() as { code: string }).code, code);
  }
});

Deno.test("#4847 M31 a size mismatch fails the file and answers 503 retryable", async () => {
  const w = world({
    issue_4847_brand_group_provider: () => ({ data: "supabase", error: null }),
    issue_4847_claim_brand_group_file_library: libraryClaim,
    issue_3720_fail_brand_group_file: () => ({ data: null, error: null }),
  }, { "brand-group-file-staging/staging/flyer.png": new Blob([PNG.slice(0, 9)], { type: "image/png" }) });

  const response = await handleBrandGroupFiles(finalizeRequest(), w.deps());
  assertEquals(response.status, 503);
  const body = await response.json() as { code: string; retryable: boolean };
  assertEquals(body.code, "UPLOAD_SIZE_MISMATCH");
  assertEquals(body.retryable, true);
  const fail = w.calls.find((c) => c.name === "issue_3720_fail_brand_group_file");
  assertEquals(fail?.args, { p_file_id: FILE_ID, p_error_code: "UPLOAD_SIZE_MISMATCH" });
  assert(!w.storageOps.some((op) => op.includes("host-library")));
  assert(w.store.has("brand-group-file-staging/staging/flyer.png"));
});

Deno.test("#4847 M31 provider 'drive' still finalizes through Drive and never touches host-library", async () => {
  const w = world({
    issue_4847_brand_group_provider: () => ({ data: "drive", error: null }),
    issue_3720_claim_brand_group_file: () => ({
      data: {
        state: "transferring",
        file_id: FILE_ID,
        name: "flyer.png",
        mime_type: "image/png",
        size_bytes: PNG.length,
        storage_path: "staging/flyer.png",
        target_folder_id: "host-uploads",
      },
      error: null,
    }),
    issue_3720_complete_brand_group_file: () => ({ data: MESSAGE_ID, error: null }),
    issue_3988_set_brand_group_file_media: () => ({ data: null, error: null }),
  }, { "brand-group-file-staging/staging/flyer.png": new Blob([PNG], { type: "image/png" }) });
  const uploads: string[] = [];
  const drive = {
    upload: async (input: { folderId: string }) => {
      uploads.push(input.folderId);
      return { id: "drive-file", size: String(PNG.length), mimeType: "image/png" };
    },
    mediaInfo: async () => ({ hasThumbnail: true, thumbnailLink: "t", width: 10, height: 10, durationMs: null }),
  } as unknown as GoogleDriveClient;

  const response = await handleBrandGroupFiles(finalizeRequest(), w.deps(() => drive));
  assertEquals(response.status, 200);
  assertEquals(await response.json(), { ok: true, file_id: FILE_ID, message_id: MESSAGE_ID });
  assertEquals(uploads, ["host-uploads"]);
  assert(!w.storageOps.some((op) => op.includes("host-library")));
  assert(!w.names().includes("issue_4847_claim_brand_group_file_library"));
});

Deno.test("#4847 M31 provider 'drive' without Drive credentials answers 503 SERVICE_NOT_READY before any claim", async () => {
  const w = world({ issue_4847_brand_group_provider: () => ({ data: "drive", error: null }) });
  const response = await handleBrandGroupFiles(finalizeRequest(), w.deps());
  assertEquals(response.status, 503);
  assertEquals((await response.json() as { code: string }).code, "SERVICE_NOT_READY");
  assertEquals(w.names(), ["issue_4847_brand_group_provider"]);
});

Deno.test("#4847 M31 GET streams a library file from storage, no redirect, with its content type", async () => {
  const w = world(
    { issue_3720_authorize_brand_group_file: authorized() },
    { [`host-library/${LIBRARY_PATH}`]: new Blob([PNG], { type: "image/png" }) },
  );
  const response = await handleBrandGroupFiles(getRequest(), w.deps());
  assertEquals(response.status, 200);
  assertEquals(response.headers.get("Location"), null);
  assertEquals(response.headers.get("Content-Type"), "image/png");
  assertEquals(response.headers.get("Cache-Control"), "private, no-store");
  assertEquals(response.headers.get("Content-Disposition"), "inline; filename*=UTF-8''Harmattan%20Club%20flyer.png");
  assertEquals(response.headers.get("Access-Control-Allow-Origin"), "*");
  assertEquals(new Uint8Array(await response.arrayBuffer()), PNG);
  assertEquals(w.driveBuilds(), 0);

  const ranged = await handleBrandGroupFiles(getRequest(undefined, { Range: "bytes=2-5" }), w.deps());
  assertEquals(ranged.status, 206);
  assertEquals(ranged.headers.get("content-range"), `bytes 2-5/${PNG.length}`);
  assertEquals(new Uint8Array(await ranged.arrayBuffer()), PNG.slice(2, 6));
});

Deno.test("#4847 M31 a stored thumbnail streams and marks the chat thumbnail ready", async () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
  const w = world(
    {
      issue_3720_authorize_brand_group_file: authorized({ mime_type: "video/mp4", size_bytes: 50_000_000, thumb_path: THUMB_PATH }),
      issue_4847_brand_group_thumb_ready: () => ({ data: null, error: null }),
    },
    { [`host-library/${THUMB_PATH}`]: new Blob([jpeg], { type: "image/jpeg" }) },
  );
  const response = await handleBrandGroupFiles(getRequest("thumb"), w.deps());
  assertEquals(response.status, 200);
  assertEquals(response.headers.get("Content-Type"), "image/jpeg");
  assertEquals(response.headers.get("Cache-Control"), "private, max-age=86400");
  assertEquals(new Uint8Array(await response.arrayBuffer()), jpeg);
  assertEquals(w.calls.find((c) => c.name === "issue_4847_brand_group_thumb_ready")?.args, { p_file_id: FILE_ID });
  assertEquals(w.driveBuilds(), 0);
});

Deno.test("#4847 M31 a small picture without a thumbnail streams itself as the thumbnail", async () => {
  const w = world(
    { issue_3720_authorize_brand_group_file: authorized() },
    { [`host-library/${LIBRARY_PATH}`]: new Blob([PNG], { type: "image/png" }) },
  );
  const response = await handleBrandGroupFiles(getRequest("thumb"), w.deps());
  assertEquals(response.status, 200);
  assertEquals(response.headers.get("Content-Type"), "image/png");
  assertEquals(new Uint8Array(await response.arrayBuffer()), PNG);
  assert(!w.names().includes("issue_4847_brand_group_thumb_ready"));
});

Deno.test("#4847 M31 a large video without a thumbnail answers 404 THUMB_UNAVAILABLE", async () => {
  const w = world({
    issue_3720_authorize_brand_group_file: authorized({ mime_type: "video/mp4", size_bytes: 80_000_000 }),
  });
  const response = await handleBrandGroupFiles(getRequest("thumb"), w.deps());
  assertEquals(response.status, 404);
  assertEquals((await response.json() as { code: string }).code, "THUMB_UNAVAILABLE");
  assertEquals(w.storageOps, []);
});

Deno.test("#4847 M31 an archived library file answers 404 FILE_UNAVAILABLE for the file and its thumbnail", async () => {
  const w = world(
    { issue_3720_authorize_brand_group_file: authorized({ archived: true, thumb_path: THUMB_PATH }) },
    { [`host-library/${LIBRARY_PATH}`]: new Blob([PNG], { type: "image/png" }) },
  );
  for (const variant of [undefined, "thumb"]) {
    const response = await handleBrandGroupFiles(getRequest(variant), w.deps());
    assertEquals(response.status, 404);
    assertEquals((await response.json() as { code: string }).code, "FILE_UNAVAILABLE");
  }
  assertEquals(w.storageOps, []);
});

function provisionRequest(token: string): Request {
  return new Request("http://local/brand-group-files", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "provision_pending" }),
  });
}

Deno.test("#4847 provision_pending purges due library files with no Drive credentials", async () => {
  const ownedId = "48470000-0000-4000-8000-0000000000d1";
  const sharedId = "48470000-0000-4000-8000-0000000000d2";
  const opsId = "48470000-0000-4000-8000-0000000000d3";
  const w = world(
    {
      issue_3720_claim_stale_brand_group_file: () => ({ data: null, error: null }),
      host_library_purge_claim: () => ({
        data: [
          { id: ownedId, bucket: "host-library", paths: [LIBRARY_PATH, THUMB_PATH], thumb_bucket: "host-library", shared_bytes: false },
          { id: sharedId, bucket: "ops-work-files", paths: ["w/shared/file.pdf"], thumb_bucket: "host-library", shared_bytes: true },
          { id: opsId, bucket: "ops-work-files", paths: ["w/ops/clip.mp4", "b/x/y/thumb.jpg"], thumb_bucket: "host-library", shared_bytes: false },
        ],
        error: null,
      }),
      host_library_purge_done: (args) => ({ data: (args.p_ids as string[]).length, error: null }),
    },
    {
      [`host-library/${LIBRARY_PATH}`]: new Blob([PNG]),
      [`host-library/${THUMB_PATH}`]: new Blob([PNG]),
      "ops-work-files/w/shared/file.pdf": new Blob([PNG]),
      "ops-work-files/w/ops/clip.mp4": new Blob([PNG]),
      "host-library/b/x/y/thumb.jpg": new Blob([PNG]),
    },
  );
  const response = await handleBrandGroupFiles(provisionRequest(SERVICE_KEY), w.deps());
  assertEquals(response.status, 200);
  assertEquals(await response.json(), { ok: true, completed: 0, failed: 0, discarded: 0, purged: 3 });
  assertEquals(w.calls.find((c) => c.name === "host_library_purge_claim")?.args, { p_limit: 20 });
  assertEquals(w.calls.find((c) => c.name === "host_library_purge_done")?.args, { p_ids: [ownedId, sharedId, opsId] });
  assertEquals([...w.store.keys()], ["ops-work-files/w/shared/file.pdf"]);
  assert(w.storageOps.includes("remove:ops-work-files/w/ops/clip.mp4"));
  assert(w.storageOps.includes("remove:host-library/b/x/y/thumb.jpg"));
  assert(!w.names().includes("issue_3720_claim_drive_binding"));
});

Deno.test("#4847 provision_pending survives a purge sweep failure", async () => {
  const w = world({
    issue_3720_claim_stale_brand_group_file: () => ({ data: null, error: null }),
    host_library_purge_claim: () => ({ data: null, error: { message: "boom" } }),
  });
  const response = await handleBrandGroupFiles(provisionRequest(SERVICE_KEY), w.deps());
  assertEquals(response.status, 200);
  assertEquals(await response.json(), { ok: true, completed: 0, failed: 0, discarded: 0, purged: 0 });
});

Deno.test("#4847 provision_pending refuses anyone but the service role", async () => {
  const w = world({});
  const response = await handleBrandGroupFiles(provisionRequest("user-token"), w.deps());
  assertEquals(response.status, 403);
  assertEquals((await response.json() as { code: string }).code, "FORBIDDEN");
  assertEquals(w.calls.length, 0);
});
