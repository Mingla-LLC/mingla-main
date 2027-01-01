/**
 * Loyalty cards (#5022): what every loyalty_* call takes and gives back.
 *
 * I-5022-LOYALTY-CONTRACT (declared in test/contract.test.ts): the database
 * answers in exactly these shapes. src/examples.json holds one real-looking
 * answer per call; the database suite compares every live answer with it.
 *
 * Every call answers { ok: true, ... } or { ok: false, code, message }.
 * `message` is ready to show. Money is a whole number of the smallest unit
 * (cents, kobo). Dates are YYYY-MM-DD in the host's time zone; times are ISO.
 */

export type LoyaltyCurrency = 'USD' | 'GBP' | 'EUR' | 'CAD' | 'NGN'
export type LoyaltyProgramKind = 'visits' | 'points'
export type LoyaltyStage = 'draft' | 'live' | 'stopped' | 'closing' | 'closed'
export type LoyaltyRewardKind = 'item' | 'money_off' | 'percent_off' | 'ticket' | 'upgrade' | 'goods'
export type LoyaltyRewardState = 'ready' | 'held' | 'used' | 'expired' | 'taken_back' | 'released'

/** Every refusal, with the words the database sends in `message`. */
export const LOYALTY_REFUSALS = {
  not_signed_in: 'Sign in to see your loyalty cards.',
  not_available: 'This card isn’t available.',
  not_allowed: 'You don’t have permission to do this.',
  off: 'Loyalty isn’t on for this brand yet.',
  bad_request: 'Something in this isn’t right. Check it and try again.',
  changed_elsewhere: 'Someone else saved first. Look at their change, then try again.',
  over_thirty: 'This gives back more than 30% of sales. Lower it to carry on.',
  too_far: 'The first reward is too many visits away. Pick a smaller one or give back more.',
  too_many_rewards: 'You’ve swapped rewards too many times in 90 days. Keep some of the ones you have, or try again later.',
  too_many_days_off: 'You can block 60 days a year, and not the same weekday every week.',
  has_holders: 'People are collecting on this, so it can’t be deleted. You can close it instead.',
  wrong_stage: 'This program can’t do that right now.',
  stopped_for_refusals: 'New people are paused because rewards were refused. Contact Mingla to start again.',
  no_reason: 'Add a reason first.',
  own_card: 'You can’t do this on your own card.',
  day_taken: 'That day already has a stamp.',
  nothing_that_day: 'There’s no stamp on that day.',
  too_late: 'It’s too late to do this.',
  already_asked: 'You’ve already asked about that day.',
  already_answered: 'This one has been answered.',
  not_here: 'This guest isn’t on the list for this event.',
  expired: 'This reward has ended.',
  blackout: 'This reward can’t be used today.',
  not_enough_points: 'You don’t have enough points yet.',
  already_held: 'You’re already using a reward. Finish that one first.',
  already_used: 'Already used.',
  not_waiting: 'This reward isn’t waiting any more. Some points were taken back.',
  nothing_to_undo: 'There’s nothing to undo.',
  clock_stopped: 'This host is paused, so nothing can be used right now. Your card is safe.',
  busy: 'Something else was saving. Try again.',
  not_on_now: 'Rewards can only be given while the event is on.',
  not_free: 'People paid for your recent events, so this can’t count as free.',
  before_start: 'That was before this program started.',
} as const
export type LoyaltyRefusalCode = keyof typeof LOYALTY_REFUSALS

export interface LoyaltyRefusal {
  ok: false
  code: LoyaltyRefusalCode
  message: string
  /**
   * Sent with over_thirty and too_far by loyalty_quote and loyalty_program_save,
   * so the screen can show the sums. loyalty_program_stage sends no sums.
   */
  quote?: LoyaltyQuote
}
export type LoyaltyAnswer<T> = ({ ok: true } & T) | LoyaltyRefusal

export interface LoyaltyReward {
  /** Stays the same for as long as it's the same reward. Send null for a new one. */
  key: string
  kind: LoyaltyRewardKind
  title: string
  worthMinor: number
  /** Points needed. Null on a visits program. */
  price: number | null
  checkId: boolean
  /** What to offer instead when the guest is under age. Always set with checkId. */
  swapTitle: string | null
}

export interface LoyaltyCounts {
  all: boolean
  eventIds: string[]
  ticketTypeIds: string[]
}

export interface LoyaltyDeal {
  kind: LoyaltyProgramKind
  counts: LoyaltyCounts
  visitsNeeded: number | null
  /** One point for every stepMinor spent. Null on a visits program. */
  stepMinor: number | null
  freeVisitPoints: number | null
  rewards: LoyaltyReward[]
  rewardDays: number
  blackoutDays: string[]
}

export interface LoyaltyLook {
  photoUrl: string | null
  color: string | null
}

// ── Guest ──────────────────────────────────────────────────────────────────

/** Rewards first, then nearest to full. */
/**
 * What stops a reward they already have from being used now, in the order the server checks:
 * the host is paused, another one is being handed over, or today is one of the host's days off.
 */
export type LoyaltyNotNow = 'clock_stopped' | 'already_held' | 'blackout'
/** Sent beside `state` wherever a reward can be mentioned. Never say "ready to use" from anything else. */
export interface LoyaltyWhenUsable {
  reason?: LoyaltyNotNow | null
  /** Only with `blackout`: the next day it can be used, on the host's calendar. Null when no day is left. */
  nextOn?: string | null
}

export interface LoyaltyCardRow extends LoyaltyWhenUsable {
  cardId: string
  brandId: string
  brandName: string
  look: LoyaltyLook
  /**
   * ready: a tap on Use works now. not_today: they have a reward, but `reason` says why it can't be used now.
   * `reason` is also `clock_stopped` on a held, collecting or closing card while the host is paused.
   */
  state: 'ready' | 'held' | 'not_today' | 'collecting' | 'closing' | 'closed' | 'host_left'
  /** "Ready to use", "3 visits to go". Built from the numbers below; translate from those. */
  line: string
  rewardTitle: string | null
  /** How many can be used now: 0 while one is held, on a day off and while the host is paused. */
  rewardsReady: number
  toGo: number | null
  toGoUnit: 'visits' | 'points' | null
  /** The program `line` is about, and where they are on it. All null when no visit of theirs can add to any program: then say only that it is a loyalty card, or that it is closing. */
  kind: LoyaltyProgramKind | null
  have: number | null
  /** What is set aside for a reward waiting to be handed over: 0 when none, never more than `have`. */
  held?: number
  need: number | null
}

/** How a hold ended. Null while one is running, or once a given reward came back. */
export interface LoyaltyHoldEnd {
  /** ran_out: it stopped waiting, and nobody gave it or refused it. */
  ended: 'given' | 'refused' | 'ran_out'
  /**
   * Why it stopped waiting before its time was up; null or missing otherwise.
   * points_taken_back: a refund or a change to a visit left too few points for it. They keep the rest.
   */
  reason?: 'points_taken_back' | null
  at: string
  rewardId: string
  title: string
}
/** `on` is false while loyalty is switched off for everyone. Missing from a server that can't say yet. */
export interface MyLoyaltyCards { on?: boolean; cards: LoyaltyCardRow[]; rewardsReady: number }

export interface LoyaltyGuestProgram {
  programId: string
  kind: LoyaltyProgramKind
  stage: 'live' | 'stopped' | 'closing' | 'closed'
  /** Stamps in this round, or every point they have, held ones too. Never below 0. The same number as on the list of cards and the event page. */
  have: number
  /** What is set aside for a reward waiting to be handed over: 0 when none, never more than `have`. */
  held?: number
  /** Visits needed, or the nearest reward's price. */
  need: number
  /** What is still missing before one more can be used. Points that are held don't count. */
  toGo: number
  round: number
  stampDays: string[]
  /** This guest's own deal, which can be better than what new people get. */
  deal: LoyaltyDeal
  /** A change that will make a points deal worse, and the first day of it. */
  change: { startsOn: string; deal: LoyaltyDeal } | null
  /** Can a visit of theirs still add to it? Say "to go" only when true. When false, say nothing about why: the server doesn't. */
  canEarn?: boolean
  lastEarnOn: string | null
  lastUseOn: string | null
}

export interface LoyaltyGuestReward extends LoyaltyWhenUsable {
  rewardId: string
  programId: string
  title: string
  worthMinor: number
  state: LoyaltyRewardState
  /** A tap on Use works now. False with a `reason` when it is `ready` but something stands in the way. */
  canUse?: boolean
  checkId: boolean
  swapTitle: string | null
  pointsPrice: number | null
  /** Its last day, on the host's calendar. Show this one; `expiresAt` is the last moment of it. */
  endsOn: string
  expiresAt: string
  /** Set while held. Count down against `now` in the same answer. */
  heldUntil: string | null
  /** The day it was used: the event's own day when it was given at one. */
  usedOn: string | null
  usedAt: string | null
  /** Show "I didn't get it". */
  canSayMissing: boolean
  /** How this reward's last hold ended. */
  lastHold: LoyaltyHoldEnd | null
}

export interface LoyaltyPointsChoice extends LoyaltyWhenUsable {
  programId: string
  rewardKey: string
  title: string
  price: number
  checkId: boolean
  /** A tap on Use works now. `reason` is set only when they have the points and something else stands in the way. */
  canUse: boolean
  shortBy: number
}

export interface LoyaltyGuestVisit {
  on: string
  title: string
  how: 'ticket' | 'rsvp' | 'guest' | 'hand' | 'head_start'
  stamp: boolean
  points: number
}

export interface LoyaltyGuestCard extends LoyaltyWhenUsable {
  cardId: string
  brandId: string
  brandName: string
  look: LoyaltyLook
  currency: LoyaltyCurrency
  state: LoyaltyCardRow['state']
  hostLeft: boolean
  /** The host is suspended: nothing earns, every clock is stopped. */
  paused: boolean
  programs: LoyaltyGuestProgram[]
  rewards: LoyaltyGuestReward[]
  pointsChoices: LoyaltyPointsChoice[]
  visits: LoyaltyGuestVisit[]
  requests: LoyaltyRequest[]
  /** Stamps and points end on this day unless they come back first. */
  quietEndsOn: string | null
  /** How this card's last hold ended. Points rewards that went back are only found here. */
  lastHold: LoyaltyHoldEnd | null
  now: string
}

/**
 * Null when this event can't add anything for this person and they have nothing waiting.
 */
export interface LoyaltyOffer {
  brandId: string
  brandName: string
  /** "A free cocktail on your 6th visit". The same as `mine.line` when `programs` is empty. */
  line: string
  /** Only the deals this event can still add to for this person. Can be empty. */
  programs: LoyaltyDeal[]
  /** Can this event still add to this person's card? False when only a reward they already have is mentioned. */
  counts: boolean
  /**
   * What they already have comes first: `state` ready, held or not_today, with the same line, reason and
   * title as on the list of cards. Otherwise `collecting`, about a program this event can still add to.
   * `have` is everything they have, and `held` what is set aside for a reward waiting to be handed
   * over: 0 when none, never more than `have`. Go by `state` for "ready to use", never by the numbers.
   * rewardTitle is what they are collecting towards on their own deal, which can be older than `programs`.
   */
  mine: (LoyaltyWhenUsable & { cardId: string; state?: 'ready' | 'held' | 'not_today' | 'collecting'; line: string; kind: LoyaltyProgramKind; have: number; held?: number; need: number; rewardTitle?: string | null }) | null
}

// ── Host ───────────────────────────────────────────────────────────────────

export interface LoyaltyHostProgram {
  programId: string
  kind: LoyaltyProgramKind
  stage: LoyaltyStage
  /** Send this back as expected when saving. */
  lockVersion: number
  givebackBps: number
  usualSpendMinor: number
  /**
   * The most this program can give back on a visit, and the number the 30% limit
   * goes by: the best deal anyone still holds on it, what new people get, or a
   * change on its way. Measured on what people really spend once 20 have been
   * checked in. Can be above 3000: guests keep what they were promised.
   */
  backBps: number
  /** What new people get today. For a draft, the draft itself. */
  deal: LoyaltyDeal
  change: { startsOn: string; deal: LoyaltyDeal } | null
  stoppedBy: 'host' | 'refusals' | 'mingla' | null
  people: number
  cameBackThisMonth: number
  oneVisitAway: number
  rewardsOwed: number
  owedWorthMinor: number
  lastEarnOn: string | null
  lastUseOn: string | null
  canDelete: boolean
}

export interface LoyaltyHostCard {
  cardId: string | null
  brandId: string
  brandName: string
  currency: LoyaltyCurrency
  stepMinor: number
  look: LoyaltyLook
  /** False once loyalty was switched off while programs still finish. */
  on: boolean
  /** The host is suspended: no visit can be added or taken off, and nothing can be given. Missing from an older server. */
  paused?: boolean
  can: { edit: boolean; fix: boolean; see: boolean }
  people: number
  rewardsOwed: number
  owedWorthMinor: number
  rewardsGiven: number
  /** How many could get a head start if asked now. 0 while one is being given. */
  headStartPeople: number
  /** The last head start asked for, or null. It is given a few at a time over the next minutes: show "given of people" until done. */
  headStart: { people: number; given: number; done: boolean; askedAt: string } | null
  openRequests: number
  /** Events in the last 7 days with people who weren't checked in. */
  whoCame: { eventId: string; title: string; on: string; waiting: number }[]
  usualSpend: { minor: number; checkIns: number; enough: boolean }
  eventsPerMonth: number
  /**
   * backBps added up over every program people can still earn on: live, stopped,
   * and closing until its last day to earn. Above 3000, a program can't be
   * started, resumed or kept going, and a save can't give more than now.
   */
  totalBackBps: number
  programs: LoyaltyHostProgram[]
}

/** What loyalty_quote and loyalty_program_save take. */
export interface LoyaltyProgramDraft {
  programId?: string | null
  kind: LoyaltyProgramKind
  givebackBps: number
  /** Null uses the 90-day average, when there are 20 check-ins behind it. */
  usualSpendMinor: number | null
  /** No spend to work from, so the host picks the visits. Visits only. */
  freeEvents?: boolean
  /** Null lets the sums decide. */
  visitsNeeded?: number | null
  counts?: LoyaltyCounts
  rewards: (Omit<LoyaltyReward, 'key' | 'price' | 'swapTitle'> & { key?: string | null; price?: number | null; swapTitle?: string | null })[]
  rewardDays?: number
  blackoutDays?: string[]
  look?: LoyaltyLook
}

export interface LoyaltyQuoteProgram {
  kind: LoyaltyProgramKind
  visitsNeeded: number | null
  /** Before the 3 to 12 limit. "This would take 15." */
  visitsWanted: number | null
  rewards: { title: string; worthMinor: number; price: number | null; visits: number | null }[]
  freeVisitPoints: number | null
  /** What one free visit adds on top of backBps, at most. 0 on a visits program. */
  freeVisitCostMinor: number
  /** One day never earns more than this. */
  dayCapPoints: number | null
  backBps: number
  /** What one filled round, or the dearest reward, costs. */
  costMinor: number
  /** "A regular gets there in about 3 months". Null with no events to go by. */
  months: number | null
  tooFar: boolean
}

export interface LoyaltyQuote {
  currency: LoyaltyCurrency
  stepMinor: number
  givebackBps: number
  shareBps: number
  usualSpendMinor: number
  usualSpendFrom: 'orders' | 'typed' | 'free'
  programs: LoyaltyQuoteProgram[]
  /** The whole card now and after this, counted like totalBackBps. Both can be above 3000 with nothing blocked. */
  beforeBps: number
  totalBps: number
  warn: boolean
  blocked: 'over_thirty' | 'too_far' | null
}

export interface LoyaltySaved {
  program: LoyaltyHostProgram
  /** Ready-made lines: "8 visits instead of 6". */
  better: string[]
  worse: string[]
  /** The first day of the worse part. Null for visits: only new rounds get it. */
  worseStartsOn: string | null
  people: number
  quote: LoyaltyQuote
  /** False when you asked for a preview. */
  saved: boolean
}

export type LoyaltyStageAction = 'start' | 'head_start' | 'stop' | 'resume' | 'close' | 'cancel_close' | 'delete'
export interface LoyaltyStaged {
  /** Null after a delete. */
  program: LoyaltyHostProgram | null
  preview: {
    people: number
    lastEarnOn: string | null
    lastUseOn: string | null
    rewardsReady: number
    couldFill: number
    mostCostMinor: number
    headStartPeople: number
  }
  saved: boolean
}

export interface LoyaltyPerson {
  holderId: string
  name: string
  photoUrl: string | null
  visits: number
  firstVisitOn: string | null
  lastVisitOn: string | null
  /** Visits rewards they could use now: 0 while one is held, on a day off and while the host is paused. */
  rewardsReady: number
  /** `have` is everything they have, held points too: the number the guest sees. */
  programs: { programId: string; kind: LoyaltyProgramKind; round: number; have: number; need: number }[]
}
export interface LoyaltyPersonDetail extends LoyaltyPerson {
  history: { on: string; title: string; how: LoyaltyGuestVisit['how']; stamp: boolean; points: number; by: string | null; reason: string | null }[]
  /** `canUse`, `reason` and `nextOn` mean the same as on the guest's own card: what a tap on Use would do now. */
  rewards: ({ rewardId: string; title: string; state: LoyaltyRewardState; canUse?: boolean; usedOn: string | null; usedAt: string | null; endsOn: string; expiresAt: string } & LoyaltyWhenUsable)[]
}
export interface LoyaltyPeople {
  people: LoyaltyPerson[]
  /** Send back as p_after for the next 50. Null on the last page. */
  next: string | null
  person: LoyaltyPersonDetail | null
}

/** Why a tick would add nothing. A server can add more: show anything new as 'does_not_count'. */
export type LoyaltyWhyNot =
  /** No Mingla account: nothing can land yet. */
  | 'no_account'
  /** The person asking: nobody ticks their own ticket. */
  | 'own'
  /** The event hasn't started and they are not in. */
  | 'not_yet'
  /** On the host's team, or Mingla's. */
  | 'team'
  /** The visit is from before the program started. */
  | 'before_start'
  /** Anything else. */
  | 'does_not_count'

export interface LoyaltyAttendance {
  eventId: string
  title: string
  on: string
  /** The host is paused, so nobody can be ticked. Missing from a server that can't say yet. */
  paused?: boolean
  /** The last day to tick people. Show this one; `closesAt` is the end of it. */
  closesOn: string
  closesAt: string
  guests: {
    /** 'ticket:<id>', 'rsvp:<id>' or 'guest:<id>' */
    ref: string
    name: string
    checkedIn: boolean
    stamped: boolean
    /** False for someone with no Mingla account: nothing can land yet. */
    canStamp: boolean
    /** Null when `canStamp` or `stamped` is true. An older server leaves it out. */
    whyNot?: LoyaltyWhyNot | null
  }[]
  /** Stamps added by this call. */
  added: number
}

export interface LoyaltyRequest {
  requestId: string
  visitOn: string
  words: string | null
  answer: 'added' | 'not_found' | null
  /** Only with 'not_found', and only when nobody refused it: the program ended before anyone answered. */
  endedByClosing?: boolean
  askedAt: string
  /** Hosts only. */
  name: string | null
}

// ── Door ───────────────────────────────────────────────────────────────────

export interface LoyaltyDoorCard {
  /**
   * nothing: hide it. no_account: no Mingla account on this ticket.
   * own: this is you, so you can't give it. reward: something is ready.
   */
  state: 'nothing' | 'no_account' | 'own' | 'stamp' | 'reward' | 'working'
  name: string | null
  /** "Stamp 4 of 6", "+25 points, 210 in all" */
  lines: string[]
  /** `have` is everything they have, held points too. */
  programs: { programId: string; kind: LoyaltyProgramKind; added: number; have: number; need: number }[]
  rewards: {
    rewardId: string
    title: string
    state: 'ready' | 'held' | 'used'
    checkId: boolean
    swapTitle: string | null
    /** Its last day, on the host's calendar. */
    endsOn: string
    expiresAt: string
    heldUntil: string | null
    canGive: boolean
    /** Set for 10 minutes after Given. */
    canUndo: boolean
    whyNot: LoyaltyRefusalCode | null
  }[]
  now: string
}

// ── Calls ──────────────────────────────────────────────────────────────────

/** supabase.rpc(name, args). Args are listed exactly as the database names them. */
export interface LoyaltyCalls {
  my_loyalty_cards: { args: Record<string, never>; answer: LoyaltyAnswer<MyLoyaltyCards> }
  loyalty_card: { args: { p_card_id: string }; answer: LoyaltyAnswer<{ card: LoyaltyGuestCard }> }
  loyalty_offer: { args: { p_brand_id: string; p_event_id?: string | null }; answer: LoyaltyAnswer<{ offer: LoyaltyOffer | null }> }
  loyalty_host_card: { args: { p_brand_id: string }; answer: LoyaltyAnswer<{ card: LoyaltyHostCard }> }
  loyalty_quote: { args: { p_brand_id: string; p_programs: LoyaltyProgramDraft[] }; answer: LoyaltyAnswer<{ quote: LoyaltyQuote }> }
  loyalty_program_save: {
    args: { p_brand_id: string; p_program: LoyaltyProgramDraft; p_expected?: number | null; p_preview?: boolean }
    answer: LoyaltyAnswer<LoyaltySaved>
  }
  /**
   * start, resume and cancel_close can answer over_thirty. start can also answer
   * not_free (it was set up as free and people have paid since) or too_far (what
   * people spend has dropped, so the first points reward is out of reach). The
   * program has to be edited before it can start.
   */
  loyalty_program_stage: {
    args: { p_program_id: string; p_action: LoyaltyStageAction; p_expected?: number | null; p_preview?: boolean }
    answer: LoyaltyAnswer<LoyaltyStaged>
  }
  loyalty_people: {
    args: { p_brand_id: string; p_after?: string | null; p_search?: string | null; p_holder_id?: string | null }
    answer: LoyaltyAnswer<LoyaltyPeople>
  }
  loyalty_entry_by_hand: {
    args: { p_holder_id: string; p_action: 'add' | 'remove'; p_on: string; p_reason: string }
    answer: LoyaltyAnswer<{ person: LoyaltyPersonDetail }>
  }
  /** Leave p_refs out to read the list. Send refs to add their stamps. */
  loyalty_attendance: { args: { p_event_id: string; p_refs?: string[] | null }; answer: LoyaltyAnswer<{ attendance: LoyaltyAttendance }> }
  /**
   * ask: p_card_id, p_on, p_words. answer: p_request_id, p_answer.
   * list: p_brand_id (hosts). Every one answers with a list.
   */
  loyalty_request: {
    args: {
      p_action: 'ask' | 'answer' | 'list'
      p_card_id?: string | null
      p_on?: string | null
      p_words?: string | null
      p_request_id?: string | null
      p_answer?: 'added' | 'not_found' | null
      p_brand_id?: string | null
    }
    answer: LoyaltyAnswer<{ requests: LoyaltyRequest[] }>
  }
  /** p_ref: 'ticket:<id>', 'rsvp:<id>', 'guest:<id>', 'order:<id>', or a roster row's own ref ('person:<id>'). */
  loyalty_door_card: { args: { p_event_id: string; p_ref: string }; answer: LoyaltyAnswer<{ door: LoyaltyDoorCard }> }
  /** p_reward_id for a ready reward. p_program_id and p_reward_key for one bought with points. */
  loyalty_reward_use: {
    args: { p_reward_id?: string | null; p_program_id?: string | null; p_reward_key?: string | null }
    answer: LoyaltyAnswer<{ reward: LoyaltyGuestReward; now: string }>
  }
  loyalty_reward_give: {
    args: { p_event_id: string; p_reward_id: string; p_action: 'given' | 'cant' | 'undo'; p_reason?: string | null }
    answer: LoyaltyAnswer<{ door: LoyaltyDoorCard }>
  }
  loyalty_reward_missing: { args: { p_reward_id: string }; answer: LoyaltyAnswer<{ reward: LoyaltyGuestReward; now: string }> }
  loyalty_admin: {
    args: {
      p_action: 'look_up' | 'switch' | 'stop_new_people' | 'resume' | 'stop_clock' | 'start_clock' | 'add_visit' | 'remove_visit' | 'uphold_missing'
      p_reason: string
      p_brand_id?: string | null
      p_args?: { phase?: 'dark' | 'pilot' | 'ga'; programId?: string; holderId?: string; rewardId?: string; on?: string
        /** look_up only: part of a guest's name, at least 2 letters. */
        search?: string }
    }
    answer: LoyaltyAnswer<LoyaltyAdminAnswer>
  }
}

/** Everything the database can raise with Mingla. */
export const LOYALTY_ALERT_KINDS = [
  'refusals',
  'missing_reward',
  'stuck_note',
  'owed_nothing_on',
  'balance_differs',
  'earned_differs',
  'stamp_differs',
  'stamp_without_check_in',
  'check_in_without_answer',
  /** A ticket was paid for, or a later part of it was, and the points never came. */
  'payment_not_counted',
  'refund_not_taken_back',
  'care_failed',
  'nightly_failed',
  'message_failed',
  /** Messages that are due have waited over an hour. */
  'message_waiting',
] as const
export type LoyaltyAlertKind = (typeof LOYALTY_ALERT_KINDS)[number]

export interface LoyaltyAdminAnswer {
  brandId: string
  phase: 'dark' | 'pilot' | 'ga' | null
  flagOn: boolean
  clockStoppedSince: string | null
  card: LoyaltyHostCard | null
  /** Newest first, last 30 days. */
  refused: { rewardId: string; title: string; kind: 'refused' | 'lapsed' | 'missing'; at: string; note: string | null }[]
  /** An unknown kind can arrive from a newer database. */
  alerts: { kind: LoyaltyAlertKind | (string & {}); about: string; at: string }[]
  queue: { waiting: number; stuck: number }
  /** Only after a search: up to 20 guests on this brand's card, latest visit first. Null otherwise. */
  people?: { holderId: string; name: string; lastVisitOn: string | null; visits: number }[] | null
}
