// #4931 wave 3: the team's grouped Host notices (guest chat, RSVPs, free
// tickets) and the team's stay notices. The outbox row is written by
// `issue_4931_enqueue_host_spell` (or the stay trigger); this module owns the
// copy, the provider-safe push data and the push thread.
//
// Copy uses first names only: never a surname, phone or email.

import { type SaidWords, say } from "./push/words.ts";

// Structural twin of `RenderedMessage` in notifyTemplates.ts. Kept local so
// this module does not import notifyTemplates (and, through it, the SMS
// adapter and its provider secrets) into notify-message's env-scan closure.
type RenderedMessage = {
  push: { title: string; body: string; words?: SaidWords };
  email: { subject: string; body: string };
  sms: string;
};

/** Grouped by `issue_4931_enqueue_host_spell` (payload: count, names, latest). */
export const HOST_SPELL_CATEGORIES: ReadonlySet<string> = new Set([
  "business.brand_guest_message",
  "business.rsvp_new",
  "business.rsvp_approval_requested",
  "business.rsvp_cancelled",
  "business.free_ticket_claimed",
]);

/** The team's stay notices (one row per stay event and person). */
export const HOST_STAY_CATEGORIES: ReadonlySet<string> = new Set([
  "business.stay_request_received",
  "business.stay_reconciliation_attention",
  "business.stay_booking_confirmed",
]);

export function isHostSpellCategory(category: string): boolean {
  return HOST_SPELL_CATEGORIES.has(category) || HOST_STAY_CATEGORIES.has(category);
}

/** O3: the quiet time after each send, per category. */
export const HOST_SPELL_COOLDOWN: Readonly<Record<string, string>> = {
  "business.brand_guest_message": "5 minutes",
  "business.rsvp_approval_requested": "5 minutes",
  "business.rsvp_new": "10 minutes",
  "business.rsvp_cancelled": "10 minutes",
  "business.free_ticket_claimed": "10 minutes",
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function count(payload: Record<string, unknown>): number {
  const n = Number(payload.count);
  return Number.isSafeInteger(n) && n > 0 ? n : 1;
}

function firstNames(payload: Record<string, unknown>): string[] {
  const raw = Array.isArray(payload.names) ? payload.names : [];
  const out: string[] = [];
  for (const entry of raw) {
    // A stored name is already a first name; keep only its first word.
    const name = text(entry).split(/\s+/)[0] ?? "";
    if (name && !out.includes(name)) out.push(name);
    if (out.length === 3) break;
  }
  return out;
}

/** "Ana", "Ana and Bo", "Ana, Bo and Cy", "Ana, Bo and others". */
export function joinNames(names: readonly string[], total: number): string {
  if (names.length === 0) return total > 1 ? "Guests" : "A guest";
  if (total > names.length) return `${names.join(", ")} and others`;
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function latest(payload: Record<string, unknown>): Record<string, unknown> {
  const value = payload.latest;
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function rendered(title: string, body: string): RenderedMessage {
  return same({ title, body });
}
/** The email and the text keep the words that shipped; only the push can be reworded. */
function same(push: RenderedMessage["push"]): RenderedMessage {
  return { push, email: { subject: push.title, body: push.body }, sms: `Mingla: ${push.body}` };
}

export function renderHostSpellMessage(
  category: string,
  payload: Record<string, unknown>,
): RenderedMessage {
  const n = count(payload);
  const names = firstNames(payload);
  const who = joinNames(names, n);
  const event = text(payload.event_title) || "your event";
  switch (category) {
    case "business.brand_guest_message": {
      const brand = text(payload.brand_name);
      const title = brand ? `${brand} Guests` : "Guests";
      const last = latest(payload);
      const name = text(last.name).split(/\s+/)[0] || "A guest";
      const preview = text(last.preview) || "Sent a message";
      return rendered(
        title,
        n > 1 ? `${n} new messages from guests. Latest, ${name}: ${preview}` : `${name}: ${preview}`,
      );
    }
    case "business.rsvp_new":
      return same(
        n > 1
          ? say("business.rsvp_new", "many", { count: String(n), guests: who, event })
          : say("business.rsvp_new", "one", { guest: who, event }),
      );
    case "business.rsvp_approval_requested":
      return same(
        n > 1
          ? say("business.rsvp_approval_requested", "many", { count: String(n), guests: who, event })
          : say("business.rsvp_approval_requested", "one", { guest: who, event }),
      );
    case "business.rsvp_cancelled":
      return same(
        n > 1
          ? say("business.rsvp_cancelled", "many", { count: String(n), guests: who, event })
          : say("business.rsvp_cancelled", "one", { guest: who, event }),
      );
    case "business.free_ticket_claimed":
      return same(
        n > 1
          ? say("business.free_ticket_claimed", "many", { count: String(n), guests: who, event })
          : say("business.free_ticket_claimed", "one", { guest: who, event }),
      );
    case "business.stay_request_received":
      return same(say("business.stay_request_received", "all", {
        message: text(payload.body) || "A guest asked to book a stay.",
      }));
    case "business.stay_reconciliation_attention":
      return same(say("business.stay_reconciliation_attention", "all", {
        message: text(payload.body) || "A stay payment or refund needs review.",
      }));
    case "business.stay_booking_confirmed": {
      const reference = text(payload.public_reference);
      return same(
        reference
          ? say("business.stay_booking_confirmed", "reference", { reference })
          : say("business.stay_booking_confirmed", "plain", {}),
      );
    }
    default:
      return rendered("Mingla", "Open Mingla Host to see what's new.");
  }
}

/** Only ids leave Mingla in the push data; names and previews stay here. */
export function hostSpellProviderSafeKeys(): string[] {
  return [
    "conversation_id", "message_id", "event_id", "event_kind", "rsvp_id", "order_id",
    "stay_group_id", "venue_id", "count",
  ];
}

/** One push thread per chat or listing, so a busy spell stacks as one. */
export function hostSpellThreadId(
  category: string,
  payload: Record<string, unknown>,
): string | null {
  if (!HOST_SPELL_CATEGORIES.has(category)) return null;
  const conversation = text(payload.conversation_id);
  if (category === "business.brand_guest_message") {
    return conversation ? `brand_guests:${conversation}` : null;
  }
  const event = text(payload.event_id);
  return event ? `${category}:${event}` : null;
}
