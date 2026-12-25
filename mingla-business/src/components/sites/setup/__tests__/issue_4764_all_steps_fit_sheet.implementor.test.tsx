/**
 * #4764 — the phone's "All steps" sheet fits its content and scrolls.
 * FAILS ON REVERT: the sheet was a plain View in a "half" sheet.
 */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), setParams: jest.fn() }) }));
jest.mock("../../../../services/supabase", () => ({ supabase: { from: jest.fn(), functions: { invoke: jest.fn() }, rpc: jest.fn() } }));
jest.mock("../../../../sites/planApi", () => ({ useSaveBrandSitePlan: () => ({ mutate: jest.fn() }) }));
jest.mock("../../../../sites/planRoutes", () => ({ firstOfferingRoute: () => null }));
jest.mock("../../../../sites/setupApi", () => ({
  SetupFlowError: class extends Error {},
  planBuildDone: () => false,
  useSetupFlowState: () => ({ data: undefined, isError: false, refetch: jest.fn() }),
  useTakeOverSetup: () => ({ mutate: jest.fn(), isPending: false }),
  useMarkNotApplicable: () => ({ mutateAsync: jest.fn() }),
  useSetupDraft: () => ({ state: { kind: "not_ready" }, start: jest.fn(), retry: jest.fn() }),
}));
jest.mock("../../../../store/currentBrandStore", () => ({ useCurrentBrandStore: () => jest.fn() }));
jest.mock("../../../ui/ConfirmDialog", () => ({ ConfirmDialog: (): null => null }));
jest.mock("../../../ui/SafeScreen", () => ({ SafeScreen: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("../../../ui/Sheet", () => ({ Sheet: (): null => null }));
jest.mock("../../../../wrappers/SmartScrollView", () => ({ ScrollView: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("../../website/WebsiteIcon", () => ({ WebsiteIcon: (): null => null }));
jest.mock("../../website/preview/SitePreviewPanel", () => ({ SitePreviewPanel: (): null => null }));
jest.mock("../../website/sections/PublishSection", () => ({ PublishSection: (): null => null }));
jest.mock("../../plan/OfferingsPart", () => ({ OfferingsPart: (): null => null }));
jest.mock("../../plan/PlanDesignPart", () => ({ PlanDesignPart: (): null => null }));
jest.mock("../../plan/StoryPart", () => ({ StoryPart: (): null => null }));
jest.mock("../SetupBrandStep", () => ({ SetupBrandStep: (): null => null }));
jest.mock("../SetupDraftStep", () => ({ SetupDraftStep: (): null => null }));
jest.mock("../SetupLive", () => ({ SetupLive: (): null => null }));
jest.mock("../SetupStart", () => ({ SetupStart: (): null => null }));
jest.mock("../../website/WebsiteContext", () => ({
  useWebsite: () => ({
    brandId: "b", brandName: "Lantern", phone: true, toast: jest.fn(), asking: false, askAdmin: jest.fn(),
    lock: { takeOver: jest.fn(), takingOver: false },
    controller: { site: { data: null, isLoading: false, refetch: jest.fn() }, publicationReceipt: { data: null }, previewGrant: { refetch: () => Promise.resolve() } },
  }),
}));
jest.mock("../../../ui/FitSheet", () => ({
  FitSheet: (props: Record<string, unknown>) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const react = require("react") as typeof import("react");
    // The two areas FitSheet draws: the scrolling body, and the pinned footer.
    return react.createElement("FitSheetProbe", props,
      react.createElement("FitScroll", null, props.children as React.ReactNode),
      react.createElement("FitFooter", null, props.footer as React.ReactNode));
  },
}));

/* eslint-disable import/first */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WebsiteSetupScreen } from "../WebsiteSetupScreen";
/* eslint-enable import/first */

interface Node { type: unknown; props: Record<string, unknown>; findAll(p: (n: Node) => boolean): Node[] }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (fn: () => unknown) => Promise<void>;
  create: (node: React.ReactElement) => { root: Node };
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("#4764 All steps sheet", () => {
  test("is a FitSheet that opens from the step button", async () => {
    const plan = {
      canManage: true, site: null, plan: { revision: 1, activePart: "brand", skippedParts: [], approvedAt: null },
      parts: [], setupStatus: null, completeness: { fields: [] }, lock: { active: false, heldByMe: false, holderName: null },
    };
    let tree!: { root: Node };
    await act(async () => {
      tree = create(
        <QueryClientProvider client={new QueryClient()}>
          <WebsiteSetupScreen step="brand" search={{}} planQuery={{ data: plan, isLoading: false, isError: false, refetch: jest.fn() } as never} grant={{} as never} onHeartbeat={jest.fn()} />
        </QueryClientProvider>,
      );
    });
    const sheet = (): Node => tree.root.findAll((n) => n.type === "FitSheetProbe")[0]!;
    expect(sheet().props.visible).toBe(false);
    const open = tree.root.findAll((n) => n.props.testID === "setup-show-steps" && typeof n.props.onPress === "function")[0]!;
    await act(async () => { (open.props.onPress as () => void)(); });
    expect(sheet().props.visible).toBe(true);
    expect(sheet().props.footer).toBeUndefined();
    expect(sheet().findAll((n) => n.props.children === "All steps").length).toBeGreaterThan(0);
  });
});
