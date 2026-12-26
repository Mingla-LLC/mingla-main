/**
 * #5022 — the host's loyalty server state. Reads refresh on opening a screen;
 * nothing a host does here waits in a queue for signal and lands later on its
 * own. A refusal is an answer, so it's never retried.
 */
import { useCallback, useRef } from "react";
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type UseMutationOptions,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  LoyaltyAttendance,
  LoyaltyHostCard,
  LoyaltyHostProgram,
  LoyaltyPeople,
  LoyaltyPersonDetail,
  LoyaltyProgramDraft,
  LoyaltyQuote,
  LoyaltyRequest,
  LoyaltySaved,
  LoyaltyStageAction,
  LoyaltyStaged,
} from "@mingla/loyalty-contract";

import {
  answerLoyaltyRequest,
  canTryAgain,
  changeLoyaltyVisit,
  fetchLoyaltyAttendance,
  fetchLoyaltyCountables,
  fetchLoyaltyHostCard,
  fetchLoyaltyPeople,
  fetchLoyaltyPerson,
  fetchLoyaltyRequests,
  LoyaltyRefusedError,
  quoteLoyalty,
  saveLoyaltyProgram,
  stageLoyaltyProgram,
  tickLoyaltyAttendance,
} from "../services/loyaltyHostService";
import { useAuth } from "../context/AuthContext";
import { withTimeout } from "../utils/withTimeout";
import { loyaltyHostKeys } from "./loyaltyHostKeys";

const retryUnlessRefused = (count: number, error: Error): boolean =>
  !(error instanceof LoyaltyRefusedError) && count < 1;

const READ = { staleTime: 0, networkMode: "always", retry: retryUnlessRefused } as const;
/** Asked before sign-in is ready, every read here is refused and the card would look switched off. */
const useReady = (): boolean => {
  const { isAuthReady, user } = useAuth();
  const enabledAuth = isAuthReady && user !== null;
  return enabledAuth;
};

/**
 * One tap, one call. React hears about a tap only when it next draws, so two
 * taps in the same instant would both send: this says no to the second at once.
 */
function useWrite<Answer, Input>(
  options: UseMutationOptions<Answer, Error, Input> & { mutationFn: (input: Input) => Promise<Answer> },
): UseMutationResult<Answer, Error, Input> {
  const sending = useRef(false);
  const mutation = useMutation<Answer, Error, Input>({
    ...options,
    networkMode: "always",
    retry: false,
    mutationFn: async (input) => {
      try {
        return await options.mutationFn(input);
      } finally {
        sending.current = false;
      }
    },
  });
  const { mutate: send } = mutation;
  const mutate = useCallback(
    (...tap: Parameters<typeof send>): void => {
      if (sending.current) return;
      sending.current = true;
      send(...tap);
    },
    [send],
  );
  return { ...mutation, mutate } as UseMutationResult<Answer, Error, Input>;
}

/** With its one automatic retry, a card nobody answers for has failed after about 20 seconds. */
export const CARD_ANSWER_MS = 10_000;

/**
 * The answer, or a failure once it's too late or the page has gone. An answer
 * that turns up after that is dropped, so it can't replace a newer one.
 */
const inTime = <T>(answer: Promise<T>, signal: AbortSignal): Promise<T> => {
  const gone = new Promise<never>((_, fail) => {
    signal.addEventListener("abort", () => fail(new Error("loyalty_card_closed")), { once: true });
  });
  return withTimeout(Promise.race([answer, gone]), CARD_ANSWER_MS, "loyalty_card");
};

export function useLoyaltyHostCard(brandId: string | null): UseQueryResult<LoyaltyHostCard, Error> {
  const ready = useReady();
  return useQuery<LoyaltyHostCard, Error>({
    ...READ,
    queryKey: loyaltyHostKeys.card(brandId ?? "none"),
    queryFn: ({ signal }) => inTime(fetchLoyaltyHostCard(brandId as string), signal),
    enabled: ready && brandId !== null,
  });
}

/** What was read, unless the last answer was a refusal: switched off means gone, not out of date. */
export const latestOf = <T>(query: { data?: T; error: Error | null }): T | undefined =>
  query.error && !canTryAgain(query.error) ? undefined : query.data;

/** The sums for a draft. Null draft: not ready to ask yet. */
export function useLoyaltyQuote(
  brandId: string,
  draft: LoyaltyProgramDraft | null,
): UseQueryResult<LoyaltyQuote, Error> {
  const ready = useReady();
  return useQuery<LoyaltyQuote, Error>({
    ...READ,
    queryKey: loyaltyHostKeys.quote(brandId, JSON.stringify(draft)),
    queryFn: () => quoteLoyalty(brandId, draft as LoyaltyProgramDraft),
    enabled: ready && draft !== null,
    placeholderData: draft === null ? undefined : keepPreviousData,
  });
}

function useRefreshBrand(brandId: string): () => Promise<void> {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: loyaltyHostKeys.brand(brandId) });
}

/**
 * What a save answered, on the card straight away. The read that follows can be
 * slow, and until it lands the old state would still be on screen.
 */
function usePutOnCard(brandId: string): (change: (card: LoyaltyHostCard) => Partial<LoyaltyHostCard>) => void {
  const client = useQueryClient();
  return (change) =>
    client.setQueryData<LoyaltyHostCard>(loyaltyHostKeys.card(brandId), (card) =>
      card === undefined ? card : { ...card, ...change(card) },
    );
}

const withProgram = (card: LoyaltyHostCard, programId: string, now: LoyaltyHostProgram | null): LoyaltyHostProgram[] => {
  if (now === null) return card.programs.filter((row) => row.programId !== programId);
  return card.programs.some((row) => row.programId === programId)
    ? card.programs.map((row) => (row.programId === programId ? now : row))
    : [now, ...card.programs];
};

export function useSaveLoyaltyProgram(brandId: string): UseMutationResult<
  LoyaltySaved,
  Error,
  { draft: LoyaltyProgramDraft; expected: number | null; preview: boolean }
> {
  const refresh = useRefreshBrand(brandId);
  const put = usePutOnCard(brandId);
  return useWrite({
    mutationFn: (input) => saveLoyaltyProgram({ brandId, ...input }),
    onSuccess: (answer) => {
      if (!answer.saved) return;
      put((card) => ({ programs: withProgram(card, answer.program.programId, answer.program) }));
      void refresh();
    },
    // The sheet or the form shows why, in the server's words. A refusal means
    // things moved on, so the card is read again.
    onError: (error: Error) => {
      if (!canTryAgain(error)) void refresh();
    },
  });
}

/** What an action would do, before it's done. Asked again each time the sheet opens. */
export function useLoyaltyStagePreview(
  brandId: string,
  target: { programId: string; action: LoyaltyStageAction; expected: number } | null,
): UseQueryResult<LoyaltyStaged, Error> {
  const ready = useReady();
  const refresh = useRefreshBrand(brandId);
  return useQuery<LoyaltyStaged, Error>({
    ...READ,
    gcTime: 0,
    queryKey: loyaltyHostKeys.stage(brandId, target?.programId, target?.action, target?.expected),
    queryFn: async () => {
      try {
        return await stageLoyaltyProgram({ ...(target as NonNullable<typeof target>), preview: true });
      } catch (error) {
        if (!canTryAgain(error)) void refresh();
        throw error;
      }
    },
    enabled: ready && target !== null,
  });
}

export function useStageLoyaltyProgram(brandId: string): UseMutationResult<
  LoyaltyStaged,
  Error,
  { programId: string; action: LoyaltyStageAction; expected: number }
> {
  const refresh = useRefreshBrand(brandId);
  const put = usePutOnCard(brandId);
  return useWrite({
    mutationFn: (input) => stageLoyaltyProgram({ ...input, preview: false }),
    onSuccess: ({ program, preview }, { programId, action }) =>
      put((card) => ({
        programs: withProgram(card, programId, program),
        ...(action === "head_start"
          ? { headStartPeople: 0, headStart: { people: preview.headStartPeople, given: 0, done: false, askedAt: new Date().toISOString() } }
          : null),
      })),
    onSettled: () => void refresh(),
  });
}

export function useLoyaltyPeople(
  brandId: string | null,
  search: string,
): UseInfiniteQueryResult<InfiniteData<LoyaltyPeople, string | null>, Error> {
  const ready = useReady();
  return useInfiniteQuery<
    LoyaltyPeople,
    Error,
    InfiniteData<LoyaltyPeople, string | null>,
    readonly unknown[],
    string | null
  >({
    ...READ,
    queryKey: loyaltyHostKeys.people(brandId ?? "none", search),
    queryFn: ({ pageParam }) => fetchLoyaltyPeople(brandId as string, pageParam, search === "" ? null : search),
    initialPageParam: null,
    getNextPageParam: (page) => page.next,
    enabled: ready && brandId !== null,
    placeholderData: keepPreviousData,
  });
}

export function useLoyaltyPerson(
  brandId: string | null,
  holderId: string | null,
): UseQueryResult<LoyaltyPersonDetail, Error> {
  const ready = useReady();
  return useQuery<LoyaltyPersonDetail, Error>({
    ...READ,
    queryKey: loyaltyHostKeys.person(brandId ?? "none", holderId ?? "none"),
    queryFn: () => fetchLoyaltyPerson(brandId as string, holderId as string),
    enabled: ready && brandId !== null && holderId !== null,
  });
}

export function useChangeLoyaltyVisit(
  brandId: string,
  holderId: string,
): UseMutationResult<LoyaltyPersonDetail, Error, { action: "add" | "remove"; on: string; reason: string }> {
  const client = useQueryClient();
  const refresh = useRefreshBrand(brandId);
  return useWrite({
    mutationFn: (input) => changeLoyaltyVisit({ holderId, ...input }),
    onSuccess: (person) => {
      client.setQueryData(loyaltyHostKeys.person(brandId, holderId), person);
      void refresh();
    },
    onError: () => void refresh(),
  });
}

export function useLoyaltyRequests(brandId: string | null): UseQueryResult<LoyaltyRequest[], Error> {
  const ready = useReady();
  return useQuery<LoyaltyRequest[], Error>({
    ...READ,
    queryKey: loyaltyHostKeys.requests(brandId ?? "none"),
    queryFn: () => fetchLoyaltyRequests(brandId as string),
    enabled: ready && brandId !== null,
  });
}

export function useAnswerLoyaltyRequest(
  brandId: string,
): UseMutationResult<LoyaltyRequest[], Error, { requestId: string; answer: "added" | "not_found" }> {
  const client = useQueryClient();
  const refresh = useRefreshBrand(brandId);
  const put = usePutOnCard(brandId);
  return useWrite({
    mutationFn: ({ requestId, answer }: { requestId: string; answer: "added" | "not_found" }) => answerLoyaltyRequest(requestId, answer),
    onSuccess: (requests) => {
      client.setQueryData(loyaltyHostKeys.requests(brandId), requests);
      put(() => ({ openRequests: requests.filter((row) => row.answer === null).length }));
      void refresh();
    },
    onError: () => void refresh(),
  });
}

export function useLoyaltyAttendance(
  brandId: string | null,
  eventId: string | null,
): UseQueryResult<LoyaltyAttendance, Error> {
  const ready = useReady();
  return useQuery<LoyaltyAttendance, Error>({
    ...READ,
    queryKey: loyaltyHostKeys.attendance(brandId ?? "none", eventId ?? "none"),
    queryFn: () => fetchLoyaltyAttendance(eventId as string),
    enabled: ready && brandId !== null && eventId !== null,
  });
}

export function useTickLoyaltyAttendance(
  brandId: string,
  eventId: string,
): UseMutationResult<LoyaltyAttendance, Error, string[]> {
  const client = useQueryClient();
  const refresh = useRefreshBrand(brandId);
  const put = usePutOnCard(brandId);
  return useWrite({
    mutationFn: (refs) => tickLoyaltyAttendance(eventId, refs),
    onSuccess: (attendance) => {
      client.setQueryData(loyaltyHostKeys.attendance(brandId, eventId), attendance);
      const waiting = attendance.guests.filter((guest) => guest.canStamp && !guest.stamped).length;
      put((card) => ({
        whoCame: card.whoCame.map((row) => (row.eventId === eventId ? { ...row, waiting } : row)).filter((row) => row.waiting > 0),
      }));
      void refresh();
    },
    onError: () => void refresh(),
  });
}

export function useLoyaltyCountables(
  brandId: string,
  enabled: boolean,
): UseQueryResult<Awaited<ReturnType<typeof fetchLoyaltyCountables>>, Error> {
  const ready = useReady();
  return useQuery({
    ...READ,
    queryKey: loyaltyHostKeys.countables(brandId),
    queryFn: () => fetchLoyaltyCountables(brandId),
    enabled: ready && enabled,
  });
}
