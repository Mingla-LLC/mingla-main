import type { LoyaltyCalls, LoyaltyDeal, LoyaltyHoldEnd, LoyaltyHostCard, LoyaltyHostProgram, LoyaltyPersonDetail, LoyaltyQuote, LoyaltyDoorCard, LoyaltyGuestReward } from './index.ts'

/** One happy answer per call. Demo brands only. */
type Happy<A> = Extract<A, { ok: true }>
export type LoyaltyExamples = { [K in keyof LoyaltyCalls]: Happy<LoyaltyCalls[K]['answer']> }

const id = (n: number): string => `50220000-0000-4000-8000-${String(n).padStart(12, '0')}`
const BRAND = id(1)
const CARD = id(2)
const VISITS = id(3)
const POINTS = id(4)
const REWARD = id(5)
const HOLDER = id(6)
const EVENT = id(7)
const look = { photoUrl: null, color: '#12100E' }
const everything = { all: true, eventIds: [], ticketTypeIds: [] }

const visitsDeal: LoyaltyDeal = {
  kind: 'visits', counts: everything, visitsNeeded: 6, stepMinor: null, freeVisitPoints: null,
  rewards: [{ key: 'r1', kind: 'item', title: 'A free cocktail', worthMinor: 1400, price: null, checkId: true, swapTitle: 'A free soft drink and snack' }],
  rewardDays: 60, blackoutDays: ['2026-12-31'],
}
const pointsDeal: LoyaltyDeal = {
  kind: 'points', counts: everything, visitsNeeded: null, stepMinor: 100, freeVisitPoints: 20,
  rewards: [{ key: 'r1', kind: 'money_off', title: '$10 off', worthMinor: 1000, price: 200, checkId: false, swapTitle: null }],
  rewardDays: 60, blackoutDays: [],
}
const pointsLater: LoyaltyDeal = { ...pointsDeal, freeVisitPoints: 25, rewards: [{ ...pointsDeal.rewards[0], price: 250 }] }

const visitsProgram: LoyaltyHostProgram = {
  programId: VISITS, kind: 'visits', stage: 'live', lockVersion: 3, givebackBps: 1000, usualSpendMinor: 4800, backBps: 486,
  deal: visitsDeal, change: null, stoppedBy: null, people: 148, cameBackThisMonth: 61, oneVisitAway: 8, rewardsOwed: 9,
  owedWorthMinor: 12600, lastEarnOn: null, lastUseOn: null, canDelete: false,
}
const pointsProgram: LoyaltyHostProgram = {
  programId: POINTS, kind: 'points', stage: 'live', lockVersion: 5, givebackBps: 1000, usualSpendMinor: 4800, backBps: 500,
  deal: pointsDeal, change: { startsOn: '2027-03-25', deal: pointsLater }, stoppedBy: null, people: 96, cameBackThisMonth: 40,
  oneVisitAway: 5, rewardsOwed: 0, owedWorthMinor: 0, lastEarnOn: null, lastUseOn: null, canDelete: false,
}
const hostCard: LoyaltyHostCard = {
  cardId: CARD, brandId: BRAND, brandName: 'Lantern Room', currency: 'USD', stepMinor: 100, look, on: true, paused: false,
  can: { edit: true, fix: true, see: true }, people: 210, rewardsOwed: 9, owedWorthMinor: 12600, rewardsGiven: 31,
  headStartPeople: 0, headStart: { people: 44, given: 25, done: false, askedAt: '2026-12-16T19:00:00.000Z' }, openRequests: 2, whoCame: [{ eventId: EVENT, title: 'Wine tasting', on: '2026-12-14', waiting: 24 }],
  usualSpend: { minor: 4800, checkIns: 212, enough: true }, eventsPerMonth: 4, totalBackBps: 986,
  programs: [visitsProgram, pointsProgram],
}
const quote: LoyaltyQuote = {
  currency: 'USD', stepMinor: 100, givebackBps: 1000, shareBps: 500, usualSpendMinor: 4800, usualSpendFrom: 'orders',
  programs: [
    { kind: 'visits', visitsNeeded: 6, visitsWanted: 6, rewards: [{ title: 'A free cocktail', worthMinor: 1400, price: null, visits: 6 }],
      freeVisitPoints: null, freeVisitCostMinor: 0, dayCapPoints: null, backBps: 486, costMinor: 1400, months: 2, tooFar: false },
    { kind: 'points', visitsNeeded: null, visitsWanted: null, rewards: [{ title: '$10 off', worthMinor: 1000, price: 200, visits: 5 }],
      freeVisitPoints: 20, freeVisitCostMinor: 100, dayCapPoints: 200, backBps: 500, costMinor: 1000, months: 2, tooFar: false },
  ],
  beforeBps: 0, totalBps: 986, warn: false, blocked: null,
}
const person: LoyaltyPersonDetail = {
  holderId: HOLDER, name: 'Ada Okafor', photoUrl: null, visits: 9, firstVisitOn: '2026-03-04', lastVisitOn: '2026-12-14', rewardsReady: 0,
  programs: [{ programId: VISITS, kind: 'visits', round: 2, have: 3, need: 6 }],
  history: [{ on: '2026-12-14', title: 'Wine tasting', how: 'hand', stamp: true, points: 0, by: 'Kemi Adeyemi', reason: 'Scanner was down' }],
  rewards: [{ rewardId: REWARD, title: 'A free cocktail', state: 'used', canUse: false, reason: null, nextOn: null, usedOn: '2026-11-20', usedAt: '2026-11-21T02:10:00Z', endsOn: '2027-01-10', expiresAt: '2027-01-11T04:59:59.999Z' }],
}
const reward: LoyaltyGuestReward = {
  rewardId: REWARD, programId: POINTS, title: '$10 off', worthMinor: 1000, state: 'held', canUse: false, reason: null, nextOn: null, checkId: false, swapTitle: null, pointsPrice: 200,
  endsOn: '2027-02-20', expiresAt: '2027-02-21T04:59:59.999Z', heldUntil: '2026-12-24T21:10:00Z', usedOn: null, usedAt: null, canSayMissing: false, lastHold: null,
}
const given = { rewardId: REWARD, title: '$10 off', ended: 'given', reason: null, at: '2026-12-14T21:10:00Z' } as const
const door: LoyaltyDoorCard = {
  state: 'reward', name: 'Ada O.', lines: ['Stamp 6 of 6'],
  programs: [{ programId: VISITS, kind: 'visits', added: 1, have: 6, need: 6 }],
  rewards: [{ rewardId: REWARD, title: 'A free cocktail', state: 'ready', checkId: true, swapTitle: 'A free soft drink and snack',
    endsOn: '2027-02-20', expiresAt: '2027-02-21T04:59:59.999Z', heldUntil: null, canGive: true, canUndo: false, whyNot: null }],
  now: '2026-12-24T21:00:00Z',
}
const request = { requestId: id(8), visitOn: '2026-12-09', words: 'I was with the Quiz night group', answer: null, askedAt: '2026-12-10T09:00:00Z', name: null }
const endedRequest = { ...request, requestId: id(14), visitOn: '2026-12-02', words: null, answer: 'not_found', endedByClosing: true } as const

/** How a hold can end: handed over, and stopped because points were taken back. */
export const LOYALTY_HOLD_ENDS: LoyaltyHoldEnd[] = [given, { rewardId: id(15), title: '$10 off', ended: 'ran_out', reason: 'points_taken_back', at: '2026-12-24T21:04:00Z' }]

export const LOYALTY_EXAMPLES: LoyaltyExamples = {
  my_loyalty_cards: {
    ok: true, on: true, rewardsReady: 1,
    cards: [
      { cardId: id(9), brandId: id(10), brandName: 'Harmattan Club', look, state: 'ready', reason: null, nextOn: null, line: 'Ready to use', rewardTitle: '$10 off a ticket', rewardsReady: 1, toGo: null, toGoUnit: null, kind: 'points', have: 210, held: 0, need: 200 },
      { cardId: CARD, brandId: BRAND, brandName: 'Lantern Room', look, state: 'collecting', reason: null, nextOn: null, line: '3 visits to go', rewardTitle: 'A free cocktail', rewardsReady: 0, toGo: 3, toGoUnit: 'visits', kind: 'visits', have: 3, held: 0, need: 6 },
      { cardId: id(12), brandId: id(13), brandName: 'Harmattan Club', look, state: 'held', reason: null, nextOn: null, line: 'Show this at the door', rewardTitle: '$10 off a ticket', rewardsReady: 0, toGo: null, toGoUnit: null, kind: 'points', have: 210, held: 200, need: 200 },
      { cardId: id(16), brandId: id(17), brandName: 'Lantern Room', look, state: 'not_today', reason: 'blackout', nextOn: '2026-12-25', line: 'You can use it from Dec 25', rewardTitle: 'A free cocktail', rewardsReady: 0, toGo: null, toGoUnit: null, kind: 'visits', have: 0, held: 0, need: 6 },
    ],
  },
  loyalty_card: {
    ok: true,
    card: {
      cardId: CARD, brandId: BRAND, brandName: 'Lantern Room', look, currency: 'USD', state: 'ready', reason: null, nextOn: null, hostLeft: false, paused: false,
      programs: [
        { programId: VISITS, kind: 'visits', stage: 'live', have: 3, held: 0, need: 6, toGo: 3, round: 2, stampDays: ['2026-12-04', '2026-12-09', '2026-12-14'],
          deal: visitsDeal, change: null, canEarn: true, lastEarnOn: null, lastUseOn: null },
        { programId: POINTS, kind: 'points', stage: 'live', have: 210, held: 0, need: 200, toGo: 0, round: 1, stampDays: [],
          deal: pointsDeal, change: { startsOn: '2027-03-25', deal: pointsLater }, canEarn: true, lastEarnOn: null, lastUseOn: null },
      ],
      rewards: [{ ...reward, state: 'used', heldUntil: null, usedOn: '2026-12-14', usedAt: '2026-12-14T21:10:00Z', canSayMissing: true, lastHold: given }],
      pointsChoices: [{ programId: POINTS, rewardKey: 'r1', title: '$10 off', price: 200, checkId: false, canUse: true, reason: null, nextOn: null, shortBy: 0 }],
      visits: [{ on: '2026-12-14', title: 'Wine tasting', how: 'rsvp', stamp: true, points: 20 }],
      requests: [request, endedRequest], quietEndsOn: '2027-12-14', lastHold: given, now: '2026-12-24T21:00:00Z',
    },
  },
  loyalty_offer: {
    ok: true,
    offer: { brandId: BRAND, brandName: 'Lantern Room', line: 'A free cocktail on your 6th visit', programs: [visitsDeal, pointsDeal], counts: true, mine: { cardId: CARD, state: 'collecting', reason: null, nextOn: null, line: '3 of 6 visits', kind: 'visits', have: 3, held: 0, need: 6, rewardTitle: 'A free cocktail' } },
  },
  loyalty_host_card: { ok: true, card: hostCard },
  loyalty_quote: { ok: true, quote },
  loyalty_program_save: {
    ok: true, program: visitsProgram, better: ['Reward lasts 90 days instead of 60'], worse: ['8 visits instead of 6'], worseStartsOn: null, people: 148, quote, saved: false,
  },
  loyalty_program_stage: {
    ok: true, program: { ...visitsProgram, stage: 'closing', lastEarnOn: '2027-03-24', lastUseOn: '2027-06-22' },
    preview: { people: 148, lastEarnOn: '2027-03-24', lastUseOn: '2027-06-22', rewardsReady: 9, couldFill: 43, mostCostMinor: 72800, headStartPeople: 0 },
    saved: true,
  },
  loyalty_people: { ok: true, people: [{ holderId: HOLDER, name: 'Ada Okafor', photoUrl: null, visits: 9, firstVisitOn: '2026-03-04', lastVisitOn: '2026-12-14', rewardsReady: 0, programs: person.programs }], next: null, person },
  loyalty_entry_by_hand: { ok: true, person },
  loyalty_attendance: {
    ok: true,
    attendance: {
      eventId: EVENT, title: 'Wine tasting', on: '2026-12-14', closesOn: '2026-12-21', closesAt: '2026-12-22T04:59:59.999Z', added: 0, paused: false,
      guests: [{ ref: `rsvp:${id(11)}`, name: 'Ada Okafor', checkedIn: false, stamped: false, canStamp: true, whyNot: null }],
    },
  },
  loyalty_request: { ok: true, requests: [{ ...request, name: 'Ada Okafor' }] },
  loyalty_door_card: { ok: true, door },
  loyalty_reward_use: { ok: true, reward, now: '2026-12-24T21:00:00Z' },
  loyalty_reward_give: {
    ok: true, door: { ...door, rewards: [{ ...door.rewards[0], state: 'used', canGive: false, canUndo: true, whyNot: 'already_used' }] },
  },
  loyalty_reward_missing: { ok: true, reward: { ...reward, state: 'used', heldUntil: null, usedOn: '2026-12-22', usedAt: '2026-12-22T21:10:00Z', lastHold: { ...given, at: '2026-12-22T21:10:00Z' } }, now: '2026-12-24T21:00:00Z' },
  loyalty_admin: {
    ok: true, brandId: BRAND, phase: 'pilot', flagOn: true, clockStoppedSince: null, card: hostCard,
    refused: [{ rewardId: REWARD, title: 'A free cocktail', kind: 'refused', at: '2026-12-20T21:10:00Z', note: 'Bar closed early' }],
    alerts: [{ kind: 'refusals', about: VISITS, at: '2026-12-20T21:10:00Z' }], queue: { waiting: 0, stuck: 0 },
    people: [{ holderId: HOLDER, name: 'Ada Okafor', lastVisitOn: '2026-12-18', visits: 4 }],
  },
}
