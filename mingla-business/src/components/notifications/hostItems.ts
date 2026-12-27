/**
 * #4931 — which rows the Host list shows, in which group, and what stacks.
 * Pure: no React, no client.
 */
import type { BusinessNotification } from "../../hooks/useBusinessNotifications";

type Row = BusinessNotification;

/** Disputes, bank and payment problems, approvals and requests: the host has to act. */
export const NEEDS_YOU_KINDS: ReadonlySet<string> = new Set([
  "business.dispute_opened",
  "business.dispute_action_needed",
  "business.payout_failed",
  "business.payout_waiting_for_bank",
  "business.payouts_paused",
  "business.installment_at_risk",
  "business.door_tap_not_completed",
  "business.venue_till_paid_late",
  "business.venue_till_tap_not_completed",
  "stripe.payout_failed",
  "stripe.bank_verification_failed",
  "stripe.account_deauthorized",
  "stripe.payout_release_blocked_kyc",
  "stripe.kyc_stall_reminder",
  "stripe.deadline_warning_7d",
  "stripe.deadline_warning_3d",
  "stripe.deadline_warning_1d",
  "business.rsvp_approval_requested",
  "business.stay_request_received",
  "business.stay_reconciliation_attention",
  "business.site_admin_requested",
  "business.brand_invite_pending",
  "business.gig.counter",
  "business.gig.dispute",
  "business.gig.posts_submitted",
  "business.gig.script_ready",
  "business.gig.video_ready",
]);

/** Of those, the ones the server has no record to tell by: these go by whether they were read. */
const UNTOLD_KINDS: ReadonlySet<string> = new Set(["business.door_tap_not_completed", "business.site_admin_requested"]);

export type GroupKey = "needs" | "today" | "yesterday" | "week" | "earlier";
export const GROUP_LABEL: Record<GroupKey, string> = {
  needs: "Needs you",
  today: "Today",
  yesterday: "Yesterday",
  week: "This week",
  earlier: "Earlier",
};

export interface HostItem {
  /** Stays the same when a new row joins, so an open item stays open. */
  id: string;
  kind: "row" | "stack" | "news" | "team";
  /** The newest row: its picture, time and place. */
  row: Row;
  rows: readonly Row[];
  title: string;
  line: string | null;
  unread: boolean;
  /** In the "Needs you" group, or not known to be dealt with: its button shows while the row is closed. */
  needsYou?: boolean;
}

export interface HostSection {
  key: GroupKey;
  items: HostItem[];
}

function startOfDay(at: Date): number {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
}

export function groupOf(iso: string, now: Date): GroupKey {
  const at = new Date(iso).getTime();
  const daysAgo = (days: number): number =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - days).getTime();
  if (at >= daysAgo(0)) return "today";
  if (at >= daysAgo(1)) return "yesterday";
  return at >= daysAgo(7) ? "week" : "earlier";
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** Text on the closed row under the title: the short line, or the message when it is just as short. */
export function shortLine(row: Row): string | null {
  const line = text(row.short_line) || (text(row.body).length <= 32 ? text(row.body) : "");
  return line === "" || line === text(row.title) ? null : line;
}

/** Repeats of these, for one event on one day, become one row. */
const STACKS: Record<string, (count: number) => string> = {
  "business.order_paid": (n) => `${n} new sales`,
  "business.free_ticket_claimed": (n) => `${n} free tickets claimed`,
  "business.rsvp_new": (n) => `${n} new RSVPs`,
  "business.team_member_joined": (n) => `${n} new team members`,
};
const STACK_FROM = 3;

/** One row can already stand for several guests. */
const guestsIn = (row: Row): number => {
  const count = Number(row.data?.count);
  return Number.isInteger(count) && count > 1 ? count : 1;
};

function stackKey(row: Row): string | null {
  if (!Object.hasOwn(STACKS, row.type)) return null;
  const about = row.type === "business.team_member_joined"
    ? row.brand_id
    : text(row.data?.eventId) || text(row.data?.event_id);
  return about ? `stack:${row.type}:${about}:${startOfDay(new Date(row.created_at))}` : null;
}

const oneRow = (row: Row): HostItem => ({
  id: row.id,
  kind: "row",
  row,
  rows: [row],
  title: row.title,
  line: shortLine(row),
  unread: row.read_at === null,
});

/** What the "From Mingla" and "Mingla team" rows say while closed. */
function groupItem(kind: "news" | "team", rows: readonly Row[]): HostItem {
  const [newest] = rows;
  return {
    id: kind,
    kind,
    row: newest,
    rows,
    title: kind === "news" ? "From Mingla" : "Mingla team",
    line: rows.length > 1 ? `${newest.title}, and ${rows.length - 1} more` : newest.title,
    unread: false,
  };
}

/** Row ids: still waiting for the host, and dealt with before it was read. In neither: the server cannot tell. */
export interface Waiting {
  /** False while the server has not answered this person even once. Then the two lists say nothing. */
  known: boolean;
  open: ReadonlySet<string>;
  done: ReadonlySet<string>;
}

/** It may still wait, and only the server can say. */
export const unsure = (row: Row, waiting: Waiting): boolean =>
  !waiting.known && NEEDS_YOU_KINDS.has(row.type) && !UNTOLD_KINDS.has(row.type);

export function buildSections(input: {
  rows: readonly Row[];
  news: readonly Row[];
  team: readonly Row[];
  /** What the server says of the thing behind a row. */
  waiting: Waiting;
  /** Rows it cannot tell about that were unread when this visit began: opening one does not move it. */
  kept: ReadonlySet<string>;
  brandName: string | null;
  brandId: string | null;
  now: Date;
}): HostSection[] {
  const { rows, waiting, kept, now } = input;
  // Read is not done: a row leaves when its thing is dealt with. Only where nothing can tell does reading it do.
  const needs = (row: Row): boolean =>
    NEEDS_YOU_KINDS.has(row.type) && !unsure(row, waiting) &&
    (waiting.open.has(row.id) || (!waiting.done.has(row.id) && (row.read_at === null || kept.has(row.id))));

  const repeats = new Map<string, Row[]>();
  for (const row of rows) {
    const key = stackKey(row);
    if (key) repeats.set(key, [...(repeats.get(key) ?? []), row]);
  }

  const items: HostItem[] = [];
  const stacked = new Set<string>();
  for (const row of rows) {
    if (needs(row)) continue;
    const key = stackKey(row);
    const same = key ? repeats.get(key) ?? [] : [];
    if (key === null || same.length < STACK_FROM) {
      items.push(unsure(row, waiting) ? { ...oneRow(row), needsYou: true } : oneRow(row));
    } else if (!stacked.has(key)) {
      stacked.add(key);
      const event = text(row.data?.eventTitle) || text(row.data?.event_title);
      const brand = row.brand_id !== null && row.brand_id === input.brandId ? text(input.brandName) : "";
      items.push({
        id: key,
        kind: "stack",
        row,
        rows: same,
        title: STACKS[row.type](same.reduce((sum, one) => sum + guestsIn(one), 0)),
        line: [event, brand].filter((part) => part !== "").join(", ") || shortLine(row),
        unread: same.some((one) => one.read_at === null),
      });
    }
  }
  if (input.news.length > 0) items.push(groupItem("news", input.news));
  if (input.team.length > 0) items.push(groupItem("team", input.team));
  items.sort((a, b) => Date.parse(b.row.created_at) - Date.parse(a.row.created_at));

  const sections: HostSection[] = [{ key: "needs", items: rows.filter(needs).map((row) => ({ ...oneRow(row), needsYou: true })) }];
  for (const key of ["today", "yesterday", "week", "earlier"] as const) {
    sections.push({ key, items: items.filter((item) => groupOf(item.row.created_at, now) === key) });
  }
  return sections.filter((section) => section.items.length > 0);
}

export function timeAgo(iso: string, now: Date): string {
  const minutes = Math.floor((now.getTime() - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`;
  if (minutes < 60 * 24 * 7) return `${Math.floor(minutes / (60 * 24))}d`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
