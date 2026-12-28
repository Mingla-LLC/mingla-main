// MINGLA-INVARIANT: I-4764-IMPORT-NAMES-ITS-BRAND | issue #4764 | The Blast "Import people" action must carry the current brand, because /people/import refuses an address that names no brand.
import React from "react";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer");
const { act } = TestRenderer;

const mockPush = jest.fn();
let mockPathname = "/marketing/people";
let mockBrand: { id: string } | null = { id: "brand-1" };

jest.mock("expo-router", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: mockPush }),
}));
jest.mock("../../../hooks/useCurrentBrand", () => ({
  useCurrentBrand: () => mockBrand,
}));

import {
  MarketingActionProvider,
  useMarketingAction,
  type MarketingAction,
} from "../MarketingActionContext";

let action: MarketingAction;
const Probe = (): null => {
  action = useMarketingAction();
  return null;
};
const tree = (): React.ReactElement => (
  <MarketingActionProvider>
    <Probe />
  </MarketingActionProvider>
);
const press = (): string => {
  mockPush.mockClear();
  act(() => action.onPress());
  expect(mockPush).toHaveBeenCalledTimes(1);
  return mockPush.mock.calls[0][0] as string;
};

describe("#4764 Blast action buttons", () => {
  beforeEach(() => {
    mockPathname = "/marketing/people";
    mockBrand = { id: "brand-1" };
  });

  it("opens the import for the brand the host is in", () => {
    act(() => { TestRenderer.create(tree()); });
    expect(action.label).toBe("Import people");
    const query = new URLSearchParams(press().split("?")[1]);
    expect(query.get("returnTo")).toBe("marketingPeople");
    expect(query.get("brandId")).toBe("brand-1");
  });

  it("follows a brand switch", () => {
    let renderer: { update: (next: React.ReactElement) => void };
    act(() => { renderer = TestRenderer.create(tree()); });
    mockBrand = { id: "brand-2" };
    act(() => renderer.update(tree()));
    expect(press()).toContain("brandId=brand-2");
  });

  it("leaves the other tabs' addresses alone", () => {
    mockPathname = "/marketing/templates";
    act(() => { TestRenderer.create(tree()); });
    expect(press()).toBe("/(tabs)/marketing/templates/new");
  });
});
