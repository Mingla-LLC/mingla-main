/**
 * #4572 — the Business web correction dialog keeps a venue's type once it has
 * features.
 *
 * Mounts the REAL `PendingVenueIdentityCorrectionDialog.web.tsx` with
 * react-test-renderer. Only the RPC service, React Query's client and the
 * visual primitives are stand-ins; the dialog's own state and branches run.
 *
 *   B-1  category_locked: the current type is shown with "Venue type can't
 *        change here once features are set" and no type radio is offered
 *   B-2  not locked: the type radios are still offered
 *
 * FAILS-ON-REVERT: removing the `category_locked` branch in the dialog fails
 * B-1 (the radios come back and the line is gone).
 */

import React from "react";
import { describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("react-native", () => ({
  __esModule: true,
  Platform: { OS: "ios", select: (o: Record<string, unknown>): unknown => o.ios ?? o.default },
  StyleSheet: { create: <T,>(s: T): T => s, hairlineWidth: 1, flatten: (s: unknown): unknown => s },
  View: "View",
  Text: "Text",
  ScrollView: "ScrollView",
  Pressable: "Pressable",
  useWindowDimensions: () => ({ width: 1280, height: 800 }),
}));
jest.mock("@tanstack/react-query", () => ({
  __esModule: true,
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
// The dialog only reads key factories from these hooks; stand-ins keep the
// auth and Supabase graph out of this render.
jest.mock("../../../hooks/brandKeys", () => ({ __esModule: true, brandKeys: { all: ["brands"] } }));
jest.mock("../../../hooks/useBrandPlacePipelineState", () => ({ __esModule: true, brandPlacePipelineKeys: { all: ["pipeline"] } }));
jest.mock("../../../hooks/venueAvailabilityKeys", () => ({ __esModule: true, venueAvailabilityKeys: { all: ["availability"] } }));
jest.mock("../../../hooks/useVenueListings", () => ({ __esModule: true, venueListingKeys: { all: ["venues"] } }));
jest.mock("../../../hooks/venueReservationSettingsKeys", () => ({ __esModule: true, venueReservationSettingsKeys: { all: ["settings"] } }));
jest.mock("../../ui/Button", () => ({ __esModule: true, Button: "Button" }));
jest.mock("../../ui/Input", () => ({ __esModule: true, Input: "Input" }));
jest.mock("../../ui/Modal", () => ({
  __esModule: true,
  Modal: ({ children }: { children?: React.ReactNode }) => children,
}));

const mockPreview: { value: Record<string, unknown> } = { value: {} };
jest.mock("../../../services/pendingVenueIdentityCorrectionService.web", () => ({
  __esModule: true,
  previewPendingVenueIdentityCorrection: () => Promise.resolve(mockPreview.value),
  correctPendingVenueIdentity: () => Promise.reject(new Error("not used")),
}));

// react-test-renderer ships no bundled types; CJS-require it against this
// local shape, as the #1483 suites under this stock config do.
interface TestNode {
  props: Record<string, unknown>;
  children: (TestNode | string)[];
  findAll: (predicate: (node: TestNode) => boolean) => TestNode[];
}
interface Tree {
  root: TestNode;
  unmount: () => void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (el: React.ReactElement) => Tree;
  act: (cb: () => Promise<void>) => Promise<void>;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PendingVenueIdentityCorrectionDialog } = require("../PendingVenueIdentityCorrectionDialog.web") as
  typeof import("../PendingVenueIdentityCorrectionDialog.web");

function preview(locked: boolean): Record<string, unknown> {
  return {
    ok: true,
    eligible: true,
    code: null,
    venue_id: "venue-4572",
    brand_id: "brand-4572",
    place_pool_id: "pool-4572",
    current: { name: "Harmattan Club", slug: "harmattanclub", category: "play", updated_at: "2026-12-22T00:00:00Z" },
    schema_fingerprint: "s",
    state_fingerprint: "t",
    dependency_counts: [],
    category_locked: locked,
  };
}

async function mount(locked: boolean): Promise<Tree> {
  mockPreview.value = preview(locked);
  let renderer: Tree | null = null;
  await TestRenderer.act(async () => {
    renderer = TestRenderer.create(
      <PendingVenueIdentityCorrectionDialog visible venueId="venue-4572" onClose={() => {}} onSuccess={() => {}} />,
    );
  });
  await TestRenderer.act(async () => {
    await Promise.resolve();
  });
  if (renderer === null) throw new Error("renderer did not mount");
  return renderer;
}

function textOf(node: TestNode): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

function byTestId(root: TestNode, pattern: RegExp): TestNode[] {
  return root.findAll((node) => typeof node.props.testID === "string" && pattern.test(node.props.testID as string));
}

describe("#4572 Business correction dialog: venue type lock", () => {
  test("B-1 a type-locked venue shows its type read-only with the reason and no type choice", async () => {
    const renderer = await mount(true);
    const locked = byTestId(renderer.root, /^issue-4572-category-locked$/);
    expect(locked).toHaveLength(1);
    const text = textOf(locked[0]!);
    expect(text).toContain("Venue type can't change here once features are set.");
    expect(byTestId(renderer.root, /^issue-2099-category-/)).toHaveLength(0);
  });

  test("B-2 a venue with no features still offers the type choice", async () => {
    const renderer = await mount(false);
    expect(byTestId(renderer.root, /^issue-4572-category-locked$/)).toHaveLength(0);
    expect(byTestId(renderer.root, /^issue-2099-category-/).length).toBeGreaterThan(0);
  });
});
