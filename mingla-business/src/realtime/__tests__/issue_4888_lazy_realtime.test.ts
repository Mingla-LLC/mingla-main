/**
 * #4888 — the Host realtime feeds load on first use (src/realtime/lazyRealtime.ts)
 * so they stay out of the eager web bundle. A leave that runs before the chunk
 * has loaded must mean the feed is never joined; one that runs after must leave.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const leaveFeed = jest.fn();
const subscribeOrdersFeed = jest.fn(() => leaveFeed);
const setOrdersFeedBrands = jest.fn();

jest.mock("../hostRealtime", () => ({
  subscribeOrdersFeed,
  setOrdersFeedBrands,
  subscribeStripeStatus: jest.fn(),
}));

import { joinHostRealtime, withHostRealtime } from "../lazyRealtime";

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  leaveFeed.mockClear();
  subscribeOrdersFeed.mockClear();
  setOrdersFeedBrands.mockClear();
});

describe("#4888 lazy Host realtime", () => {
  test("joins once loaded, and the returned leave leaves", async () => {
    const leave = joinHostRealtime((rt) => rt.subscribeOrdersFeed("acc", {} as never));
    await settle();
    expect(subscribeOrdersFeed).toHaveBeenCalledTimes(1);
    leave();
    expect(leaveFeed).toHaveBeenCalledTimes(1);
  });

  test("a leave before the chunk loads means the feed is never joined", async () => {
    const leave = joinHostRealtime((rt) => rt.subscribeOrdersFeed("acc", {} as never));
    leave();
    await settle();
    expect(subscribeOrdersFeed).not.toHaveBeenCalled();
    expect(leaveFeed).not.toHaveBeenCalled();
  });

  test("calls run in the order they were made", async () => {
    const order: string[] = [];
    joinHostRealtime(() => {
      order.push("subscribe");
      return () => undefined;
    });
    withHostRealtime(() => order.push("set brands"));
    await settle();
    expect(order).toEqual(["subscribe", "set brands"]);
  });
});
