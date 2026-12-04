/**
 * #3729 SC-10..SC-14 — the Host floor editor never traps the page scroll.
 *
 * MINGLA-INVARIANT: I-3729-FLOOR-PAGE-SCROLLS | issue #3729 | on the Host floor editor a one-finger move that starts on a table, a landmark or the room scrolls the page; a table moves only in Arrange mode after a 300 ms hold (touch) or a mouse drag; no table gets touch-action none and no gesture refuses to hand back before a lift.
 *
 * FAILS-ON-REVERT (seen): restoring the 3 px capture responder in FloorMap
 * (PanResponder with onMoveShouldSetPanResponderCapture) fails "no responder
 * claims a move"; dropping activateAfterLongPress fails "lifts only after 300 ms".
 */
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { beforeAll, describe, expect, it, jest } from "@jest/globals";

import { warmFloorChunk } from "./warmFloorChunk";
import { FloorMap, groupLineFor, type FloorMapTable } from "../features/floor/FloorMap";
import {
  clampZoom,
  LIFT_HOLD_MS,
  mapZoomGesture,
  movedPastSlop,
  tableLiftGesture,
  webPointerStart,
  webTouchAction,
  type GestureApi,
  type GestureChain,
  type PinchChain,
} from "../features/floor/floorGestures";

beforeAll(warmFloorChunk);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
interface Node {
  props: Record<string, unknown>;
  type: unknown;
}
interface Renderer {
  root: { findAll: (pred: (n: Node) => boolean) => Node[]; findByProps: (p: Record<string, unknown>) => Node };
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as { act: (cb: () => void) => void; create: (el: React.ReactElement) => Renderer };

type Call = [string, unknown[]];
function recorder(): { api: GestureApi; calls: Call[]; handlers: Record<string, (...a: unknown[]) => void> } {
  const calls: Call[] = [];
  const handlers: Record<string, (...a: unknown[]) => void> = {};
  const make = (kind: string): GestureChain & PinchChain => {
    const chain = new Proxy(
      {},
      {
        get: (_t, key: string) => (...args: unknown[]) => {
          calls.push([`${kind}.${key}`, args]);
          if (key.startsWith("on") && typeof args[0] === "function") handlers[`${kind}.${key}`] = args[0] as (...a: unknown[]) => void;
          return chain;
        },
      },
    ) as GestureChain & PinchChain;
    return chain;
  };
  let pans = 0;
  return {
    api: {
      Pan: () => make(`Pan${pans++}`),
      Pinch: () => make("Pinch"),
      Simultaneous: (a: unknown, b: unknown) => ({ a, b }),
    },
    calls,
    handlers,
  };
}

describe("the lift (SC-11)", () => {
  it("lifts only after a 300 ms one-finger hold and never refuses to hand back before it", () => {
    const r = recorder();
    const h = { onLift: jest.fn(), onMove: jest.fn(), onDrop: jest.fn(), onCancel: jest.fn() };
    tableLiftGesture(r.api, h);
    expect(LIFT_HOLD_MS).toBe(300);
    expect(r.calls).toContainEqual(["Pan0.activateAfterLongPress", [300]]);
    expect(r.calls).toContainEqual(["Pan0.maxPointers", [1]]);
    // No minDistance / activeOffset that would let a quick swipe start a drag.
    expect(r.calls.some(([k]) => /activeOffset|minDistance|manualActivation/.test(k))).toBe(false);
    // Moves before the lift do nothing; after it, they move; release drops.
    r.handlers["Pan0.onUpdate"]?.({ translationX: 50, translationY: 0 });
    expect(h.onMove).not.toHaveBeenCalled();
    r.handlers["Pan0.onStart"]?.();
    r.handlers["Pan0.onUpdate"]?.({ translationX: 40, translationY: 10 });
    r.handlers["Pan0.onEnd"]?.({ translationX: 60, translationY: 10 });
    expect(h.onLift).toHaveBeenCalledTimes(1);
    expect(h.onMove).toHaveBeenCalledWith(40, 10);
    expect(h.onDrop).toHaveBeenCalledWith(60, 10);
  });
});

describe("pinch inside the map (SC-12)", () => {
  it("is a pinch plus a two-finger pan; one finger never matches; zoom is clamped 1x-3x", () => {
    const r = recorder();
    mapZoomGesture(r.api, { onPinch: jest.fn(), onPinchEnd: jest.fn(), onPan: jest.fn(), onPanEnd: jest.fn() });
    expect(r.calls).toContainEqual(["Pan0.minPointers", [2]]);
    expect(r.calls.some(([k]) => k.startsWith("Pinch."))).toBe(true);
    expect(clampZoom(0.4)).toBe(1);
    expect(clampZoom(5)).toBe(3);
    expect(clampZoom(1.5)).toBe(1.5);
  });
});

describe("web (SC-10, SC-13)", () => {
  it("a mouse drags straight away; touch waits for Arrange and the hold; tables are never touch-action none", () => {
    expect(webPointerStart("mouse", false)).toBe("drag-now");
    expect(webPointerStart("touch", false)).toBe("ignore");
    expect(webPointerStart("touch", true)).toBe("hold");
    expect(webTouchAction()).toBe("pan-y");
    expect(movedPastSlop(3, 4)).toBe(false);
    expect(movedPastSlop(9, 0)).toBe(true);
  });
  it("no floor source sets touch-action none or a refusing / capturing responder", () => {
    const root = path.resolve(__dirname, "../features/floor");
    for (const f of ["FloorMap.tsx", "FloorEditor.tsx", "floorGestures.ts", "VenueFloorLive.tsx"]) {
      const src = fs.readFileSync(path.join(root, f), "utf8");
      expect(src).not.toMatch(/touchAction\s*=\s*["']none["']|touch-action:\s*none/);
      expect(src).not.toMatch(/onPanResponderTerminationRequest|onMoveShouldSetPanResponderCapture|PanResponder\.create/);
    }
  });
});

describe("FloorMap (SC-10, SC-14)", () => {
  const tables: FloorMapTable[] = [
    { id: "a", name: "B1", shape: "round", box: { x: 100, y: 100, w: 100, h: 100, rotation: 0 }, seats: 4, word: "Free", tone: "free", accessibilityLabel: "B1, 4 seats, Free" },
  ];
  it("with Arrange off, no gesture is attached to tables (taps still select)", () => {
    const onSelect = jest.fn();
    let tree!: Renderer;
    TestRenderer.act(() => {
      tree = TestRenderer.create(<FloorMap room={{ shape: "rect", landmarks: [] }} tables={tables} selectedId={null} onSelect={onSelect} editing width={400} />);
    });
    // The RNGH stub renders GestureDetector as its children; count detectors by wrapper props instead.
    expect(tree.root.findAll((n) => n.props.gesture !== undefined)).toHaveLength(0);
    const b1 = tree.root.findByProps({ testID: "floor-table-a" });
    expect(String(b1.props.accessibilityLabel)).toMatch(/arrow buttons/);
    TestRenderer.act(() => (b1.props.onPress as () => void)());
    expect(onSelect).toHaveBeenCalledWith("a");
  });
  it("names a table's place in a booking that spans several (R7)", () => {
    expect(groupLineFor("t2", [{ id: "t1", name: "T1" }, { id: "t2", name: "T2" }, { id: "t3", name: "T3" }])).toBe("Table 2 of 3 · with T1, T3");
    expect(groupLineFor("t1", [{ id: "t1", name: "T1" }])).toBeNull();
  });
});
