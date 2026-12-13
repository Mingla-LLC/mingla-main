/**
 * #4764 — web build of HomeContactsTile: Home mounts the tile only on a phone
 * with the contacts module, so web renders nothing and keeps the empty-Book
 * tile in the People chunk alone (a module two lazy chunks share would land in
 * the eager web bundle). Native resolves HomeContactsTile.tsx.
 */
import type React from "react";

export function HomeContactsTile(_props: { brandId: string; brandName: string }): React.ReactElement | null {
  return null;
}

export default HomeContactsTile;
