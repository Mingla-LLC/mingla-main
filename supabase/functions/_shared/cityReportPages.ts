/**
 * Issue #5023: City report. Opens a public "what's on" page: a newspaper's list, a city guide, a festival's own site.
 *
 * Rules: never a ticket or social site's page; only https on the public internet; only when the site's robots file
 * allows it, checked again after every redirect; one page, ten seconds, two megabytes. What comes back is text written
 * by strangers and is treated exactly like a search result.
 */
import { assertSafePublicUrl, fetchPublicUrl, type FetchPublicUrlDeps } from "./agentWebResearch.ts";
import { cut, isTicketOrSocial, siteOf } from "./cityReportScan.ts";

export const PAGE_AGENT = "Mingla-CityReport/1.0 (+https://usemingla.com)";
const AGENT_NAME = "mingla-cityreport";
const PAGE_MS = 10_000;
const PAGE_BYTES = 2_000_000;
const ROBOTS_BYTES = 200_000;
export const PAGE_CHARS = 10_000;

export interface CityPage {
  title: string;
  text: string;
}

async function readUpTo(response: Response, max: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let out = "";
  let size = 0;
  while (size < max) {
    const { done, value } = await reader.read();
    if (done) return out + decoder.decode();
    size += value.byteLength;
    out += decoder.decode(value, { stream: true });
  }
  await reader.cancel().catch(() => {});
  return out;
}

/** "*" stands for anything, "$" for the end. Walks the text once, so a hostile rule cannot stall a scan. */
function ruleMatches(rule: string, path: string): boolean {
  const end = rule.endsWith("$");
  const parts = (end ? rule.slice(0, -1) : rule).split("*");
  if (!path.startsWith(parts[0])) return false;
  let at = parts[0].length;
  for (const part of parts.slice(1, end ? -1 : undefined)) {
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  if (!end) return true;
  const last = parts.length > 1 ? parts[parts.length - 1] : "";
  return parts.length > 1 ? path.length - last.length >= at && path.endsWith(last) : path.length === at;
}

/** The robots rules for us: our own name's group when there is one, else everybody's. The longest rule wins. */
export function robotsAllow(robots: string, path: string): boolean {
  const groups = new Map<string, [boolean, string][]>();
  let names: string[] = [];
  let open = false;
  for (const line of robots.split(/\r\n|\r|\n/).slice(0, 5_000)) {
    const [, field, value] = /^\s*([a-z-]+)\s*:\s*([^#]*)/i.exec(line) ?? [];
    if (!field) continue;
    if (/^user-agent$/i.test(field)) {
      if (!open) names = [];
      open = true;
      names.push(value.trim().toLowerCase());
      if (!groups.has(names[names.length - 1])) groups.set(names[names.length - 1], []);
    } else if (/^(dis)?allow$/i.test(field)) {
      open = false;
      if (value.trim()) for (const name of names) groups.get(name)!.push([/^allow$/i.test(field), value.trim()]);
    }
  }
  let best = -1;
  let allowed = true;
  for (const [allow, rule] of groups.get(AGENT_NAME) ?? groups.get("*") ?? []) {
    if (!ruleMatches(rule, path) || rule.length < best || (rule.length === best && !allow)) continue;
    best = rule.length;
    allowed = allow;
  }
  return allowed;
}

const DROP = new Set(["script", "style", "noscript", "svg", "nav", "footer", "form", "iframe", "template"]);
const BREAK = new Set(["br", "p", "div", "li", "ul", "ol", "tr", "table", "section", "article", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "dd", "dt"]);
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", eacute: "é", egrave: "è", agrave: "à", ccedil: "ç", euro: "€", pound: "£" };
const plain = (text: string) =>
  text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (all, name: string) => {
    if (name[0] !== "#") return NAMED[name.toLowerCase()] ?? all;
    const at = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return at > 0 && at <= 0x10ffff ? String.fromCodePoint(at) : " ";
  });

/** A page's own words, a line for each block. One pass over the page, whatever is in it. */
export function pageLines(html: string): string[] {
  const lower = html.toLowerCase();
  const missing = new Set<string>();
  let out = "";
  let at = 0;
  while (at < html.length) {
    const tag = html.indexOf("<", at);
    out += html.slice(at, tag < 0 ? undefined : tag);
    if (tag < 0) break;
    if (html.startsWith("<!--", tag)) {
      const end = html.indexOf("-->", tag);
      if (end < 0) break;
      at = end + 3;
      continue;
    }
    const name = /^<\/?([a-z][a-z0-9]*)/.exec(lower.slice(tag, tag + 24))?.[1];
    if (!name) {
      out += "<";
      at = tag + 1;
      continue;
    }
    if (DROP.has(name) && lower[tag + 1] !== "/" && !missing.has(name)) {
      const close = lower.indexOf(`</${name}`, tag);
      if (close >= 0) {
        at = close;
        out += "\n";
        continue;
      }
      missing.add(name);
    }
    out += BREAK.has(name) ? "\n" : " ";
    const end = html.indexOf(">", tag);
    if (end < 0) break;
    at = end + 1;
  }
  return plain(out).split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
}

const DATED = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\b(janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[uû]t|d[ée]cembre)\b|\b\d{1,2}(st|nd|rd|th)\b|\b\d{1,2}[/.]\d{1,2}\b/i;

/** A long page is cut down to the parts that carry dates, so its last events count as much as its introduction. */
export function pageText(lines: string[], max = PAGE_CHARS): string {
  const all = lines.join(" / ");
  if (all.length <= max) return cut(all, max);
  const near = new Set<number>();
  lines.forEach((line, i) => {
    if (DATED.test(line)) for (let n = Math.max(0, i - 2); n <= Math.min(lines.length - 1, i + 2); n++) near.add(n);
  });
  const dated = lines.filter((_, i) => near.has(i)).map((line) => line.slice(0, 600)).join(" / ");
  return cut(dated.length >= 1_000 ? dated : all, max);
}

/** Reads one page, or throws a short reason: page_refused, page_not_allowed, page_http_404, page_not_text, page_empty, page_too_slow. */
export async function readCityPage(link: string, deps: FetchPublicUrlDeps = {}): Promise<CityPage> {
  const signal = AbortSignal.timeout(PAGE_MS);
  const doFetch = deps.fetch ?? fetch;
  const robots = new Map<string, string | null>();
  const mayOpen = async (url: URL) => {
    if (url.protocol !== "https:" || !siteOf(url.href) || isTicketOrSocial(url.hostname)) throw new Error("page_refused");
    if (!robots.has(url.origin)) {
      const { response } = await fetchPublicUrl(new URL("/robots.txt", url), { accept: "text/plain", userAgent: PAGE_AGENT, timeoutMs: 5_000, maxRedirects: 3, signal }, {
        ...deps,
        fetch: async (input, init) => {
          if (new URL(String(input)).protocol !== "https:") throw new Error("page_refused");
          return await doFetch(input, init);
        },
      });
      // No robots file means no rules. A site that refuses to show it, or is broken, is left alone.
      const none = response.status >= 400 && response.status < 500 && ![401, 403, 429].includes(response.status);
      robots.set(url.origin, response.ok ? await readUpTo(response, ROBOTS_BYTES) : none ? "" : null);
      if (!response.ok) await response.body?.cancel();
    }
    const rules = robots.get(url.origin);
    if (rules == null || !robotsAllow(rules, url.pathname + url.search)) throw new Error("page_not_allowed");
  };
  try {
    const { response } = await fetchPublicUrl(assertSafePublicUrl(link), { accept: "text/html", userAgent: PAGE_AGENT, timeoutMs: PAGE_MS, maxRedirects: 3, signal }, {
      ...deps,
      // Called for the first address and for every redirect, before anything is asked of it.
      fetch: async (input, init) => {
        await mayOpen(new URL(String(input)));
        return await doFetch(input, init);
      },
    });
    const html = response.ok && /^(text\/html|application\/xhtml\+xml)/i.test(response.headers.get("content-type") ?? "");
    if (!html) {
      await response.body?.cancel();
      throw new Error(response.ok ? "page_not_text" : `page_http_${response.status}`);
    }
    const body = await readUpTo(response, PAGE_BYTES);
    const text = pageText(pageLines(body));
    if (text.length < 300) throw new Error("page_empty");
    return { title: cut(plain(/<title[^>]*>([^<]{1,400})/i.exec(body)?.[1] ?? ""), 200) || new URL(link).hostname, text };
  } catch (error) {
    if (signal.aborted) throw new Error("page_too_slow");
    const reason = error instanceof Error ? error.message : "";
    throw new Error(/^page_/.test(reason) ? reason : /^PUBLIC_URL_PRIVATE|^PUBLIC_URL_(?!DNS)/.test(reason) ? "page_refused" : "page_unreachable");
  }
}
