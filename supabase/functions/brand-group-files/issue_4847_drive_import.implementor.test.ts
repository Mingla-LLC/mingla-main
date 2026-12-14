// #4847 B3 (M37) — the Drive import: the dry run reads Drive and writes only the review batch; the copy reads Drive,
// stores in host-library and never writes to Drive; the reader's token is drive.readonly.
import {
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { DRIVE_READONLY_SCOPE, GoogleDriveClient } from "./drive.ts";
import { importCopy, type ImportDrive, importScan } from "./driveImport.ts";

type Call = { name: string; args: Record<string, unknown> };
const FOLDER = "application/vnd.google-apps.folder";

function fakeDrive(): ImportDrive & { reads: string[] } {
  const tree: Record<
    string,
    { id: string; name: string; mimeType: string; size?: string }[]
  > = {
    ROOT: [
      { id: "F_lantern", name: "Lantern Room", mimeType: FOLDER },
      {
        id: "F_loose",
        name: "loose.pdf",
        mimeType: "application/pdf",
        size: "10",
      },
      { id: "F_harm", name: "Harmattan Club", mimeType: FOLDER },
    ],
    F_lantern: [
      { id: "D_logo", name: "logo.png", mimeType: "image/png", size: "4" },
      { id: "F_media", name: "Media packet", mimeType: FOLDER },
      { id: "F_contracts", name: "Contracts", mimeType: FOLDER },
    ],
    F_media: [{
      id: "D_photo",
      name: "room.jpg",
      mimeType: "image/jpeg",
      size: "5",
    }],
    F_contracts: [{
      id: "D_signed",
      name: "Signed.pdf",
      mimeType: "application/pdf",
      size: "3",
    }],
    F_harm: [],
  };
  const reads: string[] = [];
  return {
    hostDetailsFolderId: "ROOT",
    reads,
    listChildren: (id: string) => {
      reads.push(`list:${id}`);
      return Promise.resolve((tree[id] ?? []) as never);
    },
    dataRoomContent: (f) => {
      reads.push(`read:${f.id}`);
      return Promise.resolve(
        new Response(f.id === "D_bad" ? null : "BYTES", {
          status: f.id === "D_bad" ? 404 : 200,
        }),
      );
    },
  };
}

Deno.test("scan: one folder_put per host folder with every file and its subfolder path; loose files are ignored", async () => {
  const calls: Call[] = [];
  const drive = fakeDrive();
  const out = await importScan({
    drive,
    upload: () => Promise.resolve(true),
    rpc: (name, args) => {
      calls.push({ name, args });
      return Promise.resolve({
        data: name === "host_library_import_run_start" ? "run-1" : {},
        error: null,
      });
    },
  }, "sam@usemingla.com");
  assertEquals(out, { run_id: "run-1", folders: 2, files: 3 });
  const puts = calls.filter((c) => c.name === "host_library_import_folder_put");
  assertEquals(puts.length, 2);
  const lantern = puts[0].args.p_folder as {
    name: string;
    files: { drive_id: string; subpath: string }[];
  };
  assertEquals(lantern.name, "Lantern Room");
  assertEquals(lantern.files.map((f) => `${f.drive_id}@${f.subpath}`), [
    "D_logo@",
    "D_photo@Media packet",
    "D_signed@Contracts",
  ]);
  assertEquals(calls.at(-1)?.name, "host_library_import_run_finish");
  assertEquals(calls.at(-1)?.args.p_error, null);
  assertEquals(drive.reads.some((r) => r.startsWith("read:")), false);
});

Deno.test("scan: a Drive failure finishes the run as failed with the reason", async () => {
  const calls: Call[] = [];
  const drive = fakeDrive();
  drive.listChildren = () => Promise.reject(new Error("DRIVE_FORBIDDEN"));
  let thrown = "";
  try {
    await importScan({
      drive,
      upload: () => Promise.resolve(true),
      rpc: (name, args) => {
        calls.push({ name, args });
        return Promise.resolve({ data: "run-2", error: null });
      },
    }, "sam@usemingla.com");
  } catch (e) {
    thrown = (e as Error).message;
  }
  assertEquals(thrown, "DRIVE_FORBIDDEN");
  assertStringIncludes(String(calls.at(-1)?.args.p_error), "DRIVE_FORBIDDEN");
});

Deno.test("copy: each claimed file is read from Drive, stored at the path the database names, and marked done; chat files too", async () => {
  const calls: Call[] = [];
  const stored: string[] = [];
  const drive = fakeDrive();
  const out = await importCopy({
    drive,
    upload: (b, p, blob, t) => {
      stored.push(`${b}/${p}:${blob.size}:${t}`);
      return Promise.resolve(true);
    },
    rpc: (name, args) => {
      calls.push({ name, args });
      if (name === "host_library_import_copy_claim") {
        return Promise.resolve({
          data: {
            files: [
              {
                id: "i1",
                drive_id: "D_logo",
                name: "logo.png",
                mime: "image/png",
                export_mime: null,
                size_bytes: 4,
              },
              {
                id: "i2",
                drive_id: "D_doc",
                name: "Notes",
                mime: "application/vnd.google-apps.document",
                export_mime: "application/pdf",
                size_bytes: null,
              },
              {
                id: "i3",
                drive_id: "D_bad",
                name: "gone.jpg",
                mime: "image/jpeg",
                export_mime: null,
                size_bytes: 9,
              },
            ],
            chat: [{
              id: "c1",
              drive_id: "D_chat",
              name: "teaser.mp4",
              mime: "video/mp4",
              size_bytes: 5,
            }],
          },
          error: null,
        });
      }
      if (name === "host_library_import_file_prepare") {
        return Promise.resolve({
          data: {
            bucket: "host-library",
            path: `r/x/${args.p_file}/source`,
            done: false,
          },
          error: null,
        });
      }
      if (name === "host_library_import_chat_prepare") {
        return Promise.resolve({
          data: { bucket: "host-library", path: "b/y/c1/source" },
          error: null,
        });
      }
      if (name === "host_library_import_file_done") {
        return Promise.resolve({
          data: { ok: args.p_ok === true },
          error: null,
        });
      }
      return Promise.resolve({ data: {}, error: null });
    },
  }, "folder-1");
  assertEquals([out.copied, out.failed, out.chat, out.more], [2, 1, 1, false]);
  assertEquals(stored, [
    "host-library/r/x/i1/source:5:image/png",
    "host-library/r/x/i2/source:5:application/pdf",
    "host-library/b/y/c1/source:5:video/mp4",
  ]);
  const prepDoc = calls.find((c) =>
    c.name === "host_library_import_file_prepare" && c.args.p_file === "i2"
  )!;
  assertEquals(prepDoc.args.p_mime, "application/pdf");
  const failed = calls.find((c) =>
    c.name === "host_library_import_file_done" && c.args.p_file === "i3"
  )!;
  assertEquals(failed.args.p_ok, false);
  assertEquals(calls.at(-1)?.name, "host_library_import_copy_done");
});

Deno.test("copy: past its time it stops and says there is more (nothing is marked done)", async () => {
  let t = 0;
  const calls: Call[] = [];
  const out = await importCopy({
    drive: fakeDrive(),
    now: () => (t += 60_000),
    upload: () => Promise.resolve(true),
    rpc: (name, args) => {
      calls.push({ name, args });
      if (name === "host_library_import_copy_claim") {
        return Promise.resolve({
          data: {
            files: [{
              id: "i1",
              drive_id: "D_logo",
              name: "a",
              mime: "image/png",
              export_mime: null,
              size_bytes: 1,
            }, {
              id: "i2",
              drive_id: "D_logo",
              name: "b",
              mime: "image/png",
              export_mime: null,
              size_bytes: 1,
            }],
            chat: [],
          },
          error: null,
        });
      }
      if (name === "host_library_import_file_prepare") {
        return Promise.resolve({
          data: { bucket: "host-library", path: "p", done: false },
          error: null,
        });
      }
      return Promise.resolve({ data: { ok: true }, error: null });
    },
  }, "folder-1");
  assertEquals(out.more, true);
  assertEquals(
    calls.some((c) => c.name === "host_library_import_copy_done"),
    false,
  );
});

Deno.test("copy: a folder nobody matched is refused before Drive is read", async () => {
  const drive = fakeDrive();
  let thrown = "";
  try {
    await importCopy({
      drive,
      upload: () => Promise.resolve(true),
      rpc: () =>
        Promise.resolve({
          data: null,
          error: {
            message: "not_matched: Match this folder to a host card first.",
          },
        }),
    }, "f");
  } catch (e) {
    thrown = (e as Error).message;
  }
  assertStringIncludes(thrown, "not_matched");
  assertEquals(drive.reads.length, 0);
});

Deno.test("the import's Drive token asks for drive.readonly only", async () => {
  const { privateKey } = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", privateKey),
  );
  const pem = `-----BEGIN PRIVATE KEY-----\n${
    btoa(String.fromCharCode(...pkcs8))
  }\n-----END PRIVATE KEY-----`;
  let scope = "";
  const fetcher = ((url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("oauth2")) {
      const assertion =
        new URLSearchParams(String(init?.body)).get("assertion") ?? "";
      const payload = JSON.parse(
        atob(assertion.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
      );
      scope = payload.scope;
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: "t", expires_in: 3600 })),
      );
    }
    return Promise.resolve(new Response(JSON.stringify({ files: [] })));
  }) as typeof fetch;
  const client = new GoogleDriveClient(
    {
      client_email: "sa@example.test",
      private_key: pem,
      shared_drive_id: "DRIVE0001",
      host_details_folder_id: "ROOT00001",
    },
    "DRIVE0001",
    "ROOT00001",
    fetcher,
    DRIVE_READONLY_SCOPE,
  );
  await client.listChildren("ROOT00001");
  assertEquals(scope, "https://www.googleapis.com/auth/drive.readonly");
});
