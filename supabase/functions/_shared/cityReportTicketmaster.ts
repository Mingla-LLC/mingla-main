/**
 * Issue #5023: City report. Ticketmaster's own listings, the report's first source: exact dates, venues and
 * cancellations, with no AI in between.
 *
 * Its raw list is not a list of events. The same night comes back as a seat, a VIP package, a pre-show bar and a
 * resale copy, and in New York and London most of it is museum slots and shows that play every night. This file turns
 * it into one entry per event per day, best known first, with anything that plays most days of the window marked.
 */
import { type CityReportEvent, type CityReportJob, cut, isAway, isJunk, siteOf } from "./cityReportScan.ts";

export interface CityListing {
  /** Ticketmaster files it under no kind of event: it goes last. */
  misc: boolean;
  title: string;
  venue: string | null;
  category: string;
  starts_on: string;
  start_time: string | null;
  price: string | null;
  big: boolean;
  /** Plays on most days, so it is part of the scenery: a one-off event the same night goes first. */
  standing: boolean;
  cancelled: boolean;
  lat: number;
  lng: number;
  state: string | null;
  town: string | null;
  link: { name: string; url: string };
}

/** Asks Ticketmaster one thing and returns its answer as it came. Throws when it fails. */
export type AskTicketmaster = (params: Record<string, string>) => Promise<unknown>;

/** The most one answer can hold. */
const PAGE = 200;
/** How far out a venue still counts as in the city. Ticketmaster measures loosely, so it is asked for more and each venue is measured here.
 * It puts Fort Lauderdale's own arena, in Sunrise, 26.6 km out. */
const AREA_KM = 27;
/** A venue about as near to two cities is in both reports. */
const SHARED_KM = 8;
const STANDING_DAYS = 10;
/** The most a report takes for one night: a host reads the night, not the city's whole programme. */
const NIGHT = 30;
const NIGHT_STANDING = 10;

// deno-lint-ignore no-explicit-any
type Raw = any;

const DAY = 86_400_000;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

/** Only what is used here: a busy city is thousands of events, each with pages of pictures and small print. */
const slim = (event: Raw): Raw => {
  const venue = event?._embedded?.venues?.[0];
  return {
    id: event?.id, name: event?.name, url: event?.url, dates: { start: event?.dates?.start, status: event?.dates?.status },
    classifications: event?.classifications, priceRanges: event?.priceRanges?.slice?.(0, 1),
    _embedded: { venues: venue ? [{ name: venue.name, location: venue.location, state: venue.state, city: venue.city }] : [] },
  };
};

/** Everything listed in the window, best known first within each stretch of days. A busy city is asked about in shorter stretches, down to a day. */
async function readRaw(job: CityReportJob, ask: AskTicketmaster, from: string, to: string): Promise<Raw[]> {
  const answer = await ask({
    latlong: `${job.lat},${job.lng}`, radius: String(AREA_KM + 15), unit: "km", size: String(PAGE), page: "0", sort: "relevance,desc",
    localStartEndDateTime: `${from}T00:00:00,${to === job.window_end ? `${addDays(to, 1)}T02:59:59` : `${to}T23:59:59`}`,
  }) as Raw;
  const total = answer?.page?.totalElements;
  if (typeof total !== "number") throw new Error("ticketmaster_unreadable");
  const events: Raw[] = (Array.isArray(answer?._embedded?.events) ? answer._embedded.events : []).map(slim);
  const days = daysBetween(from, to) + 1;
  if (total <= events.length || days === 1) return events;
  const step = Math.max(1, Math.min(Math.ceil(days / 2), Math.floor(days * PAGE * 0.7 / total)));
  const out: Raw[] = [];
  for (let day = from; day <= to; day = addDays(day, step)) out.push(...await readRaw(job, ask, day, [addDays(day, step - 1), to].sort()[0]));
  return out;
}

/** Extras sold beside an event, and places that are open every day. */
const EXTRA = /\bvip\b.*\b(tickets?|packages?|add.?on)\b|\bpackages?\b|\bparking\b|\bpremium (seat|ticket|package|comfort)|\badd.?on\b|\bnot a (concert )?ticket\b|\bprior to\b|\bgift cards?\b|\bvouchers?\b|\bredemption\b|\bflexi.?ticket\b|\bresidency pass\b|\bhospitality\b|^luxury\b.*\bsuites?:|\b\d+ show pass\b|\bcombi\b|\bmeet (&|and) greet\b|\bstandard (experience|admission|entry)\b|\bgeneral admission entry\b|\btour experience\b|^the lounge at\b|\b(pre|post)-?game (pass|free throw|photo|experience)\b/i;
/** A walk round the building, or a band's "Arena Tour": only what Ticketmaster files under no kind of event is the first. */
const WALK = /\b(classic|stadium|arena|center|centre|hall|garden|venue|behind the scenes|guided) tours?\b|\btours? at\b/i;
/** A pass for several days. The days have their own entries, except at a festival sold only this way. */
const PASS = /\b(\d+|two|three|four|five|multi)[- ]day\b.*\b(ticket|pass|package)|\bweekend pass\b/i;
/** Notes to buyers inside a name: "(Touring)", "(NY)", "(18+)", "(Suitable for ages 8 and up)". */
const NOTE = /\s*[([](?:[^)\]]*\b(?:touring|ny|nyc|new york|london|suitable|appropriate|recommended|ages?|rescheduled|new date)\b[^)\]]*|\d\d\+)[)\]]\s*/gi;

const fold = (text: string) => text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const key = (text: string) => fold(text).replace(/[([][^)\]]*[)\]]/g, " ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** "National Theatre-DC" and "The National Theatre" are one place. */
const placeWords = (venue: string) => key(venue).split(" ").filter((w) => !/^(the|at|of|and|ny|nyc|dc|nc|md|va|nj|fl|uk|london)$/.test(w));
/** One of these in one name only makes it another event: the women's game, the party after the show. */
const APART = /^(women|womens|ladies|girls|after|afterparty|pre|junior|jr|kids|u\d\d|under)$/;
const nameWords = (name: string) => [...new Set(name.split(" ").filter((w) => !/^(the|a|an|live)$/.test(w)))];
const samePlace = (a: string[], b: string[]) => {
  const [few, many] = a.length <= b.length ? [a, b] : [b, a];
  return few.length === 0 || few.every((w) => many.includes(w));
};

const BIG_PLACE = /\barena\b|\bstadium\b|\bcoliseum\b|\bcolosseum\b|\bballpark\b|\bspeedway\b|\bamphitheat|\bmadison square garden\b|^the o2$|\bforest national\b/i;

function categoryOf(raw: Raw): string {
  const kind = raw?.classifications?.find((c: Raw) => c?.primary) ?? raw?.classifications?.[0];
  const all = fold([kind?.segment?.name, kind?.genre?.name, kind?.subGenre?.name].filter(Boolean).join(" "));
  if (/comedy/.test(all)) return "comedy";
  if (/\bsports?\b/.test(all)) return "sports";
  if (/family|children|circus|magic|ice shows/.test(all)) return "family";
  if (/club dance|\bnightlife\b/.test(all)) return "nightlife";
  if (/festival|fairs/.test(all)) return "festival";
  if (/food|drink/.test(all)) return "food";
  if (/^music/.test(all)) return "concert";
  if (/theatre|musical|dance|opera|ballet/.test(all) && /^arts/.test(all)) return /fine art|museum|exhibit/.test(all) ? "arts" : "theatre";
  if (/^arts|^film/.test(all)) return "arts";
  return "other";
}

function priceOf(raw: Raw): string | null {
  const range = raw?.priceRanges?.[0];
  if (!(range?.min > 0) || !/^[A-Z]{3}$/.test(range?.currency ?? "")) return null;
  return `From ${new Intl.NumberFormat("en", { style: "currency", currency: range.currency, minimumFractionDigits: Number.isInteger(range.min) ? 0 : 2 }).format(range.min)}`;
}

/** One entry per event per day, in the order given. */
export function cleanListings(job: CityReportJob, raw: Raw[]): CityListing[] {
  interface Entry extends CityListing { name: string; place: string[]; resale: boolean; pass: boolean; linkAt: string }
  const out: Entry[] = [];
  const byDay = new Map<string, Entry[]>();
  for (const event of raw) {
    const day = event?.dates?.start?.localDate;
    if (typeof event?.name !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day ?? "") || day < job.window_start) continue;
    // Half past midnight belongs to the evening before, so the last evening runs into the next day.
    if (day > job.window_end && !(day === addDays(job.window_end, 1) && /^0[0-2]:/.test(event.dates.start.localTime ?? "") && event.dates.start.timeTBA !== true && event.dates.start.noSpecificTime !== true)) continue;
    if (event.dates.start.dateTBD === true || event.dates.start.dateTBA === true || EXTRA.test(event.name) || / STANDARD$/.test(event.name.trim())) continue;
    const misc = /miscellaneous|undefined/i.test(event.classifications?.[0]?.segment?.name ?? "undefined");
    if (misc && WALK.test(event.name)) continue;
    const venue = event._embedded?.venues?.[0];
    const lat = Number(venue?.location?.latitude);
    const lng = Number(venue?.location?.longitude);
    // Without a map point nothing shows it is in this city.
    if (!venue?.location?.latitude || !venue?.location?.longitude || !Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) continue;
    const site = typeof event.url === "string" ? siteOf(event.url) : null;
    const cancelled = /^(cancel|postpone)/i.test(event.dates?.status?.code ?? "");
    // A cancelled one goes through, under its own name, to take the event out.
    const title = cut(event.name.replace(NOTE, " ").replace(cancelled ? /\s*[([](cancell?ed|postponed)[)\]]/gi : "", ""), 160);
    const name = key(title);
    if (!site || title.length < 2 || !name || (!cancelled && isJunk(title, "known"))) continue;
    const at = event.dates.start.timeTBA === true || event.dates.start.noSpecificTime === true ? null : /^([01]\d|2[0-3]):[0-5]\d/.exec(event.dates.start.localTime ?? "")?.[0] ?? null;
    const place = typeof venue.name === "string" ? cut(venue.name, 160) : "";
    const category = categoryOf(event);
    const entry: Entry = {
      title, name, venue: place || null, place: placeWords(place), category, starts_on: day, start_time: at, price: priceOf(event),
      big: BIG_PLACE.test(place) && ["concert", "sports", "comedy", "family"].includes(category), standing: false,
      cancelled, lat, lng, state: typeof venue.state?.stateCode === "string" ? venue.state.stateCode : null,
      town: typeof venue.city?.name === "string" ? venue.city.name : null,
      link: { name: site.name, url: event.url }, resale: /^Z/.test(event.id ?? ""), pass: PASS.test(event.name),
      linkAt: `${at ?? "99"} ${event.url}`,
      misc,
    };
    const sameDay = byDay.get(day) ?? [];
    const known = sameDay.find((other) => other.name === name && samePlace(other.place, entry.place));
    if (!known) {
      sameDay.push(entry);
      byDay.set(day, sameDay);
      out.push(entry);
      continue;
    }
    // Two shows in a day are one entry, at the first show's time, cancelled only when both are. The official copy beats the resale one.
    if (known.cancelled !== entry.cancelled) {
      if (known.cancelled) Object.assign(known, entry);
      continue;
    }
    if (known.resale && !entry.resale) Object.assign(known, { title: entry.title, venue: entry.venue, place: entry.place, link: entry.link, linkAt: entry.linkAt, resale: false });
    // The first show's link, whichever show Ticketmaster gave first: a link that changes from scan to scan looks like another event.
    else if (known.resale === entry.resale && entry.linkAt < known.linkAt) Object.assign(known, { link: entry.link, linkAt: entry.linkAt });
    if (at && (!known.start_time || at < known.start_time)) known.start_time = at;
    known.price ??= entry.price;
  }
  // A resale site lists the same show under a name of its own: "Six" and "Six: The Musical", "Chris Fleming" and "Chris Fleming Live".
  // One room, one hour (or most of a name) and nothing in one name the other lacks: the seller's own listing stays.
  const resold = new Set<Entry>();
  for (const sameDay of byDay.values()) {
    for (const copy of sameDay.filter((entry) => entry.resale && !entry.cancelled && entry.place.length)) {
      const own = sameDay.find((entry) => {
        if (entry.resale || entry.cancelled || !entry.place.length || !samePlace(entry.place, copy.place)) return false;
        const [few, many] = [nameWords(entry.name), nameWords(copy.name)].sort((a, b) => a.length - b.length);
        if (many.some((w) => APART.test(w) && !few.includes(w))) return false;
        return few.length > 0 && few.every((w) => many.includes(w)) && (few.length >= 3 || (entry.start_time !== null && entry.start_time === copy.start_time));
      });
      if (!own) continue;
      resold.add(copy);
      if (copy.start_time && (!own.start_time || copy.start_time < own.start_time)) own.start_time = copy.start_time;
      own.price ??= copy.price;
    }
  }
  const days = new Map<string, Set<string>>();
  const run = (entry: Entry) => `${entry.name}|${entry.place.join(" ")}`;
  for (const entry of out) days.set(run(entry), (days.get(run(entry)) ?? new Set()).add(entry.starts_on));
  return out.flatMap((entry) => {
    if (resold.has(entry)) return [];
    const standing = days.get(run(entry))!.size > STANDING_DAYS;
    // A museum or an attraction with a slot every day is not an event.
    if (standing && entry.misc) return [];
    if (entry.pass && byDay.get(entry.starts_on)!.some((other) => !other.pass && samePlace(other.place, entry.place))) return [];
    const { name: _name, place: _place, resale: _resale, pass: _pass, linkAt: _linkAt, ...listing } = entry;
    return [{ ...listing, standing }];
  });
}

const km = (lat1: number, lng1: number, lat2: number, lng2: number) => {
  const rad = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * rad / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lng2 - lng1) * rad / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(a)));
};

/**
 * Only this city's, never those of a nearer city with a report of its own: Durham's shows are not Raleigh's. Distance alone
 * cannot tell: Cary's comedy club is nearer to Durham, and Aventura is as near to Fort Lauderdale as Sunrise. So towns are named too.
 */
export function inCity(job: CityReportJob, listings: CityListing[]): CityListing[] {
  return listings.filter((l) => {
    if (isAway(job, l.town)) return false;
    const far = km(job.lat!, job.lng!, l.lat, l.lng);
    return far <= AREA_KM && !(job.neighbours ?? []).some((n) => km(n.lat, n.lng, l.lat, l.lng) < far - SHARED_KM);
  });
}

/** Each night's best known, one-off events before the shows that play every night. Cancelled ones all go through: they take an event out. */
export function bestOfEachNight(listings: CityListing[]): CityListing[] {
  const taken = new Map<string, number>();
  const rank = (l: CityListing) => l.big ? 0 : l.misc ? 2 : 1;
  return listings.map((l, i) => ({ l, i })).sort((a, b) => rank(a.l) - rank(b.l) || a.i - b.i).map(({ l }) => l).filter((l) => {
    if (l.cancelled) return true;
    const key = `${l.starts_on}|${l.standing}`;
    taken.set(key, (taken.get(key) ?? 0) + 1);
    return taken.get(key)! <= (l.standing ? NIGHT_STANDING : NIGHT);
  });
}

/** Ticketmaster's events for this scan's city and dates. Empty when it has none there, or does not sell in that country. */
export async function readListings(job: CityReportJob, ask: AskTicketmaster): Promise<CityListing[]> {
  if (typeof job.lat !== "number" || typeof job.lng !== "number") throw new Error("ticketmaster_no_place");
  return inCity(job, cleanListings(job, await readRaw(job, ask, job.window_start, job.window_end)));
}

/** The state a US city is in, from the venues nearest its centre: it tells Washington, DC from Washington state. */
export function regionOf(job: CityReportJob, listings: CityListing[]): string | null {
  if (job.country_code !== "US") return null;
  const near = [...new Map(listings.map((l) => [`${l.lat},${l.lng}`, l])).values()].filter((l) => /^[A-Z]{2}$/.test(l.state ?? ""))
    .sort((a, b) => km(job.lat!, job.lng!, a.lat, a.lng) - km(job.lat!, job.lng!, b.lat, b.lng)).slice(0, 5);
  const seen = new Map<string, number>();
  for (const l of near) seen.set(l.state!, (seen.get(l.state!) ?? 0) + 1);
  return [...seen].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** As the report saves them. Its own seller lists the date and the place, so nothing is left to confirm. Cancelled ones go first: a live show of that name elsewhere is then saved after them. */
export const listingEvents = (listings: CityListing[]): CityReportEvent[] =>
  [...listings].sort((a, b) => Number(b.cancelled) - Number(a.cancelled)).map((l) => ({
    title: l.title, venue: l.venue, category: l.category, starts_on: l.starts_on, ends_on: null, start_time: l.start_time, price: l.price,
    confidence: "confirmed", big: l.big, links: [l.link], proof: "ticketmaster", ...(l.cancelled ? { cancelled: true } : {}),
  }));
