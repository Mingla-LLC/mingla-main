/**
 * #5022 — the host's loyalty calls. Each answers `{ ok: true, … }` or a refusal
 * whose `message` is ready to show; a refusal is thrown as LoyaltyRefusedError.
 *
 * Off means invisible: a database without these calls reads as "off".
 * The door has its own small service (components/scanner/loyalty), so this one
 * stays inside the program chunk.
 */
import type {
  LoyaltyAttendance,
  LoyaltyCalls,
  LoyaltyHostCard,
  LoyaltyPeople,
  LoyaltyPersonDetail,
  LoyaltyProgramDraft,
  LoyaltyQuote,
  LoyaltyRequest,
  LoyaltySaved,
  LoyaltyStageAction,
  LoyaltyStaged,
} from "@mingla/loyalty-contract";

import { supabase } from "./supabase";

export class LoyaltyRefusedError extends Error {
  /** A plain string: the server can add codes this version doesn't know. */
  readonly code: string;
  readonly quote: LoyaltyQuote | null;
  constructor(code: string, message: string, quote: LoyaltyQuote | null = null) {
    super(message);
    this.name = "LoyaltyRefusedError";
    this.code = code;
    this.quote = quote;
  }
}

/** Nobody answered: no signal, or the reply got lost on its way back. */
class LoyaltyNoAnswerError extends Error {}

/** The same for a change, which may have been made all the same. */
export class LoyaltyUnsureError extends Error {}

/**
 * Something passing: no signal, or something else was saving. The same button
 * works again. Any other refusal is the answer, and trying again won't change it.
 */
export function canTryAgain(error: unknown): boolean {
  return !(error instanceof LoyaltyRefusedError) || error.code === "busy";
}

/** The host is paused: no visit, stamp or reward can change until that's over. */
export const isPaused = (error: unknown): boolean => error instanceof LoyaltyRefusedError && error.code === "clock_stopped";

/** What a person reads when a call failed: the server's words for a refusal, never a raw error. */
export function loyaltyProblemWords(error: unknown): string {
  // The server's sentence for this one speaks to a guest.
  if (isPaused(error)) return "Your loyalty card is paused, so this can’t be done right now. Everyone keeps what they have.";
  if (error instanceof LoyaltyRefusedError) return error.message;
  if (error instanceof LoyaltyUnsureError) {
    return "We didn’t hear back, so that may have gone through. Check before you try again.";
  }
  return "That didn’t go through. Check your connection and try again.";
}

type HostCall =
  | "loyalty_host_card"
  | "loyalty_quote"
  | "loyalty_program_save"
  | "loyalty_program_stage"
  | "loyalty_people"
  | "loyalty_entry_by_hand"
  | "loyalty_attendance"
  | "loyalty_request";
type Good<N extends HostCall> = Extract<LoyaltyCalls[N]["answer"], { ok: true }>;

const MISSING_CALL_CODES = new Set(["PGRST202", "42883"]);

async function call<N extends HostCall>(name: N, args: LoyaltyCalls[N]["args"]): Promise<Good<N>> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    if (MISSING_CALL_CODES.has(error.code)) {
      throw new LoyaltyRefusedError("off", "Loyalty isn’t on for this brand yet.");
    }
    // The database saying no carries a code. Without one, nobody answered.
    throw error.code ? new Error(error.message) : new LoyaltyNoAnswerError(error.message);
  }
  const answer = data as LoyaltyCalls[N]["answer"] | null;
  if (answer === null || typeof answer !== "object") throw new Error("loyalty_answer_unreadable");
  if (answer.ok !== true) {
    throw new LoyaltyRefusedError(
      String(answer.code),
      answer.message || "That can’t be done right now. Try again.",
      answer.quote ?? null,
    );
  }
  return answer as Good<N>;
}

/** A call that changes something. */
async function change<N extends HostCall>(name: N, args: LoyaltyCalls[N]["args"]): Promise<Good<N>> {
  try {
    return await call(name, args);
  } catch (error) {
    throw error instanceof LoyaltyNoAnswerError ? new LoyaltyUnsureError(error.message) : error;
  }
}

export async function fetchLoyaltyHostCard(brandId: string): Promise<LoyaltyHostCard> {
  return (await call("loyalty_host_card", { p_brand_id: brandId })).card;
}

export async function quoteLoyalty(brandId: string, draft: LoyaltyProgramDraft): Promise<LoyaltyQuote> {
  return (await call("loyalty_quote", { p_brand_id: brandId, p_programs: [draft] })).quote;
}

export async function saveLoyaltyProgram(input: {
  brandId: string;
  draft: LoyaltyProgramDraft;
  expected: number | null;
  preview: boolean;
}): Promise<LoyaltySaved> {
  return (input.preview ? call : change)("loyalty_program_save", {
    p_brand_id: input.brandId,
    p_program: input.draft,
    p_expected: input.expected,
    p_preview: input.preview,
  });
}

export async function stageLoyaltyProgram(input: {
  programId: string;
  action: LoyaltyStageAction;
  expected: number;
  preview: boolean;
}): Promise<LoyaltyStaged> {
  return (input.preview ? call : change)("loyalty_program_stage", {
    p_program_id: input.programId,
    p_action: input.action,
    p_expected: input.expected,
    p_preview: input.preview,
  });
}

export async function fetchLoyaltyPeople(
  brandId: string,
  after: string | null,
  search: string | null,
): Promise<LoyaltyPeople> {
  const { people, next, person } = await call("loyalty_people", {
    p_brand_id: brandId,
    p_after: after,
    p_search: search,
  });
  return { people, next, person };
}

export async function fetchLoyaltyPerson(brandId: string, holderId: string): Promise<LoyaltyPersonDetail> {
  const { person } = await call("loyalty_people", { p_brand_id: brandId, p_holder_id: holderId });
  if (person === null) throw new LoyaltyRefusedError("not_available", "This card isn’t available.");
  return person;
}

export async function changeLoyaltyVisit(input: {
  holderId: string;
  action: "add" | "remove";
  on: string;
  reason: string;
}): Promise<LoyaltyPersonDetail> {
  return (
    await change("loyalty_entry_by_hand", {
      p_holder_id: input.holderId,
      p_action: input.action,
      p_on: input.on,
      p_reason: input.reason,
    })
  ).person;
}

/** One call takes this many at most. */
export const LOYALTY_REFS_PER_CALL = 500;

export async function fetchLoyaltyAttendance(eventId: string): Promise<LoyaltyAttendance> {
  return (await call("loyalty_attendance", { p_event_id: eventId })).attendance;
}

export async function tickLoyaltyAttendance(eventId: string, refs: string[]): Promise<LoyaltyAttendance> {
  if (refs.length === 0) return fetchLoyaltyAttendance(eventId);
  let added = 0;
  let last: LoyaltyAttendance | null = null;
  for (let at = 0; at < refs.length; at += LOYALTY_REFS_PER_CALL) {
    last = (
      await change("loyalty_attendance", {
        p_event_id: eventId,
        p_refs: refs.slice(at, at + LOYALTY_REFS_PER_CALL),
      })
    ).attendance;
    added += last.added;
  }
  return { ...(last as LoyaltyAttendance), added };
}

export async function fetchLoyaltyRequests(brandId: string): Promise<LoyaltyRequest[]> {
  return (await call("loyalty_request", { p_action: "list", p_brand_id: brandId })).requests;
}

export async function answerLoyaltyRequest(
  requestId: string,
  answer: "added" | "not_found",
): Promise<LoyaltyRequest[]> {
  return (await change("loyalty_request", { p_action: "answer", p_request_id: requestId, p_answer: answer })).requests;
}

export interface LoyaltyCountable {
  id: string;
  title: string;
  detail: string;
}

/** What a program can be narrowed to: this brand's events and experiences, and their ticket types. */
export async function fetchLoyaltyCountables(
  brandId: string,
): Promise<{ events: LoyaltyCountable[]; tickets: LoyaltyCountable[] }> {
  const [offerings, prices] = await Promise.all([
    supabase.rpc("brand_discount_offerings", { p_brand_id: brandId }),
    supabase.rpc("brand_prices_overview", { p_brand_id: brandId }),
  ]);
  if (offerings.error) throw new Error(offerings.error.message);
  if (prices.error) throw new Error(prices.error.message);
  const rows = (value: unknown): Record<string, unknown>[] =>
    Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
  const words = (value: unknown, fallback: string): string =>
    typeof value === "string" && value.trim().length > 0 ? value.trim() : fallback;
  return {
    events: rows(offerings.data)
      .filter((row) => typeof row.id === "string" && row.offeringKind !== "trip" && row.status !== "cancelled")
      .map((row) => ({
        id: String(row.id),
        title: words(row.title, "Untitled"),
        detail: `${row.offeringKind === "experience" ? "Experience" : "Event"}${row.status === "ended" ? ", over" : row.status === "draft" ? ", not published" : ""}`,
      })),
    tickets: rows(prices.data)
      .filter((row) => row.kind === "ticket_type")
      .map((row) => ({
        id: String(row.id),
        title: words(row.itemName, "Ticket"),
        detail: words(row.listingName, "Event"),
      })),
  };
}
