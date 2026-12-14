// #4847 B1 (M30): the host library, in plain data. The card's Library tab (components/crm/HostLibraryTab), the
// host library panel, the file preview panel and Work › Library read it; a plain node test pins it.
//
// Pure module: no React, no Supabase.

export const MB = 1024 * 1024;
export const GB = 1024 * MB;

/** The most a file of a kind may be (the server says the same in host_file_prepare). */
export const MAX_BYTES = Object.freeze({ image: 15 * MB, video: 100 * MB, audio: 25 * MB, document: 25 * MB });
export const LIMITS_WORDS = "Pictures 15 MB · documents 25 MB · video 100 MB each";

const KIND_BY_MIME = {
  "image/jpeg": "image", "image/png": "image", "image/webp": "image", "image/gif": "image", "image/heic": "image", "image/heif": "image",
  "video/mp4": "video", "video/quicktime": "video", "video/webm": "video",
  "audio/mpeg": "audio", "audio/mp4": "audio", "audio/x-m4a": "audio", "audio/wav": "audio", "audio/x-wav": "audio",
  "application/pdf": "document", "application/msword": "document",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "document",
  "application/vnd.ms-excel": "document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "document",
  "application/vnd.ms-powerpoint": "document", "application/vnd.openxmlformats-officedocument.presentationml.presentation": "document",
  "text/plain": "document", "text/csv": "document",
  "application/vnd.apple.keynote": "document", "application/vnd.apple.numbers": "document", "application/vnd.apple.pages": "document",
};
const MIME_BY_EXT = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", heic: "image/heic", heif: "image/heif",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mp3: "audio/mpeg", m4a: "audio/x-m4a", wav: "audio/wav",
  pdf: "application/pdf", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain", csv: "text/csv", key: "application/vnd.apple.keynote", numbers: "application/vnd.apple.numbers", pages: "application/vnd.apple.pages",
};
export const ACCEPT = Object.keys(MIME_BY_EXT).map((e) => `.${e}`).concat(Object.keys(KIND_BY_MIME)).join(",");

/** A browser file's type: what it says, else from its name ("" when unknown). */
export function libraryMime(file) {
  const t = String(file?.type || "").toLowerCase().split(";")[0].trim();
  if (KIND_BY_MIME[t]) return t;
  const ext = String(file?.name || "").split(".").pop().toLowerCase();
  return MIME_BY_EXT[ext] || t;
}

export function libraryKind(mime) {
  return KIND_BY_MIME[String(mime || "").toLowerCase()] || null;
}

export function sizeLabel(bytes) {
  const n = Number(bytes) || 0;
  if (n >= GB) return `${(n / GB).toFixed(1)} GB`;
  if (n >= MB) return `${(n / MB).toFixed(n >= 10 * MB ? 0 : 1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/** What is wrong with a file before anything is sent, in words; "" when it can go. */
export function libraryFileProblem(file) {
  const name = String(file?.name || "That file");
  const kind = libraryKind(libraryMime(file));
  if (!kind) return `${name} isn’t a type the library takes. Send a picture, video, audio, PDF, Office or iWork file.`;
  const size = Number(file?.size) || 0;
  if (size < 1) return `${name} is empty.`;
  if (size > MAX_BYTES[kind]) {
    const words = kind === "image" ? "pictures can be up to 15 MB" : kind === "video" ? "videos can be up to 100 MB" : "documents can be up to 25 MB";
    return `${name} is ${sizeLabel(size)}; ${words}.`;
  }
  return "";
}

export const SUB_LABELS = Object.freeze([
  Object.freeze({ value: "logo", label: "Logo" }),
  Object.freeze({ value: "photos", label: "Photos" }),
  Object.freeze({ value: "menu", label: "Menu and prices" }),
]);

/** Where staff can put (or move) a file: Brand assets › Logo / Photos / Menu, Documents, To sort. */
export const MOVE_TARGETS = Object.freeze([
  Object.freeze({ value: "brand_assets:logo", label: "Brand assets › Logo" }),
  Object.freeze({ value: "brand_assets:photos", label: "Brand assets › Photos" }),
  Object.freeze({ value: "brand_assets:menu", label: "Brand assets › Menu and prices" }),
  Object.freeze({ value: "documents", label: "Documents" }),
  Object.freeze({ value: "to_sort", label: "To sort" }),
]);

export function splitTarget(value) {
  const [group, sub = null] = String(value || "").split(":");
  return { group, sub: sub || null };
}

export function targetOf(file) {
  return file?.group === "brand_assets" && file?.sub_label ? `brand_assets:${file.sub_label}` : String(file?.group || "");
}

/** Where a new upload goes when nobody picked: pictures and videos to Brand assets › Photos, the rest to Documents. */
export function defaultTarget(file) {
  const kind = libraryKind(libraryMime(file));
  return kind === "image" || kind === "video" ? "brand_assets:photos" : "documents";
}

export function groupWords(group, sub) {
  if (group === "brand_assets") return sub ? `Brand assets › ${SUB_LABELS.find((s) => s.value === sub)?.label || sub}` : "Brand assets";
  return { brand_group: "Brand group", setup: "Setup answers", documents: "Documents", to_sort: "To sort" }[group] || "Library";
}

export const SOURCE_WORDS = Object.freeze({
  staff: "Staff", setup_link: "Setup link", brand_group: "Brand group", drive_import: "Drive import", legacy_card: "Card files", drop_link: "Upload link",
});

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function shortDate(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

export function durationLabel(ms) {
  const s = Math.round((Number(ms) || 0) / 1000);
  if (!s) return "";
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Who sent a chat file, never as an address ("sam@x" becomes "Sam"). */
export function senderWords(name) {
  const n = String(name || "").trim();
  if (!n) return "A teammate";
  if (!n.includes("@")) return n;
  const local = n.split("@")[0].split(/[._+-]/)[0];
  return local ? local[0].toUpperCase() + local.slice(1) : "A teammate";
}

const KIND_WORDS = { image: "Picture", video: "Video", audio: "Audio", link: "Link" };
export function typeLabel(file) {
  if (file?.kind && KIND_WORDS[file.kind]) return KIND_WORDS[file.kind];
  const m = String(file?.mime || "");
  if (m === "application/pdf") return "PDF";
  if (/word/.test(m)) return "Word";
  if (/sheet|excel|numbers/.test(m)) return "Excel";
  if (/presentation|powerpoint|keynote/.test(m)) return "Slides";
  if (m === "text/csv") return "CSV";
  if (m.startsWith("text/")) return "Text";
  if (/pages/.test(m)) return "Pages";
  return "File";
}

/** The short tile text when there is no picture: PDF, DOC, XLS, MP4… */
export function typeTile(file) {
  if (file?.kind === "link") return "LINK";
  const ext = String(file?.name || "").split(".").pop();
  if (ext && ext.length <= 4 && ext !== file?.name) return ext.toUpperCase();
  return typeLabel(file).slice(0, 4).toUpperCase();
}

/** "Picture · 180 KB · Setup link · 2 Dec" (the row's second line). */
export function fileMeta(file, { who = true } = {}) {
  const parts = [typeLabel(file)];
  if (file?.kind === "video" && file?.duration_ms) parts.push(durationLabel(file.duration_ms));
  if (file?.kind !== "link" && file?.size_bytes) parts.push(sizeLabel(file.size_bytes));
  if (file?.source === "brand_group" && file?.chat?.sender) parts.push(`${senderWords(file.chat.sender)}${file.brand_name ? ` in ${file.brand_name} group` : ""}`);
  else if (who && file?.source && file.source !== "staff") parts.push(SOURCE_WORDS[file.source] || "");
  else if (who && file?.added_by_name) parts.push(file.added_by_name);
  const d = shortDate(file?.uploaded_at || file?.added_at);
  if (d) parts.push(d);
  return parts.filter(Boolean).join(" · ");
}

/**
 * The library's groups, in the order the design shows them: Brand assets (Logo, Photos, Menu and prices), Brand
 * group, Documents, To sort. Each group has its files newest first; Brand assets also splits by sub-label.
 */
export function groupFiles(files) {
  const list = Array.isArray(files) ? files : [];
  const by = (pred) => list.filter(pred).sort((a, b) => String(b.uploaded_at || b.added_at || "").localeCompare(String(a.uploaded_at || a.added_at || "")));
  const assets = by((f) => f.group === "brand_assets");
  const subs = SUB_LABELS.map((s) => ({ ...s, files: assets.filter((f) => f.sub_label === s.value) }));
  const other = assets.filter((f) => !SUB_LABELS.some((s) => s.value === f.sub_label));
  if (other.length) subs.push({ value: "", label: "Other", files: other });
  return [
    { key: "brand_assets", label: "Brand assets", files: assets, subs },
    { key: "brand_group", label: "Brand group", files: by((f) => f.group === "brand_group") },
    { key: "documents", label: "Documents", files: by((f) => f.group === "documents" || f.group === "setup") },
    { key: "to_sort", label: "To sort", files: by((f) => f.group === "to_sort") },
  ];
}

/** "shared with Tunde's card" for a Brand group file on more than one host card. */
export function sharedWords(file) {
  const others = Array.isArray(file?.shared_with) ? file.shared_with : [];
  if (!others.length) return "";
  const first = String(others[0].name || "").split(" ")[0] || "another";
  return others.length === 1 ? `shared with ${first}’s card` : `shared with ${first}’s and ${others.length - 1} more`;
}

/** The library meter: "12.4 GB of 60 GB", amber from the alert line (40 GB). Never a refusal. */
export function meterState(usage) {
  const used = Number(usage?.used_bytes) || 0;
  const meter = Number(usage?.meter_bytes) || 60 * GB;
  const alert = Number(usage?.alert_bytes) || 40 * GB;
  const pct = Math.min(100, Math.round((used / meter) * 1000) / 10);
  return {
    used, meter, alert, pct,
    amber: used >= alert,
    words: `${sizeLabel(used)} of ${sizeLabel(meter)}`,
    help: used >= alert
      ? `The library is past ${sizeLabel(alert)}. Uploads still work; Seth has been emailed. Clear old files if you can.`
      : `Host library storage. An email goes to Seth at ${sizeLabel(alert)}; uploads are never refused.`,
  };
}

/** "142 MB of 1 GB used" for one host, with a warning past 1 GB (never a refusal). */
export function hostUsage(usage) {
  const used = Number(usage?.host_bytes) || 0;
  const warn = Number(usage?.host_warn_bytes) || GB;
  return { used, warn, over: used > warn, words: `${sizeLabel(used)} of ${sizeLabel(warn)} used` };
}

/** "2 days ago", "today", "3 weeks ago". */
export function agoWords(iso, now = Date.now()) {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return "";
  const days = Math.floor((now - t) / 86400000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  return `${Math.floor(days / 30)} months ago`;
}

export function setupWords(setup) {
  if (!setup || setup.state === "not_sent") return "Setup not sent";
  if (setup.state === "done") return "Setup done";
  return `Setup ${Number(setup.done) || 0} of ${Number(setup.total) || 5}`;
}

/** A folder's counts line: "9 pictures · 3 docs · 2 chat". */
export function folderCounts(f) {
  const n = (v, one, many) => (v ? `${v} ${v === 1 ? one : many}` : "");
  const parts = [n(f?.pictures, "picture", "pictures"), n(f?.documents, "doc", "docs"), n(f?.chat, "chat file", "chat")].filter(Boolean);
  return parts.length ? parts.join(" · ") : "No files yet";
}

// #4847 M47: Last activity (the newest upload, touch, note or move) is the default sort.
export const LIBRARY_SORTS = Object.freeze([
  Object.freeze({ value: "last_activity", label: "Last activity" }),
  Object.freeze({ value: "last_upload", label: "Last upload" }),
  Object.freeze({ value: "name", label: "Name" }),
  Object.freeze({ value: "most_files", label: "Most files" }),
  Object.freeze({ value: "setup", label: "Setup progress" }),
]);

/** A folder's title and subtitle: the business is the title; the person shows under it only when known. */
export function folderTitle(f) {
  const unknown = f?.person_known === false;
  const business = String(f?.business || "").trim();
  if (business) return { title: business, subtitle: unknown ? null : (f?.name || null) };
  return { title: f?.name || "No name yet", subtitle: null };
}

export const LIBRARY_FILTERS = Object.freeze({
  setup: Object.freeze([
    Object.freeze({ value: "", label: "Any setup" }),
    Object.freeze({ value: "not_sent", label: "Setup: not sent" }),
    Object.freeze({ value: "waiting", label: "Setup: waiting" }),
    Object.freeze({ value: "done", label: "Setup: done" }),
  ]),
  files: Object.freeze([
    Object.freeze({ value: "", label: "Files or not" }),
    Object.freeze({ value: "yes", label: "Has files" }),
    Object.freeze({ value: "no", label: "Empty" }),
  ]),
  brand_group: Object.freeze([
    Object.freeze({ value: "", label: "Brand group: any" }),
    Object.freeze({ value: "yes", label: "Brand group: yes" }),
    Object.freeze({ value: "no", label: "Brand group: no" }),
  ]),
});

/** The filters to send: only the ones set. */
export function filtersToSend(f) {
  const out = {};
  for (const k of ["setup", "files", "brand_group", "stage", "owner"]) if (f?.[k]) out[k] = f[k];
  return out;
}

/** Restore is possible until purge_after; "Restorable until 11 Jan". */
export function restoreWords(file) {
  const d = shortDate(file?.purge_after);
  return d ? `Restorable until ${d}` : "";
}

/** A delete reason must be 3 to 300 characters. */
export function reasonProblem(reason) {
  const r = String(reason || "").trim();
  if (r.length < 3) return "Say why in a few words (3 characters or more).";
  if (r.length > 300) return "Keep the reason to 300 characters.";
  return "";
}

/** "Initials" of a person (two letters), "?" when nobody is named. */
export function initials(name, unknown = false) {
  if (unknown) return "?";
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : parts[0].slice(0, 2)).toUpperCase();
}

// ───────────────────────────── #4847 B3: upload links, share links, Used on, Drive import ─────────────────────────────

/** Where an upload link's files go. Staff pick one every time (Seth, 12 Dec): there is no default. */
export const UPLOAD_TARGETS = MOVE_TARGETS;
export const MAX_OPEN_UPLOAD_LINKS = 5;

/**
 * A link the host sees, on the local test stack: host.usemingla.com and files.usemingla.com become the local
 * servers when the env names them. Copy always gives the real address (what goes in a message).
 */
export function localWebUrl(url, env = {}) {
  const u = String(url || "");
  if (env.host && u.startsWith("https://host.usemingla.com")) return env.host.replace(/\/$/, "") + u.slice("https://host.usemingla.com".length);
  if (env.files && u.startsWith("https://files.usemingla.com")) return env.files.replace(/\/$/, "") + u.slice("https://files.usemingla.com".length);
  return u;
}

const timeWords = (iso, now = Date.now()) => {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  const today = new Date(now);
  const same = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  return same ? `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")} today` : shortDate(iso);
};

/** "6 files · last 10:20 today · to Brand assets › Photos · ends 11 Jan" (an upload link's line). */
export function uploadLinkLine(link, now = Date.now()) {
  const n = Number(link?.files_count) || 0;
  const parts = [n ? `${n} ${n === 1 ? "file" : "files"}` : "No files yet"];
  if (link?.last_upload_at) parts.push(`last ${timeWords(link.last_upload_at, now)}`);
  if (link?.target_words) parts.push(`to ${link.target_words}`);
  if (link?.state === "open" && link?.expires_at) parts.push(`ends ${shortDate(link.expires_at)}`);
  if (link?.state === "expired") parts.push(`ended ${shortDate(link.expires_at)}`);
  return parts.join(" · ");
}

/** "Made by Sam · 12 Dec" and, when stopped, "· stopped by Tao · 13 Dec". */
export function linkWhoWords(link) {
  const made = `Made by ${link?.created_by_name || "staff"}${link?.created_at ? ` · ${shortDate(link.created_at)}` : ""}`;
  return link?.stopped_at ? `${made} · stopped by ${link.stopped_by_name || "staff"} · ${shortDate(link.stopped_at)}` : made;
}

/** The words a person sends with an upload link (WhatsApp prefill). Never sent by Mingla: a person presses send. */
export function uploadLinkMessage(url, note, firstName) {
  const hi = firstName ? `Hi ${firstName}, ` : "Hi, ";
  return `${hi}${note ? `${note.replace(/[.!?]?$/, "")}: ` : "could you send me your files here? "}${url}\nNo sign-in needed. It works for 30 days.`;
}

export const SHARE_DAYS = Object.freeze([
  Object.freeze({ value: 1, label: "1 day" }),
  Object.freeze({ value: 7, label: "7 days" }),
  Object.freeze({ value: 30, label: "30 days" }),
  Object.freeze({ value: 90, label: "90 days" }),
]);

/** "2 files · opened 3 times · 1 download · ends 19 Dec". */
export function shareLinkLine(s) {
  const n = Number(s?.files) || 0;
  const o = Number(s?.opened_count) || 0;
  const d = Number(s?.downloads) || 0;
  const parts = [`${n} ${n === 1 ? "file" : "files"}`, o ? `opened ${o} ${o === 1 ? "time" : "times"}` : "not opened yet"];
  if (d) parts.push(`${d} ${d === 1 ? "download" : "downloads"}`);
  if (s?.state === "open" && s?.expires_at) parts.push(`ends ${shortDate(s.expires_at)}`);
  return parts.join(" · ");
}

/**
 * "Used on" in plain data: each use with its words and the side panel it opens (a brand, an offering, the Brand
 * assets copy), or none (a setup item).
 */
export function usedOnItems(usedOn) {
  return (Array.isArray(usedOn) ? usedOn : []).map((u, i) => {
    if (typeof u === "string") return { key: `u${i}`, words: u, open: null };
    const open = u.kind === "brand" && u.brand_id ? { kind: "brand", id: u.brand_id }
      : u.kind === "offering" && u.event_id ? { kind: "offering", id: u.event_id }
        : u.kind === "assets" && u.file_id ? { kind: "file", id: u.file_id } : null;
    return { key: `${u.kind || "u"}:${u.brand_id || u.event_id || u.file_id || i}:${u.role || ""}`, words: String(u.words || ""), open };
  });
}

/** Why a Drive folder was proposed for a card. */
export const IMPORT_WHY = Object.freeze({ same_folder: "Same Drive folder", same_name: "Same name", none: "No match" });

/** "48 files · 610 MB" (and "· 3 contracts stay in Drive"). */
export function importFolderLine(f) {
  const n = Number(f?.files) || 0;
  const parts = [`${n} ${n === 1 ? "file" : "files"} · ${sizeLabel(f?.bytes)}`];
  if (Number(f?.copy_files) !== n) parts.push(`${Number(f?.copy_files) || 0} to copy`);
  if (Number(f?.contract_files)) parts.push(`${f.contract_files} ${f.contract_files === 1 ? "contract stays" : "contracts stay"} in Drive`);
  if (Number(f?.chat?.files)) parts.push(`${f.chat.files} chat ${f.chat.files === 1 ? "file" : "files"} on Drive`);
  return parts.join(" · ");
}

/** A Drive import batch's headline: "38 folders · 612 files · 9.8 GB · contracts are not copied". */
export function importTotalsLine(t) {
  if (!t) return "";
  return `${Number(t.folders) || 0} folders · ${Number(t.files) || 0} files · ${sizeLabel(t.bytes)} · contracts are not copied`;
}
