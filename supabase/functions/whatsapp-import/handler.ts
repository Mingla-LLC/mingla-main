// #4847 E9 whatsapp-import — the phone's exported chats into Admin (S30.6, S39.8; SC-42).
// A signed-in teammate uploads one exported .txt (media files are counted from their placeholders;
// their bytes are not uploaded in this step). The number comes from the request, else from the
// export's file name; no number, or a number on no card, goes to Needs linking. The database adds
// each line once (thread, time, author and a hash of the text), so the same export twice adds nothing.
import { json } from "../_shared/outreachHttp.ts";
import { numberFromFileName, parseExport } from "./parser.ts";

export type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message?: string } | null }>;
export const MAX_EXPORT_CHARS = 5_000_000;

export interface ImportDeps {
  rpc: Rpc;
  userRpc: (authorization: string) => Rpc;
  ourNames: () => Promise<string[]>;
}

export async function handleImport(
  req: Request,
  deps: ImportDeps,
): Promise<Response> {
  if (req.method !== "POST") {
    return json(405, { ok: false, code: "method", message: "POST only." });
  }
  const auth = req.headers.get("authorization");
  if (!auth) {
    return json(401, { ok: false, code: "sign_in", message: "Sign in first." });
  }
  const me = await deps.userRpc(auth)("outreach_whoami", {});
  if (me.error) {
    return json(403, {
      ok: false,
      code: "forbidden",
      message: "Your account cannot use Hosts and creators.",
    });
  }
  let body: {
    file_name?: string;
    text?: string;
    number?: string;
    record_id?: string;
    day_first?: boolean;
  };
  try {
    body = await req.json();
  } catch {
    return json(400, { ok: false, code: "bad_json", message: "Send JSON." });
  }
  const name = String(body.file_name ?? "").slice(0, 200);
  const text = String(body.text ?? "");
  if (!name.toLowerCase().endsWith(".txt") || text.length < 1) {
    return json(400, {
      ok: false,
      code: "bad_file",
      message: "Upload the chat's exported .txt file.",
    });
  }
  if (text.length > MAX_EXPORT_CHARS) {
    return json(413, {
      ok: false,
      code: "too_big",
      message: "That export is too big. Export without media and try again.",
    });
  }
  const parsed = parseExport(text, { dayFirst: body.day_first !== false });
  if (parsed.lines.length === 0) {
    return json(422, {
      ok: false,
      code: "no_lines",
      message: "No messages were found in that file. Is it a WhatsApp export?",
    });
  }
  const ours = new Set((await deps.ourNames()).map((n) => n.toLowerCase()));
  const lines = parsed.lines.map((l) => ({
    ...l,
    ours: ours.has(l.author.toLowerCase()),
  }));
  const number =
    typeof body.number === "string" && /^\+\d{6,16}$/.test(body.number)
      ? body.number
      : numberFromFileName(name);
  const who = (me.data as { email: string }).email;
  const r = await deps.rpc("whatsapp_import_lines", {
    p_e164: number,
    p_file_name: name,
    p_lines: lines,
    p_actor: who,
    p_record: body.record_id ?? null,
  });
  if (r.error) {
    return json(500, {
      ok: false,
      code: "import_failed",
      message: "The import failed. Try again.",
    });
  }
  return json(200, {
    ok: true,
    ...(r.data as Record<string, unknown>),
    parsed: parsed.lines.length,
    skipped: parsed.skipped,
  });
}
