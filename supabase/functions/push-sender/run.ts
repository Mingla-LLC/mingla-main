// #4931: the send loop. Everything outside (database, providers, clock) is passed in.
import type { OutgoingPush, PushContent } from "./payload.ts";
import type { Phone } from "./lookup.ts";
import type { Provider, SendResult } from "./providers.ts";

export interface Job {
  job_id: string;
  lease_id: string;
  message_id: string;
  apns_topic: string;
  platform: "ios" | "android";
  token: string;
  content: PushContent;
  expires_at: string;
}
export interface Lookup {
  message_id: string;
  app: string;
  user_id: string;
}
export interface Finished extends SendResult {
  job_id: string;
  lease_id: string;
}
export interface Store {
  claimLookups(limit: number): Promise<Lookup[]>;
  saveLookup(app: string, userId: string, phones: Phone[] | null, checkedAt: string): Promise<void>;
  claimJobs(limit: number): Promise<Job[]>;
  finishJobs(results: Finished[]): Promise<void>;
}
export interface RunDeps {
  store: Store;
  lookUp(app: string, userId: string): Promise<Phone[] | null>;
  apple: Provider;
  google: Provider;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}
export interface RunSummary {
  looked_up: number;
  sent: number;
  accepted: number;
  other: number;
}

const JOBS_AT_ONCE = 100;
const SENDS_AT_ONCE = 20;
const LOOKUPS_AT_ONCE = 10;
/** Longer than the 2-second gap between kicks, so a push queued inside that gap is seen here. */
export const LAST_LOOK_MS = 3000;

async function inParallel<T>(items: T[], width: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}

export async function runSender(deps: RunDeps, budgetMs = 90_000): Promise<RunSummary> {
  const stopAt = deps.now() + budgetMs;
  const summary: RunSummary = { looked_up: 0, sent: 0, accepted: 0, other: 0 };
  let lookedAgain = false;
  while (deps.now() < stopAt) {
    const lookups = await deps.store.claimLookups(LOOKUPS_AT_ONCE * 2);
    // Several pushes for one person need one answer.
    const people = [...new Map(lookups.map((l) => [`${l.app}:${l.user_id}`, l])).values()];
    await inParallel(people, LOOKUPS_AT_ONCE, async (p) => {
      // Read the clock before asking: a phone that registers meanwhile is newer than this answer.
      const checkedAt = new Date(deps.now()).toISOString();
      await deps.store.saveLookup(p.app, p.user_id, await deps.lookUp(p.app, p.user_id), checkedAt);
      summary.looked_up++;
    });

    const jobs = await deps.store.claimJobs(JOBS_AT_ONCE);
    if (jobs.length > 0) {
      const finished: Finished[] = [];
      await inParallel(jobs, SENDS_AT_ONCE, async (job) => {
        const push: OutgoingPush = {
          messageId: job.message_id,
          apnsTopic: job.apns_topic,
          token: job.token,
          content: job.content,
          expiresAt: Date.parse(job.expires_at),
        };
        const answer = await (job.platform === "ios" ? deps.apple : deps.google).send(push);
        finished.push({ job_id: job.job_id, lease_id: job.lease_id, ...answer });
        summary.sent++;
        if (answer.outcome === "accepted") summary.accepted++;
        else summary.other++;
      });
      await deps.store.finishJobs(finished);
    }
    if (lookups.length > 0 || jobs.length > 0) {
      lookedAgain = false;
      continue;
    }
    if (lookedAgain) break;
    lookedAgain = true;
    await deps.sleep(LAST_LOOK_MS);
  }
  return summary;
}
