// #4931 — "Schedule for …" in the composer always means the next 8 AM on the host's own clock.
import { nextMorning } from "../marketing/nextMorning";

describe("nextMorning", () => {
  it.each([
    ["before 8 it is today", new Date(2026, 11, 24, 3, 15), new Date(2026, 11, 24, 8)],
    ["at 8 exactly it is tomorrow", new Date(2026, 11, 24, 8), new Date(2026, 11, 25, 8)],
    ["in the evening it is tomorrow", new Date(2026, 11, 24, 21, 40), new Date(2026, 11, 25, 8)],
    ["on 31 December it is next year", new Date(2026, 11, 31, 23, 59), new Date(2027, 0, 1, 8)],
  ])("%s", (_name, now, expected) => {
    expect(nextMorning(now).getTime()).toBe(expected.getTime());
  });
});
