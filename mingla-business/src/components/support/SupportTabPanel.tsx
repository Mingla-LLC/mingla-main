/**
 * #3720 Slice G — Support tab (tickets + online banner).
 *
 * Extracted from the former Help & Support route body so the hub can host
 * Community · Support · Guides without losing Phase 0 ticket UX.
 */

import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useRouter } from "expo-router";

import {
  color,
  space,
} from "../../constants/designSystem";
import { SUPPORT_HOST_FACING_AGENT } from "../../constants/supportHostFacing";
import { useSupportIsOnline } from "../../hooks/useCommunity";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import { useSupportTickets } from "../../hooks/useSupportTickets";
import type { SupportTicket } from "../../services/supportService";
import { Button } from "../ui/Button";
import { GlassCard } from "../ui/GlassCard";
import { FitLine } from "../ui/FitHeader";
import { Icon } from "../ui/Icon";
import { Pill, type PillVariant } from "../ui/Pill";
import { LARGE_TEXT, balancedProps, balancedStyle } from "../ui/balancedText";
import { SupportNewRequestForm } from "./SupportNewRequestForm";
import { formatTicketNumber, supportCopy, supportListStatusKey } from "./supportRequestModel";

// #4677 round 2: the label follows who spoke last (as the thread's banner
// does); there is no "Waiting on you". #4931: a payment dispute says the line
// in its chat, and one that asks for proof is marked as something to do.
function statusPill(ticket: SupportTicket): { variant: PillVariant; label: string } {
  const key = supportListStatusKey(ticket);
  switch (key) {
    case "status.closed":
      return { variant: "draft", label: supportCopy(key) };
    case "status.resolved":
      return { variant: "info", label: supportCopy(key) };
    case "status.mingla_replied":
      return { variant: "info", label: supportCopy(key) };
    case "status.open":
      return { variant: "live", label: supportCopy(key) };
    case "thread.banner_send_proof":
    case "thread.banner_send_proof_again":
    case "thread.banner_send_more_proof":
      return { variant: "warn", label: supportCopy(key) };
    default:
      return { variant: "info", label: supportCopy(key) };
  }
}

function rowMeta(ticket: SupportTicket): string {
  const parts: string[] = [];
  const number = formatTicketNumber(ticket.ticket_number);
  if (number) parts.push(number);
  if (ticket.topic) parts.push(supportCopy(`topic.${ticket.topic}`));
  if (ticket.visibility === "brand") parts.push(supportCopy("panel.shared_with_brand"));
  const upcoming = ticket.next_update_at && Date.parse(ticket.next_update_at) > Date.now();
  parts.push(
    upcoming
      ? supportCopy("panel.next_update", { when: new Date(ticket.next_update_at as string).toLocaleString() })
      : supportCopy("panel.updated", { when: new Date(ticket.last_message_at).toLocaleDateString() }),
  );
  return parts.join(" · ");
}

export type SupportTabPanelProps = {
  onToast: (message: string) => void;
  /** Open straight on the new-request form (the closed thread's "Start a new request"). */
  startNew?: boolean;
  /**
   * #4420 — inside Help & Support's "A person" pane a conversation opens in
   * the pane, not on its own route. Absent: the route, as before.
   */
  onOpenTicket?: (ticketId: string) => void;
  /** #4420 — the pane draws the online line itself above every view. */
  showOnlineBanner?: boolean;
  /** #4420 — the pane's wide layout is one column (it already sits in a column). */
  singleColumn?: boolean;
};

/**
 * #3720 — "Support is online" / away, from `useSupportIsOnline`. #4677: online
 * adds "Usually replies within a few minutes"; the away line is unchanged.
 */
export function supportOnlineLine(online: boolean): string {
  return online
    ? `${supportCopy("panel.online")} · ${supportCopy("panel.online_reply_time")}`
    : supportCopy("panel.away");
}

export const SupportOnlineBanner: React.FC = () => {
  const { online, isLoading } = useSupportIsOnline();
  if (isLoading) return null;
  const line = supportOnlineLine(online);
  return (
    <View
      style={[styles.banner, online ? styles.bannerOnline : styles.bannerAway]}
      accessibilityRole="text"
      accessibilityLabel={line}
      testID="support-online-banner"
    >
      <View style={[styles.bannerDot, online ? styles.bannerDotOnline : styles.bannerDotAway]} />
      <Text {...balancedProps} style={[styles.bannerText, balancedStyle]}>{line}</Text>
    </View>
  );
};

export const SupportTabPanel: React.FC<SupportTabPanelProps> = ({
  onToast,
  startNew = false,
  onOpenTicket,
  showOnlineBanner = true,
  singleColumn = false,
}) => {
  const router = useRouter();
  const { data: tickets, isLoading, isError, refetch } = useSupportTickets();
  const { isWideDesktop: wideLayout } = useResponsiveLayout();
  const isWideDesktop = wideLayout && !singleColumn;
  const largeText = useWindowDimensions().fontScale >= LARGE_TEXT;
  const [composing, setComposing] = useState(startNew);

  useEffect(() => {
    if (startNew) setComposing(true);
  }, [startNew]);

  const handleOpenTicket = useCallback(
    (ticketId: string): void => {
      if (onOpenTicket) onOpenTicket(ticketId);
      else router.push(`/support/${ticketId}` as never);
    },
    [onOpenTicket, router],
  );

  const handleCreated = useCallback(
    (ticketId: string): void => {
      setComposing(false);
      handleOpenTicket(ticketId);
    },
    [handleOpenTicket],
  );

  return (
    <View style={styles.col}>
      {showOnlineBanner ? <SupportOnlineBanner /> : null}

      <View style={[styles.workspace, isWideDesktop && styles.workspaceWide]}>
        <View
          style={[
            styles.primaryColumn,
            isWideDesktop && styles.primaryColumnWide,
          ]}
        >
          {composing ? (
            <SupportNewRequestForm
              onCancel={() => setComposing(false)}
              onCreated={handleCreated}
              onToast={onToast}
            />
          ) : (
            <GlassCard variant="elevated" radius="md" padding={space[6]}>
              <Text style={styles.cardTitle}>{supportCopy("panel.new_request")}</Text>
              <Text style={styles.cardBody}>
                {supportCopy("panel.new_request_hint", { agent: SUPPORT_HOST_FACING_AGENT })}
              </Text>
              <Button
                label={supportCopy("panel.new_request")}
                leadingIcon="plus"
                onPress={() => setComposing(true)}
              />
            </GlassCard>
          )}
        </View>
        <View
          style={[
            styles.supportColumn,
            isWideDesktop && styles.supportColumnWide,
          ]}
        >
          <Text style={styles.sectionLabel}>{supportCopy("panel.my_requests")}</Text>
          {isLoading ? (
            <View style={styles.listState}><ActivityIndicator color={color.text2} /></View>
          ) : isError ? (
            <GlassCard variant="elevated" radius="md" padding={space[6]}>
              <Text style={styles.cardBody}>{supportCopy("panel.load_error")}</Text>
              <Button label={supportCopy("panel.try_again")} variant="secondary" onPress={() => void refetch()} />
            </GlassCard>
          ) : tickets.length === 0 ? (
            <GlassCard variant="elevated" radius="md" padding={space[6]}>
              <Text style={styles.emptyTitle}>{supportCopy("panel.empty_title")}</Text>
              <Text style={styles.cardBody}>{supportCopy("panel.empty_body")}</Text>
            </GlassCard>
          ) : (
            <View style={styles.list}>
              {tickets.map((ticket: SupportTicket) => {
                const pill = statusPill(ticket);
                return (
                  <Pressable
                    key={ticket.id}
                    onPress={() => handleOpenTicket(ticket.id)}
                    accessibilityRole="button"
                    accessibilityLabel={supportCopy("panel.open_request", {
                      number: formatTicketNumber(ticket.ticket_number),
                      subject: ticket.subject,
                    })}
                    style={({ pressed }) => [pressed && styles.rowPressed]}
                  >
                    <GlassCard variant="elevated" radius="md" padding={space[4]}>
                      {/* The chip sits beside the subject while both fit, and under it when they do not. */}
                      <View style={[styles.rowTop, largeText && styles.rowTopLarge]}>
                        {largeText ? (
                          <FitLine text={ticket.subject} textStyle={styles.rowSubject} />
                        ) : (
                          <Text {...balancedProps} style={[styles.rowSubject, styles.rowSubjectBeside, balancedStyle]}>{ticket.subject}</Text>
                        )}
                        <Pill variant={pill.variant} wrap>{pill.label}</Pill>
                      </View>
                      <View style={styles.rowBottom}>
                        {largeText ? (
                          <View style={styles.rowMetaBox}><FitLine text={rowMeta(ticket)} textStyle={styles.rowMeta} /></View>
                        ) : (
                          <Text {...balancedProps} style={[styles.rowMeta, styles.rowMetaBox, balancedStyle]}>{rowMeta(ticket)}</Text>
                        )}
                        <Icon name="chevR" size={16} color={color.text3} />
                      </View>
                    </GlassCard>
                  </Pressable>
                );
              })}
              <Text style={styles.listNote}>{supportCopy("panel.my_requests_note")}</Text>
            </View>
          )}
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  col: {
    gap: space[4],
  },
  workspace: { gap: space[6] },
  workspaceWide: { flexDirection: "row", alignItems: "flex-start" },
  primaryColumn: { minWidth: 0, gap: space[4] },
  primaryColumnWide: { flexBasis: 0, flexGrow: 5 },
  supportColumn: { minWidth: 0, gap: space[4] },
  supportColumnWide: { flexBasis: 0, flexGrow: 3 },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderRadius: 12,
    borderWidth: 1,
  },
  bannerOnline: {
    backgroundColor: color.successTint,
    borderColor: color.line,
  },
  bannerAway: {
    backgroundColor: color.fill.inset,
    borderColor: color.lineStrong,
  },
  bannerDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  bannerDotOnline: {
    backgroundColor: color.success,
  },
  bannerDotAway: {
    backgroundColor: color.text3,
  },
  bannerText: {
    flex: 1,
    fontSize: 13,
    fontWeight: "600",
    color: color.text1,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: color.text1,
    marginBottom: space[1],
  },
  cardBody: {
    fontSize: 13,
    lineHeight: 19,
    color: color.text2,
    marginBottom: space[4],
  },
  sectionLabel: {
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0.4,
    color: color.text3,
    paddingTop: space[1],
  },
  listState: {
    paddingVertical: space[6],
    alignItems: "center",
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: color.text1,
    marginBottom: space[1],
  },
  list: {
    gap: space[2],
  },
  rowPressed: {
    opacity: 0.7,
  },
  rowTop: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
  },
  // A fitted line needs a width that does not follow its own text.
  rowTopLarge: { flexDirection: "column", flexWrap: "nowrap", alignItems: "stretch" },
  rowSubjectBeside: {
    flexGrow: 1,
    flexShrink: 1,
    maxWidth: "100%",
  },
  rowSubject: {
    fontSize: 15,
    fontWeight: "600",
    color: color.text1,
  },
  rowBottom: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
    marginTop: space[2],
  },
  listNote: {
    fontSize: 12,
    color: color.text3,
    textAlign: "center",
    paddingTop: space[1],
  },
  rowMetaBox: { flex: 1, minWidth: 0 },
  rowMeta: {
    fontSize: 12,
    color: color.text3,
  },
});
