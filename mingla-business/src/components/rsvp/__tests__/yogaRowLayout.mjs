/**
 * Lays out one screen subtree with Yoga, the layout engine iOS and Android use (react-test-renderer
 * has none). stdin: { width, height?, node }, where a node is { id, style, children } or a
 * { text, fontSize, lineHeight? } or a { width, height } leaf. stdout: { [id]: { left, top, width, height, brokenWord } }.
 * Run as its own process because yoga-layout is an ES module and jest here is not.
 */
import { readFileSync } from "node:fs";
import { loadYoga } from "yoga-layout/load";

const Yoga = await loadYoga();
const { width, height, node } = JSON.parse(readFileSync(0, "utf8"));
const CHAR = 0.56; // average glyph width of the system font, as a share of the font size
const EDGE = { Left: 0, Top: 1, Right: 2, Bottom: 3, Horizontal: 6, Vertical: 7 };
const ALIGN = { auto: 0, "flex-start": 1, center: 2, "flex-end": 3, stretch: 4 };
const JUSTIFY = { "flex-start": 0, center: 1, "flex-end": 2, "space-between": 3 };
const nodes = [];

/** Words fill a line; a word wider than the whole line is cut into pieces, as iOS does. */
const measureText = (text, fontSize, max, lineHeight = fontSize * 1.2) => {
  const room = Math.max(1, Math.floor(max / (fontSize * CHAR)));
  let lines = 1;
  let used = 0;
  let longest = 0;
  let broken = false;
  for (const word of text.split(/(?<=-)|\s+/)) {
    let left = word.length;
    if (used > 0 && used + 1 + left > room) { lines += 1; used = 0; }
    while (left > room) { broken = true; lines += 1; left -= room; longest = room; }
    used += (used > 0 ? 1 : 0) + left;
    longest = Math.max(longest, used);
  }
  return { width: Math.min(max, longest * fontSize * CHAR + 0.5), height: Math.ceil(lines * lineHeight), broken };
};

const build = (spec) => {
  const y = Yoga.Node.create();
  const s = spec.style ?? {};
  y.setFlexDirection(s.flexDirection === "row" ? 2 : 0);
  y.setFlexWrap(s.flexWrap === "wrap" ? 1 : 0);
  if (s.alignItems) y.setAlignItems(ALIGN[s.alignItems]);
  if (s.alignSelf) y.setAlignSelf(ALIGN[s.alignSelf]);
  if (s.justifyContent) y.setJustifyContent(JUSTIFY[s.justifyContent]);
  if (s.overflow === "hidden") y.setOverflow(1);
  if (s.overflow === "scroll") y.setOverflow(2);
  for (const key of ["flex", "flexGrow", "flexShrink", "flexBasis", "width", "height", "minWidth", "minHeight", "maxWidth", "maxHeight"]) {
    if (s[key] !== undefined) y[`set${key[0].toUpperCase()}${key.slice(1)}`](s[key]);
  }
  if (s.gap !== undefined) y.setGap(2, s.gap);
  for (const [name, edge] of Object.entries(EDGE)) {
    if (s[`padding${name}`] !== undefined) y.setPadding(edge, s[`padding${name}`]);
    if (s[`margin${name}`] !== undefined) y.setMargin(edge, s[`margin${name}`]);
  }
  if (s.padding !== undefined) y.setPadding(8, s.padding);
  if (s.borderWidth !== undefined) y.setBorder(8, s.borderWidth);
  if (s.borderTopWidth !== undefined) y.setBorder(1, s.borderTopWidth);
  if (s.borderBottomWidth !== undefined) y.setBorder(3, s.borderBottomWidth);
  if (spec.text !== undefined) {
    y.setMeasureFunc((w, mode) => measureText(spec.text, spec.fontSize, mode === 0 ? Infinity : w, spec.lineHeight));
  } else if (spec.children === undefined) {
    y.setWidth(spec.width);
    y.setHeight(spec.height);
  }
  nodes.push([spec, y]);
  (spec.children ?? []).forEach((child, i) => y.insertChild(build(child), i));
  return y;
};

const root = build(node);
root.setWidth(width);
if (height !== undefined) root.setHeight(height);
root.calculateLayout(undefined, undefined);
const out = {};
for (const [spec, y] of nodes) {
  if (spec.id === undefined) continue;
  const box = y.getComputedLayout();
  let left = 0;
  let top = 0;
  for (let at = y; at !== null; at = at.getParent()) { left += at.getComputedLeft(); top += at.getComputedTop(); }
  out[spec.id] = {
    left, top, width: box.width, height: box.height,
    brokenWord: spec.text !== undefined && measureText(spec.text, spec.fontSize, box.width).broken,
  };
}
process.stdout.write(JSON.stringify(out));
