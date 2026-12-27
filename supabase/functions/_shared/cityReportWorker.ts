/**
 * Issue #5023: City report. One worker run: collect finished Monday batches, take queued scans, search, read, save.
 *
 * Money: a job's cost is reserved in the database before it is handed over, and a run cannot spend more than
 * that reservation: a fixed number of searches at a fixed
 * price, two AI answers about the search results and one about each of at most ten pages, all of a fixed length (each sent
 * twice at most, and the second only when the first was refused unbilled).
 * An attempt that fails reports what it really spent.
 */
import type { CityPage } from "./cityReportPages.ts";
import { acceptEvents, CITY_REPORT_SCHEMA, CITY_REPORT_SYSTEM, type CityReportEvent, type CityReportJob, cityReportPrompt, cityReportQueries, isTicketOrSocial, mergeHits, pagePlace, readAnswer, type SearchHit, siteOf } from "./cityReportScan.ts";

import { type AskTicketmaster, bestOfEachNight, type CityListing, listingEvents, readListings, regionOf } from "./cityReportTicketmaster.ts";

export const CITY_REPORT_MODEL = "claude-haiku-5-5";
const SEARCH_MICROUSD = 1_000;
// Haiku 5.5 is $0.10 per million tokens in and $0.50 out; a batch is half that.
const IN_MICROUSD = 0.1;
const OUT_MICROUSD = 0.5;

export interface AiAnswer {
  text: string;
  stopReason: string | null;
  inputTokens: number;
  outputTokens: number;
}
export type BatchResult = { id: string; answer: AiAnswer } | { id: string; error: string };

export interface CityReportDeps {
  // deno-lint-ignore no-explicit-any
  rpc: (name: string, args?: Record<string, unknown>) => Promise<any>;
  /** One paid search. Throws when it fails: `serper_<status>` when it was refused, which is not billed. */
  search: (query: string, job: CityReportJob) => Promise<SearchHit[]>;
  /** Turns Google's own redirect links into real ones. Free. Never throws. */
  resolve: (hits: SearchHit[]) => Promise<SearchHit[]>;
  /** Opens one public page. Free. Throws a short reason when it cannot, or may not. */
  readPage: (link: string) => Promise<CityPage>;
  /** One question to Ticketmaster. Free. Throws when it fails. */
  ticketmaster: AskTicketmaster;
  // deno-lint-ignore no-explicit-any
  ask: (params: any) => Promise<AiAnswer>;
  // deno-lint-ignore no-explicit-any
  batchCreate: (requests: { custom_id: string; params: any }[]) => Promise<string>;
  /** Null while the batch is still running. */
  batchResults: (batchId: string) => Promise<BatchResult[] | null>;
  now: () => number;
  log: (event: string, fields: Record<string, unknown>) => void;
}

interface Prepared {
  job: CityReportJob;
  hits: SearchHit[];
  searches: number;
  /** What was opened, for Admin: the page, and why not when it could not be read. */
  pages?: PageRead[];
  /** Ticketmaster's own events there. Null when it could not be read, which is not the same as none. */
  listings?: CityListing[] | null;
}
interface PageRead {
  url: string;
  title: string | null;
  chosen: boolean;
  error: string | null;
}

const code = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").slice(0, 160);

/** Asked about a hundred results at once, the AI skims: New York and London lost a quarter of their events on 25 Dec 2026.
 * So each half of the search results is read by itself. On 26 Dec it still passed over events printed on a venue's own
 * calendar (Washington's lost six of twelve), so each page is read by itself too. The same scan always splits the same way. */
export function split(prepared: Prepared): Prepared[] {
  const { job, hits } = prepared;
  if (job.kind === "date" || job.kind === "try") return [prepared];
  const found = hits.filter((hit) => !hit.page);
  const middle = Math.ceil(found.length / 2);
  return [found.slice(0, middle), found.slice(middle), ...hits.filter((hit) => hit.page).map((page) => [page])]
    .filter((part) => part.length).map((part) => ({ ...prepared, hits: part }));
}
const onePage = (part: Prepared) => part.hits.length === 1 && part.hits[0].page === true;

/** An event takes about 125 tokens of an answer, and at most 150. */
const EVENT_TOKENS = 150;
export function aiParams(part: Prepared) {
  const { job, hits } = part;
  const most = job.kind === "date" || job.kind === "try" ? 40 : onePage(part) ? 26 : 35;
  return {
    model: CITY_REPORT_MODEL,
    max_tokens: most * EVENT_TOKENS,
    system: CITY_REPORT_SYSTEM,
    messages: [{ role: "user", content: cityReportPrompt(job, hits, most) }],
    // This model thinks by default, inside max_tokens. In a busy city that left no room for a single event.
    thinking: { type: "disabled" as const },
    output_config: { effort: "low", format: { type: "json_schema", schema: CITY_REPORT_SCHEMA } },
  };
}

/** `tries` counts the batches sent for one scan: an earlier one we lost track of was still paid for. */
export function costOf(searches: number, answers: AiAnswer[], batch: boolean, tries = 1): number {
  const ai = answers.reduce((sum, answer) => sum + answer.inputTokens * IN_MICROUSD + answer.outputTokens * OUT_MICROUSD, 0);
  return Math.ceil(searches * SEARCH_MICROUSD + ai * (batch ? 0.5 * Math.max(1, tries) : 1));
}

/** How many pages a scan may open: Admin's first, then the useful ones it found. One date reads fewer, all in one question. */
const PAGES = { scan: { chosen: 4, found: 6 }, date: { chosen: 3, found: 2 } };

/** Opens the pages that can prove an event. One that cannot be read, or is about another place, never stops a scan. */
async function readPages(deps: CityReportDeps, job: CityReportJob, found: SearchHit[]): Promise<{ hits: SearchHit[]; pages: PageRead[] }> {
  const hits: SearchHit[] = [];
  const pages: PageRead[] = [];
  const most = job.kind === "date" ? PAGES.date : PAGES.scan;
  const open = (links: string[], chosen: boolean) =>
    Promise.all(links.map(async (url) => {
      try {
        const page = await deps.readPage(url);
        const place = chosen ? "here" : pagePlace(job, url, page.title, page.text);
        return place === "elsewhere" ? { url, chosen, page: null, place, error: "page_elsewhere" } : { url, chosen, page, place, error: null };
      } catch (error) {
        return { url, chosen, page: null, place: null, error: code(error) };
      }
    }));
  const keep = (reads: Awaited<ReturnType<typeof open>>) => {
    for (const { url, chosen, page, place, error } of reads) {
      pages.push({ url, chosen, title: page?.title ?? null, error });
      if (page) hits.push({ title: page.title, link: url, snippet: page.text, page: true, ...(place === "here" ? { here: true as const } : {}) });
    }
  };
  const chosen = (job.pages ?? []).slice(0, most.chosen);
  const hosts = new Set(chosen.map((url) => siteOf(url)?.host));
  const others = found.map((hit) => hit.link).filter((url) => {
    const site = siteOf(url);
    if (!site || isTicketOrSocial(site.host) || hosts.has(site.host)) return false;
    hosts.add(site.host);
    return true;
  });
  const [ours, first] = await Promise.all([open(chosen, true), open(others.slice(0, most.found), false)]);
  keep(ours);
  keep(first);
  const short = first.filter((read) => !read.page).length;
  if (short) keep(await open(others.slice(most.found, most.found + short), false));
  return { hits, pages };
}

const LISTED_MS = 45_000;

/** Ticketmaster comes first and is free. Without it a scan still has its pages, so a failure is logged and the scan goes on. */
async function listed(deps: CityReportDeps, job: CityReportJob): Promise<CityListing[] | null> {
  // A slow day there must not use up the scan's own time.
  const until = deps.now() + LISTED_MS;
  try {
    return await readListings(job, (params) => deps.now() > until ? Promise.reject(new Error("ticketmaster_too_slow")) : deps.ticketmaster(params));
  } catch (error) {
    deps.log("city_report_ticketmaster_unread", { city: job.city, kind: job.kind, error: code(error) });
    return null;
  }
}

async function gather(deps: CityReportDeps, claimed: CityReportJob): Promise<Prepared> {
  const all = claimed.kind === "try" ? null : await listed(deps, claimed);
  const job = { ...claimed, region: claimed.region ?? regionOf(claimed, all ?? []) };
  const listings = all && bestOfEachNight(all);
  const queries = cityReportQueries(job);
  const lists: SearchHit[][] = [];
  const failures: string[] = [];
  let paid = 0;
  // Only a search the service refused is surely free; one that timed out may still be billed.
  const count = (error: unknown) => {
    if (!/^serper_\d/.test(code(error))) paid++;
  };
  // Six at a time, in order, so a long list never floods the search service.
  for (let i = 0; i < queries.length; i += 6) {
    for (const got of await Promise.allSettled(queries.slice(i, i + 6).map((q) => deps.search(q, job)))) {
      if (got.status === "fulfilled") {
        lists.push(got.value);
        paid++;
      } else {
        failures.push(code(got.reason));
        count(got.reason);
      }
    }
  }
  // A scan with most of its searches missing would read as a quiet city, which is worse than none.
  if (lists.length < Math.ceil(queries.length * 0.75)) {
    throw Object.assign(new Error(`search_failed:${failures[0] ?? "none"}`), { spent: paid * SEARCH_MICROUSD });
  }
  if (job.kind === "try") return { job, hits: mergeHits(await Promise.all(lists.map((hits) => deps.resolve(hits)))), searches: paid };
  // One search more finds pages that list the whole month. Without it, or for one date, the other searches' pages are opened.
  const found = job.page_search
    ? await deps.search(cityReportQueries(job, [job.page_search])[0], job).catch((error) => {
      count(error);
      return null;
    })
    : null;
  if (found) {
    lists.push(found);
    paid++;
  }
  const resolved = await Promise.all(lists.map((hits) => deps.resolve(hits)));
  const merged = mergeHits(resolved);
  const read = await readPages(deps, job, [...(found ? resolved[resolved.length - 1] : []), ...merged]);
  return { job, hits: [...merged, ...read.hits], searches: paid, pages: read.pages, listings };
}

/** How the answers used their room. Many tokens and little text means something other than events filled it. */
const room = (answers: AiAnswer[]) => ({
  stop: answers.map((answer) => answer.stopReason), input_tokens: answers.map((answer) => answer.inputTokens),
  output_tokens: answers.map((answer) => answer.outputTokens), text_length: answers.map((answer) => answer.text.length),
});

/** Stands in for a page's answer that never came: no events, and the most it can have cost. */
const lostPage = (part: Prepared, billed: boolean): AiAnswer => {
  const params = aiParams(part);
  const sent = params.system.length + params.messages[0].content.length;
  return { text: "", stopReason: "lost", inputTokens: billed ? Math.ceil(sent / 3) + 1_000 : 0, outputTokens: billed ? params.max_tokens : 0 };
};

/**
 * `answers` are in the order of `split(prepared)`. Search results that cannot be read fail the scan: half a city would
 * read as a quiet one. A page that cannot be read is left out, as one that does not open is, and Admin is told.
 */
async function save(deps: CityReportDeps, prepared: Prepared, attempt: number, answers: AiAnswer[], batch: boolean, searchesToCount: number, tries = 1): Promise<void> {
  const cost = costOf(prepared.searches, answers, batch, tries);
  const events: CityReportEvent[] = [];
  const unread = new Set<string>();
  try {
    const parts = split(prepared);
    parts.forEach((part, i) => {
      try {
        // Each answer numbers its own part's results. The database joins an event that two parts name.
        events.push(...acceptEvents(part.job, part.hits, readAnswer(answers[i].text, answers[i].stopReason), prepared.hits));
      } catch (error) {
        if (!onePage(part)) throw error;
        unread.add(part.hits[0].link);
      }
    });
    if (unread.size === parts.length) throw new Error("ai_read_nothing");
  } catch (error) {
    deps.log("city_report_unreadable", { city: prepared.job.city, kind: prepared.job.kind, error: code(error), ...room(answers) });
    await deps.rpc("city_report_fail", { p_job: prepared.job.id, p_attempt: attempt, p_error: code(error), p_actual_microusd: cost });
    return;
  }
  const pages = prepared.pages?.map((page) => unread.has(page.url) ? { ...page, error: "page_unread" } : page) ?? null;
  let kept;
  try {
    kept = await deps.rpc("city_report_finish", { p_job: prepared.job.id, p_attempt: attempt, p_events: [...events, ...listingEvents(prepared.listings ?? [])], p_listed: !!prepared.listings, p_actual_microusd: cost, p_searches: searchesToCount, p_pages: pages });
  } catch (error) {
    // Paid for but not saved: the whole cost still goes on the books.
    await deps.rpc("city_report_fail", { p_job: prepared.job.id, p_attempt: attempt, p_error: code(error), p_actual_microusd: cost });
    return;
  }
  deps.log("city_report_saved", { city: prepared.job.city, kind: prepared.job.kind, results: prepared.hits.length, events: kept, from_pages: events.length, from_ticketmaster: prepared.listings?.length ?? null, microusd: cost, ...room(answers), ...(answers.some((answer) => answer.stopReason === "max_tokens") ? { cut_short: true } : {}), ...(unread.size ? { pages_unread: unread.size } : {}) });
}

/** One search on one site, answered for the Admin page. Nothing goes into a report. */
async function runTry(deps: CityReportDeps, job: CityReportJob): Promise<void> {
  let spent = 0;
  try {
    const prepared = await gather(deps, job);
    spent = prepared.searches * SEARCH_MICROUSD;
    let events: { title: string; starts_on: string; venue: string | null }[] = [];
    if (prepared.hits.length) {
      const answer = await deps.ask(aiParams(prepared)).catch((error) => {
        throw Object.assign(new Error(`ai_failed:${code(error)}`), { spent: null });
      });
      spent = costOf(prepared.searches, [answer], false);
      events = acceptEvents(job, prepared.hits, readAnswer(answer.text, answer.stopReason)).map(({ title, starts_on, venue }) => ({ title, starts_on, venue }));
    }
    await deps.rpc("city_report_tried", {
      p_job: job.id, p_attempt: job.attempt, p_result: { results: prepared.hits.length, events: events.slice(0, 12), found: events.length }, p_actual_microusd: spent, p_searches: prepared.searches,
    });
  } catch (error) {
    const own = error as { spent?: number | null };
    await deps.rpc("city_report_fail", { p_job: job.id, p_attempt: job.attempt, p_error: code(error), p_actual_microusd: own?.spent === undefined ? spent : own.spent });
  }
}

async function runJob(deps: CityReportDeps, job: CityReportJob): Promise<void> {
  let spent = 0;
  try {
    const prepared = await gather(deps, job);
    spent = prepared.searches * SEARCH_MICROUSD;
    if (!prepared.hits.length) {
      // Nothing listed is a real answer for one far-off date, never for a whole city.
      if (job.kind !== "date") throw new Error("search_empty");
      await deps.rpc("city_report_finish", { p_job: job.id, p_attempt: job.attempt, p_events: listingEvents(prepared.listings ?? []), p_listed: !!prepared.listings, p_actual_microusd: spent, p_searches: prepared.searches });
      return;
    }
    if (job.kind === "weekly") {
      await deps.rpc("city_report_prepared", { p_job: job.id, p_attempt: job.attempt, p_candidates: prepared, p_searches: prepared.searches });
      return;
    }
    let answers: AiAnswer[];
    try {
      answers = await Promise.all(split(prepared).map((part) => {
        const asked = deps.ask(aiParams(part));
        // It may have been billed, so its whole cost is counted.
        return onePage(part) ? asked.catch(() => lostPage(part, true)) : asked;
      }));
    } catch (error) {
      // The AI may have billed a call we lost, so the full reservation stands.
      await deps.rpc("city_report_fail", { p_job: job.id, p_attempt: job.attempt, p_error: `ai_failed:${code(error)}`, p_actual_microusd: null });
      return;
    }
    await save(deps, prepared, job.attempt, answers, false, prepared.searches);
  } catch (error) {
    await deps.rpc("city_report_fail", { p_job: job.id, p_attempt: job.attempt, p_error: code(error), p_actual_microusd: (error as { spent?: number })?.spent ?? spent });
  }
}

const partId = (job: string, part: number) => `${job}_${part + 1}`;

async function collectBatches(deps: CityReportDeps): Promise<void> {
  const waiting: { id: string; attempt: number; candidates: Prepared; batch_id: string; batch_tries: number }[] = await deps.rpc("city_report_waiting") ?? [];
  for (const batchId of new Set(waiting.map((w) => w.batch_id))) {
    try {
      const results = await deps.batchResults(batchId);
      if (!results) continue;
      for (const w of waiting.filter((x) => x.batch_id === batchId)) {
        // The service does not bill a request that failed. A page's is only missing in a batch sent before pages had their own.
        const got = split(w.candidates).map((part, i) => {
          const result = results.find((r) => r.id === partId(w.id, i));
          return onePage(part) && !(result && "answer" in result) ? { id: partId(w.id, i), answer: lostPage(part, false) } : result;
        });
        const answers = got.flatMap((r) => r && "answer" in r ? [r.answer] : []);
        if (answers.length === got.length) {
          await save(deps, w.candidates, w.attempt, answers, true, 0, w.batch_tries);
          continue;
        }
        const lost = got.find((r) => !r || "error" in r);
        await deps.rpc("city_report_fail", { p_job: w.id, p_attempt: w.attempt, p_error: `ai_batch:${lost && "error" in lost ? lost.error : "missing"}`, p_actual_microusd: w.batch_tries > 1 ? null : costOf(w.candidates.searches, answers, true) });
      }
    } catch (error) {
      // The next run asks again, and after a day the database starts the scan over.
      deps.log("city_report_batch_unread", { batchId, error: code(error) });
    }
  }
}

async function submitBatch(deps: CityReportDeps): Promise<void> {
  const ready: { id: string; attempt: number; candidates: Prepared }[] = await deps.rpc("city_report_take_prepared") ?? [];
  if (!ready.length) return;
  try {
    const batchId = await deps.batchCreate(ready.flatMap((r) => split(r.candidates).map((part, i) => ({ custom_id: partId(r.id, i), params: aiParams(part) }))));
    await deps.rpc("city_report_batched", { p_jobs: ready.map((r) => r.id), p_batch: batchId });
  } catch (error) {
    // The searches are kept: the jobs go back to "prepared" when their hold runs out, for one more try.
    deps.log("city_report_batch_refused", { jobs: ready.length, error: code(error) });
  }
}

/** Takes new work for 90 seconds; the slowest job then still ends well inside the 400 the platform allows and its 8-minute hold.
 * Runs until the queue is empty or the time is up. Returns how many jobs it took. */
export async function runCityReportWorker(deps: CityReportDeps, budgetMs = 90_000): Promise<number> {
  const stop = deps.now() + budgetMs;
  let taken = 0;
  await collectBatches(deps);
  while (deps.now() < stop) {
    const jobs: CityReportJob[] = [];
    while (jobs.length < 3) {
      const job = await deps.rpc("city_report_claim");
      if (!job) break;
      jobs.push(job);
    }
    if (!jobs.length) break;
    taken += jobs.length;
    await Promise.all(jobs.map((job) => (job.kind === "try" ? runTry : runJob)(deps, job)));
  }
  await submitBatch(deps);
  if (taken && deps.now() >= stop) await deps.rpc("city_report_kick");
  return taken;
}
