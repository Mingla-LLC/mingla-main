// #4847 B1: one host's library in the browser: the read, signed thumbnails (stored thumbs only, never the full
// file in a list), thumbnails made later for files that came without one, and uploads that are checked before
// anything is sent and keep a failed file with Retry.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useToast } from "../context/ToastContext";
import { errorWords, loadErrorWords } from "../lib/crmModel";
import { defaultTarget, libraryFileProblem } from "../lib/hostLibraryModel";
import { requestKey } from "../lib/opsModel";
import { backfillThumb, getHostLibrary, signHostFiles, uploadHostFile } from "../services/hostLibraryService";

/** Signed thumbnail links for the files that have a stored thumb (5 minutes; signed again when the list changes). */
export function useLibraryThumbs(ids) {
  const key = (ids || []).filter(Boolean).join(",");
  const [urls, setUrls] = useState({});
  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    signHostFiles(key.split(","), "thumb").then((u) => { if (live) setUrls(u); }, () => { if (live) setUrls({}); });
    return () => { live = false; };
  }, [key]);
  return urls;
}

// Library changes made anywhere (a panel, the card tab) refresh every open view of that host.
const listeners = new Set();
export function libraryChanged(recordId) { for (const fn of listeners) fn(recordId); }

export function useHostLibrary(recordId, { enabled = true } = {}) {
  const [state, setState] = useState({ key: null, data: null, error: null });
  const [tick, setTick] = useState(0);
  const key = `${recordId}:${tick}`;
  useEffect(() => {
    const fn = (id) => { if (!id || id === recordId) setTick((n) => n + 1); };
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, [recordId]);
  useEffect(() => {
    if (!recordId || !enabled) return undefined;
    let live = true;
    getHostLibrary(recordId).then((data) => { if (live) setState({ key, data, error: null }); },
      (error) => { if (live) setState((s) => ({ key, data: s.data, error })); });
    return () => { live = false; };
  }, [recordId, key, enabled]);
  const files = useMemo(() => (Array.isArray(state.data?.files) ? state.data.files : []), [state.data]);
  const thumbIds = useMemo(() => files.filter((f) => f.has_thumb).map((f) => f.id), [files]);
  const thumbs = useLibraryThumbs(thumbIds);
  // Thumbnails made later: at most 6 per open, one at a time, pictures and videos only.
  const tried = useRef(new Set());
  useEffect(() => {
    if (!enabled) return undefined;
    const todo = files.filter((f) => (f.kind === "image" || f.kind === "video") && !f.has_thumb && !tried.current.has(f.id)).slice(0, 6);
    if (!todo.length) return undefined;
    let live = true;
    (async () => {
      let made = 0;
      for (const f of todo) {
        tried.current.add(f.id);
        try { if (await backfillThumb(f)) made += 1; } catch { /* a type tile stays */ }
        if (!live) return;
      }
      if (made && live) setTick((n) => n + 1);
    })();
    return () => { live = false; };
  }, [files, enabled]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  return {
    loading: state.key !== key && !state.data,
    data: state.data,
    files,
    error: state.error ? loadErrorWords(state.error) : "",
    thumbs,
    reload,
  };
}

/** Uploads into one host's library. `target` is where they go ("brand_assets:photos", "documents"…), or each file's default. */
export function useLibraryUploads(recordId, onDone) {
  const { addToast } = useToast();
  const [pending, setPending] = useState([]);
  const send = async (item) => {
    setPending((list) => list.map((p) => (p.key === item.key ? { ...p, state: "sending", error: "", progress: 0 } : p)));
    try {
      const res = await uploadHostFile(recordId, item.file, {
        target: item.target, key: item.key,
        onProgress: (n) => setPending((list) => list.map((p) => (p.key === item.key ? { ...p, progress: n } : p))),
      });
      setPending((list) => list.filter((p) => p.key !== item.key));
      for (const w of res.warnings || []) addToast({ variant: "warning", title: w });
      return res.file;
    } catch (error) {
      setPending((list) => list.map((p) => (p.key === item.key ? { ...p, state: "failed", error: errorWords(error) } : p)));
      return null;
    }
  };
  const add = async (files, target = null) => {
    const items = [];
    for (const file of Array.from(files || [])) {
      const problem = libraryFileProblem(file);
      if (problem) { addToast({ variant: "error", title: problem }); continue; }
      items.push({ key: requestKey("lib_file"), file, target: target || defaultTarget(file), state: "sending", error: "", progress: 0 });
    }
    if (!items.length) return [];
    setPending((list) => [...list, ...items]);
    const rows = [];
    for (const it of items) rows.push(await send(it)); // one at a time: kinder to a slow connection
    if (rows.some(Boolean)) { onDone?.(); libraryChanged(recordId); }
    if (rows.some((r) => !r)) addToast({ variant: "error", title: "A file didn’t upload", description: "Retry it from its row, or remove it." });
    return rows.filter(Boolean);
  };
  const retry = async (item) => { const row = await send(item); if (row) { onDone?.(); libraryChanged(recordId); } return row; };
  const drop = (item) => setPending((list) => list.filter((p) => p.key !== item.key));
  return { pending, add, retry, drop };
}
