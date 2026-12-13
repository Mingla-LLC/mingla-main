/**
 * #4764 - plain visibility choices without losing any access feature.
 * Every row of the spec's nothing-lost table has an assertion here: the control
 * is still reachable and writes the same stored field. No stored value changed.
 *
 * FAILS-ON-REVERT: restore the old labels, the Auto/Approve pill pair, the
 * re-locked RSVP Guest list only pill, an unlocked ticketed one, the old RSVP
 * default, or the old share reason.
 */

import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, jest, test } from "@jest/globals";

jest.mock("../../addOns/AddOnsEntry", () => ({
  __esModule: true,
  default: (): null => null,
  AddOnsEntry: (): null => null,
}));
jest.mock("../../ui/Icon", () => ({ Icon: (): null => null }));
jest.mock("../../intel/TurnoutForecastCard", () => ({ TurnoutForecastCard: (): null => null }));
jest.mock("../../intel/useTurnoutFocusTarget", () => ({ useTurnoutFocusTarget: (): boolean => false }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { __DEV__?: boolean }).__DEV__ = true;
/* eslint-disable @typescript-eslint/no-require-imports -- loaded after __DEV__ is set */
const heavy = {
  store: () => require("../../../store/draftEventStore") as typeof import("../../../store/draftEventStore"),
  mapper: () => require("../../../utils/serverDraftEventMapper") as typeof import("../../../utils/serverDraftEventMapper"),
  control: () => require("../../event/OfferingVisibilityControl") as typeof import("../../event/OfferingVisibilityControl"),
};
/* eslint-enable @typescript-eslint/no-require-imports */

import type { DraftEvent } from "../../../store/draftEventStore";
import {
  RSVP_DISCOVERY_UNAVAILABLE as RSVP_WORDS,
  RsvpStep5Setup,
} from "../RsvpStep5Setup";
import {
  VISIBILITY_HELPERS as CHOICE_HELPERS,
  VISIBILITY_OPTIONS as CHOICE_OPTIONS,
  RSVP_DISCOVERY_UNAVAILABLE as CHOICE_RSVP_WORDS,
} from "../../event/visibilityChoices";
import { VISIBILITY_ROW } from "../../event/visibilityRowCopy";
import {
  PRIVATE_NOT_READY_HELPER,
  RSVP_PRIVATE_HELPER,
  TICKETED_PRIVATE_LOCKED_HELPER,
  canSelectPrivateVisibility,
  privatePublishBlockReason,
} from "../../../services/privateEventAccessService";
import {
  ISSUE_2009_PRIVATE_EXIT_UNAVAILABLE_COPY,
  ISSUE_2009_PRIVATE_UNAVAILABLE_COPY,
} from "../../../services/publishedEventVisibility.issue2009";

type HostNode = { type: unknown; props: Record<string, unknown> };
type Tree = {
  root: { findAll: (p: (n: HostNode) => boolean) => HostNode[] };
  update: (e: React.ReactElement) => void;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (e: React.ReactElement) => Tree;
  act: (cb: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;
type Patch = Partial<DraftEvent>;

const makeDraft = (o: Patch = {}): DraftEvent =>
  ({
    id: "d_4764",
    rsvpCapacity: null,
    rsvpAllowPlusOnes: false,
    rsvpPlusOnesMax: 0,
    rsvpWaitlistEnabled: false,
    rsvpApprovalMode: "auto",
    rsvpContributionEnabled: false,
    rsvpContributionSuggestedCents: null,
    rsvpContributionMinCents: null,
    currency: "USD",
    privateGuestList: false,
    hideRemainingCount: false,
    visibility: "unlisted",
    rsvpDiscoverable: false,
    ...o,
  }) as unknown as DraftEvent;

async function mountStep(initial: DraftEvent) {
  const patches: Patch[] = [];
  let draft = initial;
  let tree: Tree | undefined;
  const element = (): React.ReactElement => (
    <RsvpStep5Setup
      {...({
        draft,
        updateDraft: (p: Patch) => {
          patches.push(p);
          draft = { ...draft, ...p } as DraftEvent;
          tree?.update(element());
        },
        brandDefaultCurrency: "USD",
        chipInPayoutReady: false,
      } as unknown as React.ComponentProps<typeof RsvpStep5Setup>)}
    />
  );
  await act(() => {
    tree = TestRenderer.create(element());
  });
  return { tree: tree as Tree, patches };
}
const byId = (tree: Tree, id: string): HostNode[] =>
  tree.root.findAll((n) => typeof n.type === "string" && n.props.testID === id);
const src = (rel: string): string => readFileSync(join(__dirname, "../..", rel), "utf8");

describe("#4764 the three plain choices, equal everywhere", () => {
  const LABELS = ["Anyone can find it", "Only people with the link", "Guest list only"];
  test("labels and one-liners match across the sheet, the row, the Settings step and the RSVP step", () => {
    expect(CHOICE_OPTIONS.map((o) => o.label)).toEqual(LABELS);
    expect(VISIBILITY_ROW.public.label).toBe(LABELS[0]);
    expect(VISIBILITY_ROW.unlisted.label).toBe(LABELS[1]);
    expect(VISIBILITY_ROW.private.label).toBe(LABELS[2]);
    expect(CHOICE_HELPERS).toEqual({
      public: "On your brand page and open to anyone.",
      unlisted: "Off your brand page. Anyone with the link can open it.",
      private: "Only guests you add can get in.",
    });
    for (const k of ["public", "unlisted", "private"] as const) {
      expect(VISIBILITY_ROW[k].line).toBe(CHOICE_HELPERS[k]);
    }
    expect(VISIBILITY_ROW.public.icon).toBe("globe");
    expect(VISIBILITY_ROW.unlisted.icon).toBe("link");
    expect(VISIBILITY_ROW.private.icon).toBe("shield");
    expect(RSVP_WORDS).toEqual(CHOICE_RSVP_WORDS);
    expect(RSVP_WORDS.unlisted).toBe("Off your brand page and the Mingla feed.");
    const step6 = src("event/CreatorStep6Settings.tsx");
    const step5 = src("rsvp/RsvpStep5Setup.tsx");
    for (const l of LABELS) {
      expect(step6).toContain(`label: "${l}"`);
      expect(step5).toContain(`label: "${l}"`);
    }
    expect(heavy.control().visibilitySheetHelper("rsvp", "unlisted")).toBe(RSVP_WORDS.unlisted);
    expect(heavy.control().visibilitySheetHelper("event", "private")).toBe(CHOICE_HELPERS.private);
    // #4764 C3 (contacts track): an RSVP's Guest list only names the invite rule.
    expect(heavy.control().visibilitySheetHelper("rsvp", "private")).toBe(RSVP_PRIVATE_HELPER);
    expect(heavy.control().visibilitySheetHelper("rsvp", "public")).toBe(CHOICE_HELPERS.public);
  });
  test("stored values are untouched: unlisted still saves as hidden", () => {
    expect(heavy.mapper().publishedVisibilityForDraft("public")).toBe("public");
    expect(heavy.mapper().publishedVisibilityForDraft("unlisted")).toBe("hidden");
    expect(heavy.mapper().publishedVisibilityForDraft("private")).toBe("private");
  });
  test("the heading and the Hide who's going rename keep the same fields", () => {
    const step6 = src("event/CreatorStep6Settings.tsx");
    expect(step6).toContain("Who can see it</Text>");
    expect(step6).toContain('label="Hide who\'s going"');
    expect(step6).toContain('testID="event-private-guestlist"');
    expect(step6).toContain("privateGuestList: true, hideRemainingCount: true");
    expect(src("rsvp/RsvpStep5Setup.tsx")).toContain('label="Hide who\'s going"');
    expect(src("rsvp/RsvpStep5Setup.tsx")).toContain('testID="rsvp-hide-count"');
  });
});

describe("#4764 defaults", () => {
  test("a new RSVP starts as Only people with the link, off the feed; ticketed stays Public", () => {
    const rsvp = heavy.store().useDraftEventStore.getState().createRsvpDraft("b_1");
    expect(rsvp.visibility).toBe("unlisted");
    expect(rsvp.rsvpDiscoverable).toBe(false);
    expect(rsvp.isRsvp).toBe(true);
    const ticketed = heavy.store().useDraftEventStore.getState().createDraft("b_1");
    expect(ticketed.visibility).toBe("public");
  });
});

describe("#4764 Approve each guest", () => {
  test("RSVP: one switch writes rsvpApprovalMode manual/auto in one patch; the old pills are gone", async () => {
    const { tree, patches } = await mountStep(makeDraft());
    expect(byId(tree, "rsvp-approval-auto")).toHaveLength(0);
    expect(byId(tree, "rsvp-approval-manual")).toHaveLength(0);
    const [sw] = byId(tree, "rsvp-approval-switch");
    expect(sw.props.accessibilityLabel).toBe("Approve each guest");
    expect((sw.props.accessibilityState as { checked: boolean }).checked).toBe(false);
    await act(() => (sw.props.onPress as () => void)());
    expect(patches).toEqual([{ rsvpApprovalMode: "manual" }]);
    const [sw2] = byId(tree, "rsvp-approval-switch");
    expect((sw2.props.accessibilityState as { checked: boolean }).checked).toBe(true);
    await act(() => (sw2.props.onPress as () => void)());
    expect(patches[1]).toEqual({ rsvpApprovalMode: "auto" });
  });
  test("ticketed: the event switch is Approve each guest on the same requireApproval field", () => {
    const step6 = src("event/CreatorStep6Settings.tsx");
    expect(step6).toContain('label="Approve each guest"');
    expect(step6).toContain('sub="You say yes before anyone can buy."');
    expect(step6).toContain("updateDraft({ requireApproval: !draft.requireApproval })");
    expect(step6).not.toContain("Require approval to buy");
  });
});

describe("#4764 Guest list only: RSVPs can pick it, ticketed stays locked with an honest helper", () => {
  test("ticketed never selectable; RSVP selectable; the helpers say so", () => {
    expect(canSelectPrivateVisibility()).toBe(false);
    expect(canSelectPrivateVisibility("event")).toBe(false);
    expect(canSelectPrivateVisibility("rsvp")).toBe(true);
    expect(PRIVATE_NOT_READY_HELPER).toBe("Guest list only isn't ready yet. Pick one of the two above.");
    expect(TICKETED_PRIVATE_LOCKED_HELPER).toBe("Coming later for ticketed events. RSVP events can use it now.");
    expect(privatePublishBlockReason("private")).toBe(PRIVATE_NOT_READY_HELPER);
    expect(privatePublishBlockReason("unlisted")).toBeNull();
  });
  test("RSVP step: Guest list only is selectable and saves the feed rule in the same one patch", async () => {
    const { tree, patches } = await mountStep(makeDraft({ visibility: "public", rsvpDiscoverable: true }));
    const [priv] = byId(tree, "rsvp-visibility-private");
    expect((priv.props.accessibilityState as { disabled: boolean }).disabled).toBe(false);
    expect(priv.props.disabled).toBe(false);
    expect(byId(tree, "rsvp-guest-list-only-locked")).toHaveLength(0);
    await act(() => (priv.props.onPress as () => void)());
    const [link] = byId(tree, "rsvp-visibility-unlisted");
    await act(() => (link.props.onPress as () => void)());
    expect(patches).toEqual([
      { visibility: "private", rsvpDiscoverable: false },
      { visibility: "unlisted", rsvpDiscoverable: false },
    ]);
  });
  test("a stored Private RSVP keeps showing as selected, not rewritten, with the invite helper", async () => {
    const { tree, patches } = await mountStep(makeDraft({ visibility: "private" }));
    const [priv] = byId(tree, "rsvp-visibility-private");
    expect((priv.props.accessibilityState as { selected: boolean }).selected).toBe(true);
    expect(byId(tree, "rsvp-visibility-private-helper")).toHaveLength(1);
    expect(patches).toHaveLength(0);
  });
  test("the event and RSVP screens' sheet locks only the ticketed Guest list only", () => {
    const ctl = src("event/OfferingVisibilityControl.tsx");
    expect(ctl).toContain("const privateLocked = !canSelectPrivateVisibility(kind);");
    expect(ctl).toContain("{TICKETED_PRIVATE_LOCKED_HELPER}");
  });
  test("ticketed Settings step shows the locked helper and the hidden-ticket pointer", () => {
    const step6 = src("event/CreatorStep6Settings.tsx");
    expect(step6).toContain("PRIVATE_INVITE_NOW_HINT");
    expect(step6).toContain("disabled = opt.id === \"private\" && !privateSelectable");
  });
  test("edit refusals use the new words", () => {
    expect(ISSUE_2009_PRIVATE_UNAVAILABLE_COPY).toBe(
      "Guest list only isn't ready yet. Pick Anyone can find it or Only people with the link.",
    );
    expect(ISSUE_2009_PRIVATE_EXIT_UNAVAILABLE_COPY).toBe(
      "This event is Guest list only, and it can't be changed here yet. Contact support and we'll change it for you.",
    );
  });
});

describe("#4764 nothing lost: every control still renders in the RSVP step", () => {
  test.each([
    "rsvp-visibility-public",
    "rsvp-visibility-unlisted",
    "rsvp-visibility-private",
    "rsvp-approval-switch",
    "rsvp-hide-count",
    "rsvp-waitlist-toggle",
  ])("%s", async (id) => {
    const { tree } = await mountStep(makeDraft({ visibility: "public", rsvpCapacity: 10 }));
    expect(byId(tree, id).length).toBeGreaterThan(0);
  });
  test("the discovery feed switch is still under Anyone can find it only", async () => {
    const pub = await mountStep(makeDraft({ visibility: "public" }));
    expect(byId(pub.tree, "rsvp-discoverable-toggle")).toHaveLength(1);
    const link = await mountStep(makeDraft({ visibility: "unlisted" }));
    expect(byId(link.tree, "rsvp-discoverable-toggle")).toHaveLength(0);
    expect(byId(link.tree, "rsvp-discoverable-unavailable")).toHaveLength(1);
  });
  test("tier controls, plus-ones and capacity fields are untouched in source", () => {
    const step5 = src("rsvp/RsvpStep5Setup.tsx");
    for (const f of ["rsvpWaitlistEnabled", "rsvpAllowPlusOnes", "rsvpCapacity", "hideRemainingCount", "privateGuestList"]) {
      expect(step5).toContain(f);
    }
  });
});

describe("#4764 publish confirm and share refusal", () => {
  test("publish confirm copy per choice (pinned in source: the wizard cannot load in a plain jest run)", () => {
    const wiz = src("event/EventCreatorWizard.tsx");
    expect(wiz).toContain('"Anyone can find it and buy straight away. You can edit details after publishing."');
    expect(wiz).toContain('"Anyone with the link can buy straight away. You can edit details after publishing."');
    expect(wiz).toContain('if (visibility === "private") {\n    return "You can edit details after publishing.";');
    expect(wiz).not.toContain("Public sale starts immediately. You can");
  });
  test("Private share refusal says there is no link, and both screens give it a Who can see it button", () => {
    expect(src("ui/ShareModal.tsx")).toContain("reason: 'Only guests you add can get in, so there\\'s no link to share.'");
    for (const f of ["../../../../app/rsvp/[id]/index.tsx", "../../../../app/event/[id]/index.tsx"]) {
      const s = readFileSync(join(__dirname, f), "utf8");
      expect(s).toContain('label: "Who can see it"');
      expect(s).toContain("openRequest={visibilityOpenRequest}");
    }
    expect(src("event/OfferingVisibilityControl.tsx")).toContain("openRequest > 0");
  });
});
