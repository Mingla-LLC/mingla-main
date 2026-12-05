/**
 * issue #3281 3d (wave 2, Host) — each stop's "Who sees the address" choice.
 *
 *   DEFAULT  a new stop reads "Share after booking", its helper line shown.
 *   PICK     tapping "I'll send it" patches that stop with host_sends.
 *   SINGLE   single location mode: Stop 1 carries the control; Stop 2 says
 *            "Address choice follows Stop 1" and has no control.
 *   PAYLOAD  create / publish / live edit send `address_visibility` per stop;
 *            single mode sends Stop 1's choice for every stop; a draft from an
 *            older build (no choice) sends no key, so the server keeps it.
 *   ROUNDTRIP the Host detail read maps address_visibility back (live edit).
 *   COPY     stop_address_visibility_invalid has plain wizard words (rework).
 *
 * FAILS-ON-REVERT: delete the <StopAddressChoiceRows …/> render in
 * ExperienceStopCard (DEFAULT, PICK red), the "Address choice follows Stop 1"
 * line (SINGLE red), or the `locationMode === "single" ? stops[0]` branch of
 * stopAddressVisibilityPayload (PAYLOAD red).
 */
import React from "react";
import { describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../location/AddressInput", () => ({
  AddressInput: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("AddressInputProbe", props),
}));
jest.mock("../../ui/Input", () => ({
  Input: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("InputProbe", props),
}));
jest.mock("@mingla/location-input/src/placesService", () => ({
  precisionFromPlaceDetails: () => "approximate",
}));
jest.mock("../../../utils/resolveApproxLocation", () => ({
  advanceLocationRequestGeneration: () => 0,
  isFreeTextResolveStale: () => false,
  isLocationRequestGenerationCurrent: () => true,
  resolveFreeTextLocation: async () => ({ status: "needs_context" }),
}));

import { ExperienceStopCard } from "../ExperienceStopCard";
import {
  emptyStop,
  stopAddressVisibilityPayload,
  type ExperienceStopDraft,
} from "../experienceWizardTypes";

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  children: Array<Node | string>;
  findAll: (p: (n: Node) => boolean) => Node[];
};
type Tree = { root: Node; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (el: React.ReactElement) => Tree;
  act: (cb: () => Promise<void> | void) => Promise<void>;
};

const textOf = (node: Node | string): string =>
  typeof node === "string" ? node : (node.children ?? []).map(textOf).join("");

const byTestId = (tree: Tree, id: string): Node[] =>
  tree.root.findAll((n) => n.props?.testID === id && typeof n.props?.onPress === "function");

const noop = (): void => undefined;

const mount = async (
  stop: ExperienceStopDraft,
  opts: { index?: number; total?: number; locationMode?: "single" | "per_stop" } = {},
): Promise<{ tree: Tree; onPatch: jest.Mock }> => {
  const onPatch = jest.fn();
  let tree!: Tree;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(
      <ExperienceStopCard
        stop={stop}
        index={opts.index ?? 0}
        total={opts.total ?? 2}
        locationMode={opts.locationMode ?? "per_stop"}
        pricingMode="whole"
        currencySymbol="₦"
        showErrors={false}
        onPatch={onPatch as unknown as (cid: string, patch: Partial<ExperienceStopDraft>) => void}
        onMoveUp={noop}
        onMoveDown={noop}
        onRemove={noop}
        onRemovePhoto={noop}
        onOpenPhotoSheet={noop}
      />,
    );
  });
  return { tree, onPatch };
};

describe("#3281 3d — Host stop address choice", () => {
  test("DEFAULT: a new stop is 'Share after booking' with its helper line", async () => {
    const { tree } = await mount(emptyStop());
    const text = textOf(tree.root as unknown as Node);
    expect(text).toContain("Who sees the address");
    expect(text).toContain("Show address");
    expect(text).toContain("Share after booking");
    expect(text).toContain("I'll send it");
    expect(text).toContain("Guests see the area until they book, then the street and map pin.");
    const chosen = byTestId(tree, "stop-1-address-choice-after_booking")[0];
    expect((chosen.props.accessibilityState as { checked: boolean }).checked).toBe(true);
    const other = byTestId(tree, "stop-1-address-choice-host_sends")[0];
    expect((other.props.accessibilityState as { checked: boolean }).checked).toBe(false);
    tree.unmount();
  });

  test("PICK: tapping I'll send it patches that stop", async () => {
    const stop = emptyStop();
    const { tree, onPatch } = await mount(stop);
    const row = byTestId(tree, "stop-1-address-choice-host_sends")[0];
    await TestRenderer.act(async () => {
      (row.props.onPress as () => void)();
    });
    expect(onPatch).toHaveBeenCalledWith(stop.clientId, { addressVisibility: "host_sends" });
    tree.unmount();
  });

  test("SINGLE: Stop 2 follows Stop 1 and has no control", async () => {
    const { tree } = await mount(emptyStop(), { index: 1, total: 2, locationMode: "single" });
    const text = textOf(tree.root as unknown as Node);
    expect(text).toContain("Shares the location set on Stop 1.");
    expect(text).toContain("Address choice follows Stop 1");
    expect(byTestId(tree, "stop-2-address-choice-after_booking")).toHaveLength(0);
    tree.unmount();
    const first = await mount(emptyStop(), { index: 0, total: 2, locationMode: "single" });
    expect(textOf(first.tree.root as unknown as Node)).toContain("Location (shared by all stops)");
    expect(byTestId(first.tree, "stop-1-address-choice-public").length).toBeGreaterThan(0);
    first.tree.unmount();
  });

  test("PAYLOAD: per stop, single mode follows Stop 1, an old draft sends no key", () => {
    const stops = [
      { addressVisibility: "public" as const },
      { addressVisibility: "host_sends" as const },
    ];
    expect(stopAddressVisibilityPayload(stops, 1, "per_stop")).toEqual({
      address_visibility: "host_sends",
    });
    expect(stopAddressVisibilityPayload(stops, 1, "single")).toEqual({
      address_visibility: "public",
    });
    expect(stopAddressVisibilityPayload([{}, {}], 0, "per_stop")).toEqual({});
    expect(emptyStop().addressVisibility).toBe("after_booking");
  });
});

describe("#3281 3d — Host round trip", () => {
  test("ROUNDTRIP: the wizard sends the key and the detail read maps it back", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("node:fs") as typeof import("node:fs");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("node:path") as typeof import("node:path");
    const read = (rel: string): string => fs.readFileSync(path.resolve(__dirname, rel), "utf8");
    const wizard = read("../ExperienceCreatorWizard.tsx");
    expect(wizard).toContain("...stopAddressVisibilityPayload(stops, i, locationMode)");
    const detail = read("../../../services/experienceDetailService.ts");
    expect(detail).toContain("start_offset_minutes, address_visibility,");
    expect(detail).toContain("parseStopAddressVisibility(");
    const edit = read("../../../../app/experience/[id]/edit.tsx");
    expect(edit).toContain("addressVisibility: s.addressVisibility");
  });

  test("COPY: a refused address choice reads as plain words, not the generic error", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("node:fs") as typeof import("node:fs");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("node:path") as typeof import("node:path");
    const wizard = fs.readFileSync(path.resolve(__dirname, "../ExperienceCreatorWizard.tsx"), "utf8");
    const map = wizard.slice(wizard.indexOf("const RPC_ERROR_COPY"), wizard.indexOf("};", wizard.indexOf("const RPC_ERROR_COPY")));
    expect(map).toMatch(/stop_address_visibility_invalid:\s*"Choose who sees each stop's address[^"]*"/);
    // The server raises exactly that code.
    const migration = fs.readFileSync(
      path.resolve(__dirname, "../../../../../supabase/migrations/20290102003281_issue_3281_stop_address_choice.sql"),
      "utf8",
    );
    expect(migration).toContain("RAISE EXCEPTION 'stop_address_visibility_invalid'");
  });
});
