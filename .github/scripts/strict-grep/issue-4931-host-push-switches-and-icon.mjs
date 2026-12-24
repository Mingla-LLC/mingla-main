#!/usr/bin/env node
// #4931 — the Host notification settings and the Android status-bar icon stay true.
//   S1 every kind with a switch is a registered category, so saving the switch cannot fail
//   S2 every new host and staff push kind has a switch
//   S3 staff switches show only to Mingla staff, and switches that controlled nothing stay gone
//   I1 the status-bar icon is configured, white on transparent and big enough for every density
//      (Android draws only its shape: a coloured or solid image shows as a grey square)
// Behaviour of the switch list itself: issue_4931_notification_settings.implementor.test.ts.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const B = "mingla-business/";

/** The kinds named in hostChannelPrefKinds.ts: b("x") means business.x, a("x") admin.x, and full names stand alone. */
export function switchKinds(source) {
  const short = [...source.matchAll(/\b([ab])\(([^)]*)\)/g)].flatMap((m) => [...m[2].matchAll(/"([a-z_.]+)"/g)].map((n) => `${m[1] === "a" ? "admin" : "business"}.${n[1]}`));
  return [...short, ...[...source.matchAll(/"((?:business|admin|stripe)\.[a-z_.]+)"/g)].map((m) => m[1])];
}

export function checkSwitches({ list, screen, sql, moments }) {
  const kinds = switchKinds(list);
  const bad = kinds.length > 20 ? [] : [`S1 only ${kinds.length} switch kinds found: the list has moved`];
  for (const kind of kinds) {
    if (!sql.includes(`'${kind}'`)) bad.push(`S1 ${kind} has a switch but no migration registers it`);
    if (screen.includes(`"${kind}"`)) bad.push(`S1 ${kind} has a second switch on the settings screen`);
  }
  for (const [file, source] of Object.entries(moments)) {
    const sent = [...source.matchAll(/^ {2}"((?:business|admin)\.[a-z_.]+)":/gm)].map((m) => m[1]);
    if (sent.length <= 10) bad.push(`S2 only ${sent.length} kinds found in ${file}: its shape has changed`);
    for (const kind of sent) if (!kinds.includes(kind)) bad.push(`S2 ${kind} (${file}) has no switch in the Host app`);
  }
  if (!screen.includes("(staff ? [...HOST_CHANNEL_GROUPS, STAFF_CHANNEL_GROUP] : HOST_CHANNEL_GROUPS)")) bad.push("S3 staff switches must show only to staff");
  for (const dead of ['label="Scanner activity"', "business.cancel_refunds_released"]) if (screen.includes(dead)) bad.push(`S3 ${dead} is back: it controls nothing`);
  return bad;
}

/** Decodes an 8-bit RGBA, non-interlaced PNG. */
export function decodePng(png) {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (png[24] !== 8 || png[25] !== 6 || png[28] !== 0) return null;
  const chunks = [];
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12) {
    if (png.toString("ascii", at + 4, at + 8) === "IDAT") chunks.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  const raw = zlib.inflateSync(Buffer.concat(chunks));
  const stride = width * 4;
  const rgba = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x += 1) {
      const a = x >= 4 ? rgba[y * stride + x - 4] : 0;
      const b = y > 0 ? rgba[(y - 1) * stride + x] : 0;
      const c = x >= 4 && y > 0 ? rgba[(y - 1) * stride + x - 4] : 0;
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      rgba[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + [0, a, b, Math.floor((a + b) / 2), paeth][filter]) & 255;
    }
  }
  return { width, height, rgba };
}

export function checkIcon({ width, height, rgba }) {
  const bad = [];
  if (width !== height || width < 96) bad.push(`I1 the icon must be square and at least 96 px, not ${width}x${height}`);
  let clear = 0;
  let shape = 0;
  let coloured = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) { clear += 1; continue; }
    shape += 1;
    if (Math.min(rgba[i], rgba[i + 1], rgba[i + 2]) < 240) coloured += 1;
  }
  if (coloured) bad.push(`I1 ${coloured} pixels are not white`);
  if (clear <= width || shape <= width) bad.push("I1 the icon is blank or solid");
  if ([0, width - 1, width * (height - 1), width * height - 1].some((corner) => rgba[corner * 4 + 3] !== 0)) bad.push("I1 the corners must be transparent");
  return bad;
}

function live() {
  const dir = path.join(ROOT, "supabase/migrations");
  const kinds = "supabase/functions/_shared/push/kinds/";
  const bad = checkSwitches({
    list: read(`${B}src/constants/hostChannelPrefKinds.ts`),
    screen: read(`${B}app/account/notifications.tsx`),
    sql: fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).map((f) => fs.readFileSync(path.join(dir, f), "utf8")).filter((s) => s.includes("notification_categories")).join("\n"),
    moments: { hostMoments: read(`${kinds}hostMoments.ts`), staffMoments: read(`${kinds}staffMoments.ts`) },
  });
  const plugin = JSON.parse(read(`${B}app.json`)).expo.plugins.find((p) => Array.isArray(p) && p[0] === "onesignal-expo-plugin")?.[1] ?? {};
  const want = { smallIcons: ["./assets/ic_stat_onesignal_default.png"], largeIcons: ["./assets/ic_onesignal_large_icon_default.png"], smallIconAccentColor: "#EB7825" };
  for (const [key, value] of Object.entries(want)) if (JSON.stringify(plugin[key]) !== JSON.stringify(value)) bad.push(`I1 app.json ${key} must be ${JSON.stringify(value)}`);
  if (!fs.existsSync(path.join(ROOT, B, "assets/ic_onesignal_large_icon_default.png"))) bad.push("I1 the large icon is missing");
  const icon = decodePng(fs.readFileSync(path.join(ROOT, B, "assets/ic_stat_onesignal_default.png")));
  return [...bad, ...(icon ? checkIcon(icon) : ["I1 the icon must be an 8-bit RGBA PNG"])];
}

function selfTest() {
  const names = Array.from({ length: 21 }, (_, i) => `k_${"abcdefghijklmnopqrstu"[i]}`);
  const good = {
    list: `kinds: b(${names.map((n) => `"${n}"`).join(", ")})`,
    screen: "(staff ? [...HOST_CHANNEL_GROUPS, STAFF_CHANNEL_GROUP] : HOST_CHANNEL_GROUPS)",
    sql: names.map((n) => `'business.${n}'`).join(),
    moments: { m: names.map((n) => `  "business.${n}": row(),`).join("\n") },
  };
  const icon = (paint) => {
    const rgba = Buffer.alloc(96 * 96 * 4);
    for (let y = 20; y < 76; y += 1) for (let x = 20; x < 76; x += 1) rgba.set(paint, (y * 96 + x) * 4);
    return { width: 96, height: 96, rgba };
  };
  const solid = { width: 96, height: 96, rgba: Buffer.alloc(96 * 96 * 4, 255) };
  const cases = [
    ["good switches", checkSwitches(good), false],
    ["unregistered kind", checkSwitches({ ...good, sql: good.sql.replace("'business.k_a'", "") }), true],
    ["kind without a switch", checkSwitches({ ...good, moments: { m: `${good.moments.m}\n  "business.new_one": row(),` } }), true],
    ["staff switches for everyone", checkSwitches({ ...good, screen: "[...HOST_CHANNEL_GROUPS, STAFF_CHANNEL_GROUP]" }), true],
    ["dead switch back", checkSwitches({ ...good, screen: `${good.screen} label="Scanner activity"` }), true],
    ["good icon", checkIcon(icon([255, 255, 255, 255])), false],
    ["orange icon", checkIcon(icon([235, 120, 37, 255])), true],
    ["solid icon", checkIcon(solid), true],
  ];
  return cases.filter(([, found, shouldFail]) => (found.length > 0) !== shouldFail).map(([name]) => `self-test: ${name}`);
}

const testing = process.argv.includes("--self-test");
const bad = testing ? selfTest() : live();
for (const line of bad) console.error(`FAIL ${line}`);
console.log(`#4931 Host push switches and icon${testing ? " self-test" : ""}: ${bad.length ? "FAIL" : "PASS"}`);
process.exit(bad.length ? 1 : 0);
