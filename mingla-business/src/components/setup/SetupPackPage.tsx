/**
 * #4847 B2 — the host's setup page, version 2 (spec Part 2 § M "Setup page").
 *
 * Web only: rendered by `app/s/[code].web.tsx` (host.usemingla.com/s/<code>) and by
 * `app/setup/[token].web.tsx` when the link answers `version: 2`. NO sign-in and NO useAuth:
 * the code in the path is the only key (host-setup-upload looks up its sha256). The page shows
 * nothing from the card except the business name and two first names (the host's, the owner's).
 *
 * The pack drives everything: sections (Your page, the first offering, Your team, Getting paid),
 * and each item's kind picks its input. Answers save as the host goes (typing waits 800 ms,
 * chips and toggles save at once); "Saved" shows after the server answers; the server's own
 * words show under the item when it refuses. Offline, unsent answers are kept on this phone
 * (localStorage, keyed by the code) and sent when the browser is back online.
 *
 * Dates are PICKED from the Mingla calendar (DateField, I-4523-DATES-ARE-PICKED); times are a
 * list to choose from. Bank details are never asked for: Getting paid points at the Host app.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import type { CalendarTokens } from "@mingla/calendar/types";

import { color } from "../../constants/designSystem";
import { ScrollView } from "../../wrappers/SmartScrollView";
import { DateField } from "../ui/DateField";

// ─────────────────────────────── the server's view (version 2) ───────────────────────────────

export type SetupKind =
  | "text" | "long_text" | "number" | "choice" | "multi" | "date" | "datetime" | "hours"
  | "rows" | "money" | "address" | "file" | "files" | "pointer";

export type SetupColumn = { key: string; label: string; kind?: "text" | "number" | "email" };
export type SetupOptions = {
  max_len?: number; format?: "email" | "phone"; min?: number; max?: number; choices?: string[];
  columns?: SetupColumn[]; add_label?: string; none_label?: string; note?: boolean;
  accept?: "image" | "image_video" | "any";
};
export type SetupFile = { id: string; name: string; kind: string; size_bytes: number; has_thumb: boolean };
export type SetupItem = {
  key: string; label: string; hint: string | null; example: string | null; kind: SetupKind;
  options: SetupOptions | null; required: boolean; done: boolean; skipped: boolean; value: unknown; files: SetupFile[];
};
export type SetupSection = { key: string; label: string; items: SetupItem[] };
export type SetupView = {
  version: 2; business: string; first_name: string | null; owner_first_name: string | null; pack: string;
  expires_at: string; finished: boolean; currency: string;
  counts: { done: number; total: number; needed_left: number; skipped: number };
  sections: SetupSection[]; thumbs?: Record<string, string>;
};

type Status = { state: "saving" | "saved" | "queued" | "uploading"; message?: string } | { state: "error"; message: string };
type Pending = { action: "answer"; item: string; value: unknown } | { action: "skip"; item: string; skip: boolean };
type Load =
  | { state: "loading" } | { state: "ready" } | { state: "expired" } | { state: "revoked" } | { state: "invalid" }
  | { state: "offline" } | { state: "error"; message: string };

// ─────────────────────────────── words ───────────────────────────────

export const WORDS = {
  bank: "Set this up in the Mingla Host app › Payouts. We never ask for bank details here.",
  barSaved: "Saved · you can come back to this link any time",
  offline: "You're offline. Your answers are kept on this phone and send when you're back.",
  revoked: "This link was replaced by a newer one. Use the newest link we sent you.",
  invalid: "This link is not valid",
  expired: (owner: string | null) => `This link has expired. Ask ${owner ?? "us"} for a new one.`,
  thanks: (first: string | null) => (first ? `Thanks, ${first}.` : "Thanks."),
  doneBody: "We have everything we need. We'll build your page and send it to you to check within 2 working days.",
  doneMore: "Set up payouts in Mingla Host › Payouts. We never ask for bank details here.",
  unreachable: "We couldn’t reach Mingla. Check your connection and try again.",
};

const MB = 1024 * 1024;
const LIMIT = { image: 15 * MB, video: 100 * MB, doc: 25 * MB };
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const DAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const times = (step: number): string[] => {
  const out: string[] = [];
  for (let m = 0; m < 24 * 60; m += step) out.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
  return out;
};
const TIMES_15 = times(15);
const TIMES_30 = times(30);

/** What one file item takes, in words, with its size limits (shown next to the item). */
export function acceptWords(accept: SetupOptions["accept"]): string {
  if (accept === "image") return "Pictures, up to 15 MB each";
  if (accept === "image_video") return "Pictures up to 15 MB, videos up to 100 MB";
  return "Pictures up to 15 MB, PDFs or Office files up to 25 MB";
}
const acceptAttr = (accept: SetupOptions["accept"]): string =>
  accept === "image" ? "image/*"
    : accept === "image_video" ? "image/*,video/mp4,video/quicktime"
      : "image/*,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx";

const EXT_MIME: Record<string, string> = {
  heic: "image/heic", heif: "image/heif", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif",
  mp4: "video/mp4", mov: "video/quicktime", pdf: "application/pdf",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
export function mimeOf(file: { name: string; type: string }): string {
  if (file.type) return file.type;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return EXT_MIME[ext] ?? "application/octet-stream";
}

/** The client-side check before an upload starts (the server checks again). Null when fine. */
export function fileProblem(accept: SetupOptions["accept"], mime: string, size: number): string | null {
  const isImage = mime.startsWith("image/");
  const isVideo = mime.startsWith("video/");
  if (accept === "image" && !isImage) return "Send a picture: JPEG, PNG, WebP, GIF or HEIC.";
  if (accept === "image_video" && !isImage && !isVideo) return "Send a picture or a video (MP4 or MOV).";
  if (size < 1) return "That file is empty.";
  if (isImage && size > LIMIT.image) return "That picture is too big. A picture can be up to 15 MB.";
  if (isVideo && size > LIMIT.video) return "That video is too big. A video can be up to 100 MB.";
  if (!isImage && !isVideo && size > LIMIT.doc) return "That file is too big. A file can be up to 25 MB.";
  return null;
}

/** Minutes left: about one a open item, at least one. */
export function minutesLeft(c: SetupView["counts"]): number {
  return Math.max(1, c.total - c.done - c.skipped);
}

const fileMax = (item: SetupItem): number => (item.kind === "file" ? 3 : item.options?.max ?? 20);
const fileMin = (item: SetupItem): number => (item.kind === "files" ? Math.max(1, item.options?.min ?? 1) : 1);

// ─────────────────────────────── server calls ───────────────────────────────

const BASE = (process.env.EXPO_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
const ANON = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? "";
const FN = `${BASE}/functions/v1/host-setup-upload`;
const HEADERS = { apikey: ANON, authorization: `Bearer ${ANON}`, "content-type": "application/json" };

type Answer = { status: number; json: Record<string, unknown> };
async function getView(code: string): Promise<Answer> {
  const res = await fetch(`${FN}?token=${encodeURIComponent(code)}`, { headers: HEADERS });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}
async function postAction(code: string, body: Record<string, unknown>): Promise<Answer> {
  const res = await fetch(FN, { method: "POST", headers: HEADERS, body: JSON.stringify({ token: code, v: 2, ...body }) });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

/** A ≈320 px JPEG made in the browser (pictures only; null when the browser can't read it, e.g. HEIC). */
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

const storeKey = (code: string): string => `mingla.setup.${code}`;
type Stored = { pending: Record<string, Pending>; view?: SetupView };
function readStore(code: string): Stored {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(storeKey(code)) : null;
    const s = raw ? (JSON.parse(raw) as Stored) : null;
    return s && typeof s === "object" && s.pending ? s : { pending: {} };
  } catch { return { pending: {} }; }
}
function writeStore(code: string, s: Stored): void {
  try { if (typeof localStorage !== "undefined") localStorage.setItem(storeKey(code), JSON.stringify(s)); } catch { /* private mode: memory only */ }
}
const isOnline = (): boolean => (typeof navigator === "undefined" ? true : navigator.onLine !== false);

// ─────────────────────────────── the page (state) ───────────────────────────────

export function SetupPackPage({ code, initialView }: { code: string | null; initialView?: SetupView | null }): React.ReactElement {
  const [load, setLoad] = useState<Load>(initialView ? { state: "ready" } : { state: "loading" });
  const [view, setView] = useState<SetupView | null>(initialView ?? null);
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [offline, setOffline] = useState(false);
  const [done, setDone] = useState(false);
  const [barNote, setBarNote] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const stored = useMemo(() => (code ? readStore(code) : { pending: {} }), [code]);
  const pending = useRef<Record<string, Pending>>({ ...stored.pending });
  const seq = useRef<Record<string, number>>({});
  const inflight = useRef<Set<string>>(new Set());
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const waitingFiles = useRef<{ item: SetupItem; file: File }[]>([]);
  const picker = useRef<HTMLInputElement | null>(null);
  const pickFor = useRef<SetupItem | null>(null);
  const viewRef = useRef<SetupView | null>(view);
  viewRef.current = view;

  const persist = useCallback((): void => {
    if (!code) return;
    const v = viewRef.current;
    writeStore(code, { pending: pending.current, view: v ? { ...v, thumbs: {} } : undefined });
  }, [code]);

  const applyView = useCallback((json: Record<string, unknown>): void => {
    if (json.version !== 2) return;
    const { ok: _ok, ...rest } = json;
    void _ok;
    viewRef.current = rest as unknown as SetupView;
    setView(rest as unknown as SetupView);
    setLoad({ state: "ready" });
    persist();
  }, [persist]);

  /** 410 / 404 from any call: the link is gone (the page switches to the words). */
  const gone = useCallback((r: Answer): boolean => {
    if (r.status === 410) { setLoad({ state: r.json.code === "revoked" ? "revoked" : "expired" }); return true; }
    if (r.status === 404) { setLoad({ state: "invalid" }); return true; }
    return false;
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    if (!code) { setLoad({ state: "invalid" }); return; }
    try {
      const r = await getView(code);
      if (gone(r)) return;
      if (r.status !== 200) { setLoad({ state: "error", message: String(r.json.message ?? "Something went wrong on our side. Try again in a minute.") }); return; }
      if (r.json.version !== 2) { setLoad({ state: "invalid" }); return; }
      applyView(r.json);
    } catch {
      if (stored.view) { setView(stored.view); viewRef.current = stored.view; setLoad({ state: "ready" }); setOffline(true); }
      else setLoad({ state: isOnline() ? "error" : "offline", message: WORDS.unreachable } as Load);
    }
  }, [code, gone, applyView, stored.view]);

  const flush = useCallback(async (key: string): Promise<void> => {
    const p = pending.current[key];
    if (!p || !code) return;
    if (inflight.current.has(key)) return; // the running send re-checks when it returns
    if (!isOnline()) { setOffline(true); setStatus((s) => ({ ...s, [p.item]: { state: "queued" } })); return; }
    const mine = seq.current[key] ?? 0;
    inflight.current.add(key);
    setStatus((s) => ({ ...s, [p.item]: { state: "saving" } }));
    try {
      const r = await postAction(code, p.action === "answer" ? { action: "answer", item: p.item, value: p.value } : { action: "skip", item: p.item, skip: p.skip });
      if (gone(r)) return;
      if (r.status === 200) {
        applyView(r.json);
        if ((seq.current[key] ?? 0) === mine) delete pending.current[key];
        setStatus((s) => ({ ...s, [p.item]: { state: "saved" } }));
      } else {
        if ((seq.current[key] ?? 0) === mine) delete pending.current[key];
        setStatus((s) => ({ ...s, [p.item]: { state: "error", message: String(r.json.message ?? "That wasn’t saved. Try again.") } }));
      }
      setOffline(false);
      persist();
    } catch {
      setOffline(true);
      setStatus((s) => ({ ...s, [p.item]: { state: "queued" } }));
      return;
    } finally {
      inflight.current.delete(key);
    }
    if (pending.current[key]) void flush(key);
  }, [code, gone, applyView, persist]);

  const queue = useCallback((key: string, p: Pending, delay: number): void => {
    pending.current[key] = p;
    seq.current[key] = (seq.current[key] ?? 0) + 1;
    persist();
    clearTimeout(timers.current[key]);
    if (delay > 0) {
      setStatus((s) => (s[p.item]?.state === "saving" ? s : { ...s, [p.item]: { state: "saving" } }));
      timers.current[key] = setTimeout(() => { void flush(key); }, delay);
    } else void flush(key);
  }, [flush, persist]);

  const onAnswer = useCallback((item: SetupItem, value: unknown, typing: boolean): void => {
    queue(item.key, { action: "answer", item: item.key, value }, typing ? 800 : 0);
  }, [queue]);
  const onSkip = useCallback((item: SetupItem, skip: boolean): void => {
    queue(`${item.key}#skip`, { action: "skip", item: item.key, skip }, 0);
  }, [queue]);

  const upload = useCallback(async (item: SetupItem, file: File): Promise<void> => {
    if (!code) return;
    const mime = mimeOf(file);
    const problem = fileProblem(item.options?.accept ?? "any", mime, file.size);
    if (problem) { setStatus((s) => ({ ...s, [item.key]: { state: "error", message: problem } })); return; }
    if (!isOnline()) { waitingFiles.current.push({ item, file }); setOffline(true); setStatus((s) => ({ ...s, [item.key]: { state: "queued", message: `${file.name} waits until you're back online.` } })); return; }
    setStatus((s) => ({ ...s, [item.key]: { state: "uploading", message: `Adding ${file.name}…` } }));
    try {
      const thumb = await makeThumb(file);
      const start = await postAction(code, { action: "file", item: item.key, name: file.name, mime, size: file.size, thumb: thumb !== null });
      if (gone(start)) return;
      if (start.status !== 200) { setStatus((s) => ({ ...s, [item.key]: { state: "error", message: String(start.json.message ?? "That file can’t be added.") } })); return; }
      const put = await fetch(String(start.json.upload_url), { method: "PUT", headers: { "content-type": mime }, body: file });
      if (!put.ok) { setStatus((s) => ({ ...s, [item.key]: { state: "error", message: "The upload stopped. Try again." } })); return; }
      if (thumb && typeof start.json.thumb_upload_url === "string") {
        await fetch(start.json.thumb_upload_url, { method: "PUT", headers: { "content-type": "image/jpeg" }, body: thumb }).catch(() => undefined);
      }
      const fin = await postAction(code, { action: "file_done", item: item.key, file_id: start.json.file_id });
      if (gone(fin)) return;
      if (fin.status !== 200) { setStatus((s) => ({ ...s, [item.key]: { state: "error", message: String(fin.json.message ?? "The upload didn’t finish. Try again.") } })); return; }
      applyView(fin.json);
      setStatus((s) => ({ ...s, [item.key]: { state: "saved" } }));
    } catch {
      waitingFiles.current.push({ item, file });
      setOffline(true);
      setStatus((s) => ({ ...s, [item.key]: { state: "queued", message: `${file.name} waits until you're back online.` } }));
    }
  }, [code, gone, applyView]);

  const onRemoveFile = useCallback(async (item: SetupItem, file: SetupFile): Promise<void> => {
    if (!code) return;
    setStatus((s) => ({ ...s, [item.key]: { state: "saving" } }));
    try {
      const r = await postAction(code, { action: "file_remove", item: item.key, file_id: file.id });
      if (gone(r)) return;
      if (r.status !== 200) { setStatus((s) => ({ ...s, [item.key]: { state: "error", message: String(r.json.message ?? "That file wasn’t removed. Try again.") } })); return; }
      applyView(r.json);
      setStatus((s) => ({ ...s, [item.key]: { state: "saved" } }));
    } catch {
      setOffline(true);
      setStatus((s) => ({ ...s, [item.key]: { state: "error", message: WORDS.unreachable } }));
    }
  }, [code, gone, applyView]);

  const onPick = useCallback((item: SetupItem): void => {
    pickFor.current = item;
    const el = picker.current;
    if (!el) return;
    el.accept = acceptAttr(item.options?.accept ?? "any");
    el.multiple = item.kind === "files";
    el.click();
  }, []);
  const onFiles = useCallback(async (files: File[]): Promise<void> => {
    const item = pickFor.current;
    if (!item) return;
    const room = Math.max(0, fileMax(item) - item.files.length);
    for (const f of files.slice(0, room)) await upload(item, f);
    if (files.length > room) setStatus((s) => ({ ...s, [item.key]: { state: "error", message: `That is enough for this item (${fileMax(item)} at most).` } }));
  }, [upload]);

  const onFinish = useCallback(async (): Promise<void> => {
    const v = viewRef.current;
    if (!v || !code) return;
    if (v.counts.needed_left > 0) {
      const until = new Date(v.expires_at);
      const day = Number.isNaN(until.getTime()) ? "" : `, until ${until.toLocaleDateString("en-GB", { day: "numeric", month: "long" })}`;
      setBarNote(`Your answers are saved. This link works for 30 days${day}.`);
      return;
    }
    if (v.finished) { setDone(true); return; }
    setFinishing(true); setBarNote(null);
    try {
      const r = await postAction(code, { action: "finish" });
      if (gone(r)) return;
      if (r.status !== 200) { setBarNote(String(r.json.message ?? "That didn’t go through. Try again.")); return; }
      applyView(r.json);
      setDone(true);
    } catch {
      setOffline(true);
      setBarNote(WORDS.unreachable);
    } finally { setFinishing(false); }
  }, [code, gone, applyView]);

  useEffect(() => { if (!initialView) void refresh(); }, [refresh, initialView]);

  // Answers kept from an earlier visit (or while offline) go now; and again when the browser is back.
  useEffect(() => {
    const sendAll = (): void => {
      setOffline(false);
      for (const key of Object.keys(pending.current)) void flush(key);
      const files = waitingFiles.current.splice(0);
      void (async () => { for (const w of files) await upload(w.item, w.file); })();
      if (!viewRef.current) void refresh();
    };
    const goneOffline = (): void => setOffline(true);
    if (Object.keys(pending.current).length > 0 && isOnline()) sendAll();
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    window.addEventListener("online", sendAll);
    window.addEventListener("offline", goneOffline);
    return () => { window.removeEventListener("online", sendAll); window.removeEventListener("offline", goneOffline); };
  }, [flush, upload, refresh]);

  useEffect(() => () => { for (const t of Object.values(timers.current)) clearTimeout(t); }, []);

  if (load.state !== "ready" || !view) {
    const words = load.state === "expired" ? WORDS.expired(viewRef.current?.owner_first_name ?? null)
      : load.state === "revoked" ? WORDS.revoked
        : load.state === "invalid" ? WORDS.invalid
          : load.state === "offline" ? WORDS.offline
            : load.state === "error" ? load.message : null;
    return <SetupMessage words={words} onRetry={load.state === "error" || load.state === "offline" ? () => { setLoad({ state: "loading" }); void refresh(); } : undefined} />;
  }
  if (done) return <SetupDone view={view} onMore={() => setDone(false)} />;
  const initial: Record<string, unknown> = {};
  for (const p of Object.values(pending.current)) if (p.action === "answer") initial[p.item] = p.value;
  return (
    <SetupPackBody view={view} status={status} offline={offline} barNote={barNote} finishing={finishing} pendingValues={initial}
      picker={picker} onAnswer={onAnswer} onSkip={onSkip} onPick={onPick} onRemoveFile={(i, f) => void onRemoveFile(i, f)}
      onFiles={(fs) => void onFiles(fs)} onFinish={() => void onFinish()} />
  );
}

// ─────────────────────────────── screens ───────────────────────────────

export function SetupMessage({ words, onRetry }: { words: string | null; onRetry?: () => void }): React.ReactElement {
  return (
    <View style={styles.full}>
      <View style={[styles.col, styles.pad]}>
        <Mark />
        {words === null ? <ActivityIndicator color={color.ink} accessibilityLabel="Loading" />
          : <Text style={styles.title} accessibilityRole="header" testID="setup-message">{words}</Text>}
        {onRetry ? <Btn label="Try again" onPress={onRetry} /> : null}
      </View>
    </View>
  );
}

export function SetupDone({ view, onMore }: { view: SetupView; onMore: () => void }): React.ReactElement {
  return (
    <ScrollView style={styles.full} contentContainerStyle={styles.pad}>
      <View style={styles.col}>
        <Header view={view} />
        <View style={styles.doneBox} testID="setup-done">
          <Text style={styles.doneTick} accessibilityElementsHidden importantForAccessibility="no">✓</Text>
          <Text style={styles.title} accessibilityRole="header">{WORDS.thanks(view.first_name)}</Text>
          <Text style={styles.body}>{WORDS.doneBody}</Text>
          <View style={styles.payCard}>
            <Text style={styles.strong}>One more thing, in the Host app</Text>
            <Text style={styles.muted}>{WORDS.doneMore}</Text>
          </View>
          <Btn label="Add more" onPress={onMore} />
        </View>
      </View>
    </ScrollView>
  );
}

function Mark(): React.ReactElement {
  return <View style={styles.mark} accessibilityLabel="Mingla" accessibilityRole="image"><Text style={styles.markText}>M</Text></View>;
}

function Header({ view }: { view: SetupView }): React.ReactElement {
  const c = view.counts;
  const open = c.total - c.done - c.skipped;
  const pct = c.total > 0 ? Math.round((c.done / c.total) * 100) : 0;
  const tail = c.needed_left === 0 ? " · everything needed is in" : open > 0 ? ` · about ${minutesLeft(c)} min left` : "";
  const line = `${view.pack} · ${c.done} of ${c.total}${tail}`;
  return (
    <View style={styles.head}>
      <View style={styles.headRow}>
        <Mark />
        <View style={styles.minw}>
          <Text style={styles.headTitle} accessibilityRole="header" aria-level={1}>{`${view.business} · setup`}</Text>
          <Text style={styles.muted} testID="setup-progress-line">{line}</Text>
        </View>
      </View>
      <View style={styles.bar} role="progressbar" aria-valuemin={0} aria-valuemax={c.total} aria-valuenow={c.done}
        aria-valuetext={`${c.done} of ${c.total} done`} aria-label="Setup progress">
        <View style={[styles.barFill, { width: `${pct}%` }]} />
      </View>
      <Text style={styles.srOnly} aria-live="polite" testID="setup-progress-live">{`${c.done} of ${c.total} done`}</Text>
    </View>
  );
}

function Btn({ label, onPress, disabled, solid, testID, a11y }: { label: string; onPress: () => void; disabled?: boolean; solid?: boolean; testID?: string; a11y?: string }): React.ReactElement {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={a11y ?? label} accessibilityState={{ disabled: !!disabled }} disabled={disabled}
      onPress={onPress} testID={testID}
      style={({ pressed }) => [styles.btn, solid ? styles.btnSolid : null, disabled ? styles.btnOff : null, pressed && !disabled ? styles.btnPressed : null]}>
      <Text numberOfLines={1} style={[styles.btnText, solid ? styles.btnTextSolid : null]}>{label}</Text>
    </Pressable>
  );
}

// ─────────────────────────────── the list (pure, so tests can render it) ───────────────────────────────

export type SetupBodyProps = {
  view: SetupView; status: Record<string, Status>; offline: boolean; barNote: string | null; finishing: boolean;
  pendingValues?: Record<string, unknown>;
  picker?: React.MutableRefObject<HTMLInputElement | null>;
  onAnswer: (item: SetupItem, value: unknown, typing: boolean) => void;
  onSkip: (item: SetupItem, skip: boolean) => void;
  onPick: (item: SetupItem) => void;
  onRemoveFile: (item: SetupItem, file: SetupFile) => void;
  onFiles: (files: File[]) => void;
  onFinish: () => void;
};

export function SetupPackBody(p: SetupBodyProps): React.ReactElement {
  const { view } = p;
  const canFinish = view.counts.needed_left === 0;
  const saving = Object.values(p.status).some((s) => s.state === "saving" || s.state === "uploading");
  const sections = view.sections.filter((s) => s.key !== "payouts");
  return (
    <View style={styles.full}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.pad} keyboardShouldPersistTaps="handled">
        <View style={styles.col}>
          <Header view={view} />
          {p.offline ? <Text style={styles.offline} role="status" testID="setup-offline">{WORDS.offline}</Text> : null}
          {sections.map((sec) => {
            const asked = sec.items.filter((i) => i.kind !== "pointer");
            const n = asked.filter((i) => i.done).length;
            return (
              <View key={sec.key} style={styles.section} testID={`setup-section-${sec.key}`}>
                <Text style={styles.secTitle} accessibilityRole="header" aria-level={2}>
                  {`${sec.label} `}<Text style={styles.secCount}>{`· ${n} of ${asked.length}`}</Text>
                </Text>
                {sec.items.map((item) => (
                  <ItemCard key={item.key} item={item} view={view} status={p.status[item.key]}
                    initial={p.pendingValues && item.key in p.pendingValues ? p.pendingValues[item.key] : item.value}
                    onAnswer={p.onAnswer} onSkip={p.onSkip} onPick={p.onPick} onRemoveFile={p.onRemoveFile} />
                ))}
              </View>
            );
          })}
          <View style={styles.section} testID="setup-section-payouts">
            <Text style={styles.secTitle} accessibilityRole="header" aria-level={2}>Getting paid</Text>
            <View style={styles.payCard}><Text style={styles.body}>{WORDS.bank}</Text></View>
          </View>
        </View>
        {React.createElement("input", {
          ref: p.picker, type: "file", hidden: true, "data-testid": "setup-file", "aria-hidden": true, tabIndex: -1,
          onChange: (e: { target: HTMLInputElement }) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length > 0) p.onFiles(files);
          },
        })}
      </ScrollView>
      <View style={styles.sticky}>
        <View style={[styles.stickyIn]}>
          <View style={styles.minw}>
            <Text style={styles.stickyText} aria-live="polite">
              {p.offline ? "Offline · answers wait on this phone" : saving ? "Saving…" : WORDS.barSaved}
            </Text>
            {p.barNote ? <Text style={styles.stickyNote} testID="setup-bar-note">{p.barNote}</Text> : null}
          </View>
          <Btn label={p.finishing ? "Finishing…" : canFinish ? "Finish" : "Finish later"} solid={canFinish} disabled={p.finishing}
            onPress={p.onFinish} testID="setup-finish"
            a11y={canFinish ? "Finish" : `Finish later, ${view.counts.needed_left} needed left`} />
        </View>
      </View>
    </View>
  );
}

// ─────────────────────────────── one item ───────────────────────────────

type ItemProps = {
  item: SetupItem; view: SetupView; status: Status | undefined; initial: unknown;
  onAnswer: SetupBodyProps["onAnswer"]; onSkip: SetupBodyProps["onSkip"]; onPick: SetupBodyProps["onPick"]; onRemoveFile: SetupBodyProps["onRemoveFile"];
};

function ItemCard({ item, view, status, initial, onAnswer, onSkip, onPick, onRemoveFile }: ItemProps): React.ReactElement {
  if (item.kind === "pointer") {
    return (
      <View style={styles.card} testID={`setup-item-${item.key}`}>
        <Text style={styles.strong}>{item.label}</Text>
        {item.hint ? <Text style={styles.body}>{item.hint}</Text> : null}
      </View>
    );
  }
  const isFile = item.kind === "file" || item.kind === "files";
  const min = fileMin(item);
  const countBit = item.kind === "files" && item.options?.min ? ` · ${item.files.length} of ${min}` : "";
  const tag = item.done ? "Saved" : item.required ? `Needed${countBit}` : "Optional";
  return (
    <View style={[styles.card, item.done ? styles.cardDone : null]} testID={`setup-item-${item.key}`}>
      <View style={styles.cardHead}>
        <Text style={[styles.strong, styles.flex]}>{item.label}</Text>
        <View style={styles.tagRow}>
          <Text style={[styles.tag, item.done ? styles.tagDone : null]} testID={`setup-tag-${item.key}`}>{item.done ? `✓ ${tag}` : tag}</Text>
          {!item.required && !item.done ? (
            item.skipped
              ? <><Text style={styles.tag}>· Skipped ·</Text><LinkBtn label="Undo" a11y={`Undo skip: ${item.label}`} onPress={() => onSkip(item, false)} /></>
              : <><Text style={styles.tag}>·</Text><LinkBtn label="Skip" a11y={`Skip: ${item.label}`} onPress={() => onSkip(item, true)} /></>
          ) : null}
        </View>
      </View>
      {item.hint ? <Text style={styles.muted}>{item.hint}</Text> : null}
      {item.example ? <Text style={styles.example}>e.g. {item.example}</Text> : null}
      {isFile ? <Text style={styles.limit}>{acceptWords(item.options?.accept ?? "any")}</Text> : null}
      {item.skipped ? null : (
        <View style={styles.inputArea}>
          {isFile
            ? <FilesInput item={item} view={view} busy={status?.state === "uploading"} onPick={onPick} onRemove={onRemoveFile} />
            : <AnswerInput item={item} view={view} initial={initial} onAnswer={onAnswer} />}
        </View>
      )}
      <StatusLine status={status} itemKey={item.key} />
    </View>
  );
}

function StatusLine({ status, itemKey }: { status: Status | undefined; itemKey: string }): React.ReactElement | null {
  if (!status) return null;
  if (status.state === "error") return <Text style={styles.err} role="alert" testID={`setup-error-${itemKey}`}>{status.message}</Text>;
  const words = status.state === "saving" ? "Saving…" : status.state === "uploading" ? status.message ?? "Adding…"
    : status.state === "queued" ? status.message ?? "Waiting to send" : "Saved";
  return (
    <View style={styles.statusRow} aria-live="polite">
      {status.state === "uploading" ? <ActivityIndicator size="small" color={color.ink} /> : null}
      <Text style={styles.statusText} testID={`setup-status-${itemKey}`}>{words}</Text>
    </View>
  );
}

function LinkBtn({ label, onPress, a11y }: { label: string; onPress: () => void; a11y: string }): React.ReactElement {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={a11y} onPress={onPress} style={styles.linkBtn} hitSlop={6}>
      <Text style={styles.linkText} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

// ─────────────────────────────── inputs by kind ───────────────────────────────

function FilesInput({ item, view, busy, onPick, onRemove }: { item: SetupItem; view: SetupView; busy: boolean; onPick: (i: SetupItem) => void; onRemove: (i: SetupItem, f: SetupFile) => void }): React.ReactElement {
  const full = item.files.length >= fileMax(item);
  return (
    <View style={styles.thumbs} testID={`setup-files-${item.key}`}>
      {item.files.map((f) => {
        const url = view.thumbs?.[f.id];
        return (
          <View key={f.id} style={styles.thumbBox}>
            {url ? React.createElement("img", { src: url, alt: f.name, loading: "lazy", style: thumbCss, "data-testid": `setup-thumb-${f.id}` })
              : (
                <View style={[styles.thumb, styles.tile]} accessibilityLabel={f.name}>
                  <Text style={styles.tileKind}>{f.kind === "video" ? "VIDEO" : f.kind === "image" ? "PHOTO" : (f.name.split(".").pop() ?? "FILE").toUpperCase().slice(0, 4)}</Text>
                  <Text style={styles.tileName} numberOfLines={2}>{f.name}</Text>
                </View>
              )}
            <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${f.name}`} onPress={() => onRemove(item, f)} style={styles.remove} hitSlop={8}>
              <Text style={styles.removeText}>×</Text>
            </Pressable>
          </View>
        );
      })}
      {full ? null : (
        <Btn label={busy ? "Adding…" : item.files.length > 0 ? "Add more" : "Add"} disabled={busy}
          a11y={`${item.files.length > 0 ? "Add more" : "Add"}: ${item.label}`} onPress={() => onPick(item)} testID={`setup-add-${item.key}`} />
      )}
    </View>
  );
}

function AnswerInput({ item, view, initial, onAnswer }: { item: SetupItem; view: SetupView; initial: unknown; onAnswer: SetupBodyProps["onAnswer"] }): React.ReactElement {
  switch (item.kind) {
    case "text": case "long_text": return <TextAnswer item={item} initial={initial} onAnswer={onAnswer} />;
    case "address": return <TextAnswer item={item} initial={(initial as { text?: string } | null)?.text ?? ""} onAnswer={(i, v, t) => onAnswer(i, v ? { text: v } : null, t)} />;
    case "number": return <NumberAnswer item={item} initial={initial} onAnswer={onAnswer} />;
    case "choice": case "multi": return <Chips item={item} initial={initial} onAnswer={onAnswer} />;
    case "date": return <DateAnswer item={item} initial={initial} onAnswer={onAnswer} />;
    case "datetime": return <DateTimeAnswer item={item} initial={initial} onAnswer={onAnswer} />;
    case "hours": return <HoursAnswer item={item} initial={initial} onAnswer={onAnswer} />;
    case "rows": return <RowsAnswer item={item} initial={initial} onAnswer={onAnswer} />;
    case "money": return <MoneyAnswer item={item} currency={view.currency} initial={initial} onAnswer={onAnswer} />;
    default: return <Text style={styles.muted}>Reply to our message with this one.</Text>;
  }
}

type AnswerProps = { item: SetupItem; initial: unknown; onAnswer: SetupBodyProps["onAnswer"] };

function TextAnswer({ item, initial, onAnswer }: AnswerProps): React.ReactElement {
  const [text, setText] = useState(typeof initial === "string" ? initial : "");
  const max = item.options?.max_len;
  const long = item.kind === "long_text";
  const fmt = item.options?.format;
  return (
    <View>
      <TextInput accessibilityLabel={item.label} value={text} multiline={long} numberOfLines={long ? 4 : 1} maxLength={max}
        placeholder={item.example ?? undefined} placeholderTextColor={color.text3}
        inputMode={fmt === "email" ? "email" : fmt === "phone" ? "tel" : item.kind === "address" ? "text" : "text"}
        autoComplete={item.kind === "address" ? "street-address" : fmt === "email" ? "email" : fmt === "phone" ? "tel" : "off"}
        onChangeText={(t) => { setText(t); onAnswer(item, t.trim() === "" ? null : t, true); }}
        style={[styles.input, long ? styles.textarea : null]} testID={`setup-input-${item.key}`} />
      {max ? <Text style={styles.counter} accessibilityLabel={`${text.length} of ${max} characters`}>{text.length} / {max}</Text> : null}
    </View>
  );
}

function NumberAnswer({ item, initial, onAnswer }: AnswerProps): React.ReactElement {
  const [text, setText] = useState(typeof initial === "number" ? String(initial) : "");
  const [bad, setBad] = useState(false);
  return (
    <View>
      <TextInput accessibilityLabel={item.label} value={text} inputMode="decimal" placeholder={item.example ?? undefined} placeholderTextColor={color.text3}
        onChangeText={(t) => {
          setText(t);
          const clean = t.replace(/[\s,]/g, "");
          if (clean === "") { setBad(false); onAnswer(item, null, true); return; }
          const n = Number(clean);
          setBad(!Number.isFinite(n));
          if (Number.isFinite(n)) onAnswer(item, n, true);
        }}
        style={[styles.input, styles.short]} testID={`setup-input-${item.key}`} />
      {bad ? <Text style={styles.err} role="alert">Type a number.</Text> : null}
    </View>
  );
}

function Chips({ item, initial, onAnswer }: AnswerProps): React.ReactElement {
  const multi = item.kind === "multi";
  const [sel, setSel] = useState<string[]>(multi ? (Array.isArray(initial) ? (initial as string[]) : []) : typeof initial === "string" ? [initial] : []);
  const choices = item.options?.choices ?? [];
  return (
    <View style={styles.chips} role={multi ? "group" : "radiogroup"} aria-label={item.label} testID={`setup-chips-${item.key}`}>
      {choices.map((c) => {
        const on = sel.includes(c);
        return (
          <Pressable key={c} role={multi ? "checkbox" : "radio"} aria-checked={on} accessibilityLabel={c}
            onPress={() => {
              const next = multi ? (on ? sel.filter((x) => x !== c) : [...sel, c]) : on ? [] : [c];
              setSel(next);
              onAnswer(item, multi ? (next.length ? next : null) : next[0] ?? null, false);
            }}
            style={[styles.chip, on ? styles.chipOn : null]}>
            <Text style={[styles.chipText, on ? styles.chipTextOn : null]}>{on ? `✓ ${c}` : c}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function DateAnswer({ item, initial, onAnswer }: AnswerProps): React.ReactElement {
  const [d, setD] = useState(typeof initial === "string" ? initial : "");
  return (
    <DateField label="Pick the date" accessibilityLabel={item.label} value={d} tokens={PAPER_CALENDAR} testID={`setup-date-${item.key}`}
      onChangeValue={(v) => { setD(v); onAnswer(item, v || null, false); }} />
  );
}

function TimeSelect({ value, onChange, label, step, testID }: { value: string; onChange: (v: string) => void; label: string; step: 15 | 30; testID?: string }): React.ReactElement {
  const list = step === 15 ? TIMES_15 : TIMES_30;
  const opts = value && !list.includes(value) ? [value, ...list] : list;
  return React.createElement(
    "select",
    { value, "aria-label": label, "data-testid": testID, onChange: (e: { target: HTMLSelectElement }) => onChange(e.target.value), style: selectCss },
    [React.createElement("option", { key: "", value: "" }, "Time"), ...opts.map((t) => React.createElement("option", { key: t, value: t }, t))],
  );
}

function DateTimeAnswer({ item, initial, onAnswer }: AnswerProps): React.ReactElement {
  const s = typeof initial === "string" ? initial : "";
  const [date, setDate] = useState(s.slice(0, 10));
  const [time, setTime] = useState(s.length >= 16 ? s.slice(11, 16) : "");
  const send = (d: string, t: string): void => {
    if (d && t) onAnswer(item, `${d}T${t}`, false);
    else if (!d && !t) onAnswer(item, null, false);
  };
  return (
    <View style={styles.dtRow}>
      <View style={styles.dtDate}>
        <DateField label="Pick the date" accessibilityLabel={`${item.label}: date`} value={date} tokens={PAPER_CALENDAR} testID={`setup-date-${item.key}`}
          onChangeValue={(v) => { setDate(v); send(v, time); }} />
      </View>
      <TimeSelect value={time} label={`${item.label}: time`} step={15} testID={`setup-time-${item.key}`} onChange={(v) => { setTime(v); send(date, v); }} />
      {date && !time ? <Text style={styles.muted}>Pick a time too.</Text> : null}
      {time && !date ? <Text style={styles.muted}>Pick a date too.</Text> : null}
    </View>
  );
}

type Day = { d: number; open: string; close: string };
function HoursAnswer({ item, initial, onAnswer }: AnswerProps): React.ReactElement {
  const start = (initial as { days?: Day[] } | null)?.days ?? [];
  const [days, setDays] = useState<Record<number, Day>>(() => Object.fromEntries(start.map((x) => [x.d, x])));
  const commit = (next: Record<number, Day>): void => {
    setDays(next);
    const list = Object.values(next).sort((a, b) => a.d - b.d);
    onAnswer(item, list.length ? { days: list } : null, false);
  };
  return (
    <View style={styles.hours} testID={`setup-hours-${item.key}`}>
      {DAYS.map((name, d) => {
        const on = days[d];
        return (
          <View key={name} style={styles.hourRow}>
            <Pressable role="switch" aria-checked={!!on} accessibilityLabel={`${name} open`}
              onPress={() => { const next = { ...days }; if (on) delete next[d]; else next[d] = { d, open: "09:00", close: "17:00" }; commit(next); }}
              style={styles.dayToggle}>
              <View style={[styles.switch, on ? styles.switchOn : null]}><View style={[styles.knob, on ? styles.knobOn : null]} /></View>
              <Text style={styles.dayName}>{DAY_SHORT[d]}</Text>
            </Pressable>
            {on ? (
              <View style={styles.hourTimes}>
                <TimeSelect value={on.open} label={`${name} opens`} step={30} onChange={(v) => commit({ ...days, [d]: { ...on, open: v } })} />
                <Text style={styles.muted}>to</Text>
                <TimeSelect value={on.close} label={`${name} closes`} step={30} onChange={(v) => commit({ ...days, [d]: { ...on, close: v } })} />
              </View>
            ) : <Text style={styles.muted}>Closed</Text>}
          </View>
        );
      })}
    </View>
  );
}

type Row = Record<string, string>;
function RowsAnswer({ item, initial, onAnswer }: AnswerProps): React.ReactElement {
  const cols = item.options?.columns ?? [{ key: "value", label: item.label }];
  const max = item.options?.max ?? 12;
  const noneLabel = item.options?.none_label;
  const startNone = !!(initial && typeof initial === "object" && !Array.isArray(initial) && (initial as { none?: boolean }).none);
  const startRows: Row[] = Array.isArray(initial)
    ? (initial as Record<string, unknown>[]).map((r) => Object.fromEntries(cols.map((c) => [c.key, r[c.key] == null ? "" : String(r[c.key])])))
    : [];
  const [rows, setRows] = useState<Row[]>(startRows.length ? startRows : [{}]);
  const [none, setNone] = useState(startNone);
  const toValue = (rs: Row[]): unknown => {
    const out = rs.map((r) => Object.fromEntries(cols.flatMap((c) => {
      const v = (r[c.key] ?? "").trim();
      if (!v) return [];
      if (c.kind === "number") { const n = Number(v.replace(/[\s,]/g, "")); return [[c.key, Number.isFinite(n) ? n : v]]; }
      return [[c.key, v]];
    }))).filter((r) => Object.keys(r).length > 0);
    return out.length ? out : null;
  };
  const change = (rs: Row[], typing: boolean): void => { setRows(rs); if (!none) onAnswer(item, toValue(rs), typing); };
  return (
    <View testID={`setup-rows-${item.key}`}>
      {none ? null : rows.map((r, i) => (
        <View key={i} style={styles.rowLine}>
          <View style={styles.rowCells}>
            {cols.map((c) => (
              <View key={c.key} style={[styles.cell, cols.length === 1 ? styles.cellOne : null]}>
                {cols.length > 1 ? <Text style={styles.cellLabel}>{c.label}</Text> : null}
                <TextInput accessibilityLabel={`${c.label}, row ${i + 1}`} value={r[c.key] ?? ""} placeholder={cols.length > 1 ? undefined : c.label}
                  placeholderTextColor={color.text3}
                  inputMode={c.kind === "number" ? "numeric" : c.kind === "email" ? "email" : "text"}
                  onChangeText={(t) => change(rows.map((x, j) => (j === i ? { ...x, [c.key]: t } : x)), true)}
                  style={styles.input} testID={`setup-cell-${item.key}-${i}-${c.key}`} />
              </View>
            ))}
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={`Remove row ${i + 1}`} style={styles.rowRemove} hitSlop={4}
            onPress={() => { const next = rows.filter((_, j) => j !== i); change(next.length ? next : [{}], false); }}>
            <Text style={styles.removeTextDark}>×</Text>
          </Pressable>
        </View>
      ))}
      {none || rows.length >= max ? null : (
        <Btn label={`+ ${item.options?.add_label ?? "Add a row"}`} a11y={item.options?.add_label ?? "Add a row"}
          onPress={() => setRows([...rows, {}])} testID={`setup-addrow-${item.key}`} />
      )}
      {noneLabel ? (
        <Pressable role="checkbox" aria-checked={none} accessibilityLabel={noneLabel} style={styles.checkRow}
          onPress={() => { const n = !none; setNone(n); onAnswer(item, n ? { none: true } : toValue(rows), false); }}>
          <View style={[styles.box, none ? styles.boxOn : null]}>{none ? <Text style={styles.boxTick}>✓</Text> : null}</View>
          <Text style={styles.body}>{noneLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function MoneyAnswer({ item, currency, initial, onAnswer }: AnswerProps & { currency: string }): React.ReactElement {
  const start = (initial as { amount?: number; note?: string } | null) ?? null;
  const [amount, setAmount] = useState(start?.amount != null ? String(start.amount) : "");
  const [note, setNote] = useState(start?.note ?? "");
  const send = (a: string, n: string): void => {
    const clean = a.replace(/[\s,]/g, "");
    if (clean === "") { onAnswer(item, null, true); return; }
    const num = Number(clean);
    if (!Number.isFinite(num)) return;
    onAnswer(item, { amount: num, currency, ...(n.trim() ? { note: n.trim() } : {}) }, true);
  };
  return (
    <View style={styles.moneyWrap}>
      <View style={styles.moneyRow}>
        <Text style={styles.currency} accessibilityLabel={`Currency ${currency}`}>{currency}</Text>
        <TextInput accessibilityLabel={`${item.label}, amount in ${currency}`} value={amount} inputMode="decimal" placeholder="0" placeholderTextColor={color.text3}
          onChangeText={(t) => { setAmount(t); send(t, note); }} style={[styles.input, styles.flex]} testID={`setup-input-${item.key}`} />
      </View>
      {item.options?.note ? (
        <TextInput accessibilityLabel={`${item.label}, note`} value={note} placeholder="A note (optional)" placeholderTextColor={color.text3} maxLength={200}
          onChangeText={(t) => { setNote(t); send(amount, t); }} style={styles.input} testID={`setup-note-${item.key}`} />
      ) : null}
    </View>
  );
}

// ─────────────────────────────── styles ───────────────────────────────

const INK = color.ink;
const MUTED = color.text4; // graphite 700 on paper
const LINE = color.controlOutline;
const selectCss = {
  minHeight: 44, minWidth: 92, fontSize: 16, borderRadius: 8, border: `1px solid ${LINE}`, background: color.paper, color: INK, padding: "0 8px",
} as const;

/** The Mingla calendar in the paper page's colours (the Host app's own tokens are for its dark canvas). */
const PAPER_CALENDAR: CalendarTokens = {
  surface: color.paper, text: INK, textMuted: MUTED, textFaint: color.text3, border: LINE, fieldFill: color.paper,
  selectedFill: INK, onSelected: color.paper, rangeFill: color.paperEnd, todayDot: INK, error: color.danger, radius: 8, dayRadius: 6,
};
const thumbCss = { width: 76, height: 76, borderRadius: 8, objectFit: "cover", display: "block", background: color.paperEnd } as const;

const styles = StyleSheet.create({
  full: { flex: 1, minHeight: "100%", backgroundColor: color.paper },
  scroll: { flex: 1, backgroundColor: color.paper },
  pad: { flexGrow: 1, alignItems: "center", paddingHorizontal: 16, paddingTop: 20, paddingBottom: 32 },
  col: { width: "100%", maxWidth: 560, gap: 12 },
  flex: { flex: 1, minWidth: 0 },
  minw: { flex: 1, minWidth: 0 },
  head: { gap: 8 },
  headRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  mark: { width: 32, height: 32, borderRadius: 8, backgroundColor: color.accent, alignItems: "center", justifyContent: "center" },
  markText: { color: INK, fontWeight: "800", fontSize: 16 },
  headTitle: { fontSize: 18, fontWeight: "700", color: INK },
  title: { fontFamily: "Instrument Serif, Georgia, serif", fontSize: 28, lineHeight: 32, color: INK, marginTop: 6 },
  bar: { height: 8, backgroundColor: color.paperEnd, borderRadius: 4, overflow: "hidden" },
  barFill: { height: "100%", backgroundColor: INK, borderRadius: 4 },
  srOnly: { position: "absolute", width: 1, height: 1, overflow: "hidden", opacity: 0 },
  offline: { fontSize: 14, lineHeight: 20, color: INK, backgroundColor: color.paperEnd, borderRadius: 8, padding: 12 },
  section: { gap: 10, marginTop: 8 },
  secTitle: { fontSize: 17, fontWeight: "700", color: INK },
  secCount: { fontWeight: "400", color: MUTED },
  card: { borderWidth: 1, borderColor: LINE, borderRadius: 12, padding: 14, gap: 4, backgroundColor: color.paper },
  cardDone: { borderColor: color.lineOnPaper },
  cardHead: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  tagRow: { flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" },
  tag: { fontSize: 13, color: MUTED },
  tagDone: { color: INK, fontWeight: "600" },
  strong: { fontWeight: "700", color: INK, fontSize: 16 },
  body: { fontSize: 15, lineHeight: 22, color: INK },
  muted: { fontSize: 14, lineHeight: 20, color: MUTED },
  example: { fontSize: 13, lineHeight: 18, color: MUTED, fontStyle: "italic" },
  limit: { fontSize: 13, color: MUTED },
  inputArea: { marginTop: 8 },
  input: { minHeight: 44, borderWidth: 1, borderColor: LINE, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 16, color: INK, backgroundColor: color.paper, minWidth: 0 },
  textarea: { minHeight: 110, textAlignVertical: "top" },
  short: { maxWidth: 200 },
  counter: { fontSize: 12, color: MUTED, alignSelf: "flex-end", marginTop: 4 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { minHeight: 44, paddingHorizontal: 14, borderRadius: 22, borderWidth: 1, borderColor: LINE, alignItems: "center", justifyContent: "center", backgroundColor: color.paper },
  chipOn: { backgroundColor: INK, borderColor: INK },
  chipText: { fontSize: 15, color: INK },
  chipTextOn: { color: color.paper, fontWeight: "600" },
  dtRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  dtDate: { flexGrow: 1, minWidth: 180 },
  hours: { gap: 6 },
  hourRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, minHeight: 44 },
  dayToggle: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, minWidth: 96 },
  switch: { width: 40, height: 24, borderRadius: 12, backgroundColor: color.paperPressed, padding: 2, justifyContent: "center" },
  switchOn: { backgroundColor: INK },
  knob: { width: 20, height: 20, borderRadius: 10, backgroundColor: color.paper },
  knobOn: { alignSelf: "flex-end" },
  dayName: { fontSize: 15, color: INK, fontWeight: "600" },
  hourTimes: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  rowCells: { flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", gap: 8 },
  rowLine: { flexDirection: "row", alignItems: "flex-end", gap: 4, paddingBottom: 10, marginBottom: 10, borderBottomWidth: 1, borderBottomColor: color.lineOnPaper },
  cell: { flexGrow: 1, flexBasis: 72, minWidth: 0, gap: 2 },
  cellOne: { flexBasis: 200 },
  cellLabel: { fontSize: 12, color: MUTED },
  rowRemove: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 8 },
  checkRow: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, marginTop: 6 },
  box: { width: 22, height: 22, borderRadius: 5, borderWidth: 1.5, borderColor: INK, alignItems: "center", justifyContent: "center" },
  boxOn: { backgroundColor: INK },
  boxTick: { color: color.paper, fontSize: 14, fontWeight: "800" },
  moneyWrap: { gap: 8 },
  moneyRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  currency: { fontSize: 15, fontWeight: "700", color: INK, minWidth: 40 },
  thumbs: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  thumbBox: { width: 76, height: 76 },
  thumb: { width: 76, height: 76, borderRadius: 8, backgroundColor: color.paperEnd },
  tile: { borderWidth: 1, borderColor: color.lineOnPaper, padding: 6, justifyContent: "space-between" },
  tileKind: { fontSize: 10, fontWeight: "800", color: MUTED, letterSpacing: 0.5 },
  tileName: { fontSize: 10, color: INK },
  remove: { position: "absolute", top: -6, right: -6, width: 28, height: 28, borderRadius: 14, backgroundColor: INK, alignItems: "center", justifyContent: "center" },
  removeText: { color: color.paper, fontSize: 18, lineHeight: 20, fontWeight: "700" },
  removeTextDark: { color: INK, fontSize: 22, lineHeight: 24 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 6 },
  statusText: { fontSize: 13, color: MUTED },
  err: { fontSize: 14, lineHeight: 20, color: color.danger, marginTop: 6 },
  linkBtn: { minHeight: 44, minWidth: 44, paddingHorizontal: 4, alignItems: "center", justifyContent: "center" },
  linkText: { fontSize: 14, fontWeight: "700", color: INK, textDecorationLine: "underline" },
  btn: { minHeight: 44, minWidth: 64, borderWidth: 1.5, borderColor: INK, borderRadius: 10, paddingHorizontal: 16, alignItems: "center", justifyContent: "center", backgroundColor: color.paper, alignSelf: "flex-start", flexShrink: 0 },
  btnSolid: { backgroundColor: INK },
  btnOff: { opacity: 0.5 },
  btnPressed: { backgroundColor: color.paperPressed },
  btnText: { fontWeight: "700", fontSize: 15, color: INK },
  btnTextSolid: { color: color.paper },
  sticky: { borderTopWidth: 1, borderTopColor: color.lineOnPaper, backgroundColor: color.paper, paddingHorizontal: 16, paddingVertical: 10 },
  stickyIn: { width: "100%", maxWidth: 560, alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 12 },
  stickyText: { fontSize: 13, lineHeight: 18, color: MUTED },
  stickyNote: { fontSize: 13, lineHeight: 18, color: INK, marginTop: 2 },
  doneBox: { alignItems: "flex-start", gap: 12, marginTop: 12 },
  doneTick: { width: 52, height: 52, borderRadius: 26, backgroundColor: INK, color: color.paper, fontSize: 26, textAlign: "center", lineHeight: 52, overflow: "hidden" },
  payCard: { backgroundColor: color.paperEnd, borderRadius: 12, padding: 14, gap: 4, alignSelf: "stretch" },
});
