// #4847 B3 — files.usemingla.com/f/<code>: a share link for library files (M35, spec Part 3 § U, Seth 12 Dec: our own
// subdomain, no paid Supabase custom domain).
//
//   GET /f/<code>              a page with the shared files (name, type, size, a thumbnail when one is stored) and a
//                              Download button for each, in the paper and ink house style; noindex; no script.
//   GET /f/<code>/<file>       the file's bytes, STREAMED through this server (never a redirect), so the person who
//                              opens the link only ever sees usemingla.com. ?t=thumb streams the stored thumbnail.
//
// The code is the only key: host-setup-upload looks up its sha256 (host_file_share_get / host_file_share_file) and
// answers a 5-minute storage link that only this server sees. A stopped or expired link is a clean "This link is
// closed" page (410). Nothing here reads a card, a brand or another file.
const { Readable } = require("node:stream");
const { SUPABASE_ANON_KEY, SUPABASE_URL } = require("./supabaseRpc");

const CODE = /^[A-Za-z0-9]{12}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FN = () => `${SUPABASE_URL}/functions/v1/host-setup-upload`;

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const first = (value) => (Array.isArray(value) ? value[0] : value);

const sizeWords = (bytes) => {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
};
const KIND_WORDS = { image: "Picture", video: "Video", audio: "Audio", document: "Document" };
const typeWords = (f) => {
  if (f.mime === "application/pdf") return "PDF";
  return KIND_WORDS[f.kind] || "File";
};
const tile = (f) => {
  const ext = String(f.name || "").split(".").pop();
  return escapeHtml((ext && ext.length <= 4 ? ext : typeWords(f)).toUpperCase().slice(0, 4));
};
const dateWords = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
};

/** A file name that is safe in a Content-Disposition header (ASCII fallback plus the UTF-8 name). */
const disposition = (kind, name) => {
  const clean = String(name || "file").replace(/[\r\n"\\]/g, "").slice(0, 200) || "file";
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`;
};

const callShare = async (query, fetcher) => {
  const response = await fetcher(`${FN()}?${query}`, {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, json };
};

const STYLE = ":root{color-scheme:light;--paper:#f6f1e9;--ink:#141414;--muted:#55504a;--line:#ddd5c9;--well:#ece5da}*{box-sizing:border-box}"
  + "body{margin:0;background:var(--paper);color:var(--ink);font-family:Geist,Inter,system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}"
  + ".shell{max-width:640px;margin:0 auto;padding:28px 16px 48px}.mark{display:inline-grid;place-items:center;width:32px;height:32px;border-radius:8px;background:#ff7a3d;font-weight:800}"
  + "h1{font-family:'Instrument Serif',Georgia,serif;font-weight:400;font-size:clamp(30px,7vw,42px);line-height:1.08;margin:14px 0 6px}"
  + ".sub{color:var(--muted);font-size:15px;line-height:1.5;margin:0 0 22px}ul{list-style:none;margin:0;padding:0;border-top:1px solid var(--line)}"
  + "li{display:flex;align-items:center;gap:12px;padding:12px 0;border-bottom:1px solid var(--line)}"
  + ".thumb{width:56px;height:56px;border-radius:10px;object-fit:cover;background:var(--well);flex:none}"
  + ".tile{width:56px;height:56px;border-radius:10px;border:1px solid var(--line);display:grid;place-items:center;font-size:11px;font-weight:800;color:var(--muted);flex:none;letter-spacing:.04em}"
  + ".meta{flex:1;min-width:0}.name{font-weight:600;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.info{color:var(--muted);font-size:13px;margin-top:2px}"
  + ".btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 16px;border-radius:10px;background:var(--ink);color:var(--paper);font-weight:700;font-size:15px;text-decoration:none;white-space:nowrap;flex:none}"
  + ".btn:focus-visible{outline:3px solid #ff7a3d;outline-offset:2px}.foot{color:var(--muted);font-size:13px;margin-top:22px}"
  + "@media (prefers-color-scheme:dark){:root{color-scheme:dark;--paper:#121110;--ink:#f6f1e9;--muted:#bdb5aa;--line:#2e2b28;--well:#1f1d1b}}";

const page = (title, inner) => `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(title)} · Mingla</title>
<meta name="robots" content="noindex,nofollow,noarchive" />
<meta name="referrer" content="no-referrer" />
<style>${STYLE}</style>
</head><body><main class="shell"><span class="mark" aria-label="Mingla" role="img">M</span>${inner}</main></body></html>`;

const closedPage = (status) => page(
  status === 404 ? "This link is not valid" : "This link is closed",
  status === 404
    ? "<h1>This link is not valid</h1><p class=\"sub\">Check you copied the whole link.</p>"
    : "<h1>This link is closed</h1><p class=\"sub\">Ask the person at Mingla who sent it for a new one.</p>",
);

const listPage = (code, view) => {
  const files = Array.isArray(view.files) ? view.files : [];
  const until = dateWords(view.expires_at);
  const rows = files.map((f) => {
    const href = `/f/${code}/${encodeURIComponent(f.id)}`;
    const pic = f.has_thumb
      ? `<img class="thumb" src="${href}?t=thumb" alt="" loading="lazy" width="56" height="56" />`
      : `<span class="tile" aria-hidden="true">${tile(f)}</span>`;
    return `<li>${pic}<div class="meta"><div class="name">${escapeHtml(f.name)}</div><div class="info">${escapeHtml(typeWords(f))} · ${escapeHtml(sizeWords(f.size_bytes))}</div></div>`
      + `<a class="btn" href="${href}" download aria-label="Download ${escapeHtml(f.name)}">Download</a></li>`;
  }).join("");
  const count = `${files.length} ${files.length === 1 ? "file" : "files"}`;
  return page(view.title || "Files from Mingla",
    `<h1>${escapeHtml(view.title || "Files from Mingla")}</h1><p class="sub">Shared by Mingla · ${count}${until ? ` · this link works until ${escapeHtml(until)}` : ""}</p>`
    + (files.length ? `<ul>${rows}</ul>` : "<p class=\"sub\">There are no files on this link any more.</p>")
    + "<p class=\"foot\">Files are sent straight from Mingla. Nothing to sign in to.</p>");
};

const sendHtml = (res, status, html) => {
  res.statusCode = status;
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.setHeader("cache-control", "private, no-store");
  res.setHeader("x-robots-tag", "noindex, nofollow");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("x-content-type-options", "nosniff");
  res.end(html);
};

/** The page or one file's bytes. fetcher is injectable for tests. */
const handleFileShare = async (req, res, fetcher = fetch) => {
  const code = String(first(req.query?.code) || "");
  const file = first(req.query?.file);
  if (!CODE.test(code)) return sendHtml(res, 404, closedPage(404));
  try {
    if (file === undefined || file === null || file === "") {
      const r = await callShare(`share=${code}`, fetcher);
      if (r.status === 410 || r.status === 404) return sendHtml(res, r.status, closedPage(r.status));
      if (r.status !== 200) return sendHtml(res, 503, page("Try again", "<h1>We couldn’t open this link</h1><p class=\"sub\">Try again in a minute.</p>"));
      return sendHtml(res, 200, listPage(code, r.json));
    }
    if (!UUID.test(String(file))) return sendHtml(res, 404, closedPage(404));
    const thumb = first(req.query?.t) === "thumb";
    const r = await callShare(`share=${code}&file=${file}&variant=${thumb ? "thumb" : "source"}`, fetcher);
    if (r.status === 410 || r.status === 404) return sendHtml(res, r.status, closedPage(r.status));
    if (r.status !== 200 || typeof r.json.url !== "string") return sendHtml(res, 503, page("Try again", "<h1>We couldn’t get this file</h1><p class=\"sub\">Try again in a minute.</p>"));
    const upstream = await fetcher(r.json.url);
    if (!upstream.ok || !upstream.body) return sendHtml(res, 502, page("Try again", "<h1>We couldn’t get this file</h1><p class=\"sub\">Try again in a minute.</p>"));
    res.statusCode = 200;
    res.setHeader("content-type", thumb ? "image/jpeg" : (r.json.mime || upstream.headers.get("content-type") || "application/octet-stream"));
    const length = upstream.headers.get("content-length");
    if (length) res.setHeader("content-length", length);
    res.setHeader("content-disposition", disposition(thumb ? "inline" : "attachment", r.json.name));
    res.setHeader("cache-control", "private, no-store");
    res.setHeader("x-robots-tag", "noindex, nofollow");
    res.setHeader("x-content-type-options", "nosniff");
    await new Promise((done, fail) => {
      const stream = Readable.fromWeb(upstream.body);
      stream.on("error", fail);
      res.on("finish", done);
      res.on("close", done);
      stream.pipe(res);
    });
    return undefined;
  } catch {
    if (!res.headersSent) return sendHtml(res, 503, page("Try again", "<h1>We couldn’t open this link</h1><p class=\"sub\">Try again in a minute.</p>"));
    res.end();
    return undefined;
  }
};

module.exports = { handleFileShare, disposition, CODE };
