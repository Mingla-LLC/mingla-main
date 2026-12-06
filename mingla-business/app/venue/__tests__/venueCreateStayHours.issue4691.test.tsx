/**
 * #4691 SC-1..SC-3 — the Add a venue door seeds a hotel's all-day hours.
 *
 * Mounts the REAL `app/venue/create.tsx` against the REAL draft store and
 * drives the type picker's `onChange` and the directory card's
 * "Continue anyway", the two ways a new draft can become a Stay at this door.
 * Harness modeled on `venueCreateDoorFreshEntry.issue1685.test.tsx`.
 */
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

import type { VenueCategory } from "../../../src/types/brand";
import type { PoolMatch } from "../../../src/types/poolMatch";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const BRAND_ID = "brand-4691";

const nav: { params: Record<string, string> } = { params: {} };

jest.mock("expo-router", () => ({
  __esModule: true,
  useNavigation: () => ({ getState: () => ({ index: 0, routes: [{ name: "venue/create" }] }) }),
  useLocalSearchParams: () => nav.params,
  useRouter: () => ({
    back: jest.fn(),
    push: jest.fn(),
    replace: jest.fn(),
    setParams: (p: Record<string, string>) => {
      nav.params = { ...nav.params, ...p };
    },
  }),
}));

jest.mock("react-native-safe-area-context", () => ({
  __esModule: true,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock("../../../src/wrappers/SmartScrollView", () => {
  const ReactActual = require("react") as typeof React;
  return {
    __esModule: true,
    ScrollView: (props: { children?: React.ReactNode }) =>
      ReactActual.createElement("ScrollView", null, props.children),
  };
});

jest.mock("../../../src/context/AuthContext", () => ({
  __esModule: true,
  useAuth: () => ({ isAuthReady: true, user: { id: "user-4691" } }),
}));

jest.mock("../../../src/hooks/useCurrentBrand", () => ({
  __esModule: true,
  useCurrentBrand: () => ({ id: "brand-4691", displayName: "Harmattan Club" }),
}));

jest.mock("../../../src/hooks/useFeatureFlag", () => ({
  __esModule: true,
  useFeatureFlag: () => ({ data: true }),
}));

// The directory search returns whatever the test puts here.
const search: { matches: PoolMatch[] } = { matches: [] };
jest.mock("../../../src/hooks/usePoolMatchSearch", () => ({
  __esModule: true,
  usePoolMatchSearch: () => ({
    matches: search.matches,
    loading: false,
    error: null,
    retry: () => undefined,
    retryWaiting: false,
  }),
}));

jest.mock("../../../src/services/poolSearchService", () => ({
  __esModule: true,
  fetchPlaceAdoptionDetail: jest.fn(),
  PlaceNotAvailableError: class PlaceNotAvailableError extends Error {},
}));

// The directory card records its "Continue anyway" handler.
const card: { onContinueAnyway: (() => void) | null } = { onContinueAnyway: null };
jest.mock("../../../src/components/brand/ClaimMatchCard", () => ({
  __esModule: true,
  ClaimMatchCard: (props: { onContinueAnyway: () => void }): null => {
    card.onContinueAnyway = props.onContinueAnyway;
    return null;
  },
  sortMatchesForGate: <T,>(m: T): T => m,
}));

// The type picker records the onChange the route hands it.
const picker: { onChange: ((v: VenueCategory) => void) | null } = { onChange: null };
jest.mock("../../../src/components/brand/VenueCategoryPicker", () => ({
  __esModule: true,
  VenueCategoryPicker: (props: { onChange: (v: VenueCategory) => void }): null => {
    picker.onChange = props.onChange;
    return null;
  },
}));
jest.mock("../../../src/components/venue/VenueCreatorWizard", () => ({
  __esModule: true,
  VenueCreatorWizard: (): null => null,
}));
jest.mock("../../../src/components/ui/Input", () => ({ __esModule: true, Input: (): null => null }));
jest.mock("../../../src/components/ui/Button", () => ({ __esModule: true, Button: (): null => null }));
jest.mock("../../../src/components/ui/EventCoverMedia", () => ({ __esModule: true, EventCoverMedia: (): null => null }));
jest.mock("../../../src/components/ui/Icon", () => ({ __esModule: true, Icon: (): null => null }));
jest.mock("../../../src/components/ui/IconChrome", () => ({ __esModule: true, IconChrome: (): null => null }));

import VenueCreateRoute from "../create";
import { useDraftVenueStore } from "../../../src/store/draftVenueStore";
import { allDayBrandHoursWeek } from "../../../src/utils/stayDefaultHours";
import { defaultBrandHoursWeek } from "../../../src/utils/venueBrandHours";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (el: React.ReactElement) => { unmount: () => void };
  act: (cb: () => void) => void;
};

const store = useDraftVenueStore;

/** A parked draft that resumes at the type step (name typed, no type yet). */
const seedCategoryDraft = (): string => {
  const id = store.getState().createDraft(BRAND_ID);
  store.getState().patch({ workingName: "Harmattan Coast", displayName: "Harmattan Coast", venueCategory: null });
  store.getState().createDraft(BRAND_ID);
  return id;
};

const mount = (params: Record<string, string>): { unmount: () => void } => {
  nav.params = { ...params };
  let tree: { unmount: () => void } | null = null;
  TestRenderer.act(() => {
    tree = TestRenderer.create(React.createElement(VenueCreateRoute));
  });
  return tree as unknown as { unmount: () => void };
};

const pick = (v: VenueCategory): void => {
  const onChange = picker.onChange;
  if (onChange === null) throw new Error("the type picker did not render");
  TestRenderer.act(() => {
    onChange(v);
  });
};

const unmount = (tree: { unmount: () => void }): void => {
  TestRenderer.act(() => {
    tree.unmount();
  });
};

const stayMatch = (openingHours: unknown | null): PoolMatch => ({
  id: "pool-4691",
  name: "Harmattan Coast",
  address: "1 Beach Road",
  city: "Lagos",
  country: "NG",
  lat: 6.4,
  lng: 3.4,
  googlePlaceId: "gp-4691",
  primaryPhotoUrl: null,
  primaryType: "hotel",
  types: ["hotel"],
  venueCategory: "stay" as VenueCategory,
  openingHours,
  photoUrls: [],
  venueCategoryConfident: true,
  claimState: "available",
});

beforeEach(async () => {
  await store.persist.rehydrate();
  store.getState().reset();
  nav.params = {};
  search.matches = [];
  picker.onChange = null;
  card.onContinueAnyway = null;
});

describe("#4691 — a new hotel starts open all day at the Add a venue door", () => {
  test("SC-1 — picking Stay with untouched hours sets every day 00:00–23:59", () => {
    const id = seedCategoryDraft();
    const tree = mount({ draft: id });
    expect(store.getState().hours).toEqual(defaultBrandHoursWeek());

    pick("stay" as VenueCategory);

    expect(store.getState().venueCategory).toBe("stay");
    expect(store.getState().hours).toEqual(allDayBrandHoursWeek());
    unmount(tree);
  });

  test("SC-1 — picking Bar after Stay brings the shop week back", () => {
    const id = seedCategoryDraft();
    const tree = mount({ draft: id });

    pick("stay" as VenueCategory);
    pick("bar" as VenueCategory);

    expect(store.getState().venueCategory).toBe("bar");
    expect(store.getState().hours).toEqual(defaultBrandHoursWeek());
    unmount(tree);
  });

  test("SC-2 (adversarial) — hours the host typed are never replaced", () => {
    const id = seedCategoryDraft();
    const typed = defaultBrandHoursWeek().map((d) =>
      d.weekday === 2 ? { ...d, openTime: "06:30" } : d,
    );
    store.getState().activateDraft(id, BRAND_ID);
    store.getState().patch({ hours: typed });
    store.getState().createDraft(BRAND_ID);
    const tree = mount({ draft: id });

    pick("stay" as VenueCategory);
    expect(store.getState().hours).toEqual(typed);
    pick("bar" as VenueCategory);
    expect(store.getState().hours).toEqual(typed);
    unmount(tree);
  });

  test("SC-3 — Continue anyway on a confident hotel with no directory hours starts all day", () => {
    search.matches = [stayMatch(null)];
    const tree = mount({});
    const onContinueAnyway = card.onContinueAnyway as (() => void) | null;
    if (onContinueAnyway === null) throw new Error("the directory card did not render");

    TestRenderer.act(() => {
      onContinueAnyway();
    });

    expect(store.getState().venueCategory).toBe("stay");
    expect(store.getState().claim?.adopted.hours).toEqual([]);
    expect(store.getState().hours).toEqual(allDayBrandHoursWeek());
    unmount(tree);
  });
});
