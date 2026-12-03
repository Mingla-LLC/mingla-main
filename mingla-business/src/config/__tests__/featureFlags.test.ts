/**
 * #426 — Feature flag kill-switch contract.
 */

const ORIGINAL_ENV = process.env;

describe("featureFlags", () => {
  beforeEach(() => {
    jest.resetModules();
    process.env = { ...ORIGINAL_ENV };
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  test("defaults: ari, marketing and Sites on; paystack and side toggle off", async () => {
    delete process.env.EXPO_PUBLIC_FF_ARI_ENABLED;
    delete process.env.EXPO_PUBLIC_FF_MARKETING_SEND_ENABLED;
    delete process.env.EXPO_PUBLIC_FF_PAYSTACK_ENABLED;
    delete process.env.EXPO_PUBLIC_FF_ACCOUNT_SIDE_TOGGLE;
    delete process.env.EXPO_PUBLIC_FF_SITES_ENABLED;
    const { featureFlags } = await import("../featureFlags");
    expect(featureFlags.ari).toBe(true);
    expect(featureFlags.marketingSend).toBe(true);
    expect(featureFlags.paystack).toBe(false);
    expect(featureFlags.accountSideToggle).toBe(false);
    expect(featureFlags.sites).toBe(true);
  });

  test("#3281 add-ons default on; EXPO_PUBLIC_FF_EXTRAS_ENABLED=false turns them off", async () => {
    delete process.env.EXPO_PUBLIC_FF_EXTRAS_ENABLED;
    let flags = await import("../featureFlags");
    expect(flags.isFeatureEnabled("extras")).toBe(true);
    jest.resetModules();
    process.env.EXPO_PUBLIC_FF_EXTRAS_ENABLED = "false";
    flags = await import("../featureFlags");
    expect(flags.isFeatureEnabled("extras")).toBe(false);
  });

  test("#4522 Host trip v2 defaults on and both env flags remain kill switches", async () => {
    delete process.env.EXPO_PUBLIC_FF_TRIP_PLAN_V2;
    delete process.env.EXPO_PUBLIC_FF_TRIP_BUILDER_V2;
    let flags = await import("../featureFlags");
    expect(flags.isFeatureEnabled("tripPlanV2")).toBe(true);
    expect(flags.isFeatureEnabled("tripBuilderV2")).toBe(true);
    jest.resetModules();
    process.env.EXPO_PUBLIC_FF_TRIP_PLAN_V2 = "false";
    process.env.EXPO_PUBLIC_FF_TRIP_BUILDER_V2 = "false";
    flags = await import("../featureFlags");
    expect(flags.isFeatureEnabled("tripPlanV2")).toBe(false);
    expect(flags.isFeatureEnabled("tripBuilderV2")).toBe(false);
  });

  test("EXPO_PUBLIC_FF_*=false disables feature", async () => {
    process.env.EXPO_PUBLIC_FF_ARI_ENABLED = "false";
    process.env.EXPO_PUBLIC_FF_MARKETING_SEND_ENABLED = "0";
    process.env.EXPO_PUBLIC_FF_SITES_ENABLED = "off";
    const { isFeatureEnabled, isTabVisible } = await import("../featureFlags");
    expect(isFeatureEnabled("ari")).toBe(false);
    expect(isFeatureEnabled("marketingSend")).toBe(false);
    expect(isFeatureEnabled("sites")).toBe(false);
    expect(isTabVisible("ari")).toBe(false);
    expect(isTabVisible("marketing")).toBe(false);
    expect(isTabVisible("home")).toBe(true);
  });

  test("fails-on-revert: tab visibility follows flags", async () => {
    process.env.EXPO_PUBLIC_FF_ARI_ENABLED = "false";
    const { isTabVisible } = await import("../featureFlags");
    expect(isTabVisible("hub")).toBe(true);
    expect(isTabVisible("ari")).toBe(false);
  });
});
