/**
 * #4847 B3 — the host's upload page (spec Part 3 § T, design screen 19), host.usemingla.com/u/<code>.
 *
 * Web only: rendered by `app/u/[code].web.tsx`. NO sign-in and NO useAuth: the 12-character code in the path is the
 * only key (host-setup-upload looks up its sha256). Upload only: the page shows the business name, the first name of
 * the person at Mingla who asked, and their note. It never lists files (not even the ones sent before), so a link that
 * was passed on shows nothing.
 *
 * States: empty (one big "Choose photos or files" button; a drop zone on a computer), sending (a row per file with
 * its own thumbnail made on the phone, size, progress and Retry), done ("Sent. Sam has your 6 files." and Send more),
 * closed (a stopped or expired link: one calm line). Refusals (type, size) show on the file's row, never as a dialog.
 * Same limits as the host library: pictures 15 MB, documents and audio 25 MB, videos 100 MB.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";

import { color } from "../../constants/designSystem";
import { ScrollView } from "../../wrappers/SmartScrollView";

// ─────────────────────────────── the server's view ───────────────────────────────

export type UploadView = {
  version: "upload"; business: string; asker_first_name: string | null; note: string | null; expires_at: string;
  limits?: { image: number; video: number; audio: number; document: number };
};
export type Row = {
  key: string; name: string; size: number; mime: string; preview: string | null;
  state: "waiting" | "sending" | "sent" | "failed" | "refused"; progress: number; message: string | null;
};
type Load = { state: "loading" } | { state: "ready" } | { state: "closed" } | { state: "invalid" } | { state: "error"; message: string };

export const WORDS = {
  title: "Send files to Mingla",
  asked: (business: string, asker: string | null) => `For ${business} · ${asker ?? "Mingla"} asked:`,
  forBusiness: (business: string) => `For ${business}`,
  choose: "Choose photos or files",
  limits: "Photos up to 15 MB · documents 25 MB · videos 100 MB",
  keepOpen: "Keep this page open until it says Sent.",
  sending: (n: number) => `Sending ${n} ${n === 1 ? "file" : "files"}`,
  sent: "Sent.",
  sentBody: (asker: string | null, n: number) => `${asker ?? "Mingla"} has your ${n} ${n === 1 ? "file" : "files"}.`,
  more: "Send more",
  closed: "This link is closed",
  closedBody: (asker: string | null) => `Ask ${asker ?? "us"} at Mingla for a new one.`,
  invalid: "This link is not valid",
  unreachable: "We couldn’t reach Mingla. Check your connection and try again.",
  leave: "Some files are still sending. If you leave, they stop.",
  drop: "or drop them here",
};

const MB = 1024 * 1024;
const EXT_MIME: Record<string, string> = {
  heic: "image/heic", heif: "image/heif", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mp3: "audio/mpeg", m4a: "audio/x-m4a", wav: "audio/wav", pdf: "application/pdf",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain", csv: "text/csv", key: "application/vnd.apple.keynote", numbers: "application/vnd.apple.numbers", pages: "application/vnd.apple.pages",
};
const TAKES = new Set(Object.values(EXT_MIME));
export const ACCEPT = "image/*,video/mp4,video/quicktime,video/webm,audio/*,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.key,.numbers,.pages";

export function mimeOf(file: { name: string; type: string }): string {
  const t = (file.type || "").toLowerCase().split(";")[0].trim();
  if (TAKES.has(t)) return t;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return EXT_MIME[ext] ?? t ?? "application/octet-stream";
}

export function sizeWords(bytes: number): string {
  if (bytes >= MB) return `${(bytes / MB).toFixed(bytes >= 10 * MB ? 0 : 1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** The check before a file is sent (the server checks again). Null when it can go. */
export function fileProblem(mime: string, size: number): string | null {
  if (!TAKES.has(mime)) return "This type can’t be sent. Send a photo, a video, a PDF or an Office file.";
  if (size < 1) return "This file is empty.";
  if (mime.startsWith("image/") && size > 15 * MB) return `Too big · ${sizeWords(size)} · photos up to 15 MB`;
  if (mime.startsWith("video/") && size > 100 * MB) return `Too big · ${sizeWords(size)} · videos up to 100 MB`;
  if (!mime.startsWith("image/") && !mime.startsWith("video/") && size > 25 * MB) return `Too big · ${sizeWords(size)} · files up to 25 MB`;
  return null;
}

// ─────────────────────────────── server calls ───────────────────────────────

const BASE = (process.env.EXPO_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
const ANON = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? "";
const FN = `${BASE}/functions/v1/host-setup-upload`;
const HEADERS = { apikey: ANON, authorization: `Bearer ${ANON}`, "content-type": "application/json" };
type Answer = { status: number; json: Record<string, unknown> };

async function getView(code: string): Promise<Answer> {
  const res = await fetch(`${FN}?drop=${encodeURIComponent(code)}`, { headers: HEADERS });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}
async function post(code: string, body: Record<string, unknown>): Promise<Answer> {
  const res = await fetch(FN, { method: "POST", headers: HEADERS, body: JSON.stringify({ drop: code, ...body }) });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

/** PUT with progress (XMLHttpRequest reports upload progress; fetch does not). */
function putWithProgress(url: string, mime: string, body: Blob, onProgress: (p: number) => void): Promise<boolean> {
  return new Promise((done) => {
    if (typeof XMLHttpRequest === "undefined") {
      fetch(url, { method: "PUT", headers: { "content-type": mime }, body }).then((r) => done(r.ok), () => done(false));
      return;
    }
    const x = new XMLHttpRequest();
    x.open("PUT", url);
    x.setRequestHeader("content-type", mime);
    x.upload.onprogress = (e) => { if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total); };
    x.onload = () => done(x.status >= 200 && x.status < 300);
    x.onerror = () => done(false);
    x.onabort = () => done(false);
    x.send(body);
  });
}

/** A ≈320 px JPEG made on the phone (pictures only; null when the browser can't read it, e.g. HEIC). */
async function makeThumb(file: File): Promise<Blob | null> {
  if (!mimeOf(file).startsWith("image/") || typeof document === "undefined") return null;
  try {
    let src: CanvasImageSource; let w: number; let h: number;
    if (typeof createImageBitmap === "function") {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
      src = bmp; w = bmp.width; h = bmp.height;
    } else {
      const url = URL.createObjectURL(file);
      const img = await new Promise<HTMLImageElement>((ok, bad) => { const i = new window.Image(); i.onload = () => ok(i); i.onerror = bad; i.src = url; });
      URL.revokeObjectURL(url);
      src = img; w = img.naturalWidth; h = img.naturalHeight;
    }
    if (!w || !h) return null;
    const k = Math.min(1, 320 / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * k)); canvas.height = Math.max(1, Math.round(h * k));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob | null>((ok) => canvas.toBlob((b) => ok(b), "image/jpeg", 0.8));
  } catch {
    return null;
  }
}

const newBatch = (): string => {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const h = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  return `${h(8)}-${h(4)}-4${h(3)}-a${h(3)}-${h(12)}`;
};

// ─────────────────────────────── the page (state) ───────────────────────────────

export function UploadLinkPage({ code }: { code: string | null }): React.ReactElement {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [view, setView] = useState<UploadView | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [sentCount, setSentCount] = useState<number | null>(null);
  const files = useRef<Record<string, File>>({});
  const batch = useRef<string>(newBatch());
  const picker = useRef<HTMLInputElement | null>(null);
  const seq = useRef(0);
  /** Each row's state, kept in step at once (the rendered rows lag a render behind). */
  const states = useRef<Record<string, Row["state"]>>({});

  const patch = useCallback((key: string, p: Partial<Row>): void => {
    if (p.state) states.current[key] = p.state;
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));
  }, []);

  const closedFrom = useCallback((r: Answer): boolean => {
    if (r.status === 410) { setLoad({ state: "closed" }); return true; }
    if (r.status === 404 && r.json.code === "not_found" && !r.json.file_id) { setLoad({ state: "invalid" }); return true; }
    return false;
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    if (!code) { setLoad({ state: "invalid" }); return; }
    try {
      const r = await getView(code);
      if (closedFrom(r)) return;
      if (r.status !== 200 || r.json.version !== "upload") {
        setLoad({ state: "error", message: String(r.json.message ?? "Something went wrong on our side. Try again in a minute.") });
        return;
      }
      const { ok: _ok, ...rest } = r.json; void _ok;
      setView(rest as unknown as UploadView);
      setLoad({ state: "ready" });
    } catch {
      setLoad({ state: "error", message: WORDS.unreachable });
    }
  }, [code, closedFrom]);

  useEffect(() => { void refresh(); }, [refresh]);

  const sendOne = useCallback(async (key: string): Promise<boolean> => {
    const file = files.current[key];
    if (!code || !file) return false;
    const mime = mimeOf(file);
    patch(key, { state: "sending", progress: 0.02, message: null });
    try {
      const thumb = await makeThumb(file);
      const start = await post(code, { action: "file", name: file.name, mime, size: file.size, thumb: thumb !== null, batch: batch.current });
      if (closedFrom(start)) return false;
      if (start.status !== 200) {
        patch(key, { state: start.status === 400 ? "refused" : "failed", message: String(start.json.message ?? "This file can’t be sent.") });
        return false;
      }
      const ok = await putWithProgress(String(start.json.upload_url), mime, file, (p) => patch(key, { progress: Math.max(0.02, Math.min(0.97, p)) }));
      if (!ok) { patch(key, { state: "failed", message: "The upload stopped." }); return false; }
      if (thumb && typeof start.json.thumb_upload_url === "string") {
        await fetch(start.json.thumb_upload_url, { method: "PUT", headers: { "content-type": "image/jpeg" }, body: thumb }).catch(() => undefined);
      }
      const fin = await post(code, { action: "file_done", file_id: start.json.file_id, batch: batch.current });
      if (closedFrom(fin)) return false;
      if (fin.status !== 200) { patch(key, { state: "failed", message: String(fin.json.message ?? "The upload didn’t finish.") }); return false; }
      patch(key, { state: "sent", progress: 1, message: null });
      return true;
    } catch {
      patch(key, { state: "failed", message: "The upload stopped. Check your connection." });
      return false;
    }
  }, [code, patch, closedFrom]);

  /** Sends every waiting file one at a time, then (once nothing is sending) tells Mingla the batch is finished. */
  const running = useRef(false);
  const pump = useCallback(async (): Promise<void> => {
    if (running.current) return;
    running.current = true;
    try {
      for (;;) {
        const next = Object.keys(states.current).find((k) => states.current[k] === "waiting");
        if (!next) break;
        await sendOne(next);
      }
      const all = Object.values(states.current);
      const sent = all.filter((s) => s === "sent").length;
      if (sent > 0 && !all.some((s) => s === "sending" || s === "waiting") && code) {
        // One push per finished batch; files added after this go in a new batch (and a new push).
        const finished = batch.current;
        batch.current = newBatch();
        await post(code, { action: "sent", batch: finished }).catch(() => undefined);
        if (!all.some((s) => s === "failed")) setSentCount(sent);
      }
    } finally {
      running.current = false;
    }
  }, [sendOne, code]);

  useEffect(() => {
    if (rows.some((r) => r.state === "waiting") && !running.current) void pump();
  }, [rows, pump]);

  const add = useCallback((list: File[]): void => {
    if (list.length === 0) return;
    const fresh: Row[] = list.map((f) => {
      const key = `f${++seq.current}`;
      files.current[key] = f;
      const mime = mimeOf(f);
      const problem = fileProblem(mime, f.size);
      const preview = mime.startsWith("image/") && mime !== "image/heic" && mime !== "image/heif" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
        ? URL.createObjectURL(f) : null;
      states.current[key] = problem ? "refused" : "waiting";
      return { key, name: f.name, size: f.size, mime, preview, state: problem ? "refused" : "waiting", progress: 0, message: problem };
    });
    setSentCount(null);
    setRows((rs) => [...rs, ...fresh]);
  }, []);

  const retry = useCallback((key: string): void => { patch(key, { state: "waiting", progress: 0, message: null }); }, [patch]);
  const remove = useCallback((key: string): void => {
    setRows((rs) => rs.filter((r) => r.key !== key));
    delete files.current[key];
    delete states.current[key];
  }, []);
  const more = useCallback((): void => {
    batch.current = newBatch();
    files.current = {};
    states.current = {};
    setRows([]);
    setSentCount(null);
  }, []);

  // Leaving while files are sending warns first.
  const busy = rows.some((r) => r.state === "sending" || r.state === "waiting");
  useEffect(() => {
    if (!busy || typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const warn = (e: BeforeUnloadEvent): string => { e.preventDefault(); e.returnValue = WORDS.leave; return WORDS.leave; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  if (load.state === "closed") return <UploadMessage title={WORDS.closed} body={WORDS.closedBody(view?.asker_first_name ?? null)} />;
  if (load.state === "invalid") return <UploadMessage title={WORDS.invalid} body={null} />;
  if (load.state === "error") return <UploadMessage title={load.message} body={null} onRetry={() => { setLoad({ state: "loading" }); void refresh(); }} />;
  if (load.state === "loading" || !view) return <UploadMessage title={null} body={null} />;
  return (
    <UploadBody view={view} rows={rows} sentCount={sentCount} picker={picker} onFiles={add} onRetry={retry} onRemove={remove} onMore={more}
      onChoose={() => picker.current?.click()} />
  );
}

// ─────────────────────────────── screens (pure, so tests can render them) ───────────────────────────────

function Mark(): React.ReactElement {
  return <View style={styles.mark} accessibilityLabel="Mingla" accessibilityRole="image"><Text style={styles.markText}>M</Text></View>;
}

export function UploadMessage({ title, body, onRetry }: { title: string | null; body: string | null; onRetry?: () => void }): React.ReactElement {
  return (
    <View style={styles.full}>
      <View style={[styles.col, styles.pad]}>
        <Mark />
        {title === null ? <ActivityIndicator color={color.ink} accessibilityLabel="Loading" />
          : <Text style={styles.title} accessibilityRole="header" testID="upload-message">{title}</Text>}
        {body ? <Text style={styles.body} testID="upload-message-body">{body}</Text> : null}
        {onRetry ? <Btn label="Try again" onPress={onRetry} /> : null}
      </View>
    </View>
  );
}

function Btn({ label, onPress, solid, testID, big }: { label: string; onPress: () => void; solid?: boolean; testID?: string; big?: boolean }): React.ReactElement {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} testID={testID}
      style={({ pressed }) => [styles.btn, solid ? styles.btnSolid : null, big ? styles.btnBig : null, pressed ? (solid ? styles.btnSolidPressed : styles.btnPressed) : null]}>
      <Text numberOfLines={1} style={[styles.btnText, solid ? styles.btnTextSolid : null]}>{label}</Text>
    </Pressable>
  );
}

export type UploadBodyProps = {
  view: UploadView; rows: Row[]; sentCount: number | null;
  picker?: React.MutableRefObject<HTMLInputElement | null>;
  onFiles: (files: File[]) => void; onChoose: () => void; onRetry: (key: string) => void; onRemove: (key: string) => void; onMore: () => void;
};

export function UploadBody(p: UploadBodyProps): React.ReactElement {
  const { view, rows } = p;
  const [over, setOver] = useState(false);
  const sending = rows.filter((r) => r.state !== "refused");
  const active = rows.some((r) => r.state === "sending" || r.state === "waiting");
  const input = React.createElement("input", {
    ref: p.picker, type: "file", multiple: true, accept: ACCEPT, hidden: true, "data-testid": "upload-file", "aria-hidden": true, tabIndex: -1,
    onChange: (e: { target: HTMLInputElement }) => {
      const list = Array.from(e.target.files ?? []);
      e.target.value = "";
      if (list.length > 0) p.onFiles(list);
    },
  });
  const head = (
    <View style={styles.head}>
      <Mark />
      <Text style={styles.title} accessibilityRole="header" aria-level={1}>{WORDS.title}</Text>
      {view.note ? (
        <>
          <Text style={styles.muted} testID="upload-asked">{WORDS.asked(view.business, view.asker_first_name)}</Text>
          <View style={styles.quote}><Text style={styles.quoteText} testID="upload-note">{view.note}</Text></View>
        </>
      ) : <Text style={styles.muted} testID="upload-asked">{WORDS.forBusiness(view.business)}</Text>}
    </View>
  );
  if (p.sentCount !== null && !active) {
    return (
      <ScrollView style={styles.full} contentContainerStyle={styles.pad}>
        <View style={styles.col}>
          {head}
          <View style={styles.doneBox} testID="upload-done">
            <Text style={styles.doneTick} accessibilityElementsHidden importantForAccessibility="no">✓</Text>
            <Text style={styles.title} accessibilityRole="header">{WORDS.sent}</Text>
            <Text style={styles.body} aria-live="polite">{WORDS.sentBody(view.asker_first_name, p.sentCount)}</Text>
            <Btn label={WORDS.more} onPress={p.onMore} testID="upload-more" />
          </View>
        </View>
      </ScrollView>
    );
  }
  const zone = React.createElement("div", {
    "data-testid": "upload-drop",
    onDragOver: (e: { preventDefault: () => void }) => { e.preventDefault(); setOver(true); },
    onDragLeave: () => setOver(false),
    onDrop: (e: { preventDefault: () => void; dataTransfer?: { files?: FileList } }) => {
      e.preventDefault(); setOver(false);
      const list = Array.from(e.dataTransfer?.files ?? []);
      if (list.length > 0) p.onFiles(list);
    },
    style: { borderRadius: 14, border: `1.5px dashed ${over ? INK : LINE}`, padding: 16, display: "flex", flexDirection: "column", alignItems: "stretch", gap: 8, background: over ? color.paperEnd : "transparent" },
  },
    <Btn label={WORDS.choose} onPress={p.onChoose} solid big testID="upload-choose" />,
    <Text style={[styles.muted, styles.center]} key="limits">{WORDS.limits}</Text>,
  );
  return (
    <ScrollView style={styles.full} contentContainerStyle={styles.pad}>
      <View style={styles.col}>
        {head}
        {rows.length === 0 ? zone : (
          <View style={styles.list}>
            <Text style={styles.strong} aria-live="polite">{WORDS.sending(sending.length)}</Text>
            {rows.map((r) => <FileLine key={r.key} row={r} onRetry={p.onRetry} onRemove={p.onRemove} />)}
            {active ? <Text style={styles.muted} testID="upload-keep-open">{WORDS.keepOpen}</Text> : null}
            {!active ? <Btn label={WORDS.choose} onPress={p.onChoose} testID="upload-choose-more" /> : null}
          </View>
        )}
        {input}
      </View>
    </ScrollView>
  );
}

function FileLine({ row, onRetry, onRemove }: { row: Row; onRetry: (k: string) => void; onRemove: (k: string) => void }): React.ReactElement {
  const pct = Math.round(row.progress * 100);
  const status = row.state === "sent" ? `Sent · ${sizeWords(row.size)}`
    : row.state === "sending" ? `${pct}% · ${sizeWords(row.size)}`
      : row.state === "waiting" ? `Waiting · ${sizeWords(row.size)}`
        : row.message ?? "Not sent";
  return (
    <View style={styles.row} testID={`upload-row-${row.key}`}>
      {row.preview
        ? React.createElement("img", { src: row.preview, alt: "", style: thumbCss })
        : <View style={[styles.thumb, styles.tile]}><Text style={styles.tileKind}>{(row.name.split(".").pop() ?? "").slice(0, 4).toUpperCase()}</Text></View>}
      <View style={styles.minw}>
        <Text numberOfLines={1} style={styles.rowName}>{row.name}</Text>
        <Text numberOfLines={2} style={[styles.rowStatus, row.state === "failed" || row.state === "refused" ? styles.err : null]} testID={`upload-status-${row.key}`}>{status}</Text>
        {row.state === "sending" || row.state === "waiting" ? (
          <View style={styles.bar} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${row.name} progress`}>
            <View style={[styles.barFill, { width: `${pct}%` }]} />
          </View>
        ) : null}
      </View>
      {row.state === "sent" ? <Text style={styles.tick} accessibilityLabel="Sent">✓</Text> : null}
      {row.state === "failed" ? <LinkBtn label="Retry" onPress={() => onRetry(row.key)} /> : null}
      {row.state === "refused" ? <LinkBtn label="Remove" onPress={() => onRemove(row.key)} /> : null}
    </View>
  );
}

function LinkBtn({ label, onPress }: { label: string; onPress: () => void }): React.ReactElement {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={styles.linkBtn}>
      <Text style={styles.linkText}>{label}</Text>
    </Pressable>
  );
}

const INK = color.ink;
const MUTED = color.text4; // graphite 700 on paper
const LINE = color.controlOutline;
const thumbCss = { width: 48, height: 48, borderRadius: 8, objectFit: "cover", display: "block", background: color.paperEnd, flexShrink: 0 } as const;

const styles = StyleSheet.create({
  full: { flex: 1, minHeight: "100%", backgroundColor: color.paper },
  pad: { flexGrow: 1, alignItems: "center", paddingHorizontal: 16, paddingTop: 24, paddingBottom: 40 },
  col: { width: "100%", maxWidth: 520, gap: 16 },
  head: { gap: 8 },
  mark: { width: 32, height: 32, borderRadius: 8, backgroundColor: color.accent, alignItems: "center", justifyContent: "center" },
  markText: { color: INK, fontWeight: "800", fontSize: 16 },
  title: { fontFamily: "Instrument Serif, Georgia, serif", fontSize: 30, lineHeight: 34, color: INK, marginTop: 4 },
  body: { fontSize: 16, lineHeight: 23, color: INK },
  muted: { fontSize: 14, lineHeight: 20, color: MUTED },
  center: { textAlign: "center" },
  strong: { fontWeight: "700", color: INK, fontSize: 16 },
  quote: { borderLeftWidth: 3, borderLeftColor: INK, paddingLeft: 12, paddingVertical: 4 },
  quoteText: { fontSize: 17, lineHeight: 24, color: INK },
  list: { gap: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, borderBottomWidth: 1, borderBottomColor: color.lineOnPaper, paddingBottom: 10 },
  minw: { flex: 1, minWidth: 0, gap: 3 },
  rowName: { fontSize: 15, fontWeight: "600", color: INK },
  rowStatus: { fontSize: 13, color: MUTED },
  err: { color: color.danger },
  tick: { fontSize: 18, color: INK, fontWeight: "800", paddingHorizontal: 6 },
  thumb: { width: 48, height: 48, borderRadius: 8, backgroundColor: color.paperEnd },
  tile: { borderWidth: 1, borderColor: color.lineOnPaper, alignItems: "center", justifyContent: "center" },
  tileKind: { fontSize: 10, fontWeight: "800", color: MUTED, letterSpacing: 0.5 },
  bar: { height: 6, backgroundColor: color.paperEnd, borderRadius: 3, overflow: "hidden", marginTop: 2 },
  barFill: { height: "100%", backgroundColor: INK, borderRadius: 3 },
  linkBtn: { minHeight: 44, minWidth: 44, paddingHorizontal: 4, alignItems: "center", justifyContent: "center" },
  linkText: { fontSize: 14, fontWeight: "700", color: INK, textDecorationLine: "underline" },
  btn: { minHeight: 44, minWidth: 64, borderWidth: 1.5, borderColor: INK, borderRadius: 10, paddingHorizontal: 16, alignItems: "center", justifyContent: "center", backgroundColor: color.paper, alignSelf: "flex-start" },
  btnBig: { minHeight: 56, alignSelf: "stretch", borderRadius: 12 },
  btnSolid: { backgroundColor: INK },
  btnPressed: { backgroundColor: color.paperPressed },
  btnSolidPressed: { opacity: 0.85 },
  btnText: { fontWeight: "700", fontSize: 16, color: INK },
  btnTextSolid: { color: color.paper },
  doneBox: { alignItems: "flex-start", gap: 12, marginTop: 8 },
  doneTick: { width: 52, height: 52, borderRadius: 26, backgroundColor: INK, color: color.paper, fontSize: 26, textAlign: "center", lineHeight: 52, overflow: "hidden" },
});
