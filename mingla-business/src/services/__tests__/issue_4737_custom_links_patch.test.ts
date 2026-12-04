/**
 * #4737 — the Edit brand save path writes "Your links" in the shown order.
 *
 *   P-1 mapUiToBrandUpdatePatch writes `custom_links` as the ordered array
 *       (with socials beside it, because `links` is present);
 *   P-2 clearing every link writes [] (an emptied list is sent, not dropped);
 *   P-3 a patch without `links` leaves custom_links alone.
 *
 * fails-on-revert: a mapper that dropped or reordered `links.custom` fails P-1;
 * one that omitted the field when empty fails P-2.
 */
import { describe, expect, test } from "@jest/globals";

import { mapUiToBrandUpdatePatch } from "../brandMapping";

describe("#4737 custom links patch", () => {
  test("P-1 the ordered array is written, socials beside it", () => {
    const custom = [
      { label: "Tickets", url: "https://dice.fm/lantern" },
      { label: "Menu", url: "https://lantern.example/menu" },
      { label: "Playlist", url: "https://open.spotify.com/playlist/1" },
    ];
    const patch = mapUiToBrandUpdatePatch({
      links: { instagram: "lanternroom", custom },
    });
    expect(patch.custom_links).toEqual(custom);
    expect(patch.social_links).toEqual({ instagram: "lanternroom" });
  });

  test("P-2 clearing every link writes []", () => {
    expect(mapUiToBrandUpdatePatch({ links: { custom: [] } }).custom_links).toEqual([]);
    expect(mapUiToBrandUpdatePatch({ links: { custom: undefined } }).custom_links).toEqual([]);
    expect(mapUiToBrandUpdatePatch({ links: {} }).custom_links).toEqual([]);
  });

  test("P-3 no links in the patch: custom_links untouched", () => {
    expect("custom_links" in mapUiToBrandUpdatePatch({ displayName: "Lantern Room" })).toBe(false);
  });
});
