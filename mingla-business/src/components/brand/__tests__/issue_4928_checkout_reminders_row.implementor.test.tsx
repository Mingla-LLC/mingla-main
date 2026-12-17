// MINGLA-INVARIANT: I-4928-BRAND-EDIT-CHECKOUT-REMINDERS-ROW | issue #4928 | The brand edit screen shows a "Checkout reminders" row (brand default) with its On/Off state, and tapping it opens ?section=checkout-reminders.
/**
 * #4928 S2 — the "Checkout reminders" row on the brand edit screen.
 *
 *   CR-B1  the real BrandEditView shows the row with "On · 1 h and 24 h"
 *   CR-B2  reminders off -> "Off"
 *   CR-B3  tapping opens /brand/<id>/edit?section=checkout-reminders (clean form: straight away)
 *   CR-B4  dirty form: the existing "Discard changes?" confirm shows and nothing navigates until
 *          Discard; Keep editing stays with the typed text
 *
 * FAILS-ON-REVERT: remove the row from BrandEditView and all three go red.
 */
/* eslint-disable @typescript-eslint/no-require-imports, import/first */
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

import type { Brand } from "../../../types/brand";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mockLeaf(name: string) {
  const ReactLocal = jest.requireActual<typeof React>("react");
  return (props: Record<string, unknown>) =>
    ReactLocal.createElement(name, props, props.children as React.ReactNode);
}
const mockPick = jest.fn();
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ replace: () => undefined, push: (...a: unknown[]) => mockPush(...a) }) }));
const mockRpc = jest.fn<(name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>>();
jest.mock("../../../services/supabase", () => ({
  supabase: { rpc: (name: string, args: Record<string, unknown>) => mockRpc(name, args) },
}));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
jest.mock("../../../hooks/usePickBrand", () => ({ usePickBrand: () => (b: unknown) => mockPick(b) }));
jest.mock("../../../store/currentBrandStore", () => ({
  useCurrentBrandStore: (sel: (s: { currentBrandId: string | null }) => unknown) => sel({ currentBrandId: "brand-lantern" }),
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("../../../hooks/useSwitchAccount", () => ({
  useSwitchAccount: () => ({ signedInEmail: null, onSwitchAccount: () => undefined }),
}));
jest.mock("../../../constants/publicUrls", () => ({
  brandPublicUrl: (slug: string) => `https://business.example.test/b/${slug}`,
}));
jest.mock("../../../wrappers/SmartScrollView", () => {
  const ReactLocal = jest.requireActual<typeof React>("react");
  return {
    ScrollView: ReactLocal.forwardRef((props: { children?: React.ReactNode }, _ref) =>
      ReactLocal.createElement("mock-scroll", null, props.children)),
  };
});
jest.mock("../../ui/EventCoverMedia", () => ({ EventCoverMedia: mockLeaf("mock-cover") }));
jest.mock("../../ui/Avatar", () => ({ Avatar: mockLeaf("mock-avatar") }));
jest.mock("../../ui/Button", () => ({ Button: mockLeaf("mock-button") }));
jest.mock("../../ui/ConfirmDialog", () => ({ ConfirmDialog: mockLeaf("mock-confirm") }));
jest.mock("../../ui/GlassCard", () => ({ GlassCard: mockLeaf("mock-glass") }));
jest.mock("../../ui/Icon", () => ({ Icon: mockLeaf("mock-icon") }));
jest.mock("../../ui/Toast", () => ({ Toast: mockLeaf("mock-toast") }));
jest.mock("../../ui/TopBar", () => ({ TopBar: mockLeaf("mock-topbar") }));
jest.mock("../../ui/Input", () => ({ Input: mockLeaf("mock-input"), PHONE_COUNTRIES: [] }));
jest.mock("../BrandAvatarPickerSheet", () => ({ BrandAvatarPickerSheet: mockLeaf("mock-avatar-sheet") }));
jest.mock("../../ui/CoverPickerSheet", () => ({ CoverPickerSheet: mockLeaf("mock-cover-sheet") }));
jest.mock("../../theme/ThemeControlRow", () => ({ ThemeControlRow: mockLeaf("mock-theme-row") }));
jest.mock("../../theme/ThemeSheet", () => ({ ThemeSheet: mockLeaf("mock-theme-sheet") }));
jest.mock("../../auth/SignedInNotFoundNotice", () => ({ SignedInNotFoundNotice: mockLeaf("mock-not-found") }));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { WorkspaceRoute } from "../workspaceBrandContext";
import { WorkspaceRouteContext } from "../../ui/hostShellContext";

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Node | string)[];
  findAll: (predicate: (node: Node) => boolean) => Node[];
};
type Renderer = { root: Node; unmount: () => void };
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { BrandEditView } = require("../BrandEditView") as typeof import("../BrandEditView");

const LANTERN = {
  id: "brand-lantern",
  displayName: "Lantern Room",
  slug: "lantern-room",
  role: "owner",
  stats: { events: 0, rev: 0 },
  currentLiveEvent: null,
  bio: "",
  tagline: "Supper club",
  contact: { email: "hello@lantern.test", phone: "" },
  links: {},
  countryCode: "US",
  coverHue: 25,
} as unknown as Brand;

const answer = (enabled: boolean) => ({
  data: { brand: { enabled, firstAfterMin: 60, secondAfterMin: 1440 }, event: null, codes: [] },
  error: null,
});

async function mount(): Promise<Renderer> {
  const route: WorkspaceRoute = {
    pathname: `/brand/${LANTERN.id}/edit`,
    params: { id: LANTERN.id },
    routeBrandId: LANTERN.id,
    pendingSwitch: { current: null },
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  let renderer!: Renderer;
  await TestRenderer.act(async () => {
    renderer = TestRenderer.create(
      <QueryClientProvider client={client}>
        <WorkspaceRouteContext.Provider value={route}>
          <BrandEditView
            brand={LANTERN}
            accountId="user-1"
            onCancel={() => undefined}
            onSave={async () => undefined}
            onAfterSave={() => undefined}
          />
        </WorkspaceRouteContext.Provider>
      </QueryClientProvider>,
    );
  });
  await TestRenderer.act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  return renderer;
}

const rowOf = (r: Renderer): Node | undefined =>
  r.root.findAll((n) => n.type === "Pressable" && n.props.testID === "brand-checkout-reminders-row")[0];
const stateOf = (r: Renderer): string =>
  (r.root.findAll((n) => n.type === "Text" && n.props.testID === "brand-checkout-reminders-row-state")[0]?.children ?? []).join("");

describe("#4928 S2 Checkout reminders row on the brand edit screen", () => {
  beforeEach(() => {
    mockRpc.mockReset();
    mockPush.mockReset();
  });

  test("CR-B1 shows the row with the On state", async () => {
    mockRpc.mockResolvedValue(answer(true));
    const r = await mount();
    expect(rowOf(r)).toBeDefined();
    expect(stateOf(r)).toBe("On · 1 h and 24 h");
    expect(mockRpc).toHaveBeenCalledWith(
      "biz_checkout_reminder_settings_get",
      expect.objectContaining({ p_brand_id: "brand-lantern", p_event_id: null }),
    );
    r.unmount();
  });

  test("CR-B2 says Off when reminders are off", async () => {
    mockRpc.mockResolvedValue(answer(false));
    const r = await mount();
    expect(stateOf(r)).toBe("Off");
    r.unmount();
  });

  test("CR-B3 tapping opens the checkout-reminders section", async () => {
    mockRpc.mockResolvedValue(answer(true));
    const r = await mount();
    await TestRenderer.act(async () => {
      (rowOf(r)?.props.onPress as () => void)();
    });
    expect(mockPush).toHaveBeenCalledWith("/brand/brand-lantern/edit?section=checkout-reminders");
    r.unmount();
  });

  const confirm = (r: Renderer): Node =>
    r.root.findAll((n) => n.type === "mock-confirm")[0]!;

  test("CR-B4 a dirty form holds the tap behind the Discard confirm", async () => {
    mockRpc.mockResolvedValue(answer(true));
    const r = await mount();
    await TestRenderer.act(async () => {
      const tagline = r.root.findAll((n) => n.type === "mock-input" && n.props.testID === "brand-tagline")[0]!;
      (tagline.props.onChangeText as (v: string) => void)("Supper club, now on Fridays");
    });
    expect(confirm(r).props.visible).toBe(false);
    await TestRenderer.act(async () => {
      (rowOf(r)?.props.onPress as () => void)();
    });
    expect(confirm(r).props.visible).toBe(true);
    expect(confirm(r).props.title).toBe("Discard changes?");
    expect(mockPush).not.toHaveBeenCalled();
    // Keep editing: stays, text kept
    await TestRenderer.act(async () => {
      (confirm(r).props.onClose as () => void)();
    });
    expect(mockPush).not.toHaveBeenCalled();
    expect(
      r.root.findAll((n) => n.type === "mock-input" && n.props.testID === "brand-tagline")[0]!.props.value,
    ).toBe("Supper club, now on Fridays");
    // tap again, Discard: now it navigates
    await TestRenderer.act(async () => {
      (rowOf(r)?.props.onPress as () => void)();
    });
    await TestRenderer.act(async () => {
      (confirm(r).props.onConfirm as () => void)();
    });
    expect(mockPush).toHaveBeenCalledWith("/brand/brand-lantern/edit?section=checkout-reminders");
    r.unmount();
  });
});
