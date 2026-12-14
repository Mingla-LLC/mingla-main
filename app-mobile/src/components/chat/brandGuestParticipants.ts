/**
 * #4894 — the people of a brand Guest chat, as Explorer's chat reads them
 * (names for bubbles, typing lines and @mention candidates).
 *
 * They come from the server's member list (issue_4459_list_brand_guest_members),
 * which never holds Mingla staff and builds every name server-side (never an
 * email address or a handle). A guest keeps the scope the roster gave before:
 * the brand team (you are left out, as for every chat). The team sees everyone.
 *
 * Pure (no React Native) so it runs under Deno.
 */
export interface BrandGuestChatParticipant {
  userId: string;
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
}

interface MemberRow {
  userId?: unknown;
  displayName?: unknown;
  avatarUrl?: unknown;
  isTeam?: unknown;
}

export function brandGuestParticipantsFromMembers(
  data: unknown,
  currentUserId: string | null | undefined,
): BrandGuestChatParticipant[] {
  const row = (data ?? {}) as { isTeam?: unknown; members?: unknown };
  const viewerIsTeam = row.isTeam === true;
  const members = Array.isArray(row.members) ? (row.members as MemberRow[]) : [];
  return members
    .filter((m) => typeof m.userId === "string" && m.userId !== "" && m.userId !== currentUserId)
    .filter((m) => viewerIsTeam || m.isTeam === true)
    .map((m) => ({
      userId: m.userId as string,
      displayName: typeof m.displayName === "string" && m.displayName.trim() ? m.displayName : "Guest",
      username: null,
      avatarUrl: typeof m.avatarUrl === "string" ? m.avatarUrl : null,
    }));
}
