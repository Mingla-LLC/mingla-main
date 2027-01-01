// #5022 — words and rules for the Loyalty panel. Pure, so they can be tested.

export const LOYALTY_PHASES = [
  { value: "dark", label: "Off", help: "Nobody sees loyalty for this brand. Rewards already earned still work." },
  { value: "pilot", label: "Pilot", help: "This brand can run programs. Only brands you pick are in the pilot." },
  { value: "ga", label: "On", help: "This brand has loyalty for good." },
];

/** No row yet means the brand has never been switched on. */
export const phaseWords = (phase) => LOYALTY_PHASES.find((row) => row.value === (phase ?? "dark"))?.label ?? "Off";

/** Partners may look. Only owners and admins may change anything. The server checks this too. */
export const mayChangeLoyalty = (access) =>
  access?.status === "active" && (access.role === "owner" || access.role === "admin");

const STAGE = { draft: "Not started", live: "Live", stopped: "No new people", closing: "Closing", closed: "Closed" };
export const stageWords = (stage) => STAGE[stage] ?? stage;
export const kindWords = (kind) => (kind === "points" ? "Points" : "Visits");

export const count = (n, one, many) => `${Number(n || 0).toLocaleString("en-US")} ${Number(n) === 1 ? one : many}`;

const REFUSED = {
  refused: "Refused at the door",
  lapsed: "Shown, but never given",
  missing: "Guest says they never got it",
};
export const refusedWords = (kind) => REFUSED[kind] ?? kind;

/** Which changes make sense for what's on screen. */
export function loyaltyActions(brand) {
  const programs = brand?.card?.programs ?? [];
  const has = (test) => programs.some(test);
  const hasCard = Boolean(brand?.card);
  return {
    stopNewPeople: has((p) => p.stage === "live" || (p.stage === "stopped" && p.stoppedBy !== "mingla")),
    resume: has((p) => p.stage === "stopped" && (p.stoppedBy === "mingla" || p.stoppedBy === "refusals")),
    stopClock: hasCard && !brand.clockStoppedSince,
    startClock: hasCard && Boolean(brand.clockStoppedSince),
    visits: hasCard,
  };
}

export const ACTION_WORDS = {
  switch: {
    title: "Change who has loyalty",
    confirm: "Change it",
    done: "Changed.",
  },
  stop_new_people: {
    title: "Stop new people",
    body: "Nobody new can join this brand's programs, and the host can't start them again. People already collecting carry on.",
    confirm: "Stop new people",
    done: "New people are stopped.",
    danger: true,
  },
  resume: {
    title: "Let new people in again",
    body: "Programs paused by Mingla or by refused rewards take new people again.",
    confirm: "Let new people in",
    done: "New people can join again.",
  },
  stop_clock: {
    title: "Stop the clock",
    body: "Nothing can be used while the clock is stopped, and no reward runs out of time. The lost days are added back when you start it again.",
    confirm: "Stop the clock",
    done: "The clock is stopped.",
    danger: true,
  },
  start_clock: {
    title: "Start the clock",
    body: "Rewards can be used again. Every end date moves by the days that were lost.",
    confirm: "Start the clock",
    done: "The clock is running.",
  },
  add_visit: {
    title: "Add a visit",
    body: "The guest gets the stamp or points for that day.",
    confirm: "Add the visit",
    done: "Visit added.",
  },
  remove_visit: {
    title: "Take a visit off",
    body: "What that day earned comes off the guest's card.",
    confirm: "Take it off",
    done: "Visit taken off.",
    danger: true,
  },
  uphold_missing: {
    title: "Give the reward back",
    body: "The guest was right. Their reward, or the points they used, goes back on their card and they are told.",
    confirm: "Give it back",
    done: "The reward is back on their card.",
  },
};

/** The server looks for 2 letters or more, and writes every search down. */
export const readGuestSearch = (text) => {
  const search = String(text ?? "").trim();
  return search.length < 2 ? null : search;
};

/** Enough to pick the right one of two guests with the same name. */
export const guestWords = ({ visits, lastVisitOn }) => {
  const day = lastVisitOn
    ? new Date(`${lastVisitOn}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
    : null;
  return `${count(visits, "visit", "visits")}${day ? `, last on ${day}` : ""}`;
};

/** What a visit change sends. Throws what's still missing. */
export function visitArgs(guest, on) {
  if (!guest?.holderId) throw new Error("Find the guest and pick them first.");
  if (!on) throw new Error("Choose the day.");
  return { holderId: guest.holderId, on };
}

const ALERTS = {
  refusals: "New people were paused because rewards kept being refused",
  missing_reward: "A guest says they never got their reward",
  stuck_note: "A check-in couldn't be counted after 5 tries",
  owed_nothing_on: "People are owed rewards, but this brand has nothing coming up",
  balance_differs: "A guest's total doesn't match their history",
  earned_differs: "What a guest earned doesn't match their visits",
  stamp_differs: "A stamp doesn't match the visit it came from",
  stamp_without_check_in: "There is a stamp with no check-in behind it",
  check_in_without_answer: "A check-in was never looked at",
  payment_not_counted: "A guest paid, but it never reached their card",
  refund_not_taken_back: "A refund didn't take its points back",
  care_failed: "The nightly check failed for this brand",
  nightly_failed: "The nightly check failed",
  message_failed: "Some loyalty messages didn't go out",
  message_waiting: "Loyalty messages have been waiting for over an hour",
};
/** What an alert means and what to do, when its line doesn't say enough. */
const ALERT_HELP = {
  payment_not_counted:
    "The money for a ticket came in more than a day ago, often a later part of the price, and the points or stamp for it didn't follow. Mingla looks again every day. If this keeps coming back, tell engineering.",
};
export const alertHelp = (kind) => (Object.hasOwn(ALERT_HELP, kind) ? ALERT_HELP[kind] : null);

/** Alerts come with a code. A new one still reads as words. */
export const alertWords = (kind) =>
  Object.hasOwn(ALERTS, kind) ? ALERTS[kind] : `Something to look at: ${String(kind).replace(/_/g, " ")}`;
