/**
 * #4685 — dish photos: the data path end to end (implementor proof).
 *
 *   D-1 the Host builder read selects `photo_url` and maps it; blank reads as
 *       "no photo" (null), never an empty image;
 *   D-2 the guest read (`public_menus_view`) selects `photo_url` and puts it on
 *       every item; blank and missing read as null;
 *   D-3 the item upsert writes `photo_url` only when the caller set it (null
 *       removes it; undefined, e.g. the one-tap 86 toggle, leaves it alone);
 *   D-4 the Till catalog maps `photoUrl` (blank → null);
 *   D-5 web shrink math: centre square crop, capped at 800;
 *   D-6 the upload reuses the gallery road under `{brandId}/menu/`;
 *   D-7 the editor sheet, the module, the venue-till catalog and the consumer
 *       app read all carry the photo (source contracts, since no default-config
 *       suite mounts those files).
 *
 * fails-on-revert: dropping `photo_url` from any select, the mapper, the
 * upsert, the till mapping or the sheet's Save fails the matching block.
 */

import fs from "node:fs";
import path from "node:path";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mockFrom = jest.fn();
const mockStorageFrom = jest.fn();
jest.mock("../supabase", () => ({
  supabase: {
    from: (...args: unknown[]) => mockFrom(...args),
    storage: { from: (...args: unknown[]) => mockStorageFrom(...args) },
  },
}));
jest.mock("../publicMenuSalesService", () => ({
  fetchPublicMenuSales: async () => new Map(),
}));
jest.mock("../venueGalleryDeviceMedia", () => ({
  launchGalleryImagePicker: jest.fn(),
}));
jest.mock("../brandAvatarFileReader", () => ({
  readBrandAvatarFileBytes: async () => ({
    bytes: new Uint8Array([1, 2, 3]),
    byteLength: 3,
  }),
}));

import { mapMenuItemRow, normalizeMenuPhotoUrl, type MenuItemRow } from "../menusService";
import { fetchPublicMenuBundle } from "../publicMenusService";
import { mapTillCatalog } from "../venueTillService";
import { menuPhotoSquareCrop, uploadMenuItemPhoto } from "../menuItemPhotoService";
import { useUpsertMenuItem, type MenuItemUpsertInput } from "../../hooks/useMenus";

const repoRoot = path.resolve(__dirname, "../../../..");
const read = (relative: string): string =>
  fs.readFileSync(path.join(repoRoot, relative), "utf8");

const baseRow: MenuItemRow = {
  id: "item-1",
  menu_id: "menu-1",
  brand_id: "brand-1",
  name: "Jollof Rice Bowl",
  description: null,
  price_cents: 1450000,
  currency: "NGN",
  is_available: true,
  sort_order: 0,
  allows_notes: true,
  prep_station: null,
  cost_cents: null,
  photo_url: "https://x.supabase.co/storage/v1/object/public/brand_covers/brand-1/menu/a.jpg",
};

beforeEach(() => {
  mockFrom.mockReset();
  mockStorageFrom.mockReset();
});

describe("D-1 Host builder read", () => {
  it("selects photo_url", () => {
    expect(read("mingla-business/src/services/menusService.ts")).toMatch(
      /const MENU_ITEM_SELECT =\s*"[^"]*\bphoto_url\b[^"]*";/,
    );
  });
  it("maps the photo, and blank or missing reads as null", () => {
    expect(mapMenuItemRow(baseRow).photoUrl).toBe(baseRow.photo_url);
    expect(mapMenuItemRow({ ...baseRow, photo_url: "   " }).photoUrl).toBeNull();
    expect(mapMenuItemRow({ ...baseRow, photo_url: null }).photoUrl).toBeNull();
    expect(normalizeMenuPhotoUrl(undefined)).toBeNull();
    expect(normalizeMenuPhotoUrl(42)).toBeNull();
  });
});

describe("D-2 guest read", () => {
  const chain = (rows: unknown[]) => {
    const builder: Record<string, unknown> = {};
    const select = jest.fn((_columns: string) => builder);
    builder.select = select;
    builder.eq = jest.fn(() => builder);
    let orders = 0;
    builder.order = jest.fn(() => {
      orders += 1;
      return orders >= 2 ? Promise.resolve({ data: rows, error: null }) : builder;
    });
    return { builder, select };
  };
  const viewRow = (id: string, photo: unknown) => ({
    id,
    menu_id: "menu-1",
    brand_id: "brand-1",
    brand_slug: "harmattan-club",
    venue_id: "venue-1",
    venue_slug: "sirocco",
    menu_name: "Mains",
    menu_description: null,
    menu_sort_order: 0,
    item_name: id,
    item_description: null,
    price_cents: 100,
    currency: "NGN",
    item_sort_order: 0,
    allows_notes: false,
    photo_url: photo,
  });

  it("selects photo_url from public_menus_view and maps it per item", async () => {
    const { builder, select } = chain([
      viewRow("with", "https://cdn/x.jpg"),
      viewRow("blank", ""),
      viewRow("missing", undefined),
    ]);
    mockFrom.mockReturnValue(builder);
    const bundle = await fetchPublicMenuBundle("harmattan-club", "sirocco");
    expect(mockFrom).toHaveBeenCalledWith("public_menus_view");
    expect(String(select.mock.calls[0]?.[0])).toMatch(/\bphoto_url\b/);
    const items = bundle.groups[0]?.items ?? [];
    expect(items.map((item) => item.photoUrl)).toEqual(["https://cdn/x.jpg", null, null]);
  });
});

describe("D-3 item upsert", () => {
  const TestRenderer = jest.requireActual("react-test-renderer") as {
    create: (node: React.ReactElement) => { unmount: () => void };
    act: (callback: () => void | Promise<void>) => Promise<void>;
  };
  const run = async (input: MenuItemUpsertInput): Promise<Record<string, unknown>> => {
    const upsert = jest.fn(async () => ({ error: null }));
    mockFrom.mockReturnValue({ upsert });
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    let mutate: ((value: MenuItemUpsertInput) => Promise<void>) | null = null;
    const Probe = (): null => {
      mutate = useUpsertMenuItem("brand-1", "venue-1").mutateAsync;
      return null;
    };
    let tree: { unmount: () => void } | null = null;
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        React.createElement(QueryClientProvider, { client }, React.createElement(Probe)),
      );
    });
    await TestRenderer.act(async () => {
      await mutate!(input);
    });
    tree!.unmount();
    client.clear();
    expect(mockFrom).toHaveBeenCalledWith("menu_items");
    return (upsert.mock.calls[0] as unknown as [Record<string, unknown>])[0];
  };
  const input: MenuItemUpsertInput = {
    id: "item-1",
    menuId: "menu-1",
    name: "Jollof Rice Bowl",
    description: null,
    priceCents: 1450000,
    currency: "NGN",
    isAvailable: true,
    sortOrder: 0,
  };

  it("writes a new photo", async () => {
    const row = await run({ ...input, photoUrl: "https://cdn/new.jpg" });
    expect(row.photo_url).toBe("https://cdn/new.jpg");
  });
  it("writes null to remove a photo", async () => {
    const row = await run({ ...input, photoUrl: null });
    expect(row).toHaveProperty("photo_url", null);
  });
  it("leaves the stored photo alone when the caller did not set it", async () => {
    const row = await run(input);
    expect(row).not.toHaveProperty("photo_url");
  });
});

describe("D-4 Till catalog", () => {
  const catalog = (photo: unknown) =>
    mapTillCatalog({
      venueId: "v",
      brandId: "b",
      venueName: "Sirocco",
      currency: "NGN",
      menus: [{ id: "m", name: "Mains", items: [{ id: "i", name: "Jollof", photoUrl: photo }] }],
    });
  it("maps the dish photo; blank or missing is null", () => {
    expect(catalog("https://cdn/j.jpg").menus[0]?.items[0]?.photoUrl).toBe("https://cdn/j.jpg");
    expect(catalog(" ").menus[0]?.items[0]?.photoUrl).toBeNull();
    expect(catalog(undefined).menus[0]?.items[0]?.photoUrl).toBeNull();
  });
});

describe("D-5 web shrink math", () => {
  it("centre-crops a landscape photo to a square capped at 800", () => {
    expect(menuPhotoSquareCrop(1600, 1200)).toEqual({ sx: 200, sy: 0, side: 1200, out: 800 });
  });
  it("keeps a small photo at its own size (never upscales)", () => {
    expect(menuPhotoSquareCrop(300, 500)).toEqual({ sx: 0, sy: 100, side: 300, out: 300 });
  });
});

describe("D-6 upload road", () => {
  it("uploads under {brandId}/menu/ in brand_covers and returns the public URL", async () => {
    const upload = jest.fn(async () => ({ error: null }));
    const getPublicUrl = jest.fn((p: string) => ({ data: { publicUrl: `https://cdn/${p}` } }));
    mockStorageFrom.mockReturnValue({ upload, getPublicUrl });
    const url = await uploadMenuItemPhoto("brand-1", {
      uri: "file:///dish.jpg",
      mimeType: "image/jpeg",
      fileName: "dish.jpg",
      fileSize: 3,
    });
    expect(mockStorageFrom).toHaveBeenCalledWith("brand_covers");
    const uploadedPath = String((upload.mock.calls[0] as unknown as [string])[0]);
    expect(uploadedPath).toMatch(/^brand-1\/menu\/[^/]+\.jpg$/);
    expect(url).toBe(`https://cdn/${uploadedPath}`);
  });
  it("never builds an image-transformation URL", () => {
    const source = read("mingla-business/src/services/menuItemPhotoService.ts");
    expect(source.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "")).not.toMatch(/render\/image/);
  });
});

describe("D-7 source contracts", () => {
  it("the item sheet holds Save while uploading and saves the photo", () => {
    const sheet = read("mingla-business/src/components/venue/MenuItemSheet.tsx");
    expect(sheet).toMatch(/!photoBusy;/);
    expect(sheet).toMatch(/costCents: costResult\.cents,\s*photoUrl,/);
    expect(sheet).toMatch(/<MenuItemPhotoField/);
    expect(sheet).toMatch(/photoUrl !== basePhoto/);
  });
  it("the menu module passes the photo to the upsert", () => {
    expect(read("mingla-business/src/components/venue/VenueMenuModule.tsx")).toMatch(
      /photoUrl: input\.photoUrl,/,
    );
  });
  it("venue-till puts photoUrl on catalog items", () => {
    const fn = read("supabase/functions/venue-till/index.ts");
    expect(fn).toMatch(/\.select\("id, stock_warn_at, photo_url"\)\.in\("id", itemIds\)/);
    expect(fn).toMatch(/item\.photoUrl = photoById\.get\(String\(item\.id\)\) \?\? null;/);
  });
  it("the till tile draws the photo only when there is one", () => {
    const till = read("mingla-business/src/components/venue/till/TillScreen.tsx");
    expect(till).toMatch(
      /typeof item\.photoUrl === "string" && item\.photoUrl\.length > 0 \? \(\s*<Image/,
    );
  });
  it("the consumer app's venue read selects and maps the photo", () => {
    const app = read("app-mobile/src/services/publicVenueService.ts");
    expect(app).toMatch(/service_days, photo_url",/);
    expect(app).toMatch(/photoUrl:\s*typeof row\.photo_url === "string"/);
  });
});
