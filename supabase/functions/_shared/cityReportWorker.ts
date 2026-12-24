/**
 * Issue #5023: City report. One worker run: collect finished Monday batches, take queued scans, search, read, save.
 *
 * Money: a job's cost is reserved in the database before it is handed over, and a run cannot spend more than
 * that reservation: a fixed number of searches at a fixed price and one AI answer with a fixed length.
 * An attempt that fails reports what it really spent.
 */
import { acceptEvents, CITY_REPORT_SCHEMA, CITY_REPORT_SYSTEM, type CityReportJob, cityReportPrompt, cityReportQueries, mergeHits, type SearchHit } from "./cityReportScan.ts";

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
  /** One paid search. Throws when it fails; a failed search is not billed. */
  search: (query: string, job: CityReportJob) => Promise<SearchHit[]>;
  /** Turns Google's own redirect links into real ones. Free. Never throws. */
  resolve: (hits: SearchHit[]) => Promise<SearchHit[]>;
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
}

const code = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").slice(0, 160);

export function aiParams({ job, hits }: Prepared) {
  return {
    model: CITY_REPORT_MODEL,
    max_tokens: job.kind === "date" ? 6_000 : 16_000,
    system: CITY_REPORT_SYSTEM,
    messages: [{ role: "user", content: cityReportPrompt(job, hits) }],
    output_config: { effort: "low", format: { type: "json_schema", schema: CITY_REPORT_SCHEMA } },
  };
}

export function costOf(searches: number, answer: AiAnswer | null, batch: boolean): number {
  const ai = answer ? answer.inputTokens * IN_MICROUSD + answer.outputTokens * OUT_MICROUSD : 0;
  return Math.ceil(searches * SEARCH_MICROUSD + ai * (batch ? 0.5 : 1));
}

async function gather(deps: CityReportDeps, job: CityReportJob): Promise<Prepared> {
  const queries = cityReportQueries(job);
  const lists: SearchHit[][] = [];
  const failures: string[] = [];
  // Four at a time, in order, so a long list never floods the search service.
  for (let i = 0; i < queries.length; i += 4) {
    for (const got of await Promise.allSettled(queries.slice(i, i + 4).map((q) => deps.search(q, job)))) {
      if (got.status === "fulfilled") lists.push(got.value);
      else failures.push(code(got.reason));
    }
  }
  // A scan with most of its searches missing would read as a quiet city, which is worse than none.
  if (lists.length < Math.ceil(queries.length * 0.75)) {
    throw Object.assign(new Error(`search_failed:${failures[0] ?? "none"}`), { spent: lists.length * SEARCH_MICROUSD });
  }
  return { job, hits: mergeHits(await Promise.all(lists.map((hits) => deps.resolve(hits)))), searches: lists.length };
}

async function save(deps: CityReportDeps, prepared: Prepared, attempt: number, answer: AiAnswer, batch: boolean, searchesToCount: number): Promise<void> {
  const cost = costOf(prepared.searches, answer, batch);
  let events;
  try {
    if (answer.stopReason !== "end_turn") throw new Error(`ai_stopped:${answer.stopReason}`);
    events = acceptEvents(prepared.job, prepared.hits, JSON.parse(answer.text));
  } catch (error) {
    await deps.rpc("city_report_fail", { p_job: prepared.job.id, p_attempt: attempt, p_error: code(error), p_actual_microusd: cost });
    return;
  }
  let kept;
  try {
    kept = await deps.rpc("city_report_finish", { p_job: prepared.job.id, p_attempt: attempt, p_events: events, p_actual_microusd: cost, p_searches: searchesToCount });
  } catch (error) {
    // Paid for but not saved: the whole cost still goes on the books.
    await deps.rpc("city_report_fail", { p_job: prepared.job.id, p_attempt: attempt, p_error: code(error), p_actual_microusd: cost });
    return;
  }
  deps.log("city_report_saved", { city: prepared.job.city, kind: prepared.job.kind, results: prepared.hits.length, events: kept, microusd: cost });
}

async function runJob(deps: CityReportDeps, job: CityReportJob): Promise<void> {
  let spent = 0;
  try {
    const prepared = await gather(deps, job);
    spent = prepared.searches * SEARCH_MICROUSD;
    if (!prepared.hits.length) {
      // Nothing listed is a real answer for one far-off date, never for a whole city.
      if (job.kind !== "date") throw new Error("search_empty");
      await deps.rpc("city_report_finish", { p_job: job.id, p_attempt: job.attempt, p_events: [], p_actual_microusd: spent, p_searches: prepared.searches });
      return;
    }
    if (job.kind === "weekly") {
      await deps.rpc("city_report_prepared", { p_job: job.id, p_attempt: job.attempt, p_candidates: prepared, p_searches: prepared.searches });
      return;
    }
    let answer: AiAnswer;
    try {
      answer = await deps.ask(aiParams(prepared));
    } catch (error) {
      // The AI may have billed a call we lost, so the full reservation stands.
      await deps.rpc("city_report_fail", { p_job: job.id, p_attempt: job.attempt, p_error: `ai_failed:${code(error)}`, p_actual_microusd: null });
      return;
    }
    await save(deps, prepared, job.attempt, answer, false, prepared.searches);
  } catch (error) {
    await deps.rpc("city_report_fail", { p_job: job.id, p_attempt: job.attempt, p_error: code(error), p_actual_microusd: (error as { spent?: number })?.spent ?? spent });
  }
}

async function collectBatches(deps: CityReportDeps): Promise<void> {
  const waiting: { id: string; attempt: number; candidates: Prepared; batch_id: string }[] = await deps.rpc("city_report_waiting") ?? [];
  for (const batchId of new Set(waiting.map((w) => w.batch_id))) {
    try {
      const results = await deps.batchResults(batchId);
      if (!results) continue;
      for (const w of waiting.filter((x) => x.batch_id === batchId)) {
        const got = results.find((r) => r.id === w.id);
        if (got && "answer" in got) await save(deps, w.candidates, w.attempt, got.answer, true, 0);
        else await deps.rpc("city_report_fail", { p_job: w.id, p_attempt: w.attempt, p_error: `ai_batch:${got && "error" in got ? got.error : "missing"}`, p_actual_microusd: costOf(w.candidates.searches, null, true) });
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
    const batchId = await deps.batchCreate(ready.map((r) => ({ custom_id: r.id, params: aiParams(r.candidates) })));
    await deps.rpc("city_report_batched", { p_jobs: ready.map((r) => r.id), p_batch: batchId });
  } catch (error) {
    // The searches are kept: the jobs go back to "prepared" when their hold runs out, for one more try.
    deps.log("city_report_batch_refused", { jobs: ready.length, error: code(error) });
  }
}

/** Takes new work for 100 seconds; the slowest job then still ends well inside the 400 the platform allows and its 8-minute hold.
 * Runs until the queue is empty or the time is up. Returns how many jobs it took. */
export async function runCityReportWorker(deps: CityReportDeps, budgetMs = 100_000): Promise<number> {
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
    await Promise.all(jobs.map((job) => runJob(deps, job)));
  }
  await submitBatch(deps);
  if (taken && deps.now() >= stop) await deps.rpc("city_report_kick");
  return taken;
}
