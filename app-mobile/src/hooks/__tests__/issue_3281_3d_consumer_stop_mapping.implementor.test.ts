/**
 * issue #3281 3d (wave 2, Explorer) — the experience page maps each stop's
 * address choice and area line from the by-slug reader to the shared spine.
 *
 *   MAP     addressVisibility + areaLine are carried; an unknown or absent
 *           choice is left out (the spine keeps today's rule).
 *   WIRED   the detail mapping, the offering-data adapter and the screen's
 *           fresh-detail merge all carry both fields.
 *
 * FAILS-ON-REVERT: delete the `...consumerStopAddressFields(...)` spread in
 * mapPayload, or the addressVisibility spread in useConsumerExperienceOfferingData
 * (WIRED red); return {} from consumerStopAddressFields (MAP red).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, jest, test } from "@jest/globals";

jest.mock("../../services/supabase", () => ({ supabase: {} }));

import { consumerStopAddressFields } from "../useConsumerExperienceDetail";

const read = (rel: string): string => fs.readFileSync(path.resolve(__dirname, rel), "utf8");

describe("#3281 3d — Explorer stop mapping", () => {
  test("MAP: the setting and area line are carried; unknown is left out", () => {
    expect(consumerStopAddressFields("host_sends", "Lekki, NG")).toEqual({
      addressVisibility: "host_sends",
      areaLine: "Lekki, NG",
    });
    expect(consumerStopAddressFields("public", null)).toEqual({ addressVisibility: "public" });
    expect(consumerStopAddressFields("everyone", "  ")).toEqual({});
    expect(consumerStopAddressFields(undefined, undefined)).toEqual({});
  });

  test("WIRED: every Explorer stop mapping carries both fields", () => {
    expect(read("../useConsumerExperienceDetail.ts")).toContain(
      "...consumerStopAddressFields(s.addressVisibility, s.areaLine),",
    );
    for (const rel of [
      "../useConsumerExperienceOfferingData.ts",
      "../../screens/Experience/ConsumerExperienceDetailScreen.tsx",
    ]) {
      const source = read(rel);
      expect(source).toContain("{ addressVisibility: s.addressVisibility }");
      expect(source).toContain("{ areaLine: s.areaLine }");
    }
  });
});
