// #4931: the one place that saves a notification, for every push Mingla sends.
//
// It takes the same data as the push and runs the same link code on it, so the row in the bell and
// the push on the phone open the same place. It gives back the row's id, which sendPush needs.
import { getTranslatedNotification, hasOwnWords } from "../push-translations.ts";
import { fill } from "./alerts.ts";
import type { Data } from "./kinds/types.ts";
import { holdsPrivateLink, withoutPrivateLinks } from "./privateLinks.ts";
import { pushKind, withPushLink } from "./pushKinds.ts";
import { type LaterMessage, sendLater } from "./sendLater.ts";
import { shortLineIn } from "./shortLines.ts";
import type { SaidWords } from "./words.ts";

interface Answer {
  data: unknown;
  error: unknown;
}

/** The part of the database client this needs, so tests can hand in a small one. */
export interface InboxClient {
  from(table: string): {
    select(columns: string): { eq(column: string, value: unknown): { maybeSingle(): PromiseLike<Answer> } };
    insert(row: Record<string, unknown>): { select?(columns: string): { single(): PromiseLike<Answer> } };
    update?(row: Record<string, unknown>): {
      eq(column: string, value: unknown): { eq(column: string, value: unknown): PromiseLike<Answer> };
    };
  };
  rpc(name: string, args: Record<string, unknown>): PromiseLike<Answer>;
}

export interface InboxRowInput {
  userId: string;
  kind: string;
  title: string;
  body: string;
  /** What the words were made from (say() in words.ts). The team's own wording uses the same details. */
  words?: SaidWords | null;
  /** These words were read back from a saved row, so they already are what the team wants. */
  asSaved?: boolean;
  /** When it was queued. A message from before its alert was switched on is not sent. */
  happenedAt?: string | null;
  /** A custom alert carries its own Sound, Quiet or List only. It has no line in the alert settings. */
  sound?: unknown;
  /** What the bell keeps of the message, when only the push can do what the message says. */
  inBell?: (body: string) => string;
  /** Exactly what the push will be given as its data. */
  data: Data;
  /** Kept on the row for the app's list, never sent to the phone. */
  keep?: Data;
  /** The same key twice gives the first row back. Null always saves a new one. */
  key: string | null;
  brandId?: string | null;
  actorId?: string | null;
  relatedId?: string | null;
  relatedType?: string | null;
  expiresAt?: string | null;
  /** Kept out of the Host versions already on phones (staff alerts live in the Mingla team tab). */
  suppressed?: boolean;
  /** Use the ready-made wording for this kind in the person's language, when there is one. */
  translate?: boolean;
  /** Messages in one chat share a row. The row shows the newest one and turns unread again. */
  newestMessageId?: string | null;
  /** Asked only when there is no row yet. False saves nothing. */
  mayInsert?: () => Promise<boolean>;
  /** What happens when it cannot be saved now: this message waits in the queue and goes from there,
   *  or the caller keeps its own durable copy and tries again. There is no third answer. */
  later: LaterMessage | "caller";
  /** What must not wait with it: the email and the text have their own switches. Done before it is queued. */
  meanwhile?: () => Promise<void>;
}

/** The database says on the row what is true of the dispute now, whatever date the alert came with. The push says the same. */
const AS_ON_ROW = new Set(["business.dispute_action_needed", "business.dispute_due_soon"]);
function onRow(kind: string, row: unknown, said: { title: string; body: string }): { title: string; body: string } {
  const { title, body } = (row ?? {}) as { title?: unknown; body?: unknown };
  return AS_ON_ROW.has(kind) && typeof title === "string" && typeof body === "string" ? { title, body } : said;
}

// I-4931-NO-PUSH-FOR-AN-ANSWERED-ASK (#4931): An RSVP alert whose guests were all answered while it was queued arrives read (rsvp_asks_arrive_v1), and nothing is pushed for it.
const READ_IF_ANSWERED = "business.rsvp_approval_requested";
function answered(kind: string, row: unknown): { push?: false } {
  return kind === READ_IF_ANSWERED && (row as { read_at?: unknown } | null)?.read_at ? { push: false } : {};
}

export type InboxRow =
  | {
    ok: true;
    id: string;
    created: boolean;
    title: string;
    body: string;
    /** False for an alert the team set to the bell only. */
    push: boolean;
    /** Set when the team changed how this alert sounds. */
    loud?: boolean;
  }
  | {
    ok: false;
    /** private_link: a link only the push, email or text may carry was handed in.
     *  collision: this key already belongs to another person or another kind.
     *  unavailable: not saved. unread: saved by someone else, but it could not be read back.
     *  off: the team switched this alert off, or it is from before it was switched on.
     *  refused: its words or sound do not fit the settings. Waiting does not cure that; a gate and the save check keep it from happening.
     *  settings: the alert's settings could not be read, so nobody knows yet whether it may go.
     *  queued: not saved, and the queue has it: it goes, or turns out to be off, from there. */
    reason: "private_link" | "collision" | "unavailable" | "unread" | "stopped" | "off" | "refused" | "settings" | "queued";
  };

/** An answered request keeps its key under a new kind (20290325004931), so asking twice is a repeat. */
const SETTLED: Record<string, string> = {
  friend_request_received: "friend_request_settled",
  pair_request_received: "pair_request_settled",
  collaboration_invite_received: "plan_invite_settled",
};
function sameKind(saved: unknown, kind: string): boolean {
  return saved === kind || saved === SETTLED[kind] ||
    // Until #4931 an RSVP change was saved under its category. The other half may arrive later.
    (kind.startsWith("rsvp_") && (saved === "rsvp_acknowledgement" || saved === "rsvp_pass"));
}

async function languageOf(client: InboxClient, userId: string): Promise<string> {
  try {
    const { data } = await client.from("profiles").select("preferred_language").eq("id", userId).maybeSingle();
    const language = (data as { preferred_language?: unknown } | null)?.preferred_language;
    return typeof language === "string" && language ? language : "en";
  } catch (error) {
    console.warn("[inbox] language not read, using English", error instanceof Error ? error.message : "unknown");
    return "en";
  }
}

async function pictureUrl(client: InboxClient, kind: string, data: Data): Promise<string | null> {
  const picture = pushKind(kind).picture?.(data) ?? null;
  if (!picture) return null;
  try {
    const { data: url, error } = await client.rpc("push_picture_v1", { p_picture: picture });
    if (error) throw new Error("lookup_failed");
    return typeof url === "string" && url.startsWith("https://") ? url : null;
  } catch {
    // The row matters more than its picture.
    console.warn("[inbox] picture not found, saving without it", { kind });
    return null;
  }
}

/** What the team chose for this alert: Off, Sound, Quiet or List only, and its own words. */
interface Rule {
  push: boolean;
  loud?: boolean;
  words: { title: string; body: string } | null;
}
/** A failed read is usually gone a moment later, and not every sender comes back to try again. */
const RULE_WAITS_MS = [0, 300, 1200];
async function readRule(client: InboxClient, args: Record<string, unknown>, comesBack: boolean): Promise<Answer | null> {
  for (const wait of comesBack ? RULE_WAITS_MS.slice(0, 2) : RULE_WAITS_MS) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    try {
      const answer = await client.rpc("push_alert_rule_v1", args);
      if (!answer.error) return answer;
    } catch {
      // Tried again below, then given up on.
    }
  }
  return null;
}
async function ruleFor(client: InboxClient, input: InboxRowInput): Promise<Rule | "off" | "refused" | "settings"> {
  const { kind, words } = input;
  const refuse = (why: string) => {
    console.error("[inbox] refused: alert settings", { kind, why });
    return "refused" as const;
  };
  const answer = await readRule(client, {
    p_kind: kind,
    p_outcome: words?.outcome ?? null,
    p_happened_at: input.happenedAt ?? null,
  }, input.later === "caller");
  if (answer === null) {
    refuse("not_read");
    return "settings";
  }
  // Not an automatic alert: a push the team wrote, or an alert it built.
  if (answer.data === null || answer.data === undefined) {
    if (input.sound === undefined) return { push: true, words: null };
    if (input.sound === "list") return { push: false, words: null };
    if (input.sound === "sound" || input.sound === "quiet") return { push: true, loud: input.sound === "sound", words: null };
    return refuse("unknown_sound");
  }
  const set = answer.data as {
    on?: unknown;
    sound?: unknown;
    title?: unknown;
    body?: unknown;
    needs_words?: unknown;
  };
  if (typeof set.on !== "boolean") return refuse("not_read");
  if (!set.on) return "off";
  const rule: Rule = {
    push: set.sound !== "list",
    ...(set.sound === "sound" || set.sound === "quiet" ? { loud: set.sound === "sound" } : {}),
    words: null,
  };
  // An edit changes the English only, so words already in the person's language stay.
  if (input.asSaved || (words?.language && words.language !== "en")) return rule;
  if (typeof set.title === "string" && typeof set.body === "string") {
    const title = fill(set.title, words?.details ?? {});
    const body = fill(set.body, words?.details ?? {});
    if (title === null || body === null) return refuse("missing_detail");
    // A detail can be empty. The words it came with are better than an empty line.
    return { ...rule, words: { title: title.trim() ? title : input.title, body: body.trim() ? body : input.body } };
  }
  // The team reworded this alert, and this sender did not say what its words were made from.
  return set.needs_words === true ? refuse("words_not_given") : rule;
}

// I-4931-NEVER-LOST-NEVER-GUESSED (#4931): An alert whose settings cannot be read is neither sent on a guess nor dropped: it waits in the queue under its own key, or the caller hears that it did not go.
/** Save this notification, or find the one already saved for the same key. */
export async function saveInboxRow(client: InboxClient, input: InboxRowInput): Promise<InboxRow> {
  const saved = await saveNow(client, input);
  if (saved.ok || (saved.reason !== "settings" && saved.reason !== "unavailable" && saved.reason !== "unread")) return saved;
  await input.meanwhile?.();
  if (input.later === "caller") return saved;
  return await sendLater(client, { ...input.later, newest: input.later.newest || !!input.newestMessageId }) ? { ok: false, reason: "queued" } : saved;
}

async function saveNow(client: InboxClient, input: InboxRowInput): Promise<InboxRow> {
  const { kind, key } = input;
  const { notificationId: _own, ...linked } = withPushLink(kind, input.data);
  const { deepLink: _theirs, notificationId: _older, ...keep } = input.keep ?? {};
  const said = input.happenedAt ?? new Date().toISOString();
  const data: Data = { ...keep, ...linked, ...(input.newestMessageId ? { newestAt: said } : {}) };
  if (holdsPrivateLink(data)) {
    console.error("[inbox] refused: a private link was handed in", { kind });
    return { ok: false, reason: "private_link" };
  }
  const link = typeof linked.deepLink === "string" ? linked.deepLink : null;

  const find = async (): Promise<Record<string, unknown> | null | "failed"> => {
    if (!key) return null;
    const { data: row, error } = await client.from("notifications").select("*").eq("idempotency_key", key).maybeSingle();
    return error ? "failed" : row as Record<string, unknown> | null;
  };
  const words = async () => {
    const [language, rule] = await Promise.all([languageOf(client, input.userId), ruleFor(client, input)]);
    if (typeof rule === "string") return rule;
    const translated = input.translate && language !== "en"
      ? getTranslatedNotification(kind, language, input.data as Record<string, string>)
      : null;
    // Someone's own language first, then the team's wording, then the words it came with.
    const ready = translated && hasOwnWords(kind, language) ? translated : rule.words ?? translated;
    const { title, body } = ready ?? input;
    const sounds = { push: rule.push, ...(rule.loud === undefined ? {} : { loud: rule.loud }) };
    return { title, body, short: shortLineIn(kind, language), sounds };
  };
  const repeat = async (row: Record<string, unknown>): Promise<InboxRow> => {
    if (row.user_id !== input.userId || !sameKind(row.type, kind)) {
      console.warn("[inbox] this key belongs to another notification", { kind });
      return { ok: false, reason: "collision" };
    }
    const id = String(row.id);
    const text = await words();
    if (typeof text === "string") return { ok: false, reason: text };
    const saved = (row.data ?? {}) as Data;
    const seen = Array.isArray(saved.messageIds) ? saved.messageIds : [saved.messageId];
    const message = input.newestMessageId;
    // It waited in the queue, and a later message of this chat went before it: that one stays.
    if (message && !seen.includes(message) && Date.parse(said) < Date.parse(String(saved.newestAt))) {
      return { ok: true, id, created: false, title: text.title, body: text.body, push: false };
    }
    if (message && !seen.includes(message)) {
      const answer = await client.from("notifications").update?.({
        title: withoutPrivateLinks(text.title),
        body: withoutPrivateLinks(text.body),
        short_line: text.short,
        data: { ...data, messageIds: [...seen, message].slice(-50) },
        is_read: false,
        read_at: null,
        deleted_at: null,
      }).eq("id", id).eq("user_id", input.userId);
      if (!answer || answer.error) {
        console.error("[inbox] the newest message was not saved on its row", { kind });
        return { ok: false, reason: "unavailable" };
      }
    }
    return { ok: true, id, created: false, ...onRow(kind, row, { title: text.title, body: text.body }), ...text.sounds, ...answered(kind, row) };
  };

  if (input.mayInsert) {
    const existing = await find();
    if (existing === "failed") return { ok: false, reason: "unread" };
    if (existing) return await repeat(existing);
    if (!(await input.mayInsert())) return { ok: false, reason: "stopped" };
  }

  const { stack } = pushKind(kind);
  const [text, picture] = await Promise.all([words(), pictureUrl(client, kind, linked)]);
  if (typeof text === "string") return { ok: false, reason: text };
  const saved = await client.from("notifications").insert({
    user_id: input.userId,
    type: kind,
    title: withoutPrivateLinks(text.title),
    body: withoutPrivateLinks(input.inBell?.(text.body) ?? text.body),
    short_line: text.short,
    picture_url: picture,
    stack: typeof stack === "function" ? stack(data) : stack ?? null,
    data,
    deep_link: link,
    ...(input.brandId ? { brand_id: input.brandId } : {}),
    actor_id: input.actorId ?? null,
    related_id: input.relatedId ?? null,
    related_type: input.relatedType ?? null,
    idempotency_key: key,
    expires_at: input.expiresAt ?? null,
    ...(input.suppressed ? { in_app_suppressed_at: new Date().toISOString() } : {}),
  }).select?.(AS_ON_ROW.has(kind) ? "id, title, body" : kind === READ_IF_ANSWERED ? "id, read_at" : "id").single();
  if (saved?.error && (saved.error as { code?: unknown }).code === "23505") {
    const other = await find();
    if (other === "failed") return { ok: false, reason: "unread" };
    return other ? await repeat(other) : { ok: false, reason: "collision" };
  }
  const id = (saved?.data as { id?: unknown } | null)?.id;
  if (!saved || saved.error || typeof id !== "string") {
    console.error("[inbox] not saved", { kind, code: String((saved?.error as { code?: unknown } | null)?.code ?? "no_id") });
    return { ok: false, reason: "unavailable" };
  }
  return { ok: true, id, created: true, ...onRow(kind, saved.data, { title: text.title, body: text.body }), ...text.sounds, ...answered(kind, saved.data) };
}
