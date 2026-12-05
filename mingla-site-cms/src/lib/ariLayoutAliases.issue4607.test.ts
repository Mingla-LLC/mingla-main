// MINGLA-INVARIANT: I-SITES-ARI-CAN-PLACE-MENU-AND-GALLERY | issue #4607 | For each of the 12 designs, every menu and gallery layout Ari can name resolves to a layout the design draws and passes Studio's per-design check.
/*
 * #4607 rework 1 — a menu and a gallery Ari places land on every design.
 * Ari's frozen #3355 declarations name only the generic layouts (menu
 * atelier|neutral, gallery atelier|voyage); Studio resolves each to the
 * site's design's own layout (resolveAriLayout, one owner) before checking.
 *
 * invariant: I-SITES-ARI-CAN-PLACE-MENU-AND-GALLERY — for each of the 12
 * designs, every declared menu and gallery layout lands on a layout the
 * design draws and passes Studio's per-design check (this file).
 */
import { describe, expect, it } from "vitest";
import { ariBlockProblems, ariVariants } from "../contracts/generated/ariToolSchemas.ts";
import { DESIGN_KEYS, DESIGNS } from "../contracts/generated/designs.ts";
import { ariBlocksOnDesign } from "./ariSiteActions";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("#4607 rework 1 Ari's menu and gallery on every design", () => {
  it("rework 1: every declared (frozen) menu and gallery layout lands on each of the 12 designs' own layouts", () => {
    const declared = { menu_board: ariVariants("menu_board"), gallery: ariVariants("gallery") };
    expect(declared.menu_board.length).toBeGreaterThan(0);
    expect(declared.gallery.length).toBeGreaterThan(0);
    expect(DESIGN_KEYS).toHaveLength(12);
    const images = [{ media_id: id(500) }, { media_id: id(501) }, { media_id: id(502) }];
    for (const key of DESIGN_KEYS) {
      for (const [type, names] of Object.entries(declared) as Array<["menu_board" | "gallery", string[]]>) {
        for (const name of names) {
          const raw = type === "menu_board" ? { type, variant: name, heading: "Menu" } : { type, variant: name, heading: "The room", images };
          const [landed] = ariBlocksOnDesign([raw], key) as Array<Record<string, unknown>>;
          expect(DESIGNS[key].variants[type], `${key} ${type} ${name} -> ${String(landed!.variant)}`).toContain(landed!.variant);
          expect(ariBlockProblems(landed, key), `${key} ${type} ${name}`).toEqual([]);
        }
      }
    }
    // A layout the design draws is never rewritten; other block types are untouched.
    expect((ariBlocksOnDesign([{ type: "gallery", variant: "voyage", images }], "voyage")[0] as { variant: string }).variant).toBe("voyage");
    expect((ariBlocksOnDesign([{ type: "menu_board", variant: "neutral" }], "speakeasy")[0] as { variant: string }).variant).toBe("bar-card");
    expect((ariBlocksOnDesign([{ type: "cta", variant: "neutral" }], "speakeasy")[0] as { variant: string }).variant).toBe("neutral");
  });

});
