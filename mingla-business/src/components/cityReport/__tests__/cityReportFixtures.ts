/** #5023 — one wire answer per situation, in contract v1's own shape. */
export const NOW = Date.parse("2027-01-21T15:00:00Z"); // Thursday 21 January, 10 AM in Raleigh
export const FRIDAY = "2027-01-22";

export const wireItem = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  key: "w:1",
  source: "web",
  title: "Example Club Night",
  venue: "Example Lounge",
  address_hidden: false,
  category: "nightlife",
  start_time: "22:00",
  daytime: false,
  price: null,
  confidence: "one_source",
  big: false,
  yours: false,
  first_seen_at: "2027-01-18T09:00:00Z",
  new_this_week: false,
  links: [{ name: "Example Tickets", url: "https://example.com/night" }],
  mingla_path: null,
  ...over,
});

export const ARENA = wireItem({ key: "w:arena", title: "Arena Headliner", venue: "Example Arena", category: "concert", start_time: "19:00", confidence: "confirmed", big: true, price: "From $83" });
export const THEATRE = wireItem({ key: "w:theatre", title: "Comedy Star", venue: "Example Theatre", category: "comedy", start_time: "20:00", confidence: "confirmed", big: true });
export const LOUNGE = wireItem({ key: "w:lounge", title: "Late Lounge", new_this_week: true });
export const DOUBTFUL = wireItem({ key: "w:doubt", title: "Old Listing", start_time: "19:00", confidence: "needs_check", big: true });
export const DAYTIME = wireItem({ key: "w:day", title: "Home Show", category: "business", start_time: null, daytime: true });
export const MINGLA = wireItem({ key: "m:1", source: "mingla", title: "Mingla Late Set", venue: null, address_hidden: true, start_time: "22:30", confidence: "mingla", price: "From $15", links: [], mingla_path: { type: "event", brand_slug: "example-brand", slug: "late-set" } });
export const BUSY = [ARENA, THEATRE, LOUNGE, DOUBTFUL, DAYTIME, MINGLA];

export const wireDate = (date: string, events: unknown[], over: Record<string, unknown> = {}): Record<string, unknown> => ({
  date,
  start_time: "21:00",
  coverage: "weekly",
  events,
  ...over,
});

export const wireReport = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  state: "ready",
  city: "Raleigh",
  report_id: "50230000-0000-4000-8000-000000000001",
  timezone: "America/New_York",
  checked_at: "2027-01-18T09:00:00Z",
  stale: false,
  thin: false,
  budget_resets_on: null,
  self: { id: "50230000-0000-4000-8000-0000000000e1", type: "event", title: "After Dark", start_time: "21:00", category: "nightlife" },
  dates: [wireDate(FRIDAY, BUSY)],
  sources: [{ name: "Eventbrite", count: 3 }, { name: "Mingla", count: 1 }, { name: "Posh", count: 0 }],
  hidden: [],
  ...over,
});
