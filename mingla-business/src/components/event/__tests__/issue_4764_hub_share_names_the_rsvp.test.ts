// MINGLA-INVARIANT: I-4764-HUB-SHARE-NAMES-THE-RSVP | issue #4764 | Sharing an RSVP from Hub must ask for an "rsvp_event"; the share service never finds an RSVP asked for as an "event" and says it isn't public.
import { readFileSync } from "node:fs";
import { join } from "node:path";

jest.mock("../../../hooks/useEventOrders", () => ({
  useEventOrders: () => ({ data: [], status: "ready" }),
}));
jest.mock("../../ui/EventCoverMedia", () => ({ EventCoverMedia: (): null => null }));
jest.mock("../../ui/Icon", () => ({ Icon: (): null => null }));
jest.mock("../../offering/DraftSelectCheckbox", () => ({ DraftSelectCheckbox: (): null => null }));
jest.mock("../../offering/DraftSelectOverlay", () => ({
  DraftSelectOverlay: (): null => null,
  useDraftHoldRing: () => ({ ringOpacity: 0, pressHandlers: {} }),
}));

import { hubEventShareKind } from "../EventListCard";

describe("#4764 sharing from Hub › Events", () => {
  it.each([
    [{ event_type: "rsvp" }, "rsvp_event"],
    [{ isRsvp: true }, "rsvp_event"],
    [{ event_type: "event" }, "event"],
    [{}, "event"],
  ])("shares %j as %s", (row, kind) => {
    expect(hubEventShareKind(row)).toBe(kind);
  });

  it("is what the Hub's share sheet uses", () => {
    const hub = readFileSync(join(process.cwd(), "app/(tabs)/hub/events.tsx"), "utf8");
    expect(hub).toContain("contentKind={hubEventShareKind(shareEvent)}");
    expect(hub).not.toContain('contentKind="event"');
  });
});
