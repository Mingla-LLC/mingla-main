/**
 * #4764 — on the web FitSheet loads the first time one opens, then stays.
 *
 * FAILS ON REVERT: import FitSheetBody directly in FitSheet.web.tsx (its code
 * joins every buyer page's first download), load it while still closed, or drop
 * it when it closes (the closing animation is lost).
 */
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { Text } from "react-native";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let mockBodyLoads = 0;
jest.mock("../FitSheetBody", () => {
  mockBodyLoads += 1;
  return {
    FitSheet: (props: Record<string, unknown>) =>
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require("react").createElement("BodyProbe", props),
  };
});

/* eslint-disable import/first */
import { FitSheet } from "../FitSheet.web";

type Tree = { update(e: React.ReactElement): void; unmount(): void; root: { findAll(p: (n: { type: unknown; props: Record<string, unknown> }) => boolean): Array<{ props: Record<string, unknown> }> } };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as { create(e: React.ReactElement): Tree; act(cb: () => void | Promise<void>): Promise<void> };

const element = (visible: boolean): React.ReactElement => (
  <FitSheet visible={visible} onClose={() => undefined}><Text>body</Text></FitSheet>
);
let tree: Tree | undefined;
const bodies = (): Array<{ props: Record<string, unknown> }> => tree?.root.findAll((n) => n.type === "BodyProbe") ?? [];
afterEach(() => { tree?.unmount(); tree = undefined; });

describe("#4764 — FitSheet on the web", () => {
  test("loads nothing while closed, opens on demand, and stays mounted to close", async () => {
    await TestRenderer.act(async () => { tree = TestRenderer.create(element(false)); });
    expect(mockBodyLoads).toBe(0);
    expect(bodies()).toHaveLength(0);

    await TestRenderer.act(async () => { tree?.update(element(true)); });
    expect(mockBodyLoads).toBe(1);
    expect(bodies()[0]!.props.visible).toBe(true);

    await TestRenderer.act(async () => { tree?.update(element(false)); });
    expect(bodies()[0]!.props.visible).toBe(false);
  });

  test("only a dynamic import reaches the body, and the shared layout stays light", () => {
    const read = (file: string): string => readFileSync(join(__dirname, "..", file), "utf8");
    expect(read("FitSheet.web.tsx")).toContain('import("./FitSheetBody")');
    expect(read("FitSheet.web.tsx")).not.toMatch(/^import (?!type)[^;]*FitSheetBody/m);
    expect(read("SheetScrollLayout.tsx")).not.toMatch(/^import [^;]*(?:MeasuredSheetLayout|FitSheet)/m);
  });
});
