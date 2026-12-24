/**
 * #4931 — a held tap expires after 24 hours and opens only for the person it
 * was sent to.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const mockStore = new Map<string, string>();
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockStore.get(key) ?? null,
    setItem: async (key: string, value: string) => { mockStore.set(key, value); },
    removeItem: async (key: string) => { mockStore.delete(key); },
  },
}));

import { HELD_PUSH_TTL_MS, holdPushTap, rememberPushUser, takeHeldPushTap } from "../heldPushTap";

const unknown = async (): Promise<"unknown"> => "unknown";
const data = { type: "business.order_paid", notificationId: "n-1" };
const at = (ms: number) => (): number => ms;

describe("held push tap", () => {
  beforeEach(() => mockStore.clear());

  test("opens once, for the person who was signed in", async () => {
    await holdPushTap(data, "ada", 1_000);
    await expect(takeHeldPushTap("ada", unknown, at(2_000))).resolves.toEqual(data);
    await expect(takeHeldPushTap("ada", unknown, at(2_000))).resolves.toBeNull();
  });

  test("never opens for someone else, and is discarded", async () => {
    await holdPushTap(data, "ada", 1_000);
    await expect(takeHeldPushTap("ben", unknown, at(2_000))).resolves.toBeNull();
    await expect(takeHeldPushTap("ada", unknown, at(2_000))).resolves.toBeNull();
  });

  test("signed out, it belongs to the last person who was signed in", async () => {
    await rememberPushUser("ada");
    await holdPushTap(data, null, 1_000);
    await expect(takeHeldPushTap("ben", unknown, at(2_000))).resolves.toBeNull();
    await holdPushTap(data, null, 1_000);
    await expect(takeHeldPushTap("ada", unknown, at(2_000))).resolves.toEqual(data);
  });

  test("the inbox row outranks the phone's memory", async () => {
    await holdPushTap(data, "ada", 1_000);
    await expect(takeHeldPushTap("ada", async () => "other", at(2_000))).resolves.toBeNull();
    await holdPushTap(data, null, 1_000);
    await expect(takeHeldPushTap("ben", async () => "mine", at(2_000))).resolves.toEqual(data);
  });

  test("a push that names its person is held for them, not for the last one signed in", async () => {
    const ADA = "aaaaaaaa-1111-4111-8111-111111111111";
    const BEN = "bbbbbbbb-1111-4111-8111-111111111111";
    await rememberPushUser(ADA);
    await holdPushTap({ ...data, recipientId: BEN }, null, 1_000);
    await expect(takeHeldPushTap(ADA, unknown, at(2_000))).resolves.toBeNull();
    await holdPushTap({ ...data, recipientId: BEN }, null, 1_000);
    await expect(takeHeldPushTap(BEN, unknown, at(2_000))).resolves.toEqual({ ...data, recipientId: BEN });
  });

  test("expires after 24 hours", async () => {
    await holdPushTap(data, "ada", 1_000);
    await expect(takeHeldPushTap("ada", async () => "mine", at(1_001 + HELD_PUSH_TTL_MS))).resolves.toBeNull();
  });

  test("an unknown owner and an unknown phone opens nothing", async () => {
    await holdPushTap(data, null, 1_000);
    await expect(takeHeldPushTap("ada", unknown, at(2_000))).resolves.toBeNull();
  });
});
