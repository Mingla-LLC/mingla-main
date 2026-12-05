/*
 * #4607 (spec comment 7429263691 §4.5, SC-10) — Rebuild answers before the
 * venue photos have all come in (Studio copies them after it answers). When
 * Studio says photos are still arriving, the Rebuild toast says so and asks
 * for a second Rebuild; otherwise the old toast stands word for word.
 * FAILS-ON-REVERT: the old onSuccess ignored the answer.
 */
import React from "react";

jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), setParams: jest.fn() }) }));
jest.mock("../../../../services/supabase", () => ({ supabase: { from: jest.fn(), functions: { invoke: jest.fn() }, rpc: jest.fn() } }));
jest.mock("../../../../sites/planApi", () => ({ useSaveBrandSitePlan: () => ({ mutate: jest.fn() }), useComposeBrandSiteFromPlan: () => ({ mutate: jest.fn(), isPending: false }) }));
jest.mock("../../../../sites/planRoutes", () => ({ firstOfferingRoute: () => null }));
jest.mock("../../../../sites/setupApi", () => ({ SetupFlowError: class extends Error {}, planBuildDone: () => false }));
jest.mock("../../../../store/currentBrandStore", () => ({ useCurrentBrandStore: () => jest.fn() }));
jest.mock("../../../ui/ConfirmDialog", () => ({ ConfirmDialog: () => null }));
jest.mock("../../../ui/SafeScreen", () => ({ SafeScreen: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("../../../ui/Sheet", () => ({ Sheet: () => null }));
jest.mock("../../../../wrappers/SmartScrollView", () => ({ ScrollView: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("../../website/WebsiteIcon", () => ({ WebsiteIcon: () => null }));
jest.mock("../../website/preview/SitePreviewPanel", () => ({ SitePreviewPanel: () => null }));
jest.mock("../../website/sections/PublishSection", () => ({ PublishSection: () => null }));
jest.mock("../../plan/OfferingsPart", () => ({ OfferingsPart: () => null }));
jest.mock("../../plan/PlanDesignPart", () => ({ PlanDesignPart: () => null }));
jest.mock("../../plan/StoryPart", () => ({ StoryPart: () => null }));
jest.mock("../SetupBrandStep", () => ({ SetupBrandStep: () => null }));
jest.mock("../SetupDraftStep", () => ({ SetupDraftStep: () => null }));
jest.mock("../SetupLive", () => ({ SetupLive: () => null }));
jest.mock("../SetupStart", () => ({ SetupStart: () => null }));
jest.mock("../../website/WebsiteContext", () => ({ useWebsite: () => ({}) }));

import { readFileSync } from "fs";
import { join } from "path";
import { rebuildToast } from "../WebsiteSetupScreen";

describe("#4607 SC-10 — the Rebuild toast when venue photos are still coming in", () => {
  it("photos still arriving: says so, word for word", () => {
    expect(rebuildToast(32)).toBe("Ari rebuilt your pages. Your venue photos are still coming in. Rebuild again in a minute to put them in your rooms and gallery.");
    expect(rebuildToast(1)).toBe(rebuildToast(32));
  });

  it("nothing pending (or an older Studio): the current toast, unchanged", () => {
    expect(rebuildToast(0)).toBe("Ari rebuilt your pages. New sections arrive as Drafts for you to review.");
  });

  it("Rebuild's success reads the answer's libraryPending", () => {
    const source = readFileSync(join(__dirname, "..", "WebsiteSetupScreen.tsx"), "utf8");
    expect(source).toContain('onSuccess: (result) => ctx.toast(rebuildToast(result.libraryPending), "success"),');
  });
});
