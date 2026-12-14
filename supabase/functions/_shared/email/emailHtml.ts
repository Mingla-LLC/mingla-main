// #4847 M39: an email's real HTML, kept on the card so the thread panel shows it as the person saw it.
//
//   messageParts(payload)   a Gmail message (format=full) → its plain text, its HTML (text/html part) and the
//                           attachments with their sizes. A message with no plain part gets its words from the HTML.
//   scrubEmailHtml(html)    cleans HTML from outside before it is kept: no scripts, frames, objects, forms, meta,
//                           base or link tags, no event handlers, no javascript:/vbscript:/data: links (pictures
//                           excepted), no tracking pixels (1x1 images, known open-tracking hosts, our own forms-track
//                           pixel); our forms-track click links point straight at their target again. Inline cid:
//                           pictures can't be shown here, so they become an honest "[Image: …]" placeholder.
//                           The Admin panel cleans again with a DOM allow-list and renders inside a sandboxed iframe
//                           with no scripts: this is the second wall, not the only one.
//   keepableHtml(html)      the HTML to keep and its state: kept, text_only (no HTML) or too_large (over 512 KB).
//   htmlToText(html)        the words of an HTML email (for the snippet when there is no plain part).
//
// MINGLA-INVARIANT: I-CARD-EMAIL-HTML-CLEANED | issue #4847 | HTML from outside is scrubbed (scripts, frames, handlers,
//   javascript: links and tracking pixels removed) before it is kept, and never kept over 512 KB.
//   Test: admin-send-email/issue_4847_email_html.implementor.test.ts.

export const HTML_CAP_BYTES = 524_288;
export type HtmlState = "kept" | "text_only" | "too_large";

export type GmailPart = {
  mimeType?: string;
  filename?: string;
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailPart[];
  headers?: { name: string; value: string }[];
};

function b64urlText(s: string): string {
  const b = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b.padEnd(Math.ceil(b.length / 4) * 4, "="));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/** The plain text, the HTML and the attachments (name, size in bytes) of a Gmail message payload. */
export function messageParts(payload: GmailPart | undefined): {
  text: string;
  html: string | null;
  attachments: Array<{ name: string; size: number }>;
} {
  const texts: string[] = [];
  const htmls: string[] = [];
  const attachments: Array<{ name: string; size: number }> = [];
  const walk = (p: GmailPart | undefined) => {
    if (!p) return;
    const type = (p.mimeType ?? "").toLowerCase();
    if (p.filename) {
      attachments.push({
        name: p.filename.slice(0, 200),
        size: Math.max(0, Number(p.body?.size ?? 0) || 0),
      });
    } else if (type === "text/plain" && p.body?.data) {
      texts.push(b64urlText(p.body.data));
    } else if (type === "text/html" && p.body?.data) {
      htmls.push(b64urlText(p.body.data));
    }
    for (const c of p.parts ?? []) walk(c);
  };
  walk(payload);
  const html = htmls.length ? htmls.join("\n") : null;
  const text = texts.length ? texts.join("\n") : html ? htmlToText(html) : "";
  return {
    text: text.slice(0, 100_000),
    html,
    attachments: attachments.slice(0, 50),
  };
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** HTML entities decoded (named basics and numeric), for reading an attribute or the words. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);?/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X"
        ? parseInt(e.slice(2), 16)
        : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000
        ? String.fromCodePoint(n)
        : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** The words of an HTML email: block ends become line breaks, tags go, entities are decoded. */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(script|style|head|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|tr|li|h[1-6]|blockquote|table)\s*>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  ).replace(/[ \t\f\v ]+/g, " ").replace(/ *\n */g, "\n").replace(
    /\n{3,}/g,
    "\n\n",
  ).trim();
}

const DROP_WITH_CONTENT =
  /<(script|iframe|object|embed|applet|frameset|noscript|template|svg|math|textarea|select)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const DROP_TAG =
  /<\/?(script|iframe|object|embed|applet|frame|frameset|noscript|template|svg|math|form|input|button|textarea|select|option|meta|link|base|portal)\b[^>]*>/gi;
const URL_ATTRS = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "background",
  "poster",
  "xlink:href",
  "lowsrc",
  "dynsrc",
  "longdesc",
  "cite",
]);
// Open-tracking hosts and paths (a picture that only tells the sender the email was opened).
const TRACKER = [
  /\/functions\/v1\/forms-track\?o=/i,
  /[?&]o=[0-9a-f-]{36}\./i,
  /\/track\/open/i,
  /\/wf\/open\b/i,
  /\/open\.(php|aspx|gif)\b/i,
  /mailtrack\.io/i,
  /list-manage\.com\/track/i,
  /\/e\/o\//i,
  /pixel\.(gif|png)\b/i,
  /\/(beacon|pixel)\b/i,
  /mailstat\.us|getnotify\.com|bananatag|yesware|streak\.com\/.*\/t|mixmax\.com\/api\/track|superhuman\.com\/.*\/open/i,
];

/** Is this <img …> tag a tracking pixel (1x1, zero-size, hidden or a known open-tracker)? */
export function isTrackingPixel(tag: string): boolean {
  const attrs = attributesOf(tag);
  const src = decodeEntities(attrs.get("src") ?? "");
  if (TRACKER.some((r) => r.test(src))) return true;
  const tiny = (v: string | undefined) =>
    v !== undefined && /^\s*[01](px)?\s*$/i.test(v);
  const style = (attrs.get("style") ?? "").toLowerCase();
  const sw = style.match(/(?:^|;)\s*width\s*:\s*([0-9.]+)px/)?.[1];
  const sh = style.match(/(?:^|;)\s*height\s*:\s*([0-9.]+)px/)?.[1];
  if (
    (tiny(attrs.get("width")) && tiny(attrs.get("height"))) ||
    (sw !== undefined && sh !== undefined && Number(sw) <= 1 && Number(sh) <= 1)
  ) {
    return true;
  }
  return /display\s*:\s*none/.test(style) && !attrs.get("alt");
}

function attributesOf(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  const body = tag.replace(/^<[a-zA-Z][\w:-]*/, "").replace(/\/?>$/, "");
  for (
    const m of body.matchAll(
      /([^\s"'<>\/=]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g,
    )
  ) {
    out.set(m[1].toLowerCase(), m[3] ?? m[4] ?? m[5] ?? "");
  }
  return out;
}

/** A link or picture address that is safe to keep: http(s), mailto, tel, #, cid (pictures) or data:image. */
export function safeUrl(raw: string, attr: string): boolean {
  // Spaces and control characters are ignored by browsers inside a scheme ("java\tscript:"), so they go first.
  const v = Array.from(decodeEntities(raw)).filter((ch) => {
    const n = ch.codePointAt(0) ?? 0;
    return n > 0x20 && (n < 0x7f || n > 0x9f);
  }).join("").toLowerCase();
  if (!/^[a-z][a-z0-9+.-]*:/.test(v)) return true; // relative, #anchor or //host: no scheme to run
  if (/^(https?|mailto|tel):/.test(v)) return true;
  if (
    attr === "src" &&
    (/^cid:/.test(v) || /^data:image\/(png|gif|jpe?g|webp);/.test(v))
  ) return true;
  return false;
}

/** Our own tracked link (forms-track?s=…&u=…&h=…) → the address it points at; anything else unchanged. */
export function untrackedHref(href: string): string {
  const raw = decodeEntities(href);
  if (!/\/forms-track\?/.test(raw)) return href;
  try {
    const u = new URL(raw).searchParams.get("u");
    return u && /^https?:\/\//i.test(u)
      ? u.replace(/&/g, "&amp;").replace(/"/g, "&quot;")
      : href;
  } catch {
    return href;
  }
}

function cleanTag(tag: string): string {
  const name = (tag.match(/^<\/?([a-zA-Z][\w:-]*)/)?.[1] ?? "").toLowerCase();
  if (tag.startsWith("</")) return `</${name}>`;
  if (name === "img" && isTrackingPixel(tag)) return "";
  const attrs = attributesOf(tag);
  if (
    name === "img" && /^\s*cid:/i.test(decodeEntities(attrs.get("src") ?? ""))
  ) {
    const alt = (attrs.get("alt") ?? "").replace(/[<>"]/g, "").trim();
    return `<span data-mingla-cid="">[Image${alt ? `: ${alt}` : ""}]</span>`;
  }
  const kept: string[] = [];
  for (const [k, v] of attrs) {
    if (
      k.startsWith("on") || k === "srcset" || k === "formaction" ||
      k === "http-equiv" || k === "srcdoc"
    ) continue;
    if (URL_ATTRS.has(k) && !safeUrl(v, k)) continue;
    let value = v;
    if (k === "style") {
      const s = decodeEntities(v);
      if (
        /expression\s*\(|javascript:|vbscript:|behavior\s*:|-moz-binding/i.test(
          s,
        )
      ) continue;
    }
    if (name === "a" && k === "href") value = untrackedHref(v);
    kept.push(`${k}="${value.replace(/"/g, "&quot;")}"`);
  }
  const selfClose = /\/>$/.test(tag) ? " /" : "";
  return `<${name}${kept.length ? " " + kept.join(" ") : ""}${selfClose}>`;
}

function cleanStyle(css: string): string {
  return css
    .replace(/@import[^;]*;?/gi, "")
    .replace(/expression\s*\([^)]*\)/gi, "")
    .replace(/(javascript|vbscript):/gi, "")
    .replace(/behavior\s*:[^;}]*/gi, "")
    .replace(/-moz-binding\s*:[^;}]*/gi, "")
    .replace(/<\/?style[^>]*>/gi, "");
}

/** HTML from outside, cleaned before it is kept (see the header). */
export function scrubEmailHtml(html: string): string {
  let out = String(html ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "")
    .replace(DROP_WITH_CONTENT, "")
    .replace(DROP_TAG, "");
  // <style> blocks keep their rules (the email's own look), minus imports, expressions and script URLs.
  const styles: string[] = [];
  out = out.replace(
    /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi,
    (_m, css: string) => {
      styles.push(`<style>${cleanStyle(css)}</style>`);
      return `\ue000${styles.length - 1}\ue000`;
    },
  );
  out = out.replace(/<\/?[a-zA-Z][^>]*>/g, (tag) => cleanTag(tag));
  return out.replace(
    /\ue000(\d+)\ue000/g,
    (_m, i: string) => styles[Number(i)] ?? "",
  );
}

/** The HTML to keep (cleaned) and its state: kept, text_only (none) or too_large (over 512 KB, shown as text). */
export function keepableHtml(
  html: string | null | undefined,
): { html: string | null; state: HtmlState } {
  if (!html || !html.trim()) return { html: null, state: "text_only" };
  const clean = scrubEmailHtml(html);
  if (new TextEncoder().encode(clean).length > HTML_CAP_BYTES) {
    return { html: null, state: "too_large" };
  }
  return { html: clean, state: "kept" };
}

/** Our own email's HTML exactly as sent, or too_large over 512 KB (never cleaned: it is the email we sent). */
export function sentHtml(
  html: string | null | undefined,
): { html: string | null; state: HtmlState } {
  if (!html || !html.trim()) return { html: null, state: "text_only" };
  if (new TextEncoder().encode(html).length > HTML_CAP_BYTES) {
    return { html: null, state: "too_large" };
  }
  return { html, state: "kept" };
}
