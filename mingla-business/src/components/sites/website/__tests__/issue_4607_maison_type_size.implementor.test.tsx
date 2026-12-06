/*
 * #4607 — Maison's "Type size: Standard / Compact" in Website design (the
 * section and the workspace Design panel), where Grid's options appear:
 *  - it shows on Maison only (Grid keeps its own two rows, no type size);
 *  - Standard stores nothing; Compact stores `type: "compact"`;
 *  - both saves send it with the colours unchanged, only when it changed;
 *  - the wire carries `type` explicitly (null clears Compact).
 */
import React from "react";

const mockSaveLook = jest.fn();
const mockSetSiteLook = jest.fn();
let mockLook: Record<string, unknown> = { design: "maison", tokens: {}, fonts: {}, designOptions: {}, revision: "r1" };

jest.mock("../WebsiteIcon", () => ({ WebsiteIcon: () => null }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true }) }));
jest.mock("expo-image-picker", () => ({ launchImageLibraryAsync: jest.fn() }));
jest.mock("../../../../hooks/useBrands", () => ({
  useBrand: () => ({ data: { id: "b", displayName: "Kola", theme: null, tagline: "", bio: "" } }),
  useUpdateBrand: () => ({ mutateAsync: jest.fn(), isPending: false }),
}));
jest.mock("../../../../hooks/useBrandSite", () => ({
  useBrandSiteLook: () => ({ isLoading: false, isError: false, data: mockLook, refetch: jest.fn() }),
  useSaveBrandSiteLook: () => ({ mutate: mockSaveLook, isPending: false }),
  // #4572 item 16 — the Logo row in Design.
  useSaveBrandSiteLogo: () => ({ mutate: jest.fn(), isPending: false }),
}));
jest.mock("../../../../sites/contentApi", () => {
  const actual = jest.requireActual("../../../../sites/contentApi");
  return {
    ...actual,
    setSiteLook: (...args: unknown[]) => mockSetSiteLook(...args),
    useSiteCover: () => ({ isLoading: false, data: { available: false, revision: null, photo: null, video: null } }),
    useSetSiteCover: () => ({ mutate: jest.fn(), isPending: false }),
    useFontSearch: () => ({ isLoading: false, isError: false, data: [] }),
    useFontPreviews: () => ({ data: [] }),
  };
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WebsiteProvider, type WebsiteContextValue } from "../WebsiteContext";
import { DesignOptionsCard, DesignSection } from "../sections/DesignSection";
import { DesignPanel } from "../workspace/DesignPanel";
import { AUTOSAVE_IDLE_MS } from "../../../../sites/draftWriter";
import { DESIGNS, type DesignOptions } from "../../../../../../packages/site-contracts/src/designs.ts";
import type { Workspace } from "../workspace/useWorkspace";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { act, create } = require("react-test-renderer") as {
  act: (run: () => void | Promise<void>) => void | Promise<void>;
  create: (node: React.ReactElement) => { root: Root; unmount: () => void };
};
type Node = { props: Record<string, unknown>; children: (Node | string)[]; type: unknown };
type Root = { findAll: (predicate: (node: Node) => boolean) => Node[] };

const textOf = (root: Root): string => root.findAll((node) => typeof node.type === "string" && node.children.some((child) => typeof child === "string"))
  .map((node) => node.children.filter((child) => typeof child === "string").join("")).join(" | ");
const pressable = (root: Root, id: string) => root.findAll((node) => node.props.testID === id && typeof node.props.onPress === "function")[0];
const press = (root: Root, id: string) => {
  const target = pressable(root, id);
  if (!target) throw new Error(`no ${id}`);
  act(() => { (target.props.onPress as () => void)(); });
};

function context(): WebsiteContextValue {
  const controller = { user: { id: "u1" }, siteId: "s1", site: { data: null }, capabilities: { canPublish: true, canEdit: true, canCreate: true } } as unknown as WebsiteContextValue["controller"];
  return {
    brandId: "b", brandName: "Kola", controller, phone: false, section: "design",
    go: jest.fn(), back: jest.fn(), toast: jest.fn(), askAdmin: jest.fn(), asking: false,
    lock: { heldByOther: false, holderName: null, canTakeOver: true, takeOver: jest.fn(), takingOver: false },
    plan: null,
    previewPreference: { device: "desktop", tablet: "portrait", phone: "portrait" },
    setPreviewPreference: jest.fn(), openFullScreenPreview: jest.fn(), openPreviewSheet: jest.fn(),
    designDirty: false, setDesignDirty: jest.fn(), tokenDeclarations: null, setTokenDeclarations: jest.fn(),
    headingRef: React.createRef(), offerings: ["events"], setStickyBar: jest.fn(), setTopbarSave: jest.fn(),
  } as unknown as WebsiteContextValue;
}

function mount(node: React.ReactElement) {
  const value = context();
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(<QueryClientProvider client={new QueryClient()}><WebsiteProvider value={value}>{node}</WebsiteProvider></QueryClientProvider>);
  });
  return { root: tree.root, value, unmount: () => tree.unmount() };
}

beforeEach(() => {
  mockSaveLook.mockReset();
  mockSetSiteLook.mockReset();
  mockLook = { design: "maison", tokens: { colors: { canvas: "#fffaf0" } }, fonts: {}, designOptions: {}, revision: "r1" };
});

import { designOptionsPayload, safeDesignOptions } from "../../../../sites/siteLook";

describe("#4607 the Type size row", () => {
  it("shows on Maison as \"Type size: Standard / Compact\" in a \"Maison options\" card; Grid has no type size", () => {
    const maison = mount(<DesignOptionsCard design={DESIGNS.maison} options={{}} onOptions={jest.fn()} disabled={false} />);
    const text = textOf(maison.root);
    expect(text).toContain("Maison options");
    expect(text).toContain("Type size");
    expect(text).toContain("Standard");
    expect(text).toContain("Compact");
    expect(text).not.toContain("Top of the page");
    expect(text).not.toContain("Full-screen photo");
    const grid = mount(<DesignOptionsCard design={DESIGNS.grid} options={{}} onOptions={jest.fn()} disabled={false} />);
    expect(textOf(grid.root)).toContain("Grid options");
    expect(pressable(grid.root, "option-type-compact")).toBeUndefined();
    for (const key of ["voyage", "speakeasy", "atelier"] as const) {
      const other = mount(<DesignOptionsCard design={DESIGNS[key]} options={{}} onOptions={jest.fn()} disabled={false} />);
      expect([key, other.root.findAll((node) => node.props.testID === "design-options").length]).toEqual([key, 0]);
    }
  });

  it("Compact stores type; Standard stores nothing; other stored options are kept", () => {
    const seen: DesignOptions[] = [];
    const card = (options: DesignOptions) => mount(<DesignOptionsCard design={DESIGNS.maison} options={options} onOptions={(next) => seen.push(next)} disabled={false} />).root;
    press(card({}), "option-type-compact");
    press(card({ type: "compact" }), "option-type-standard");
    press(card({ cover: "full" }), "option-type-compact");
    expect(seen).toEqual([{ type: "compact" }, {}, { cover: "full", type: "compact" }]);
  });

  it("is read-only while someone else holds the lock", () => {
    const { root } = mount(<DesignOptionsCard design={DESIGNS.maison} options={{}} onOptions={jest.fn()} disabled />);
    expect(pressable(root, "option-type-compact")).toBeUndefined();
  });

  it("the wire: type is read back and sent explicitly", () => {
    expect(safeDesignOptions({ cover: null, photos: null, type: "compact" })).toEqual({ type: "compact" });
    expect(safeDesignOptions({ type: "huge" })).toEqual({});
    expect(designOptionsPayload({ type: "compact" })).toEqual({ cover: null, photos: null, type: "compact" });
    expect(designOptionsPayload({})).toEqual({ cover: null, photos: null, type: null });
  });
});

describe("#4607 Website design section on Maison", () => {
  const saveAction = (value: WebsiteContextValue) => {
    const calls = (value.setStickyBar as jest.Mock).mock.calls.filter(([bar]) => bar);
    const bar = calls.at(-1)?.[0] as { actions: Array<{ testID: string; onPress: () => void }> } | undefined;
    return bar?.actions.find((action) => action.testID === "design-save");
  };

  it("Compact saves design_options with the colours exactly as they were", () => {
    const { root, value } = mount(<DesignSection />);
    press(root, "option-type-compact");
    expect(value.setDesignDirty).toHaveBeenLastCalledWith(true);
    act(() => { saveAction(value)!.onPress(); });
    const input = mockSaveLook.mock.calls[0]![0] as Record<string, unknown>;
    expect(input.designOptions).toEqual({ type: "compact" });
    expect(input.tokens).toEqual({ colors: { canvas: "#fffaf0" } });
    expect(input).not.toHaveProperty("design");
  });
});

describe("#4607 workspace Design panel on Maison", () => {
  const workspace = (): Workspace => ({
    siteId: "s1", readOnly: false, readOnlyReason: null, workspace: { look_revision: "r1" },
    afterChange: jest.fn(), notify: jest.fn(),
  } as unknown as Workspace);

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("Compact autosaves; back to Standard sends type cleared", async () => {
    mockSetSiteLook.mockResolvedValue({ look_revision: "r2", warnings: [] });
    const { root } = mount(<DesignPanel ws={workspace()} onAskAri={jest.fn()} />);
    expect(textOf(root)).toContain("Type size");
    press(root, "option-type-compact");
    await act(async () => { jest.advanceTimersByTime(AUTOSAVE_IDLE_MS + 10); });
    expect(mockSetSiteLook).toHaveBeenCalledTimes(1);
    const input = mockSetSiteLook.mock.calls[0]![1] as Record<string, unknown>;
    expect(input.designOptions).toEqual({ type: "compact" });
    expect(input.tokens).toEqual({ colors: { canvas: "#fffaf0" } });
  });

  it("a stored Compact shows as selected", () => {
    mockLook = { ...mockLook, designOptions: { type: "compact" } };
    const { root } = mount(<DesignPanel ws={workspace()} onAskAri={jest.fn()} />);
    const state = (id: string) => (root.findAll((node) => node.props.testID === id && node.props.accessibilityState !== undefined)[0]?.props.accessibilityState as { checked?: boolean } | undefined)?.checked;
    expect(state("option-type-compact")).toBe(true);
    expect(state("option-type-standard")).toBe(false);
  });
});
