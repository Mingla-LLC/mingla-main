// @ts-nocheck — Deno-runtime suite (deno2-discovered lane); app-mobile's tsc sweep has no Deno globals.
/* eslint-disable import/no-unresolved -- Deno-discovered suite; Expo ESLint does not resolve URL imports. */
// Enforces I-4969-ONE-ENDED-RULE (declared in packages/offering-rendering/__tests__/issue_4969_offering_currency.test.ts): the Explorer deck (snapshot restore, fresh merge, cached select, on-screen list), Likes/Calendar, the experience and event pages and buyer web /exp/ all decide "ended" through packages/offering-rendering/offeringCurrency.ts; none re-implements it from status === "ended" or from a date's START.
/**
 * Issue #4969 (items 6 + 7) — ONE fixture through every surface.
 *
 * The Afro Konpa class (one date, 01:45Z–02:45Z on 19 Dec, status still
 * `scheduled` because nothing flips it) is pushed through each reader as that
 * reader actually receives it: a deck card, a saved (Likes) card, the
 * experience page's fresh detail, buyer web's /exp/ row, and the server's END
 * rule. Before the start, mid-class and after the end every reader must agree.
 * Then the deck's three cache paths and the page wiring are pinned.
 *
 *   deno test --allow-read --no-check app-mobile/src/utils/__tests__/issue_4969_ended_agreement.implementor.test.ts
 *
 * FAILS-ON-REVERT: any surface going back to its own rule (start-based /exp/,
 * hard-coded "published" experience CTA, unfiltered snapshot restore, the
 * kept-top-card exception for an ended card, the cart opening with no date).
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  isOfferingEnded,
  offeringAcquisitionState,
} from "../../../../packages/offering-rendering/offeringCurrency.ts";
import {
  DECK_LAST_SNAPSHOT_KEY,
  LAST_RESOLVED_LOCATION_KEY,
  dropEndedDeckCards,
  isDeckCardEnded,
  mergeFreshDeckBehindSnapshot,
  restoreDeckSnapshotController,
} from "../deckSnapshot.ts";
import { isSavedEventEnded } from "../../components/activity/savedGridModel.ts";
import {
  cartAcquisitionRefusal,
  checkoutRefusalMessage,
} from "../../components/expandedCard/cartAcquisitionRefusal.ts";
import { similarExperienceFilters } from "../../screens/Experience/similarExperienceFilters.ts";

const START = "2026-12-19T01:45:00Z";
const END = "2026-12-19T02:45:00Z";
const BEFORE = Date.parse(START) - 60 * 60 * 1000;
const MID = Date.parse(START) + 30 * 60 * 1000;
const AFTER = Date.parse("2026-12-19T12:44:00Z");

// One fixture, in each surface's own shape.
const deckCard = {
  id: "03c3517e",
  masterDateUtc: START,
  masterEndAtUtc: END,
  isRecurring: false,
  upcomingOccurrences: [{ eventDateId: "300f3b8d", startAt: START, endAt: END, capacity: null, sold: 0, remaining: 10 }],
};
const savedCard = { masterDateUtc: START, masterEndAtUtc: END, isRecurring: false };
const freshDetailFacts = {
  status: "scheduled",
  isRecurring: false,
  occurrences: [{ id: "300f3b8d", startAt: START, endAt: END }],
};
const buyerWebFacts = {
  status: "scheduled",
  isRecurring: false,
  occurrences: [{ id: "300f3b8d", startAt: START, endAt: END }],
};
const serverSaysEnded = (now: number) => !(Date.parse(END) > now);

for (const [label, now, expected] of [
  ["before the start", BEFORE, false],
  ["mid-class", MID, false],
  ["after the end", AFTER, true],
] as const) {
  Deno.test(`#4969 every surface agrees ${label}`, () => {
    const verdicts = {
      server: serverSaysEnded(now),
      deck: isDeckCardEnded(deckCard, now),
      likes: isSavedEventEnded(savedCard, now),
      experiencePage: offeringAcquisitionState(freshDetailFacts, now, "fresh").kind === "ended",
      buyerWebExp: isOfferingEnded(buyerWebFacts, now, "fresh"),
    };
    for (const [surface, verdict] of Object.entries(verdicts)) {
      assertEquals(verdict, expected, `${surface} disagrees ${label}`);
    }
  });
}

class MemoryStorage {
  constructor(private readonly map: Map<string, string>) {}
  getItem(key: string): Promise<string | null> {
    return Promise.resolve(this.map.get(key) ?? null);
  }
}
class MemoryCache {
  readonly data = new Map<string, unknown>();
  getQueryData(key: readonly unknown[]) {
    return this.data.get(JSON.stringify(key));
  }
  setQueryData(key: readonly unknown[], value: unknown) {
    this.data.set(JSON.stringify(key), value);
  }
}

Deno.test("#4969 deck: a snapshot restored after the end never seeds the ended card", async () => {
  const live = { id: "live-card", masterDateUtc: "2026-12-20T18:00:00Z", masterEndAtUtc: "2026-12-20T20:00:00Z" };
  const queryKey = ["deck-cards", "solo", 1];
  const record = {
    version: 1,
    savedAt: AFTER - 60 * 60 * 1000,
    userId: "u1",
    queryKey,
    location: { lat: 35.78, lng: -78.64 },
    fxSnapshotId: null,
    response: { cards: [deckCard, live], total: 2, fxSnapshotId: null },
  };
  const storage = new MemoryStorage(new Map([
    [DECK_LAST_SNAPSHOT_KEY, JSON.stringify(record)],
    [LAST_RESOLVED_LOCATION_KEY, JSON.stringify({ lat: 35.78, lng: -78.64 })],
  ]));
  const cache = new MemoryCache();
  const result = await restoreDeckSnapshotController(
    { userId: "u1", mode: "solo", refreshKey: 1, now: AFTER },
    { queryClient: cache, storage },
  );
  assertEquals(result.skipped, null);
  const seeded = cache.getQueryData(queryKey) as { cards: Array<{ id: string }> };
  assertEquals(seeded.cards.map((c) => c.id), ["live-card"]);
});

Deno.test("#4969 deck: the fresh merge never keeps an ended card on top", () => {
  const live = { id: "live-card", masterDateUtc: "2026-12-20T18:00:00Z", masterEndAtUtc: "2026-12-20T20:00:00Z" };
  const restored = {
    cards: [deckCard, live],
    total: 2,
    fxSnapshotId: null,
    restoredFromSnapshot: true as const,
    restoredExcludedCardIds: [],
  };
  const fresh = { cards: [live, { id: "new-card" }], total: 2, fxSnapshotId: null };
  const merged = mergeFreshDeckBehindSnapshot(restored, fresh, deckCard.id, AFTER);
  assertEquals(merged.cards.map((c) => c.id), ["live-card", "new-card"]);
  // Before the end the top card still never moves.
  const keep = mergeFreshDeckBehindSnapshot(restored, fresh, deckCard.id, MID);
  assertEquals(keep.cards[0].id, deckCard.id);
});

Deno.test("#4969 deck: cached / on-screen lists drop ended cards and keep identity otherwise", () => {
  const cards = [deckCard, { id: "place" }];
  assertEquals(dropEndedDeckCards(cards, AFTER).map((c) => c.id), ["place"]);
  assert(dropEndedDeckCards(cards, MID) === cards);
});

Deno.test("#4969 cart backstop names a refused date, not the price", () => {
  assertEquals(cartAcquisitionRefusal("event_no_active_dates"), "ended");
  assertEquals(cartAcquisitionRefusal("occurrence_not_available"), "date_gone");
  assertEquals(cartAcquisitionRefusal("quote_failed"), null);
});

const read = (rel: string) => Deno.readTextFileSync(new URL(rel, import.meta.url));

Deno.test("#4969 wiring: every reader goes through the adapter", () => {
  const readers: Record<string, string> = {
    deckSnapshot: read("../deckSnapshot.ts"),
    useDeckCards: read("../../hooks/useDeckCards.ts"),
    recommendations: read("../../contexts/RecommendationsContext.tsx"),
    likes: read("../../components/activity/savedGridModel.ts"),
    experiencePage: read("../../screens/Experience/ConsumerExperienceDetailScreen.tsx"),
    experienceDetail: read("../../hooks/useConsumerExperienceDetail.ts"),
    eventPage: read("../../screens/Event/ConsumerEventDetailScreen.tsx"),
    buyerWebExp: read("../../../../mingla-business/app/exp/[brandSlug]/[experienceSlug].tsx"),
    buyerWebAdapter: read("../../../../mingla-business/src/components/experience/experienceOfferingAdapter.ts"),
  };
  for (const [name, src] of Object.entries(readers)) {
    assert(
      /offeringCurrency|dropEndedDeckCards|isSavedEventEnded/.test(src),
      `${name} must read the shared ended verdict`,
    );
    // No reader re-derives ended from the operator status alone.
    assert(
      !/status\s*===\s*["']ended["']/.test(src),
      `${name} decides ended from status === "ended"`,
    );
    // No reader compares a date's START to now for bookability.
    assert(
      !/new Date\([\w.]*startAt\)\.getTime\(\)[^;\n]*(now|Date\.now)/.test(src),
      `${name} compares a START time to now`,
    );
  }
  assert(readers.useDeckCards.includes("select: selectCurrentDeck"));
  assert(readers.recommendations.includes("dropEndedDeckCards(rawRecommendations"));
});

Deno.test("#4969 experience page: ended never offers Reserve, the cart never opens without a date", () => {
  const src = read("../../screens/Experience/ConsumerExperienceDetailScreen.tsx");
  // The CTA input carries the shared verdict, not a hard-coded "not ended".
  assert(src.includes("cardToPublicEvent(\n      seed,\n      tickets,"));
  assert(/isEnded \? endedBar\("docked"\)/.test(src));
  assert(/if \(isEnded\) return;/.test(src));
  // The old "zero bookable -> cart with no date" branch is gone.
  assert(!/setSelectedEventDateId\(null\);\s*\}\s*setCartVisible\(true\)/.test(src));
  assert(/if \(bookableOccurrences\.length === 0\) \{[\s\S]{0,400}return;\s*\}\s*setSelectedEventDateId\(bookableOccurrences\[0\]\.eventDateId\);\s*setCartVisible\(true\)/.test(src));
});

Deno.test("#4969 checkout step: a refused date says so, with the money clause", () => {
  assertEquals(checkoutRefusalMessage("event_no_active_dates", "Payment failed."), "This has ended. You have not been charged.");
  assertEquals(
    checkoutRefusalMessage("occurrence_not_available", "Payment failed."),
    "That date isn't available any more. Pick another. You have not been charged.",
  );
  assertEquals(checkoutRefusalMessage("card_declined", "Your card was declined."), "Your card was declined.");
  const experience = read("../../screens/Experience/ConsumerExperienceDetailScreen.tsx");
  assert(/result\.token === "event_no_active_dates"[\s\S]{0,400}freshDetailQuery\.refetch\(\)/.test(experience));
  const event = read("../../screens/Event/ConsumerEventDetailScreen.tsx");
  assert(event.includes("checkoutRefusalMessage(result.outcome === \"failed\" ? result.token : null, result.message)"));
});

Deno.test("#4969 Find similar opens Experiences filtered to the same category (D3)", () => {
  assertEquals(similarExperienceFilters(["romantic", "nightlife", "first-date", "romantic"]), {
    kind: "experiences",
    f: { goodFor: ["first-date", "romantic"] },
  });
  assertEquals(similarExperienceFilters([]), { kind: "experiences", f: {} });
  assertEquals(similarExperienceFilters(undefined), { kind: "experiences", f: {} });
  const screen = read("../../screens/Experience/ConsumerExperienceDetailScreen.tsx");
  assert(screen.includes("intents: freshDetail?.intents ?? seed?.experienceIntents ?? []"));
  const discover = read("../../components/DiscoverScreen.tsx");
  assert(/if \(pendingFilters === null\) return;[\s\S]{0,300}setSelectedKind\(next\.kind\);[\s\S]{0,200}setAppliedFilters\(next\);/.test(discover));
});

Deno.test("#4969 design E: greyed hero + Ended pill on the date row (experience and event)", () => {
  const experience = read("../../screens/Experience/ConsumerExperienceDetailScreen.tsx");
  assert(experience.includes("{isEnded ? <OfferingEndedHeroVeil /> : null}"));
  assert(experience.includes("endedWhenLine={endedWhenLine}"));
  const event = read("../../screens/Event/ConsumerEventDetailScreen.tsx");
  assert(/acquisitionState\?\.kind === "ended" \? \(\s*<OfferingEndedHeroVeil \/>/.test(event));
  const eventBody = read("../../../../packages/offering-rendering/EventOfferingBody.tsx");
  assert(eventBody.includes('acquisitionState.kind === "ended" ? <OfferingEndedPill palette={palette} /> : undefined'));
  const expBody = read("../../../../packages/offering-rendering/ExperienceOfferingBody.tsx");
  assert(/endedWhenLine !== null \?[\s\S]{0,900}<OfferingEndedPill palette=\{palette\} \/>/.test(expBody));
  const veil = read("../../../../packages/offering-rendering/OfferingEndedState.tsx");
  assert(veil.includes('mixBlendMode: "saturation", opacity: 0.55'));
  assert(veil.includes('backgroundColor: "rgba(0,0,0,0.2)"'));
});
