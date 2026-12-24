/**
 * #4931 — the Host Android status-bar icon is Mingla's mark: white shapes on a
 * transparent background (Android draws only the shape), with the orange accent.
 */
import { describe, expect, test } from "@jest/globals";
import * as fs from "fs";
import * as path from "path";
import * as zlib from "zlib";

const root = path.resolve(__dirname, "../../..");
type Plugin = string | [string, Record<string, unknown>];
const plugins = (JSON.parse(fs.readFileSync(path.join(root, "app.json"), "utf8")) as { expo: { plugins: Plugin[] } }).expo.plugins;
const options = plugins.find((p): p is [string, Record<string, unknown>] => Array.isArray(p) && p[0] === "onesignal-expo-plugin")?.[1] ?? {};

/** Decode an 8-bit RGBA, non-interlaced PNG. */
function pixels(file: string): { width: number; height: number; rgba: Buffer } {
  const png = fs.readFileSync(file);
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  expect([png[24], png[25], png[28]]).toEqual([8, 6, 0]);
  const chunks: Buffer[] = [];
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
      const add = [0, a, b, Math.floor((a + b) / 2), paeth][filter];
      rgba[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + add) & 255;
    }
  }
  return { width, height, rgba };
}

describe("Host Android status icon", () => {
  test("the small and large icons and the orange accent are configured", () => {
    expect(options.smallIcons).toEqual(["./assets/ic_stat_onesignal_default.png"]);
    expect(options.largeIcons).toEqual(["./assets/ic_onesignal_large_icon_default.png"]);
    expect(options.smallIconAccentColor).toBe("#EB7825");
    for (const file of ["ic_stat_onesignal_default.png", "ic_onesignal_large_icon_default.png"]) {
      expect(fs.existsSync(path.join(root, "assets", file))).toBe(true);
    }
  });

  test("the status icon is white on transparent, large enough for every density", () => {
    const { width, height, rgba } = pixels(path.join(root, "assets", "ic_stat_onesignal_default.png"));
    // The plugin scales this one source down to mdpi 24 … xxxhdpi 96.
    expect(width).toBe(height);
    expect(width).toBeGreaterThanOrEqual(96);
    let clear = 0;
    let shape = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] === 0) {
        clear += 1;
        continue;
      }
      shape += 1;
      expect(Math.min(rgba[i], rgba[i + 1], rgba[i + 2])).toBeGreaterThanOrEqual(240);
    }
    expect(clear).toBeGreaterThan(width);
    expect(shape).toBeGreaterThan(width);
    for (const corner of [0, width - 1, width * (height - 1), width * height - 1]) {
      expect(rgba[corner * 4 + 3]).toBe(0);
    }
  });
});
