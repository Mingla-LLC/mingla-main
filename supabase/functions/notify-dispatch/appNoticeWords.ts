// #4931: which of our sentences did the app send?
//
// The Explorer app writes its group notices itself, and the versions already on phones cannot be
// changed. Everything their words are made of is also a fact the server has: who sent it, the
// group's name and the place's name. So each sentence that kind of notice has is put together from
// those facts. Only when one is exactly what the app sent, letter for letter, is the notice marked
// with its outcome, so the team's own wording can use it. Nothing is read out of the app's text:
// when no sentence is exactly the same, the notice goes out just as the app wrote it.
import { type Said, type SaidWords, say } from "../_shared/push/words.ts";

export interface AppNoticeNames {
  /** The group, as it is saved now. Null when it could not be read. */
  plan: string | null;
  /** The place on the card the notice is about. */
  place: string | null;
}

const text = (value: unknown): string => typeof value === "string" ? value : "";

function sentences(type: unknown, data: Record<string, unknown>, { plan, place }: { plan: string; place: string | null }): Said[] {
  const name = text(data.senderName);
  switch (type) {
    case "session_member_joined":
      return data.addedBy
        ? [say(type, "added", { name: name.trim() || "A friend", plan: plan.trim() || "a group" })]
        : [say(type, "joined", { name, plan })];
    case "session_member_left":
    case "session_deleted":
      return [say(type, "all", { name, plan })];
    case "board_card_saved":
    case "board_card_rsvp":
      return [say(type, "plain", { name, plan }), ...place ? [say(type, "named", { name, plan, place })] : []];
    case "board_card_voted":
      return [
        say(type, "yes_plain", { name, plan }),
        say(type, "no_plain", { name, plan }),
        ...place ? [say(type, "yes", { name, plan, place }), say(type, "no", { name, plan, place })] : [],
      ];
    default:
      return [];
  }
}

/** The outcome and details of an app's notice, or null when we cannot be sure. */
export function appNoticeWords(
  notice: { type?: unknown; title?: unknown; body?: unknown; data?: unknown },
  names: AppNoticeNames,
): SaidWords | null {
  if (names.plan === null) return null;
  const data = (notice.data ?? {}) as Record<string, unknown>;
  const same = sentences(notice.type, data, { plan: names.plan, place: names.place })
    .find((said) => said.title === notice.title && said.body === notice.body);
  return same?.words ?? null;
}

interface NamesClient {
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: unknown): { maybeSingle(): PromiseLike<{ data: unknown; error: unknown }> };
    };
  };
}

/** The names behind a notice. A failed read gives null: the notice then goes out as the app wrote it. */
export async function appNoticeNames(client: NamesClient, sessionId: string, cardId: unknown): Promise<AppNoticeNames> {
  const read = async (table: string, column: string, id: string) => {
    try {
      const { data, error } = await client.from(table).select(column).eq("id", id).maybeSingle();
      return error ? null : data as Record<string, unknown> | null;
    } catch {
      return null;
    }
  };
  const [session, card] = await Promise.all([
    read("collaboration_sessions", "name", sessionId),
    typeof cardId === "string" && cardId ? read("board_saved_cards", "card_data", cardId) : null,
  ]);
  const title = (card?.card_data as { title?: unknown } | null | undefined)?.title;
  return {
    plan: typeof session?.name === "string" ? session.name : null,
    place: typeof title === "string" && title ? title : null,
  };
}
