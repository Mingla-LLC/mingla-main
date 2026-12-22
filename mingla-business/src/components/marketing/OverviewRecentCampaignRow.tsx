/**
 * OverviewRecentCampaignRow — compact row in the Overview tab's
 * "RECENT CAMPAIGNS" section (ORCH-0863). Per DESIGN §3.4.
 *
 * Smaller / denser than the full CampaignCard used in the Campaigns tab —
 * Overview surfaces 3 rows at a glance, not interaction-rich actions.
 */

import React, { useCallback } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { color, space, type } from "../../constants/designSystem";
import { Icon, type IconName } from "../ui/Icon";
import { CANCELLED_LABEL } from "../../features/marketing/deliverabilityLabels";
import { campaignStatusWords, emailProgressRow } from "../../features/marketing/campaignRowStatus";
import { LazyCampaignSendingMeta as CampaignSendingMeta } from "./deliverability/LazyDeliverability";
import type {
  CampaignStatus,
  MarketingOverviewRecentCampaign,
} from "../../types/marketing";

interface StatusVisual {
  icon: IconName;
  color: string;
  label: string;
}

const STATUS_VISUAL: Record<CampaignStatus, StatusVisual> = {
  sent: { icon: "send", color: color.text2, label: "Sent" },
  scheduled: { icon: "clock", color: color.text1, label: "Scheduled" },
  failed: { icon: "close", color: color.warning, label: "Failed" },
  draft: { icon: "edit", color: color.text3, label: "Draft" },
  sending: { icon: "send", color: color.text2, label: "Sending" },
  // #4972: the label comes from cancelledCampaignLabel (Stopped vs Cancelled), as on Campaigns.
  cancelled: { icon: "close", color: color.text3, label: CANCELLED_LABEL },
};

function formatRelative(iso: string | null, fallbackIso: string | null): string {
  const stamp = iso ?? fallbackIso;
  if (stamp === null) return "";
  const t = Date.parse(stamp);
  if (Number.isNaN(t)) return "";
  const diffMs = Date.now() - t;
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(t).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

export interface OverviewRecentCampaignRowProps {
  campaign: MarketingOverviewRecentCampaign;
  onPress: (id: string) => void;
  /** Hide hairline separator when this is the last row in the list. */
  isLast?: boolean;
  /** #4972 — the brand's email is paused: a waiting email campaign reads Paused, as on Campaigns. */
  brandHeld?: boolean;
}

export const OverviewRecentCampaignRow: React.FC<OverviewRecentCampaignRowProps> = ({
  campaign,
  onPress,
  isLast,
  brandHeld = false,
}) => {
  const visual = STATUS_VISUAL[campaign.status] ?? STATUS_VISUAL.draft;

  const handlePress = useCallback(() => {
    onPress(campaign.id);
  }, [campaign.id, onPress]);

  const dateIso =
    campaign.status === "scheduled" ? campaign.scheduled_for : campaign.sent_at;
  const relative = formatRelative(dateIso, campaign.created_at);

  // #4972 — the same words as the Campaigns list for the same campaign (campaignRowStatus).
  const statusLabel = campaignStatusWords(campaign, brandHeld) ?? visual.label;
  const progressRow = emailProgressRow([campaign], brandHeld);
  const metaSegments: string[] = [statusLabel];
  if (campaign.recipient_count !== null && campaign.recipient_count > 0) {
    metaSegments.push(
      `${campaign.recipient_count} recipient${campaign.recipient_count === 1 ? "" : "s"}`,
    );
  }
  if (relative.length > 0) metaSegments.push(relative);
  const metaText = metaSegments.join(" · ");

  return (
    <>
      <Pressable
        onPress={handlePress}
        accessibilityRole="button"
        accessibilityLabel={`${campaign.name}, ${metaText}`}
        accessibilityHint="Opens the campaign report"
        style={({ pressed }) => [styles.row, pressed ? styles.rowPressed : null]}
      >
        <View style={styles.iconWrap}>
          <Icon name={visual.icon} size={18} color={visual.color} />
        </View>
        <View style={styles.textCol}>
          {/* #4972: names and meta wrap; nothing is ellipsised. */}
          <Text style={styles.title}>{campaign.name}</Text>
          {progressRow === null ? (
            <Text style={styles.meta}>{metaText}</Text>
          ) : (
            <CampaignSendingMeta
              campaignId={campaign.id}
              campaignName={campaign.name}
              held={progressRow.held}
              stopped={progressRow.stopped}
              fallback={<Text style={styles.meta}>{metaText}</Text>}
            />
          )}
        </View>
        <Icon name="chevR" size={16} color={color.text3} />
      </Pressable>
      {isLast === true ? null : <View style={styles.separator} />}
    </>
  );
};

const ICON_COLUMN_WIDTH = 18;

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    minHeight: 56,
  },
  rowPressed: {
    opacity: 0.78,
  },
  iconWrap: {
    width: ICON_COLUMN_WIDTH,
    alignItems: "center",
  },
  textCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  title: {
    ...type.body,
    color: color.text1,
  },
  meta: {
    ...type.small,
    color: color.text2,
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.line,
    marginLeft: space[4] + ICON_COLUMN_WIDTH + space[2],
  },
});
