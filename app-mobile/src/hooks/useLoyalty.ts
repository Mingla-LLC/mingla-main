/**
 * #5022 — loyalty server state. No live channel: read on open, on coming back
 * to the app, on pull, and after anything you do here. Mutations never wait in
 * a queue for the network: a reward must not start its ten minutes later, on
 * its own, when a phone finds signal.
 */
import { useCallback, useRef, useSyncExternalStore } from "react";
import {
  onlineManager,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  LoyaltyGuestCard,
  LoyaltyGuestReward,
  LoyaltyOffer,
  LoyaltyRequest,
  MyLoyaltyCards,
} from "@mingla/loyalty-contract";

import { loyaltyKeys, loyaltyOfferKeys } from "./queryKeys";
import {
  askAboutStamp,
  getLoyaltyCard,
  getLoyaltyOffer,
  getMyLoyaltyCards,
  holdLoyaltyReward,
  LoyaltyMissingError,
  LoyaltyRefusedError,
  LoyaltyUnsureError,
  sayRewardMissing,
  type LoyaltyUseTarget,
} from "../services/loyaltyService";

const OFFER_STALE_MS = 5 * 60_000;

/** A refusal is an answer; asking again won't change it. */
const retryUnlessRefused = (count: number, error: Error): boolean =>
  !(error instanceof LoyaltyRefusedError) && count < 2;

export function useIsOnline(): boolean {
  return useSyncExternalStore(
    (changed) => onlineManager.subscribe(changed),
    () => onlineManager.isOnline(),
    () => true,
  );
}

export function useLoyaltyCards(
  userId: string | null | undefined,
  /** Always read afresh, unless the place showing them says how old is fine. */
  fresh: { staleTime: number } = { staleTime: 0 },
): UseQueryResult<MyLoyaltyCards, Error> {
  return useQuery<MyLoyaltyCards, Error>({
    queryKey: loyaltyKeys.cards(userId ?? "signed-out"),
    queryFn: getMyLoyaltyCards,
    enabled: Boolean(userId),
    ...fresh,
    refetchOnWindowFocus: true,
    // "Try again" and a pull always end, with no signal too.
    networkMode: "always",
    retry: retryUnlessRefused,
  });
}

export function useLoyaltyCard(
  userId: string | null | undefined,
  cardId: string,
): UseQueryResult<LoyaltyGuestCard, Error> {
  return useQuery<LoyaltyGuestCard, Error>({
    queryKey: loyaltyKeys.card(userId ?? "signed-out", cardId),
    queryFn: () => getLoyaltyCard(cardId),
    enabled: Boolean(userId) && cardId.length > 0,
    staleTime: 0,
    refetchOnWindowFocus: true,
    // "Try again" and a pull always end, with no signal too.
    networkMode: "always",
    retry: retryUnlessRefused,
  });
}

export function useLoyaltyOffer(
  userId: string | null,
  brandId: string | null,
  eventId: string | null,
  enabled: boolean,
): UseQueryResult<LoyaltyOffer | null, Error> {
  return useQuery<LoyaltyOffer | null, Error>({
    queryKey: loyaltyOfferKeys.offer(userId, brandId ?? "none", eventId),
    queryFn: () => getLoyaltyOffer(brandId as string, eventId),
    enabled: enabled && brandId !== null,
    staleTime: OFFER_STALE_MS,
    retry: false,
  });
}

interface RewardAnswer {
  reward: LoyaltyGuestReward;
  now: string;
}

function withReward(card: LoyaltyGuestCard, { reward, now }: RewardAnswer): LoyaltyGuestCard {
  const known = card.rewards.some((row) => row.rewardId === reward.rewardId);
  return {
    ...card,
    now,
    rewards: known
      ? card.rewards.map((row) => (row.rewardId === reward.rewardId ? reward : row))
      : [reward, ...card.rewards],
  };
}

function useAfterChange(userId: string, cardId: string): {
  put: (change: (card: LoyaltyGuestCard) => LoyaltyGuestCard) => void;
  refresh: () => Promise<void>;
} {
  const queryClient = useQueryClient();
  const key = loyaltyKeys.card(userId, cardId);
  return {
    put: (change) =>
      queryClient.setQueryData<LoyaltyGuestCard>(key, (card) =>
        card === undefined ? card : change(card),
      ),
    refresh: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: loyaltyKeys.cards(userId) }),
      ]);
    },
  };
}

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

export function useHoldReward(
  userId: string,
  cardId: string,
): UseMutationResult<RewardAnswer, Error, LoyaltyUseTarget> {
  const { put, refresh } = useAfterChange(userId, cardId);
  return useWrite<RewardAnswer, LoyaltyUseTarget>({
    mutationFn: async (target) => {
      try {
        return await holdLoyaltyReward(target);
      } catch (error) {
        if (error instanceof LoyaltyRefusedError || error instanceof LoyaltyMissingError) throw error;
        // No answer came. The card says whether it went through, before the
        // button is offered again.
        const card = await getLoyaltyCard(cardId).catch(() => null);
        if (card === null) throw new LoyaltyUnsureError();
        const held = card.rewards.find(
          (reward) =>
            reward.state === "held" &&
            ("rewardId" in target
              ? reward.rewardId === target.rewardId
              : reward.programId === target.programId),
        );
        if (held === undefined) throw error;
        return { reward: held, now: card.now };
      }
    },
    onSuccess: (answer) => {
      put((card) => withReward(card, answer));
      void refresh();
    },
    // A refusal can mean the card on screen is out of date. The sheet shows why.
    onError: () => void refresh(),
  });
}

export function useRewardMissing(
  userId: string,
  cardId: string,
): UseMutationResult<RewardAnswer, Error, string> {
  const { put, refresh } = useAfterChange(userId, cardId);
  return useWrite<RewardAnswer, string>({
    mutationFn: sayRewardMissing,
    onSuccess: (answer) => {
      put((card) => withReward(card, answer));
      void refresh();
    },
    onError: () => void refresh(),
  });
}

export function useAskAboutStamp(
  userId: string,
  cardId: string,
): UseMutationResult<LoyaltyRequest[], Error, { on: string; words: string | null }> {
  const { put, refresh } = useAfterChange(userId, cardId);
  return useMutation<LoyaltyRequest[], Error, { on: string; words: string | null }>({
    networkMode: "always",
    retry: false,
    mutationFn: ({ on, words }) => askAboutStamp(cardId, on, words),
    onSuccess: (requests) => {
      put((card) => ({ ...card, requests }));
      void refresh();
    },
    onError: () => void refresh(),
  });
}
