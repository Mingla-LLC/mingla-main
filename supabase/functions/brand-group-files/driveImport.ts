// #4847 B3 (M37) — importing hosts' files from the Mingla Shared Drive's "host details" folder into the host library.
//
// READ ONLY on Drive: the reader is built with the drive.readonly scope (GoogleDriveClient's 5th argument), so its
// token cannot write, move, rename or delete anything; and this module only lists folders and reads file bytes.
//
//   scan   the dry run: every folder directly under "host details" with all its files (down to 4 levels of
//          subfolders), one host_library_import_folder_put per folder; the database proposes a host card and records
//          the counts. Staff review the batch in Admin (Work › Library › Import from Drive) and match or skip.
//   copy   one folder a person matched: its files (never contracts) are downloaded from Drive, Google Docs, Sheets and
//          Slides as PDF, stored in host-library and become host_files rows (source drive_import); then the card's
//          brands' Brand group chat files still on Drive. It works for up to ~100 seconds a call and answers
//          { more: true } to be called again; the database keeps what is done, so a retry picks up the rest.
import type { DriveFile } from "./drive.ts";

export interface ImportDrive {
  hostDetailsFolderId: string;
  listChildren(folderId: string): Promise<DriveFile[]>;
  /** The file's bytes (a Google Doc, Sheet or Slides as PDF). */
  dataRoomContent(file: DriveFile): Promise<Response>;
}

type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message?: string } | null }>;
export interface ImportDeps {
  rpc: Rpc; // service role
  upload: (
    bucket: string,
    path: string,
    body: Blob,
    contentType: string,
  ) => Promise<boolean>;
  drive: ImportDrive;
  now?: () => number;
}

const FOLDER = "application/vnd.google-apps.folder";
const MAX_DEPTH = 4;
const MAX_FILES_PER_FOLDER = 3000;

interface FoundFile {
  drive_id: string;
  name: string;
  mime: string | null;
  size: string | null;
  modified: string | null;
  subpath: string;
}

async function walk(
  drive: ImportDrive,
  folderId: string,
  subpath: string,
  depth: number,
  out: FoundFile[],
): Promise<void> {
  if (out.length >= MAX_FILES_PER_FOLDER) return;
  for (const child of await drive.listChildren(folderId)) {
    if (out.length >= MAX_FILES_PER_FOLDER) return;
    if (child.mimeType === FOLDER) {
      if (depth < MAX_DEPTH) {
        await walk(
          drive,
          child.id,
          subpath ? `${subpath}/${child.name ?? ""}` : String(child.name ?? ""),
          depth + 1,
          out,
        );
      }
      continue;
    }
    out.push({
      drive_id: child.id,
      name: String(child.name ?? "file"),
      mime: child.mimeType ?? null,
      size: child.size ?? null,
      modified: child.modifiedTime ?? null,
      subpath,
    });
  }
}

/** The dry run. Writes only to the database (the review batch); reads Drive. */
export async function importScan(
  deps: ImportDeps,
  by: string,
): Promise<Record<string, unknown>> {
  const started = await deps.rpc("host_library_import_run_start", { p_by: by });
  if (started.error) {
    throw new Error(String(started.error.message ?? "IMPORT_BUSY"));
  }
  const run = String(started.data);
  let folders = 0;
  let files = 0;
  try {
    const top = await deps.drive.listChildren(deps.drive.hostDetailsFolderId);
    for (const folder of top) {
      if (folder.mimeType !== FOLDER) continue;
      const found: FoundFile[] = [];
      await walk(deps.drive, folder.id, "", 1, found);
      const put = await deps.rpc("host_library_import_folder_put", {
        p_run: run,
        p_folder: {
          drive_id: folder.id,
          name: folder.name ?? "Untitled folder",
          files: found,
        },
      });
      if (put.error) throw new Error("IMPORT_FOLDER_FAILED");
      folders += 1;
      files += found.length;
    }
    await deps.rpc("host_library_import_run_finish", {
      p_run: run,
      p_error: null,
    });
    return { run_id: run, folders, files };
  } catch (error) {
    const code = error instanceof Error ? error.message : "IMPORT_FAILED";
    await deps.rpc("host_library_import_run_finish", {
      p_run: run,
      p_error: `The dry run stopped: ${code}.`,
    });
    throw new Error(
      /^[A-Z][A-Z0-9_]{2,79}$/.test(code) ? code : "IMPORT_FAILED",
    );
  }
}

interface ClaimFile {
  id: string;
  drive_id: string;
  name: string;
  mime: string | null;
  export_mime: string | null;
  size_bytes: number | null;
}
interface ClaimChat {
  id: string;
  drive_id: string;
  name: string;
  mime: string | null;
  size_bytes: number | null;
}

/** Copy one matched folder (and its card's chat files on Drive). Reads Drive; writes host-library and the database. */
export async function importCopy(
  deps: ImportDeps,
  folderId: string,
): Promise<Record<string, unknown>> {
  const now = deps.now ?? Date.now;
  const deadline = now() + 100_000;
  const claim = await deps.rpc("host_library_import_copy_claim", {
    p_folder: folderId,
  });
  if (claim.error) {
    throw new Error(String(claim.error.message ?? "NOT_MATCHED"));
  }
  const c = claim.data as { files: ClaimFile[]; chat: ClaimChat[] };
  let copied = 0;
  let failed = 0;
  for (const f of c.files ?? []) {
    if (now() > deadline) return { more: true, copied, failed };
    try {
      const res = await deps.drive.dataRoomContent({
        id: f.drive_id,
        mimeType: f.mime ?? undefined,
      });
      if (!res.ok) throw new Error("DRIVE_READ_FAILED");
      const blob = await res.blob();
      const mime = f.export_mime ?? f.mime ?? "application/octet-stream";
      const prep = await deps.rpc("host_library_import_file_prepare", {
        p_file: f.id,
        p_mime: mime,
        p_size: blob.size,
      });
      if (prep.error) {
        await deps.rpc("host_library_import_file_done", {
          p_file: f.id,
          p_ok: false,
          p_error: String(prep.error.message ?? "refused").replace(
            /^[a-z_]+: /,
            "",
          ),
        });
        failed += 1;
        continue;
      }
      const p = prep.data as { bucket: string; path: string; done: boolean };
      if (!p.done && !(await deps.upload(p.bucket, p.path, blob, mime))) {
        throw new Error("STORAGE_FAILED");
      }
      const done = await deps.rpc("host_library_import_file_done", {
        p_file: f.id,
        p_ok: true,
      });
      if ((done.data as { ok?: boolean } | null)?.ok) copied += 1;
      else failed += 1;
    } catch (error) {
      failed += 1;
      await deps.rpc("host_library_import_file_done", {
        p_file: f.id,
        p_ok: false,
        p_error: error instanceof Error ? error.message : "The copy failed.",
      });
    }
  }
  let chat = 0;
  for (const g of c.chat ?? []) {
    if (now() > deadline) return { more: true, copied, failed, chat };
    try {
      const prep = await deps.rpc("host_library_import_chat_prepare", {
        p_chat: g.id,
      });
      if (prep.error) continue;
      const p = prep.data as { bucket: string; path: string };
      const res = await deps.drive.dataRoomContent({
        id: g.drive_id,
        mimeType: g.mime ?? undefined,
      });
      if (!res.ok) throw new Error("DRIVE_READ_FAILED");
      const blob = await res.blob();
      if (
        !(await deps.upload(
          p.bucket,
          p.path,
          blob,
          g.mime ?? "application/octet-stream",
        ))
      ) throw new Error("STORAGE_FAILED");
      const done = await deps.rpc("host_library_import_chat_done", {
        p_chat: g.id,
      });
      if (!done.error) chat += 1;
    } catch {
      failed += 1;
    }
  }
  const fin = await deps.rpc("host_library_import_copy_done", {
    p_folder: folderId,
    p_chat: chat,
    p_error: null,
  });
  return { more: false, copied, failed, chat, folder: fin.data };
}
