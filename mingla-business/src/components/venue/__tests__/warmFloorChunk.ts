/**
 * #3729 — the Host floor map draws with the renderer from the on-intent Guest
 * venue chunk (React.lazy). A test that wants a synchronous first render warms
 * that chunk once in `beforeAll`: after the lazy resolves, later renders of the
 * same component do not suspend.
 */
import React from "react";

import { FloorLegend, FloorMap } from "../features/floor/FloorMap";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export async function warmFloorChunk(): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const TR = require("react-test-renderer") as {
    act: (cb: () => Promise<void> | void) => Promise<void>;
    create: (el: React.ReactElement) => { unmount: () => void };
  };
  let tree: { unmount: () => void } | null = null;
  await TR.act(async () => {
    tree = TR.create(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(FloorMap, { room: { shape: "rect", landmarks: [] }, tables: [], selectedId: null, onSelect: () => undefined, width: 300 }),
        React.createElement(FloorLegend, { items: [{ tone: "free", label: "Free" }] }),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  (tree as { unmount: () => void } | null)?.unmount();
}
