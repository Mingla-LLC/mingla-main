/**
 * #4677 A — the Organiser Terms sheet opens IN PLACE on a live-edit save that
 * adds the first paid ticket, and the save resumes once the terms are accepted.
 *
 * WHAT HAPPENED. A host added a ₦1,000 ticket to a live free event and pressed
 * Save changes. The server asked for the Organiser Terms
 * (`mingla_tos_not_accepted`, #3355 D5) and the live editor, which had no terms
 * step, showed that raw code in a toast. The create wizards already handled it.
 *
 * WHAT THIS PINS:
 *   - the live-edit trigger: free → paid opens the sheet; paid → paid and
 *     free → free do not (the server refusal is caught on every save anyway);
 *   - the sheet's live-edit words: "Accept the Organiser Terms to sell
 *     tickets", the brand line, "Accept and save" (off until the box is
 *     ticked) and "Not now";
 *   - "Not now" closes the sheet and the save does NOT run (edits stay);
 *   - accepting resumes the interrupted save once;
 *   - a server refusal opens the same sheet and resumes that save;
 *   - every live-edit screen asks before saving and checks the refusal before
 *     any other mapping (source order, like the #3645 publish suite).
 */

import fs from "node:fs";
import path from "node:path";
import React from "react";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

import {
  ORGANISER_TERMS_RESUME_SETTLE_MS,
  useOrganiserTermsPublishGate,
  type OrganiserTermsPublishGate,
} from "../useOrganiserTermsPublishGate";
import {
  eventPublishCarriesMoney,
  liveEditAddsFirstPaid,
  organiserTermsLiveEditSheetCopy,
  organiserTermsUnresolvedEditCopy,
} from "../../utils/paidPublishGuards";

let acceptanceData: { version: string | null } | null = null;
const refetch = jest.fn(async () => ({ data: acceptanceData, isError: false }));
type GateProps = {
  onPassed: () => void;
  onDismiss?: () => void;
  title?: string;
  subtitle?: string;
  ctaLabel?: string;
  dismissLabel?: string;
};
const gateProps: GateProps[] = [];

jest.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "user-4677" } }),
}));
jest.mock("../useMinglaToSAcceptance", () => ({
  useMinglaToSAcceptance: () => ({ data: acceptanceData, isLoading: false, refetch }),
  isCurrentMinglaToSAccepted: (data: { version: string | null } | null) =>
    data !== null && data.version === "1.0",
}));
jest.mock("../../components/onboarding/MinglaToSAcceptanceGate", () => ({
  MinglaToSAcceptanceGate: (props: GateProps): null => {
    gateProps.push(props);
    return null;
  },
}));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
type Tree = { unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const renderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => Tree;
  act: (action: () => void | Promise<void>) => Promise<void>;
};

const COPY = organiserTermsLiveEditSheetCopy("Harmattan Club");
let gate: OrganiserTermsPublishGate | null = null;
const roots: Tree[] = [];
function Harness(): React.ReactElement | null {
  gate = useOrganiserTermsPublishGate("brand-harmattan", COPY);
  return gate.gateElement;
}
async function mount(): Promise<void> {
  await renderer.act(async () => {
    roots.push(renderer.create(<Harness />));
  });
}
const lastGate = (): GateProps => {
  const g = gateProps[gateProps.length - 1];
  if (g === undefined) throw new Error("the terms sheet never opened");
  return g;
};

beforeEach(() => {
  jest.useFakeTimers();
  acceptanceData = null;
  gateProps.length = 0;
  gate = null;
  refetch.mockClear();
});
afterEach(async () => {
  await renderer.act(async () => {
    roots.splice(0).forEach((r) => r.unmount());
  });
  jest.useRealTimers();
});

describe("#4677 A — which live edits ask for the terms", () => {
  const free = [{ priceGbp: 0 }];
  const paid = [{ priceGbp: 0 }, { priceGbp: 1000 }];
  test("free → paid asks; paid → paid and free → free do not", () => {
    expect(liveEditAddsFirstPaid(eventPublishCarriesMoney(free), eventPublishCarriesMoney(paid))).toBe(true);
    expect(liveEditAddsFirstPaid(eventPublishCarriesMoney(paid), eventPublishCarriesMoney(paid))).toBe(false);
    expect(liveEditAddsFirstPaid(eventPublishCarriesMoney(free), eventPublishCarriesMoney(free))).toBe(false);
  });

  test("the live-edit words, with the brand", () => {
    expect(COPY).toEqual({
      title: "Accept the Organiser Terms to sell tickets",
      subtitle: "This is your first paid ticket for Harmattan Club. Accept once and we'll save your changes.",
      ctaLabel: "Accept and save",
      dismissLabel: "Not now",
    });
    expect(organiserTermsUnresolvedEditCopy("unreadable")).toMatch(/Your edits are still here/);
    expect(organiserTermsUnresolvedEditCopy("already_accepted")).not.toMatch(/draft|publish/i);
  });
});

describe("#4677 A — the sheet in place, and the save resumes", () => {
  test("free → paid save opens the sheet with the live-edit words; accepting resumes the save once", async () => {
    await mount();
    const save = jest.fn();
    let blocked = false;
    await renderer.act(async () => {
      blocked = (gate as OrganiserTermsPublishGate).blockPaidPublishUntilAccepted(true, save);
    });
    expect(blocked).toBe(true);
    const sheet = lastGate();
    expect(sheet.title).toBe("Accept the Organiser Terms to sell tickets");
    expect(sheet.ctaLabel).toBe("Accept and save");
    expect(sheet.dismissLabel).toBe("Not now");
    expect(sheet.subtitle).toContain("Harmattan Club");
    expect(save).not.toHaveBeenCalled();

    acceptanceData = { version: "1.0" };
    await renderer.act(async () => {
      sheet.onPassed();
    });
    await renderer.act(async () => {
      jest.advanceTimersByTime(ORGANISER_TERMS_RESUME_SETTLE_MS);
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  test("Not now closes the sheet and the save does not run (the edits stay)", async () => {
    await mount();
    const save = jest.fn();
    await renderer.act(async () => {
      (gate as OrganiserTermsPublishGate).blockPaidPublishUntilAccepted(true, save);
    });
    const sheet = lastGate();
    await renderer.act(async () => {
      sheet.onDismiss?.();
    });
    await renderer.act(async () => {
      jest.advanceTimersByTime(ORGANISER_TERMS_RESUME_SETTLE_MS * 3);
    });
    expect(save).not.toHaveBeenCalled();
    expect((gate as OrganiserTermsPublishGate).gateElement).toBeNull();
  });

  test("a server refusal on save opens the same sheet and resumes that save", async () => {
    await mount();
    const save = jest.fn();
    const unresolved = jest.fn();
    await renderer.act(async () => {
      (gate as OrganiserTermsPublishGate).acceptTermsAfterServerRefusal(save, unresolved);
    });
    expect(refetch).toHaveBeenCalled();
    const sheet = lastGate();
    expect(sheet.ctaLabel).toBe("Accept and save");
    acceptanceData = { version: "1.0" };
    await renderer.act(async () => {
      sheet.onPassed();
    });
    await renderer.act(async () => {
      jest.advanceTimersByTime(ORGANISER_TERMS_RESUME_SETTLE_MS);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(unresolved).not.toHaveBeenCalled();
  });
});

describe("#4677 A — every live-edit screen asks first (source order)", () => {
  const read = (rel: string): string =>
    fs.readFileSync(path.join(__dirname, "..", "..", rel), "utf8");
  const inOrder = (text: string, anchors: string[]): void => {
    let from = 0;
    for (const anchor of anchors) {
      const at = text.indexOf(anchor, from);
      if (at === -1) throw new Error(`missing, or out of order: ${anchor}`);
      from = at + anchor.length;
    }
  };

  test("event live edit: pre-check before the review opens; refusal before every mapping", () => {
    const s = read("components/event/EditPublishedScreen.tsx");
    inOrder(s, [
      "const handleSavePress = useCallback",
      "blockPaidSaveUntilTermsAccepted(",
      "liveEditAddsFirstPaid(",
      "() => resumeSavePressRef.current(),",
      "setModal({",
    ]);
    inOrder(s, [
      'error instanceof Error ? error.message : "live_event_update_failed"',
      "if (isOrganiserTermsRefusalMessage(code)) {",
      "acceptTermsAfterServerRefusal(",
      "() => resumeConfirmSaveRef.current(refusedReason),",
      "organiserTermsUnresolvedEditCopy(unresolved)",
      "const guardCopy = resolvePaidPublishGuardCopy(code);",
    ]);
    expect(s).toContain("{organiserTermsGateElement}");
    expect(s).not.toContain("quote city_required");
  });

  test("experience live edit: pre-check, then the refusal (error and structured reason)", () => {
    const s = read("components/experience/ExperienceCreatorWizard.tsx");
    inOrder(s, [
      "const handleLiveSave = useCallback",
      "blockPaidPublishUntilAccepted(",
      "liveEditAddsFirstPaid(",
      "() => resumeLiveSaveRef.current(),",
      'supabase.rpc("biz_repick_update_live_experience"',
      "if (isOrganiserTermsRefusalMessage(code)) {",
      "organiserTermsUnresolvedEditCopy(reason)",
      "if (handlePaidPublishGuard(code)) {",
      "isOrganiserTermsRefusalMessage(result.reason)",
    ]);
    expect(s).not.toContain("experience: ${code}`");
  });

  test("trip live edit: pre-check before the review; refusal before the fallback", () => {
    const s = read("components/trip/EditPublishedTripScreen.tsx");
    inOrder(s, [
      "const handleSavePress = useCallback",
      "blockPaidSaveUntilTermsAccepted(",
      "liveEditAddsFirstPaid(tripPaidAtLoad, tripDraftIsPaid(editState.pricing))",
      "setModal({",
    ]);
    inOrder(s, [
      "updateLiveTripMutation.mutateAsync(",
      "isOrganiserTermsRefusalMessage(e.message)",
      "acceptTermsAfterServerRefusal(",
      "describeUserFacingError(e, {",
    ]);
    expect(s).toContain("{organiserTermsGateElement}");
  });
});
