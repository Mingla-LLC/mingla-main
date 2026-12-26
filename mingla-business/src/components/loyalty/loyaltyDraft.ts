/**
 * #5022 — the set-up form's own state. The sums belong to the server: a field
 * the host hasn't set is sent as null and the answer fills it in.
 */
import type {
  LoyaltyCounts,
  LoyaltyHostCard,
  LoyaltyHostProgram,
  LoyaltyProgramDraft,
  LoyaltyProgramKind,
  LoyaltyRewardKind,
} from "@mingla/loyalty-contract";

export interface RewardForm {
  key: string | null;
  kind: LoyaltyRewardKind;
  title: string;
  worthMinor: number | null;
  /** Null: let the sums set it. */
  price: number | null;
  checkId: boolean;
  swapTitle: string;
}

export interface ProgramForm {
  programId: string | null;
  kind: LoyaltyProgramKind;
  givebackBps: number;
  usualSpendMinor: number | null;
  freeEvents: boolean;
  /** Null: let the sums set it. */
  visitsNeeded: number | null;
  counts: LoyaltyCounts;
  rewards: RewardForm[];
  rewardDays: number;
  blackoutDays: string[];
}

export const GIVE_BACK_CHOICES = [500, 1000, 1500, 2000] as const;
export const GIVE_BACK_START = 1000;
export const VISITS_MIN = 3;
export const VISITS_MAX = 12;
export const REWARD_DAYS_MIN = 60;
export const REWARD_DAY_CHOICES = [60, 90, 180, 365] as const;
export const MAX_REWARDS: Record<LoyaltyProgramKind, number> = { visits: 1, points: 6 };
const FREE_VISITS_START = 6;

/** Twenty or more people checked in and nobody paid: there is no spend to work from. */
export const spendIsZero = (card: LoyaltyHostCard): boolean => card.usualSpend.enough && card.usualSpend.minor === 0;
export const POINTS_NEED_SPEND =
  "Points come from what people spend, and nobody has paid at your recent events. Visits works better for free events.";

export function newForm(kind: LoyaltyProgramKind, card: LoyaltyHostCard): ProgramForm {
  const free = kind === "visits" && spendIsZero(card);
  return {
    programId: null,
    kind,
    givebackBps: GIVE_BACK_START,
    usualSpendMinor: null,
    freeEvents: free,
    visitsNeeded: free ? FREE_VISITS_START : null,
    counts: { all: true, eventIds: [], ticketTypeIds: [] },
    rewards: [],
    rewardDays: REWARD_DAYS_MIN,
    blackoutDays: [],
  };
}

export function formOf(program: LoyaltyHostProgram, card: LoyaltyHostCard, today: string): ProgramForm {
  const free =
    program.kind === "visits" && (card.usualSpend.enough ? card.usualSpend.minor === 0 : program.usualSpendMinor === 0);
  // A change already on its way is what the host last asked for.
  const deal = program.change?.deal ?? program.deal;
  return {
    programId: program.programId,
    kind: program.kind,
    givebackBps: program.givebackBps,
    usualSpendMinor: free || card.usualSpend.enough ? null : program.usualSpendMinor,
    freeEvents: free,
    visitsNeeded: deal.visitsNeeded ?? (free ? FREE_VISITS_START : null),
    counts: deal.counts,
    rewards: deal.rewards.map((reward) => ({ ...reward, swapTitle: reward.swapTitle ?? "" })),
    rewardDays: deal.rewardDays,
    blackoutDays: deal.blackoutDays.filter((day) => day >= today),
  };
}

/**
 * Changing what the sums start from hands visits and points prices back to the
 * sums, so an old answer never sits beside a new question.
 */
export function resetToSums(form: ProgramForm): ProgramForm {
  return {
    ...form,
    visitsNeeded: form.freeEvents ? (form.visitsNeeded ?? FREE_VISITS_START) : null,
    rewards: form.rewards.map((reward) => ({ ...reward, price: null })),
  };
}

/**
 * The same for a form that began as `start`: once what the sums start from is
 * back to how it was, so is what they gave.
 */
export function askAgainFrom(start: ProgramForm, form: ProgramForm): ProgramForm {
  const next = resetToSums(form);
  if (
    next.givebackBps !== start.givebackBps ||
    next.usualSpendMinor !== start.usualSpendMinor ||
    next.freeEvents !== start.freeEvents ||
    next.rewards.length !== start.rewards.length ||
    next.rewards.some(({ key, worthMinor }, index) => key !== start.rewards[index].key || worthMinor !== start.rewards[index].worthMinor)
  ) {
    return next;
  }
  return {
    ...next,
    visitsNeeded: start.visitsNeeded,
    rewards: next.rewards.map((reward, index) => ({ ...reward, price: start.rewards[index].price })),
  };
}

const asSaved = (form: ProgramForm): string =>
  JSON.stringify({
    ...form,
    counts: form.counts.all
      ? "all"
      : { eventIds: [...form.counts.eventIds].sort(), ticketTypeIds: [...form.counts.ticketTypeIds].sort() },
    rewards: form.rewards.map((reward) => ({
      ...reward,
      title: reward.title.trim(),
      swapTitle: reward.checkId ? reward.swapTitle.trim() : "",
    })),
    blackoutDays: [...form.blackoutDays].sort(),
  });

/** Nothing to save: a change that was changed back is no change. */
export const sameForm = (one: ProgramForm, other: ProgramForm): boolean => asSaved(one) === asSaved(other);

export function setFreeEvents(form: ProgramForm, freeEvents: boolean): ProgramForm {
  return resetToSums({ ...form, freeEvents, usualSpendMinor: freeEvents ? null : form.usualSpendMinor, visitsNeeded: null });
}

export interface RewardProblems {
  title?: string;
  worth?: string;
  price?: string;
  swap?: string;
}

export function rewardProblems(reward: RewardForm, kind: LoyaltyProgramKind): RewardProblems {
  const problems: RewardProblems = {};
  const title = reward.title.trim();
  if (title.length < 2) problems.title = "Say what they get.";
  else if (title.length > 60) problems.title = "Keep it to 60 letters.";
  if (reward.worthMinor === null || reward.worthMinor <= 0) problems.worth = "Add what it’s worth.";
  if (kind === "points" && reward.price !== null && (reward.price < 10 || reward.price % 10 !== 0)) {
    problems.price = "Use a number that ends in 0.";
  }
  const swap = reward.swapTitle.trim();
  if (reward.checkId && (swap.length < 2 || swap.length > 60)) {
    problems.swap = "Add what under-age guests get instead.";
  }
  return problems;
}

/** The first thing missing, or null when the server can be asked. */
export function formGap(form: ProgramForm, card: LoyaltyHostCard): string | null {
  if (spendIsZero(card) && !form.freeEvents) {
    return form.kind === "points" ? POINTS_NEED_SPEND : "Turn on “My events are free” to see the sums.";
  }
  if (form.rewards.length === 0) return "Add a reward to see the sums.";
  if (form.rewards.some((reward) => Object.keys(rewardProblems(reward, form.kind)).length > 0)) {
    return "Finish the reward to see the sums.";
  }
  if (!form.freeEvents && form.usualSpendMinor === null && !card.usualSpend.enough) {
    return "Add what people usually spend to see the sums.";
  }
  if (!form.counts.all && form.counts.eventIds.length + form.counts.ticketTypeIds.length === 0) {
    return "Pick what counts, or choose everything.";
  }
  return null;
}

export function draftOf(form: ProgramForm): LoyaltyProgramDraft {
  return {
    programId: form.programId,
    kind: form.kind,
    givebackBps: form.givebackBps,
    usualSpendMinor: form.freeEvents ? null : form.usualSpendMinor,
    freeEvents: form.freeEvents,
    visitsNeeded: form.kind === "visits" ? form.visitsNeeded : null,
    counts: form.counts,
    rewards: form.rewards.map((reward) => ({
      key: reward.key,
      kind: reward.kind,
      title: reward.title.trim(),
      worthMinor: reward.worthMinor ?? 0,
      price: form.kind === "points" ? reward.price : null,
      checkId: reward.checkId,
      swapTitle: reward.checkId ? reward.swapTitle.trim() : null,
    })),
    rewardDays: form.rewardDays,
    blackoutDays: form.blackoutDays,
  };
}
