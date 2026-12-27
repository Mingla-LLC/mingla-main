/**
 * #4931 — a live change to a notification is shown by the realtime chunk. When that
 * chunk cannot be loaded the caller hears of it, so the list can be read again
 * instead of staying wrong, and the next call tries the load again.
 */
import { expect, jest, test } from "@jest/globals";

let mockLoads = 0;
const patchRows = jest.fn();
jest.mock("../hostRealtime", () => {
  mockLoads += 1;
  if (mockLoads === 1) throw new Error("chunk did not load");
  return { patchRows };
});

import { withHostRealtime } from "../lazyRealtime";

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

test("a failed load runs the fallback once, and the next call loads and runs", async () => {
  const show = (rt: { patchRows: unknown }): void => (rt.patchRows as () => void)();
  const readAgain = jest.fn();
  withHostRealtime(show, readAgain);
  await settle();
  expect(readAgain).toHaveBeenCalledTimes(1);
  expect(patchRows).not.toHaveBeenCalled();

  withHostRealtime(show, readAgain);
  await settle();
  expect(patchRows).toHaveBeenCalledTimes(1);
  expect(readAgain).toHaveBeenCalledTimes(1);
});
