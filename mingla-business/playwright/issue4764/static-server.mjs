// #4764 — serves a local `expo export -p web` (DIST_4764, default ./dist) with
// SPA fallback, so /auth boots the real exported Host app. Every request off
// this origin is answered or aborted in-test (sign-in-sweep.spec.ts), so
// nothing reaches a real backend.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(process.env.DIST_4764 || "dist");
const port = Number(process.env.PORT_4764 ?? 43764);
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".mp4": "video/mp4",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

async function isFile(file) {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
  if (url.pathname === "/health") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("issue-4764-ready");
    return;
  }
  const wanted = path.join(root, decodeURIComponent(url.pathname));
  if (wanted !== root && !wanted.startsWith(root + path.sep)) {
    res.writeHead(403);
    res.end();
    return;
  }
  let file = path.join(root, "index.html");
  for (const candidate of [wanted, path.join(wanted, "index.html"), `${wanted}.html`]) {
    if (await isFile(candidate)) {
      file = candidate;
      break;
    }
  }
  const body = await readFile(file);
  res.writeHead(200, { "Content-Type": types[path.extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" });
  res.end(body);
}).listen(port, "127.0.0.1", () => console.log(`issue #4764 static server on ${port} (${root})`));
