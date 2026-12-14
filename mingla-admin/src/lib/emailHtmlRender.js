// Issue #4847 M39: an email's HTML made safe to draw in the thread panel (browser only: it uses DOMParser).
//
//   cleanEmailHtml(html, { hideQuoted })  a DOM allow-list on top of the server's cleaning: scripts, frames, objects,
//       forms, meta, base, link and SVG go; every on* handler goes; links and pictures keep only http(s), mailto, tel,
//       #anchors and data:image; style attributes and <style> lose expressions, imports and script URLs; tracking
//       pixels go (1x1 or hidden pictures, our own forms-track pixel); our tracked links point at their target; links
//       open in a new tab without a referrer. With hideQuoted the older email quoted under a reply (Gmail, Apple Mail,
//       Outlook, Yahoo) is taken out; hasQuoted says whether there was any.
//   measureEmailHeight(parts, width)      the height the email needs at that width: the cleaned HTML is laid out
//       in a hidden shadow-DOM box (its styles stay inside it, nothing runs: handlers were removed and inserted HTML
//       never runs scripts), after its pictures load. The iframe itself stays sandboxed with no scripts and no
//       same-origin, so it can never be measured from inside.
import { EMAIL_FRAME_RESET, withoutOurTracking } from "./emailThreadModel.js";

const DROP = "script,iframe,frame,frameset,object,embed,applet,noscript,template,svg,math,meta,base,link,portal,audio,video,canvas,input,textarea,select,option,button";
const URL_ATTRS = ["href", "src", "action", "formaction", "background", "poster", "xlink:href", "lowsrc", "dynsrc", "longdesc", "cite", "srcset"];
const QUOTED = [
  ".gmail_quote", ".gmail_quote_container", "blockquote[type=cite]", ".yahoo_quoted", "#divRplyFwdMsg", "#appendonsend",
  ".moz-cite-prefix", "div[id^=mail-editor-reference-message-container]",
].join(",");
const BAD_CSS = /expression\s*\(|javascript:|vbscript:|behavior\s*:|-moz-binding|@import/i;

function safeUrl(value, attr) {
  const v = Array.from(String(value || "")).filter((ch) => {
    const n = ch.codePointAt(0) || 0;
    return n > 0x20 && (n < 0x7f || n > 0x9f);
  }).join("").toLowerCase();
  if (!/^[a-z][a-z0-9+.-]*:/.test(v)) return true;
  if (/^(https?|mailto|tel):/.test(v)) return true;
  return attr === "src" && /^data:image\/(png|gif|jpe?g|webp);/.test(v);
}

function isPixel(img) {
  const w = img.getAttribute("width");
  const h = img.getAttribute("height");
  const tiny = (x) => x !== null && /^\s*[01](px)?\s*$/i.test(x);
  const st = (img.getAttribute("style") || "").toLowerCase();
  const sw = st.match(/(?:^|;)\s*width\s*:\s*([0-9.]+)px/)?.[1];
  const sh = st.match(/(?:^|;)\s*height\s*:\s*([0-9.]+)px/)?.[1];
  return (tiny(w) && tiny(h)) || (sw !== undefined && sh !== undefined && Number(sw) <= 1 && Number(sh) <= 1)
    || /\/forms-track\?o=/.test(img.getAttribute("src") || "")
    || (/display\s*:\s*none/.test(st) && !img.getAttribute("alt"));
}

function cleanCss(css) {
  return String(css || "").replace(/@import[^;]*;?/gi, "").replace(/expression\s*\([^)]*\)/gi, "")
    .replace(/(javascript|vbscript):/gi, "").replace(/behavior\s*:[^;}]*/gi, "").replace(/-moz-binding\s*:[^;}]*/gi, "");
}

/** The cleaned email: its <style> rules, its body HTML, the body's own look, and whether it quotes an older email. */
export function cleanEmailHtml(html, { hideQuoted = true } = {}) {
  const doc = new DOMParser().parseFromString(withoutOurTracking(html), "text/html");
  doc.querySelectorAll(DROP).forEach((n) => n.remove());
  doc.querySelectorAll("form").forEach((f) => f.replaceWith(...f.childNodes));
  doc.querySelectorAll("img").forEach((img) => { if (isPixel(img)) img.remove(); });
  doc.querySelectorAll("*").forEach((el) => {
    for (const a of [...el.attributes]) {
      const name = a.name.toLowerCase();
      if (name.startsWith("on") || name === "srcdoc" || name === "http-equiv") el.removeAttribute(a.name);
      else if (URL_ATTRS.includes(name) && (name === "srcset" || !safeUrl(a.value, name))) el.removeAttribute(a.name);
      else if (name === "style" && BAD_CSS.test(a.value)) el.removeAttribute(a.name);
    }
    if (el.tagName === "A") { el.setAttribute("target", "_blank"); el.setAttribute("rel", "noopener noreferrer"); }
    if (el.tagName === "IMG") el.setAttribute("referrerpolicy", "no-referrer");
  });
  const quoted = doc.body.querySelectorAll(QUOTED);
  const hasQuoted = quoted.length > 0;
  if (hideQuoted) {
    quoted.forEach((q) => {
      // Outlook: the "From:… Sent:…" block and everything after it is the older email.
      if (q.id === "divRplyFwdMsg" || q.id === "appendonsend") {
        let n = q.nextSibling;
        while (n) { const next = n.nextSibling; n.remove(); n = next; }
      }
      q.remove();
    });
  }
  const styles = [...doc.querySelectorAll("style")].map((s) => `<style>${cleanCss(s.textContent).replace(/<\/?style[^>]*>/gi, "")}</style>`).join("");
  doc.querySelectorAll("style").forEach((s) => s.remove());
  const keep = ["bgcolor", "style", "dir", "lang", "class"];
  const bodyAttrs = [...doc.body.attributes].filter((a) => keep.includes(a.name.toLowerCase()) && !BAD_CSS.test(a.value))
    .map((a) => `${a.name}="${a.value.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`).join(" ");
  return { styles, body: doc.body.innerHTML, bodyAttrs, hasQuoted };
}

// @media rules in the shadow copy follow the email's width (as they do inside the iframe), not the window's.
function mediaForWidth(css, width) {
  return css.replace(/@media([^{]*)\{/gi, (all, cond) => {
    const max = cond.match(/max-width\s*:\s*([0-9.]+)px/i);
    const min = cond.match(/min-width\s*:\s*([0-9.]+)px/i);
    if (!max && !min) return all;
    const ok = (!max || width <= Number(max[1])) && (!min || width >= Number(min[1]));
    return ok ? "@media all{" : "@media not all{";
  });
}

/** The height (px) the email needs at `width`, measured in a hidden shadow-DOM box after its pictures load. */
export async function measureEmailHeight(parts, width, { waitMs = 2500 } = {}) {
  if (typeof document === "undefined" || !width) return 0;
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = `position:absolute;left:-100000px;top:0;width:${Math.round(width)}px;visibility:hidden;pointer-events:none;contain:layout style`;
  const root = host.attachShadow({ mode: "open" });
  const reset = EMAIL_FRAME_RESET.replace(/(^|})\s*html\{/g, "$1:host{").replace(/(^|})\s*body\{/g, "$1.mingla-body{");
  const styles = mediaForWidth(parts.styles || "", width).replace(/(^|[{},\s])(html|body)(?=[\s,{.#:[>])/gi, "$1.mingla-body");
  root.innerHTML = `<style>:host{all:initial;display:block}${reset}</style>${styles}<div class="mingla-body">${parts.body || ""}</div>`;
  const box = root.querySelector(".mingla-body");
  const bodyStyle = (parts.bodyAttrs || "").match(/style="([^"]*)"/)?.[1];
  if (bodyStyle && box) box.setAttribute("style", bodyStyle.replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
  document.body.appendChild(host);
  try {
    const imgs = [...root.querySelectorAll("img")].filter((i) => !i.complete);
    if (imgs.length) {
      await Promise.race([
        Promise.all(imgs.map((i) => new Promise((ok) => { i.addEventListener("load", ok, { once: true }); i.addEventListener("error", ok, { once: true }); }))),
        new Promise((ok) => setTimeout(ok, waitMs)),
      ]);
    }
    return Math.ceil(box ? box.getBoundingClientRect().height : 0);
  } finally {
    host.remove();
  }
}
