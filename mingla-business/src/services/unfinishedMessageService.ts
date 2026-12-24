/**
 * #4928 S4 — Message / Message all (D11-A, spec §4.9): the host's counts-only quote and the send
 * through marketing-send. Its own file, beside unfinishedCheckoutService: this one names the
 * Blast methods (push, email, SMS) as keys, which the host person code never does
 * (I-4928-HOST-UI-NO-CONTACT). No person's contact is read or returned here either: the quote is
 * counts, and marketing-send resolves contact on the server at send time.
 */
import { supabase } from "./supabase";
import { FINISH_BOOKING_TEMPLATE } from "./marketing/finishBookingTemplate";
import type { UnfinishedMessageQuote } from "./unfinishedHostService";

// The quote lives with the host reads (loaded on intent by both the page and the composer).
export type { UnfinishedMessageQuote } from "./unfinishedHostService";

export type UnfinishedMessageMethod = "push" | "email" | "sms";

/** The order of the best method (D11-A): push, then email, then SMS. */
export const UNFINISHED_METHOD_ORDER: readonly UnfinishedMessageMethod[] = ["push", "email", "sms"];

export const UNFINISHED_METHOD_LABEL: Record<UnfinishedMessageMethod, string> = {
  push: "Push",
  email: "Email",
  sms: "SMS",
};

/** Why a method cannot be turned on (the composer's method row says it under the row). */
export const UNFINISHED_METHOD_UNAVAILABLE: Record<UnfinishedMessageMethod, string> = {
  push: "nobody waiting has the Mingla app",
  email: "nobody waiting can get an email",
  sms: "nobody waiting can get a text",
};

/** One method's words in the composer: title is the email subject or the push title (unused for SMS). */
export interface UnfinishedMessageDraft {
  title: string;
  body: string;
}
export type UnfinishedMessageDrafts = Record<UnfinishedMessageMethod, UnfinishedMessageDraft>;

/** Every method preloaded with its "Finish your booking" template (design §3). */
export const finishBookingDrafts = (): UnfinishedMessageDrafts => ({
  push: { title: FINISH_BOOKING_TEMPLATE.push.title, body: FINISH_BOOKING_TEMPLATE.push.body },
  email: { title: FINISH_BOOKING_TEMPLATE.email.subject, body: FINISH_BOOKING_TEMPLATE.email.body },
  sms: { title: "", body: FINISH_BOOKING_TEMPLATE.sms.body },
});

/** The send's methods for the methods left on, or the first one with no words (sent nowhere). */
export const unfinishedMethodsPayload = (
  selected: ReadonlySet<UnfinishedMessageMethod>,
  drafts: UnfinishedMessageDrafts,
): { methods: UnfinishedMessageInput["methods"] } | { missing: UnfinishedMessageMethod } => {
  const methods: UnfinishedMessageInput["methods"] = {};
  for (const method of UNFINISHED_METHOD_ORDER) {
    if (!selected.has(method)) continue;
    const draft = drafts[method];
    if (draft.body.trim() === "" || (method === "email" && draft.title.trim() === "")) return { missing: method };
    if (method === "email") methods.email = { subject: draft.title, body: draft.body };
    else if (method === "sms") methods.sms = { body: draft.body };
    else methods.push = { title: draft.title, body: draft.body };
  }
  return { methods };
};

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;

/**
 * The methods somebody on the list can get (the composer turns on only these). With the quote's
 * per-person reach (reachBy), a method counts when anyone can get it, even if it is nobody's best
 * one (switching push off then falls to it); an older answer falls back to the best-method counts.
 */
export const reachableMethods = (quote: UnfinishedMessageQuote): UnfinishedMessageMethod[] => {
  if (quote.reachBy !== null) {
    const keys = Object.keys(quote.reachBy).filter((key) => (quote.reachBy?.[key] ?? 0) > 0);
    return UNFINISHED_METHOD_ORDER.filter((method) => keys.some((key) => key.split("+").includes(method)));
  }
  return (
    [
      ["push", quote.byPush],
      ["email", quote.byEmail],
      ["sms", quote.bySms],
    ] as const
  )
    .filter(([, n]) => n > 0)
    .map(([method]) => method);
};

/**
 * How many people the methods left on reach (Review's "Send to {n}", S4 test P2-3). A person is
 * counted when any of their methods is on; somebody reachable only by a method switched off is
 * not. Without reachBy (an older server) it is the best-method counts of the methods left on,
 * which never overstates.
 */
export const reachableFor = (
  quote: UnfinishedMessageQuote,
  selected: ReadonlySet<UnfinishedMessageMethod>,
): number => {
  if (quote.reachBy !== null) {
    let n = 0;
    for (const [key, people] of Object.entries(quote.reachBy)) {
      if (key.split("+").some((method) => selected.has(method as UnfinishedMessageMethod))) n += people;
    }
    return Math.min(n, quote.reachable);
  }
  return (selected.has("push") ? quote.byPush : 0) + (selected.has("email") ? quote.byEmail : 0) +
    (selected.has("sms") ? quote.bySms : 0);
};

export interface UnfinishedMessageInput {
  /** One per compose session; the same id on every retry and continuation (replay). */
  clientRequestId: string;
  eventId: string;
  personId: string | null;
  methods: {
    email?: { subject: string; body: string };
    sms?: { body: string };
    push?: { title: string; body: string };
  };
}

export type UnfinishedDropReason =
  | "campaign_closed"
  | "flag_off"
  | "allowance"
  | "not_waiting"
  | "paid"
  | "already_in_group"
  | "recently_messaged"
  | "not_reachable"
  | "claim_failed"
  // #4962 — the send-time list check (bounced / opted out) and the event deadline (D4).
  | "undeliverable"
  | "opted_out"
  | "event_started";

export interface UnfinishedMessageResult {
  /** The whole send so far (every run): people reached, sends that failed, by method. */
  sent: number;
  failed: number;
  byMethod: Record<UnfinishedMessageMethod, number>;
  /** People not sent to, added up over the runs, by reason. */
  dropped: number;
  droppedReasons: Partial<Record<UnfinishedDropReason, number>>;
  previewSkipped: number;
  replay: boolean;
  /** False only when the send stopped part way (see sendUnfinishedMessage). */
  done: boolean;
  /**
   * #4962 — the email part waits (paced to protect inbox placement, or held while Mingla reviews
   * the brand). Mingla's server sends the rest on its own; the host does nothing more.
   */
  emailWaiting?: "paced" | "held";
  /** #4972 — how many people's email waits (queued, or saved while paused). Set with emailWaiting. */
  emailWaitingCount?: number;
  /** #4931 — Nigerian texts waiting for 8 AM, when the networks there carry them. The server sends them. */
  textWaitingCount?: number;
  /**
   * #4962 — the run stopped before trying every part (time ran out): repeat the same request id
   * even when the email waits, so the texts and pushes still go out. Never set on the final result.
   */
  moreToSend?: true;
}

/** Every way the send can be refused; each one has its own words in the composer. */
export type UnfinishedMessageErrorCode =
  | "UNFINISHED_MESSAGE_FORBIDDEN"
  | "UNFINISHED_MESSAGE_OFF"
  | "UNFINISHED_MESSAGE_INVALID"
  | "UNFINISHED_MESSAGE_FAILED"
  | "UNFINISHED_MESSAGE_NETWORK"
  | "UNFINISHED_MESSAGE_INCOMPLETE";

const ERROR_CODES: readonly UnfinishedMessageErrorCode[] = [
  "UNFINISHED_MESSAGE_FORBIDDEN",
  "UNFINISHED_MESSAGE_OFF",
  "UNFINISHED_MESSAGE_INVALID",
  "UNFINISHED_MESSAGE_FAILED",
  "UNFINISHED_MESSAGE_NETWORK",
  "UNFINISHED_MESSAGE_INCOMPLETE",
];

export class UnfinishedMessageError extends Error {
  constructor(
    public readonly code: UnfinishedMessageErrorCode,
    /** What already went out before the error (a retry with the same id continues it). */
    public readonly partial: UnfinishedMessageResult | null = null,
  ) {
    super(code);
    this.name = "UnfinishedMessageError";
  }
}

const DROP_REASONS: readonly UnfinishedDropReason[] = [
  "campaign_closed",
  "flag_off",
  "allowance",
  "not_waiting",
  "paid",
  "already_in_group",
  "recently_messaged",
  "not_reachable",
  "claim_failed",
  "undeliverable",
  "opted_out",
  "event_started",
];

export const parseUnfinishedMessageResult = (data: unknown): UnfinishedMessageResult => {
  const d = (data !== null && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const by = (d.byMethod !== null && typeof d.byMethod === "object" ? d.byMethod : {}) as Record<string, unknown>;
  const reasons = (d.droppedReasons !== null && typeof d.droppedReasons === "object"
    ? d.droppedReasons
    : {}) as Record<string, unknown>;
  const droppedReasons: Partial<Record<UnfinishedDropReason, number>> = {};
  for (const reason of DROP_REASONS) {
    const n = count(reasons[reason]);
    if (n > 0) droppedReasons[reason] = n;
  }
  return {
    sent: count(d.sent),
    failed: count(d.failed),
    byMethod: { push: count(by.push), email: count(by.email), sms: count(by.sms) },
    dropped: count(d.dropped),
    droppedReasons,
    previewSkipped: count(d.previewSkipped),
    replay: d.replay === true,
    // Older servers answer without `done`: treat that as finished.
    done: d.done !== false,
    ...(d.emailWaiting === "paced" || d.emailWaiting === "held"
      ? { emailWaiting: d.emailWaiting, emailWaitingCount: count(d.emailWaitingCount) }
      : {}),
    ...(count(d.textWaitingCount) > 0 ? { textWaitingCount: count(d.textWaitingCount) } : {}),
    ...(d.moreToSend === true ? { moreToSend: true as const } : {}),
  };
};

/** One call to marketing-send (one run under the server's time budget). */
const sendUnfinishedOnce = async (input: UnfinishedMessageInput): Promise<UnfinishedMessageResult> => {
  const { data, error } = await supabase.functions.invoke("marketing-send", {
    body: {
      action: "send_unfinished_v1",
      client_request_id: input.clientRequestId,
      event_id: input.eventId,
      unfinished_ids: input.personId === null ? null : [input.personId],
      methods: input.methods,
    },
  });
  if (error) {
    const context = (error as { context?: unknown }).context;
    // An HTTP answer carries the server's code; no answer at all is the network.
    if (context === undefined || context === null || typeof (context as { json?: unknown }).json !== "function") {
      throw new UnfinishedMessageError("UNFINISHED_MESSAGE_NETWORK");
    }
    const payload = (await (context as { json: () => Promise<unknown> }).json().catch(() => null)) as
      | { error?: unknown }
      | null;
    const code = ERROR_CODES.find((c) => c === payload?.error) ?? "UNFINISHED_MESSAGE_FAILED";
    throw new UnfinishedMessageError(code);
  }
  return parseUnfinishedMessageResult(data);
};

/** How many runs one tap may take before the composer says it stopped part way. */
export const UNFINISHED_SEND_MAX_RUNS = 25;

/**
 * Sends one Message / Message all through marketing-send. A large send is done in several runs:
 * while the server answers done:false the same request id is sent again, which continues where
 * it stopped (nobody is messaged twice). Throws UnfinishedMessageError; a failure after the first
 * run carries what already went out.
 */
export const sendUnfinishedMessage = async (
  input: UnfinishedMessageInput,
): Promise<UnfinishedMessageResult> => {
  // A continuation looks again at everyone the send has not reached, so the same skipped
  // person is counted by every run: keep the largest count seen for each reason.
  const droppedReasons: Partial<Record<UnfinishedDropReason, number>> = {};
  let previewSkipped = 0;
  let first: UnfinishedMessageResult | null = null;
  let last: UnfinishedMessageResult | null = null;
  // moreToSend steers the loop only; it never reaches the composer.
  const withoutMore = (r: UnfinishedMessageResult): UnfinishedMessageResult => {
    const copy = { ...r };
    delete copy.moreToSend;
    return copy;
  };
  const merged = (base: UnfinishedMessageResult, done: boolean): UnfinishedMessageResult => ({
    ...withoutMore(base),
    replay: first?.replay ?? base.replay,
    droppedReasons: { ...droppedReasons },
    dropped: Object.values(droppedReasons).reduce((sum, n) => sum + (n ?? 0), 0),
    previewSkipped,
    done,
  });
  for (let run = 0; run < UNFINISHED_SEND_MAX_RUNS; run += 1) {
    let result: UnfinishedMessageResult;
    try {
      result = await sendUnfinishedOnce(input);
    } catch (error) {
      if (error instanceof UnfinishedMessageError && last !== null) {
        throw new UnfinishedMessageError(error.code, merged(last, false));
      }
      throw error;
    }
    if (first === null) first = result;
    previewSkipped += result.previewSkipped; // each run's are new people (they are in the ledger)
    for (const [reason, n] of Object.entries(result.droppedReasons) as Array<[UnfinishedDropReason, number]>) {
      droppedReasons[reason] = Math.max(droppedReasons[reason] ?? 0, n);
    }
    last = result;
    if (result.done) return merged(result, true);
    // #4962 — the email waits for pacing or a hold: the server resumes it (never an error). Stop
    // repeating only when nothing else is left for this run to send: if time ran out on the texts
    // or pushes (moreToSend), repeat the same request id so they still go out (the ledger means
    // nobody is messaged twice).
    if (result.emailWaiting !== undefined && result.moreToSend !== true) {
      return { ...merged(result, true), emailWaiting: result.emailWaiting };
    }
  }
  throw new UnfinishedMessageError(
    "UNFINISHED_MESSAGE_INCOMPLETE",
    last === null ? null : merged(last, false),
  );
};
