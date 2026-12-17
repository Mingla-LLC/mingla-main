/**
 * #4928 S3 — the words on the host's Unfinished tile, page and person sheet (design §3, spec §4.5).
 * Pure functions, so every label is tested without rendering. Nothing here reads contact details:
 * the host sees names, carts and where people stopped; Mingla sends (D6-B).
 */
import { formatCurrency } from "../../utils/currency";
import type {
  ReachMethod,
  UnfinishedPerson,
  UnfinishedStep,
  UnfinishedTimelineItem,
} from "../../services/unfinishedHostService";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const NAME_NOT_GIVEN = "Name not given";
export const CONTACT_HIDDEN = "Hidden · Mingla sends";

export const personName = (person: Pick<UnfinishedPerson, "name">): string =>
  person.name ?? NAME_NOT_GIVEN;

export const personInitials = (person: Pick<UnfinishedPerson, "name">): string => {
  if (person.name === null) return "+";
  const parts = person.name.split(/\s+/).filter((p) => p.length > 0);
  if (parts.length === 0) return "+";
  const first = parts[0]?.[0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : (parts[0]?.[1] ?? "");
  return `${first}${last}`.toUpperCase();
};

export const stepLabel = (step: UnfinishedStep): string =>
  step === "payment" ? "Payment" : "Your details";

/** "1 × VIP seat" or "1 × VIP seat, 2 × General". */
export const cartSummary = (lines: UnfinishedPerson["cartLines"]): string =>
  lines.length === 0 ? "Tickets" : lines.map((l) => `${l.qty} × ${l.label}`).join(", ");

export const moneyMinor = (minor: number, currency: string | null): string =>
  formatCurrency(minor, currency ?? "", true);

/** "just now", "40 min ago", "3 h ago", "yesterday", "4 days ago". */
export const agoLabel = (iso: string, nowMs: number): string => {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "a while ago";
  const delta = Math.max(0, nowMs - then);
  if (delta < MINUTE) return "just now";
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)} min ago`;
  if (delta < DAY) return `${Math.floor(delta / HOUR)} h ago`;
  if (delta < 2 * DAY) return "yesterday";
  return `${Math.floor(delta / DAY)} days ago`;
};

/** "in 20 min", "in 3 h", "in 2 days"; "now" once it is due. */
export const inLabel = (iso: string, nowMs: number): string => {
  const at = new Date(iso).getTime();
  if (!Number.isFinite(at)) return "soon";
  const delta = at - nowMs;
  if (delta < MINUTE) return "now";
  if (delta < HOUR) return `in ${Math.ceil(delta / MINUTE)} min`;
  if (delta < DAY) return `in ${Math.round(delta / HOUR)} h`;
  const days = Math.round(delta / DAY);
  return `in ${days} ${days === 1 ? "day" : "days"}`;
};

/** List row subline: "1 × VIP seat · left 40 min ago, at Your details". */
export const rowSubline = (person: UnfinishedPerson, nowMs: number): string =>
  `${cartSummary(person.cartLines)} · left ${agoLabel(person.leftAt, nowMs)}, at ${stepLabel(person.step)}`;

/** Sheet line under the name: "Left 40 min ago, at Your details". */
export const leftLine = (person: UnfinishedPerson, nowMs: number): string =>
  `Left ${agoLabel(person.leftAt, nowMs)}, at ${stepLabel(person.step)}`;

const methodWord = (method: ReachMethod): string => (method === "sms" ? "SMS" : method);

/** "Push, email, SMS" or "Nobody can reach them". */
export const reachableLine = (methods: readonly ReachMethod[]): string => {
  if (methods.length === 0) return "No way to reach them";
  const words = methods.map(methodWord);
  const first = words[0] ?? "";
  return [first.charAt(0).toUpperCase() + first.slice(1), ...words.slice(1)].join(", ");
};

export type ChipTone = "neutral" | "warn";

/**
 * The list chip (design §3): Reminders stopped · Unsubscribed · Reachable by SMS only ·
 * Reminder 1 in 20 min · Reminder 2 sent · Waiting.
 */
export const statusChip = (person: UnfinishedPerson, nowMs: number): { label: string; tone: ChipTone } => {
  if (person.status === "stopped") return { label: "Reminders stopped", tone: "neutral" };
  if (person.status === "unsubscribed") return { label: "Unsubscribed", tone: "neutral" };
  if (!person.reachableBy.includes("email")) {
    if (person.reachableBy.length === 0) return { label: "No way to reach them", tone: "neutral" };
    const words = person.reachableBy.map(methodWord).join(" and ");
    return { label: `Reachable by ${words} only`, tone: "neutral" };
  }
  if (person.nextReminder !== null) {
    const n = person.nextReminder.kind === "reminder_1" ? 1 : 2;
    const when = inLabel(person.nextReminder.dueAt, nowMs);
    return { label: when === "now" ? `Reminder ${n} due now` : `Reminder ${n} ${when}`, tone: "neutral" };
  }
  if (person.lastReminder !== null) {
    return { label: `Reminder ${person.lastReminder.kind === "reminder_1" ? 1 : 2} sent`, tone: "warn" };
  }
  return { label: "Waiting", tone: "neutral" };
};

export const timelineLabel = (item: UnfinishedTimelineItem): string => {
  switch (item.kind) {
    case "started":
      return "Started checkout";
    case "left":
      return `Stopped on ${stepLabel(item.step)}`;
    case "reminder_1":
      return item.state === "sent" ? "Reminder 1 sent" : "Reminder 1 (due)";
    case "reminder_2":
      return item.state === "sent" ? "Reminder 2 sent" : "Reminder 2 (due)";
    case "messaged":
      return "Messaged";
    case "reminders_stopped":
      return "Reminders stopped";
    case "unsubscribed":
      return "Unsubscribed";
    default: {
      const never: never = item;
      return String(never);
    }
  }
};

const clock = (d: Date): string => {
  const h = d.getHours();
  const m = d.getMinutes();
  return `${h % 12 === 0 ? 12 : h % 12}:${m < 10 ? `0${m}` : m} ${h < 12 ? "am" : "pm"}`;
};
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayStart = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Timeline time in the host's own clock: "6:02 pm", "Tomorrow 6:05 pm", "Mon 14 Dec 6:02 pm". */
export const timelineTime = (iso: string, nowMs: number): string => {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  const days = Math.round((dayStart(d) - dayStart(new Date(nowMs))) / DAY);
  if (days === 0) return clock(d);
  if (days === 1) return `Tomorrow ${clock(d)}`;
  if (days === -1) return `Yesterday ${clock(d)}`;
  return `${DAY_NAMES[d.getDay()]} ${d.getDate()} ${MONTH_NAMES[d.getMonth()]} ${clock(d)}`;
};

// #4928 S4 — the page bottom's Message all (design §3).
/** Page bottom: "Message all {n}" where n is the people who can be reached (design). */
export const messageAllLabel = (reachable: number): string => `Message all ${reachable}`;

/** Page bottom subline: the k unsubscribed are named only when k > 0 (design). */
export const messageAllNote = (unsubscribed: number): string =>
  unsubscribed > 0
    ? `Only people still waiting. ${unsubscribed} unsubscribed ${unsubscribed === 1 ? "is" : "are"} left out.`
    : "Only people still waiting.";
