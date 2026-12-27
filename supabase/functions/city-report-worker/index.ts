/**
 * Issue #5023: City report worker. Called only by the database: every 15 minutes while there is work, and at once
 * when a host opens a new city or a far-off date. It answers straight away and works in the background.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import Anthropic from "npm:@anthropic-ai/sdk@1.16.0";
import { recordApiCall } from "../_shared/apiHealthLog.ts";
import { ariProviderApiKey } from "../_shared/ariProviderCommon.ts";
import { readCityPage } from "../_shared/cityReportPages.ts";
import { type AiAnswer, type BatchResult, type CityReportDeps, runCityReportWorker } from "../_shared/cityReportWorker.ts";
import type { CityReportJob, SearchHit } from "../_shared/cityReportScan.ts";
import { isAuthorizedCronCaller } from "../_shared/cronCallerAuth.ts";
import { structuredLog } from "../_shared/structuredLog.ts";

declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void } | undefined;

async function serper(path: "search" | "resolve", body: unknown, timeoutMs: number): Promise<Record<string, unknown>> {
  const started = Date.now();
  let status: number | undefined;
  let text = "";
  try {
    const response = await fetch(`https://google.serper.dev/${path}`, {
      method: "POST",
      headers: { "X-API-KEY": Deno.env.get("SERPER_API_KEY") ?? "", "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = response.status;
    text = await response.text();
    if (!response.ok) throw new Error(`serper_${status}`);
    const parsed = JSON.parse(text);
    void recordApiCall("serper", true, Date.now() - started, status);
    return parsed;
  } catch (error) {
    void recordApiCall("serper", false, Date.now() - started, status, { text: text.slice(0, 200) });
    throw error;
  }
}

/** Ticketmaster allows five questions a second for the whole company, and a daily number that Explorer needs too. */
const TICKETMASTER_GAP_MS = 400;
const TICKETMASTER_DAILY = 2_500;
let ticketmasterNext = 0;

async function askTicketmaster(params: Record<string, string>, mayAsk: () => Promise<boolean>): Promise<unknown> {
  const key = Deno.env.get("TICKETMASTER_API_KEY");
  if (!key) throw new Error("ticketmaster_no_key");
  for (let attempt = 0;; attempt++) {
    const at = Math.max(Date.now(), ticketmasterNext);
    ticketmasterNext = at + TICKETMASTER_GAP_MS;
    await new Promise((done) => setTimeout(done, at - Date.now()));
    if (!(await mayAsk())) throw new Error("ticketmaster_daily_limit");
    const started = Date.now();
    let status: number | undefined;
    try {
      const response = await fetch(`https://app.ticketmaster.com/discovery/v2/events.json?${new URLSearchParams({ ...params, apikey: key })}`, { signal: AbortSignal.timeout(15_000) });
      status = response.status;
      if (!response.ok) await response.body?.cancel();
      else {
        const answer = await response.json();
        void recordApiCall("ticketmaster", true, Date.now() - started, status);
        return answer;
      }
    } catch {
      // Never the error's own words: they can hold the address, and the address holds the key.
    }
    void recordApiCall("ticketmaster", false, Date.now() - started, status);
    if (attempt || (status !== undefined && status !== 429 && status < 500)) throw new Error(`ticketmaster_${status ?? "unreachable"}`);
    await new Promise((done) => setTimeout(done, 1_500));
  }
}

const isRedirect = (hit: SearchHit) => /^https:\/\/(www\.)?google\.[a-z.]+\/(goto|url)\?/.test(hit.link ?? "");

async function resolveLinks(hits: SearchHit[]): Promise<SearchHit[]> {
  let now = hits;
  // The service waits for Google itself, and says when a second call is worth making.
  for (let i = 0; i < 2 && now.some(isRedirect); i++) {
    try {
      const got = await serper("resolve", { organic: now }, 40_000);
      if (Array.isArray(got.organic)) now = got.organic as SearchHit[];
      const wait = Number(got.retryAfter);
      if (!(wait > 0 && wait <= 15)) break;
      if (i === 0) await new Promise((done) => setTimeout(done, wait * 1000));
    } catch {
      break;
    }
  }
  return now.filter((hit) => !isRedirect(hit));
}

const LOCALE: Record<string, { gl: string; hl: string }> = { fr: { gl: "fr", hl: "fr" } };

function answerOf(message: Anthropic.Message): AiAnswer {
  return {
    text: message.content.flatMap((block) => block.type === "text" ? [block.text] : []).join(""),
    stopReason: message.stop_reason,
    inputTokens: message.usage.input_tokens + (message.usage.cache_creation_input_tokens ?? 0) + (message.usage.cache_read_input_tokens ?? 0),
    outputTokens: message.usage.output_tokens,
  };
}

export function liveDeps(): CityReportDeps {
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
  // No silent retries: a call that timed out may still be billed, and a job may not outspend its reservation.
  const claude = () => new Anthropic({ apiKey: ariProviderApiKey("anthropic") ?? "", maxRetries: 0, timeout: 110_000 });
  const timed = async <T>(work: () => Promise<T>): Promise<T> => {
    const started = Date.now();
    try {
      const value = await work();
      void recordApiCall("anthropic", true, Date.now() - started, 200);
      return value;
    } catch (error) {
      void recordApiCall("anthropic", false, Date.now() - started, error instanceof Anthropic.APIError ? error.status : undefined);
      throw error;
    }
  };
  return {
    async rpc(name, args) {
      const { data, error } = await db.rpc(name, args);
      if (error) throw new Error(`${name}:${error.code ?? error.message}`);
      return data;
    },
    async search(query: string, job: CityReportJob) {
      const locale = LOCALE[job.language] ?? { gl: (job.country_code ?? "us").toLowerCase(), hl: "en" };
      const got = await serper("search", { q: query, ...locale, num: 10 }, 15_000);
      return Array.isArray(got.organic) ? got.organic as SearchHit[] : [];
    },
    resolve: resolveLinks,
    readPage: (link) => readCityPage(link),
    ticketmaster: (params) =>
      askTicketmaster(params, async () => {
        const { data, error } = await db.rpc("discover_v2_claim_tm_budget", { p_utc_day: new Date().toISOString().slice(0, 10), p_limit: TICKETMASTER_DAILY });
        return !error && data === true;
      }),
    async ask(params) {
      const call = () => timed(async () => answerOf(await claude().messages.create({ ...params, stream: false }) as Anthropic.Message));
      try {
        return await call();
      } catch (error) {
        // Refused outright (busy or over the rate limit) means not billed, so one more try is free.
        if (!(error instanceof Anthropic.APIError) || !(error.status === 429 || (error.status ?? 0) >= 500)) throw error;
        await new Promise((done) => setTimeout(done, 3_000));
        return await call();
      }
    },
    batchCreate: (requests) => timed(async () => (await claude().messages.batches.create({ requests })).id),
    batchResults: (id) =>
      timed(async () => {
        const batch = await claude().messages.batches.retrieve(id);
        if (batch.processing_status !== "ended") return null;
        const out: BatchResult[] = [];
        for await (const row of await claude().messages.batches.results(id)) {
          out.push(row.result.type === "succeeded" ? { id: row.custom_id, answer: answerOf(row.result.message) } : { id: row.custom_id, error: row.result.type });
        }
        return out;
      }),
    now: () => Date.now(),
    log: (event, fields) => structuredLog("info", event, fields),
  };
}

export async function handleCityReportWorker(req: Request, deps: () => CityReportDeps = liveDeps): Promise<Response> {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  if (!(await isAuthorizedCronCaller(req.headers.get("authorization")))) return json(401, { error: "unauthorized" });
  const work = runCityReportWorker(deps()).catch((error) => {
    structuredLog("error", "city_report_worker_failed", { fn: "city-report-worker", err: error instanceof Error ? error.message : String(error) });
  });
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(work);
  else await work;
  return json(202, { accepted: true });
}

if (import.meta.main) Deno.serve((req) => handleCityReportWorker(req));
