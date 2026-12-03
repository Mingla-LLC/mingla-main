// MINGLA-INVARIANT: I-ADDON-EXPLORER-FLAG-DEFAULT-ON | issue #3281 | FEATURE_FLAG_ADD_ONS is on unless EXPO_PUBLIC_FF_EXTRAS_ENABLED is exactly "false", the emergency OTA kill switch.
/**
 * issue #3281 switch-on — Explorer's add-on flag, read from the real module.
 * Run: node --experimental-strip-types --test src/config/__tests__/issue_3281_add_ons_flag_default.test.ts
 * FAILS-ON-REVERT: put back `=== "true"` in featureFlags.ts -> red.
 */
import assert from "node:assert/strict";
import test from "node:test";

(globalThis as { __DEV__?: boolean }).__DEV__ = false;

const load = async (value: string | undefined): Promise<boolean> => {
  if (value === undefined) delete process.env.EXPO_PUBLIC_FF_EXTRAS_ENABLED;
  else process.env.EXPO_PUBLIC_FF_EXTRAS_ENABLED = value;
  const mod = (await import(`../featureFlags.ts?case=${value ?? "unset"}`)) as {
    FEATURE_FLAG_ADD_ONS: boolean;
  };
  return mod.FEATURE_FLAG_ADD_ONS;
};

test("#3281 Explorer add-ons default on; only an explicit \"false\" turns them off", async () => {
  assert.equal(await load(undefined), true);
  assert.equal(await load(""), true);
  assert.equal(await load("true"), true);
  assert.equal(await load("false"), false);
});
