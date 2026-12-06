/*
 * #4607 S1 — one owner for "this design does not draw this block":
 * variantAfterDesignSwitch returns null when the design offers no layout for
 * the type (it used to return `undefined` behind a `!`, so a Speakeasy Rooms
 * block switched to Maison was published with no layout and the preview 404d).
 */
import { describe, expect, it } from "vitest";
import { BLOCK_TYPES } from "./generated/blocks.ts";
import { ATELIER, DESIGN_KEYS, DESIGNS, MAISON, SPEAKEASY, variantAfterDesignSwitch } from "./generated/designs.ts";

describe("#4607 variantAfterDesignSwitch", () => {
  it("Maison draws no Rooms: null (never undefined)", () => {
    expect(variantAfterDesignSwitch(MAISON, "venue_spaces", "panels")).toBeNull();
    expect(variantAfterDesignSwitch(MAISON, "venue_spaces", null)).toBeNull();
    expect(variantAfterDesignSwitch(SPEAKEASY, "venue_spaces", "panels")).toBe("panels");
    for (const type of ["availability", "ticket_tiers", "process_steps"] as const) expect(variantAfterDesignSwitch(ATELIER, type, "strip")).toBeNull();
  });

  it("Speakeasy's other layouts still map onto Maison's", () => {
    expect(variantAfterDesignSwitch(MAISON, "hero", "slideshow")).toBe("maison-frame");
    expect(variantAfterDesignSwitch(MAISON, "menu_board", "bar-card")).toBe(MAISON.variants.menu_board[0]);
    expect(variantAfterDesignSwitch(MAISON, "gallery", "edge-mosaic")).toBe(MAISON.variants.gallery[0]);
  });

  it("property: for every design and block type, any stored layout maps to a layout that design draws, or to null when it draws none", () => {
    for (const key of DESIGN_KEYS) {
      const to = DESIGNS[key];
      for (const type of BLOCK_TYPES) {
        const offered = to.variants[type];
        const stored = new Set<string | null>([null, "not-a-layout", ...DESIGN_KEYS.flatMap((other) => DESIGNS[other].variants[type])]);
        for (const current of stored) {
          const result = variantAfterDesignSwitch(to, type, current);
          if (offered.length === 0) expect([key, type, current, result]).toEqual([key, type, current, null]);
          else {
            expect(offered, `${key} ${type} ${current}`).toContain(result);
            if (current && offered.includes(current)) expect(result).toBe(current);
          }
        }
      }
    }
  });
});
