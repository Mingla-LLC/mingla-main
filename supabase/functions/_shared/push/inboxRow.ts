// #4931: the one place that saves a notification, for every push Mingla sends.
//
// It takes the same data as the push and runs the same link code on it, so the row in the bell and
// the push on the phone open the same place. It gives back the row's id, which sendPush needs.
import { getTranslatedNotification } from "../push-translations.ts";
import type { Data } from "./kinds/types.ts";
import { pushKind, withPushLink } from "./pushKinds.ts";
import { shortLineIn } from "./shortLines.ts";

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
}

export type InboxRow =
  | { ok: true; id: string; created: boolean; title: string; body: string }
  | {
    ok: false;
    /** private_link: a link only the push, email or text may carry was handed in.
     *  collision: this key already belongs to another person or another kind.
     *  unavailable: not saved. unread: saved by someone else, but it could not be read back. */
    reason: "private_link" | "collision" | "unavailable" | "unread" | "stopped";
  };

// MINGLA-INVARIANT: I-4931-NO-PRIVATE-LINK-SAVED | issue #4931 | No saved notification holds a payment, receipt or sign-in link: whoever reads the row must not be able to pay, claim or sign in with it.
const PRIVATE_FIELDS = [
  "email_cta", "till_receipt_url", "venue_sms_pay_url", "attention_url", "pay_url", "payUrl",
  "reservation_manage_url", "venue_visit_url", "venue_app_url",
];
/** A pay page, or an address that carries a token. */
const PRIVATE_ADDRESS = /[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]*(?:\/pay\/|[#?&](?:t|token|token_hash|access_token|refresh_token)=)[^\s"'<>]*/gi;

function holdsPrivateLink(value: unknown): boolean {
  if (typeof value === "string") return value.search(PRIVATE_ADDRESS) >= 0;
  if (Array.isArray(value)) return value.some(holdsPrivateLink);
  if (value === null || typeof value !== "object") return false;
  return Object.entries(value).some(([name, inside]) =>
    (PRIVATE_FIELDS.includes(name) && inside !== null && inside !== undefined && inside !== "") || holdsPrivateLink(inside)
  );
}
/** Words a person typed can hold such a link. The words are kept, the link is not. */
const withoutPrivateLinks = (text: string) => text.replace(PRIVATE_ADDRESS, "…").trim();

/** An answered request keeps its key under a new kind (20290319004931), so asking twice is a repeat. */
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

/** Save this notification, or find the one already saved for the same key. */
export async function saveInboxRow(client: InboxClient, input: InboxRowInput): Promise<InboxRow> {
  const { kind, key } = input;
  const { notificationId: _own, ...linked } = withPushLink(kind, input.data);
  const { deepLink: _theirs, notificationId: _older, ...keep } = input.keep ?? {};
  const data: Data = { ...keep, ...linked };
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
    const language = await languageOf(client, input.userId);
    const ready = input.translate && language !== "en"
      ? getTranslatedNotification(kind, language, input.data as Record<string, string>)
      : null;
    return { title: ready?.title ?? input.title, body: ready?.body ?? input.body, short: shortLineIn(kind, language) };
  };
  const repeat = async (row: Record<string, unknown>): Promise<InboxRow> => {
    if (row.user_id !== input.userId || !sameKind(row.type, kind)) {
      console.warn("[inbox] this key belongs to another notification", { kind });
      return { ok: false, reason: "collision" };
    }
    const id = String(row.id);
    const text = await words();
    const saved = (row.data ?? {}) as Data;
    const seen = Array.isArray(saved.messageIds) ? saved.messageIds : [saved.messageId];
    const message = input.newestMessageId;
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
    return { ok: true, id, created: false, title: text.title, body: text.body };
  };

  if (input.mayInsert) {
    const existing = await find();
    if (existing === "failed") return { ok: false, reason: "unread" };
    if (existing) return await repeat(existing);
    if (!(await input.mayInsert())) return { ok: false, reason: "stopped" };
  }

  const [text, picture] = await Promise.all([words(), pictureUrl(client, kind, linked)]);
  const saved = await client.from("notifications").insert({
    user_id: input.userId,
    type: kind,
    title: withoutPrivateLinks(text.title),
    body: withoutPrivateLinks(text.body),
    short_line: text.short,
    picture_url: picture,
    stack: pushKind(kind).stack ?? null,
    data,
    deep_link: link,
    ...(input.brandId ? { brand_id: input.brandId } : {}),
    actor_id: input.actorId ?? null,
    related_id: input.relatedId ?? null,
    related_type: input.relatedType ?? null,
    idempotency_key: key,
    expires_at: input.expiresAt ?? null,
    ...(input.suppressed ? { in_app_suppressed_at: new Date().toISOString() } : {}),
  }).select?.("id").single();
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
  return { ok: true, id, created: true, title: text.title, body: text.body };
}
