// issue #4921 — ONE owner for the striped placeholder an Explorer cover shows
// when an offering has no video and no still picture.
//
// Rule: the hue is hueFromId(<offering id>) and the label is the offering's
// title. The deck, Discover, the sheet and the trip / stay cards all ask here, so
// the same offering looks the same everywhere. (The brand's `cover_hue` is 25 for
// every brand today, so it carries no host choice; an id hue needs no data change
// and can ship by OTA.)
//
// An empty title omits the label, so EventCoverMedia keeps its default word.

import { hueFromId } from "./hueFromId.ts";

export interface OfferingCoverPlaceholder {
  hue: number;
  label?: string;
}

export function offeringCoverPlaceholder(
  id: string | null | undefined,
  title: string | null | undefined,
): OfferingCoverPlaceholder {
  const hue = hueFromId(typeof id === "string" ? id : "");
  const label = typeof title === "string" ? title.trim() : "";
  return label.length > 0 ? { hue, label } : { hue };
}
