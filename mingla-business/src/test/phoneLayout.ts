/**
 * #4931 — lays a rendered screen out with Yoga, the engine a phone uses, so a
 * test can ask what a person sees at a width and a text size: where things are,
 * how text breaks, and whether a word is cut. The letters are close to the
 * system font's widths, a little wide, not exact.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";

type Style = Record<string, string | number | undefined>;
interface Host {
  type: unknown;
  props: Record<string, unknown>;
  children: (Host | string)[];
}
interface YogaNode {
  [method: string]: (...args: never[]) => unknown;
}
type Y = Record<string, Record<string, number>> & { Node: { create: () => YogaNode } };

/** The package is ESM only, and this lane runs CommonJS. */
async function loadYoga(): Promise<Y> {
  const root = join(process.cwd(), "node_modules/yoga-layout/dist/src");
  const seen = new Map<string, { exports: Record<string, unknown> }>();
  const read = (file: string): Record<string, unknown> => {
    const known = seen.get(file);
    if (known) return known.exports;
    const mod = { exports: {} as Record<string, unknown> };
    seen.set(file, mod);
    const code = ts.transpileModule(readFileSync(file, "utf8").replace("import.meta.url", '""'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    new Function("require", "module", "exports", code)((to: string) => read(join(dirname(file), to)), mod, mod.exports);
    return mod.exports;
  };
  const { loadYoga: load, ...enums } = read(join(root, "load.js")) as { loadYoga: () => Promise<Y> };
  return { ...(enums as unknown as Y), ...(await load()) };
}

const letter = (c: string): number =>
  c === " " ? 0.28 : /[iljtfrI.,':;|!’]/.test(c) ? 0.34 : /[mwMW@…]/.test(c) ? 0.9 : /[A-Z&]/.test(c) ? 0.7 : 0.58;
const wide = (text: string, size: number): number => [...text].reduce((sum, c) => sum + letter(c) * size, 0);

export interface Line {
  text: string;
  /** The word goes on in the next line. */
  broken: boolean;
}
/** As a phone breaks it: between words, and inside one only when it is wider than the line. */
function wrap(text: string, size: number, width: number): Line[] {
  const lines: Line[] = [];
  for (const part of text.split("\n")) {
    let now = "";
    for (const word of part.split(" ")) {
      const longer = now === "" ? word : `${now} ${word}`;
      if (wide(longer, size) <= width) {
        now = longer;
        continue;
      }
      if (now !== "") lines.push({ text: now, broken: false });
      now = "";
      for (const c of word) {
        if (now !== "" && wide(now + c, size) > width) {
          lines.push({ text: now, broken: true });
          now = "";
        }
        now += c;
      }
    }
    lines.push({ text: now, broken: false });
  }
  return lines;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface ShownText extends Box {
  text: string;
  size: number;
  lines: Line[];
  /** Cut by a line limit or by a box with a height of its own. */
  cut: boolean;
  props: Record<string, unknown>;
}
export interface Layout {
  texts: ShownText[];
  text: (words: string) => ShownText;
  box: (testID: string) => Box;
}

const EDGES: Record<string, string> = { "": "All", Horizontal: "Horizontal", Vertical: "Vertical", Top: "Top", Bottom: "Bottom", Left: "Left", Right: "Right", Start: "Start", End: "End" };
const camel = (value: unknown): string => String(value).split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join("");
const flat = (style: unknown): Style => Object.assign({}, ...[style].flat(9).filter(Boolean)) as Style;
const wordsOf = (node: Host | string): string => (typeof node === "string" ? node : node.children.map(wordsOf).join(""));

export async function phoneLayout(
  tree: { root: unknown },
  act: (run: () => void) => unknown,
  { width, height, fontScale = 1 }: { width: number; /** The room there is; without it the screen is as tall as what is on it. */ height?: number; fontScale?: number },
): Promise<Layout> {
  const Yoga = await loadYoga();
  const told = new Map<string, string>();
  for (let pass = 0; pass < 12; pass += 1) {
    const texts: ShownText[] = [];
    const boxes = new Map<string, Box>();
    const placed: { host: Host; node: YogaNode; path: string; parent: number; fixed: boolean }[] = [];
    const drawn: { host: Host; size: number; lineHeight: number; limit: number | undefined; at: number }[] = [];
    const set = (node: YogaNode, name: string, ...args: unknown[]): void => { (node[name] as (...a: unknown[]) => void)(...args); };

    const dress = (node: YogaNode, style: Style): void => {
      for (const [key, value] of Object.entries(style)) {
        if (value === undefined) continue;
        const spacing = /^(margin|padding)(.*)$/.exec(key);
        const border = /^border(.*)Width$/.exec(key);
        if (spacing) set(node, `set${camel(spacing[1])}`, Yoga.Edge[EDGES[spacing[2]]], value);
        else if (border) set(node, "setBorder", Yoga.Edge[EDGES[border[1]]], value);
        else if (/^(width|height|minWidth|minHeight|maxWidth|maxHeight|flex|flexGrow|flexShrink|flexBasis|aspectRatio)$/.test(key)) set(node, `set${key[0].toUpperCase()}${key.slice(1)}`, value);
        else if (/^(top|bottom|left|right|start|end)$/.test(key)) set(node, "setPosition", Yoga.Edge[EDGES[camel(key)]], value);
        else if (key === "position") set(node, "setPositionType", Yoga.PositionType[camel(value)]);
        else if (key === "flexDirection") set(node, "setFlexDirection", Yoga.FlexDirection[camel(value)]);
        else if (key === "flexWrap") set(node, "setFlexWrap", Yoga.Wrap[value === "nowrap" ? "NoWrap" : camel(value)]);
        else if (key === "justifyContent") set(node, "setJustifyContent", Yoga.Justify[camel(value)]);
        else if (/^align(Items|Self|Content)$/.test(key)) set(node, `setA${key.slice(1)}`, Yoga.Align[camel(value)]);
        else if (key === "gap") set(node, "setGap", Yoga.Gutter.All, value);
        else if (key === "rowGap") set(node, "setGap", Yoga.Gutter.Row, value);
        else if (key === "columnGap") set(node, "setGap", Yoga.Gutter.Column, value);
        else if (key === "display") set(node, "setDisplay", Yoga.Display[camel(value)]);
      }
    };

    const build = (host: Host, into: YogaNode, index: number, path: string, parent: number): number => {
      if (typeof host.type !== "string") {
        // A component: its own hosts take its place.
        return host.children.reduce((at: number, child, i) => (typeof child === "string" ? at : build(child, into, at, `${path}.${i}`, parent)), index);
      }
      const node = Yoga.Node.create();
      const style = flat(typeof host.props.style === "function" ? (host.props.style as (s: object) => unknown)({ pressed: false }) : host.props.style);
      dress(node, { ...flat(host.props.contentContainerStyle), ...style });
      if (host.type === "Icon") dress(node, { width: Number(host.props.size), height: Number(host.props.size) });
      set(into, "insertChild", node, index);
      const at = placed.push({ host, node, path, parent, fixed: style.height !== undefined }) - 1;
      if (host.type === "Text") {
        const most = (host.props.maxFontSizeMultiplier as number | undefined) ?? Infinity;
        const scale = host.props.allowFontScaling === false ? 1 : Math.min(fontScale, most);
        const size = Number(style.fontSize ?? 14) * scale;
        const lineHeight = style.lineHeight === undefined ? size * 1.2 : Number(style.lineHeight) * scale;
        const limit = host.props.numberOfLines as number | undefined;
        const words = wordsOf(host);
        set(node, "setMeasureFunc", (most_: number, mode: number) => {
          const lines = wrap(words, size, mode === Yoga.MeasureMode.Undefined ? Infinity : most_ + 0.01);
          return {
            width: Math.min(most_ || Infinity, Math.max(...lines.map((line) => wide(line.text, size)))),
            height: Math.min(lines.length, limit ?? Infinity) * lineHeight,
          };
        });
        drawn.push({ host, size, lineHeight, limit, at });
      } else {
        host.children.reduce((next: number, child, i) => (typeof child === "string" ? next : build(child, node, next, `${path}.${i}`, at)), 0);
      }
      return index + 1;
    };

    const screen = Yoga.Node.create();
    set(screen, "setWidth", width);
    build(tree.root as Host, screen, 0, "", -1);
    if (height !== undefined) set(screen, "setHeight", height);
    set(screen, "calculateLayout", width, height, Yoga.Direction.LTR);

    const at: Box[] = [];
    const news: (() => void)[] = [];
    for (const { host, node, path, parent } of placed) {
      const own = (node.getComputedLayout as unknown as () => { left: number; top: number; width: number; height: number })();
      const from = parent < 0 ? { x: 0, y: 0 } : at[parent];
      const box = { x: from.x + own.left, y: from.y + own.top, width: own.width, height: own.height };
      at.push(box);
      if (typeof host.props.testID === "string") boxes.set(host.props.testID, box);
      const tell = host.props.onLayout as ((event: object) => void) | undefined;
      const now = JSON.stringify(own);
      if (tell && told.get(path) !== now) {
        told.set(path, now);
        news.push(() => tell({ nativeEvent: { layout: { x: own.left, y: own.top, width: own.width, height: own.height } } }));
      }
    }
    if (news.length > 0) {
      set(screen, "freeRecursive");
      await act(() => news.forEach((tell) => tell()));
      continue;
    }
    for (const { host, size, lineHeight, limit, at: index } of drawn) {
      let hidden = false;
      let room = Infinity;
      for (let i = index; i >= 0; i = placed[i].parent) {
        if (placed[i].host.props["aria-hidden"] === true) hidden = true;
        if (i !== index && placed[i].fixed) room = Math.min(room, at[i].height);
      }
      if (hidden) continue;
      const text = wordsOf(host);
      const lines = wrap(text, size, at[index].width + 0.5);
      texts.push({ ...at[index], text, size, lines, props: host.props, cut: lines.length > (limit ?? Infinity) || lines.length * lineHeight > room });
    }
    set(screen, "freeRecursive");
    return {
      texts,
      text: (words) => {
        const found = texts.find((t) => t.text === words);
        if (!found) throw new Error(`"${words}" is not on screen: ${texts.map((t) => t.text).join(" | ")}`);
        return found;
      },
      box: (testID) => {
        const found = boxes.get(testID);
        if (!found) throw new Error(`nothing called ${testID}`);
        return found;
      },
    };
  }
  throw new Error("the layout never settled");
}
