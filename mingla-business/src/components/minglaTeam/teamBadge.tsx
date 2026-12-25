/**
 * #4255 W5 — the Mingla team "M" in the Host app top bar (between the chat
 * bubble and the bell) and the one staff check every team surface uses
 * (team_badge). Its own small lazy chunk: TopBar, the Notifications screen and
 * the team screens all reach it through import(), so none of it joins the
 * bundle every screen loads. Hosts who are not staff get staff:false and see
 * nothing. Badge: unread team chats plus unread mentions, capped at 9+.
 */
import React, { useEffect } from "react";
import { AppState, Pressable, StyleSheet, Text, View, type AppStateStatus } from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";

import { color, type } from "../../constants/designSystem";
import { teamChatKey } from "../../hooks/useBusinessNotifications";
import { useBusinessMediaTranslation } from "../../i18n";
import { supabase } from "../../services/supabase";
import { useSupportStaff } from "../../hooks/useSupportStaff";

export interface TeamBadge {
  staff: boolean;
  /** #4255 fix-up: an owner or admin (team_chat_admin): may mention everyone. */
  admin: boolean;
  chats: number;
  messages: number;
  mentions: number;
  total: number;
}

function count(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** The icon badge: unread team chats plus unread mentions; nothing for non-staff. */
export function teamBadgeCount(badge: Partial<TeamBadge> | null | undefined): number {
  if (!badge || badge.staff !== true) return 0;
  return count(badge.chats) + count(badge.mentions);
}

/** staff:false (never an error) for a signed-in host who is not staff; zeros for them. */
export async function fetchTeamBadge(): Promise<TeamBadge> {
  const { data, error } = await supabase.rpc("team_badge");
  if (error) throw new Error(error.message || "Couldn't check Mingla team.");
  const row = (data ?? {}) as Partial<TeamBadge>;
  const staff = row.staff === true;
  return {
    staff,
    admin: staff && row.admin === true,
    chats: staff ? count(row.chats) : 0,
    messages: staff ? count(row.messages) : 0,
    mentions: staff ? count(row.mentions) : 0,
    total: staff ? count(row.total) : 0,
  };
}

/** The device's IANA time zone ("Africa/Lagos"), or null when it cannot tell. */
export function deviceTimeZone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === "string" && zone.trim() !== "" ? zone.trim() : null;
  } catch {
    return null;
  }
}

// The zone this app last saved per person, so a foreground with the same
// zone sends nothing. The server also writes only when empty or different.
const savedZones = new Map<string, string>();

/**
 * #4255 rework 2 (P1): saves the device time zone on the staff member's
 * profile (team_set_my_timezone), so quiet hours (22:00 to 07:00) and the
 * 09:00 due notice follow their own clock. Returns the zone saved, or null
 * when there was nothing to do. Throws when the save fails.
 */
export async function syncTeamTimeZone(userId: string, zone: string | null = deviceTimeZone()): Promise<string | null> {
  if (!zone || savedZones.get(userId) === zone) return null;
  const { data, error } = await supabase.rpc("team_set_my_timezone", { p_timezone: zone });
  if (error) throw new Error(error.message || "Couldn't save your time zone.");
  const row = (data ?? {}) as { staff?: unknown; timezone?: unknown };
  savedZones.set(userId, zone);
  return row.staff === true && typeof row.timezone === "string" ? row.timezone : null;
}

/** Test seam: forget what this app saved. */
export function resetSavedTimeZones(): void {
  savedZones.clear();
}

function syncQuietly(userId: string): void {
  syncTeamTimeZone(userId).catch((err: unknown) => {
    // Not shown to the person (nothing for them to do); quiet hours keep the
    // last saved zone. Logged so a broken save is seen.
    console.warn("[#4255] could not save the device time zone:", err instanceof Error ? err.message : String(err));
  });
}

/** Signed in as staff: save the device zone now and whenever the app comes back. */
export function useTeamTimeZoneSync(userId: string, staff: boolean): void {
  useEffect(() => {
    if (!staff) return undefined;
    syncQuietly(userId);
    const subscription = AppState.addEventListener("change", (state: AppStateStatus) => {
      if (state === "active") syncQuietly(userId);
    });
    return () => subscription.remove();
  }, [staff, userId]);
}

/** How often staff see new unread counts without a push. */
const STAFF_BADGE_POLL_MS = 60 * 1000;
/** How long "not staff" stands before a new screen asks again. */
const NOT_STAFF_STALE_MS = 30 * 60 * 1000;

/**
 * #4943 B10: only staff poll. Every host's top bar mounts this, and "are you
 * staff" is answered by team_badge itself, so a host who is not staff asks once
 * and is not asked again for NOT_STAFF_STALE_MS.
 */
export const teamBadgePolling = {
  staleTime: (query: { state: { data?: TeamBadge } }): number =>
    query.state.data?.staff === false ? NOT_STAFF_STALE_MS : 30 * 1000,
  refetchInterval: (query: { state: { data?: TeamBadge } }): number | false =>
    query.state.data?.staff === true ? STAFF_BADGE_POLL_MS : false,
};

/**
 * The top bar slot: nothing until team_badge says staff (or, #4734 D14, the
 * person is on the support rota), then the M. Rota-only staff land on the
 * chat home's Support tab, the only tab they get.
 */
export default function MinglaTeamSlot({ userId }: { userId: string }): React.ReactElement | null {
  const router = useRouter();
  const { t } = useBusinessMediaTranslation();
  const badge = useQuery({
    queryKey: teamChatKey(userId, "badge"),
    queryFn: fetchTeamBadge,
    ...teamBadgePolling,
  });
  const support = useSupportStaff();
  useTeamTimeZoneSync(userId, badge.data?.staff === true);
  const teammate = badge.data?.staff === true;
  if (!teammate && !support.isStaff) return null;
  const unread = teamBadgeCount(badge.data);
  return (
    <Pressable
      onPress={() => router.push((teammate ? "/team" : "/team?tab=support") as never)}
      accessibilityRole="button"
      accessibilityLabel={unread > 0 ? t("team_icon.label_unread", { n: unread }) : t("team_icon.label")}
      hitSlop={4}
      style={styles.button}
      testID="topbar-mingla-team"
    >
      <Text style={styles.mark}>M</Text>
      {unread > 0 ? (
        <View style={styles.badge}>
          <Text style={styles.badgeLabel} numberOfLines={1}>{unread > 9 ? "9+" : String(unread)}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // A solid chip: the one filled icon in the cluster, so staff can tell the
  // team space from the brand's own Messages at a glance.
  button: { width: 36, height: 36, borderRadius: 18, backgroundColor: color.text1, alignItems: "center", justifyContent: "center" },
  mark: { color: color.canvas, fontSize: 16, lineHeight: 20, fontWeight: "800" },
  badge: { position: "absolute", top: -4, right: -4, minWidth: 18, height: 18, borderRadius: 9, backgroundColor: color.danger, paddingHorizontal: 4, alignItems: "center", justifyContent: "center" },
  badgeLabel: { color: color.textStrong, fontSize: type.label.fontSize, lineHeight: type.label.lineHeight, fontWeight: type.label.fontWeight },
});
