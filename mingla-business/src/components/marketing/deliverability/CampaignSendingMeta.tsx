/**
 * CampaignSendingMeta — #4962. The meta line (and 4 pt bar) of a campaign row
 * whose email goes out gradually, is paused or was stopped: "Sending · 1,240 of
 * 3,800 · done by about 4:10 PM" instead of the wrong "Scheduled for…", and
 * "Stopped · 900 of 2,400 sent" once the host stopped it. A paced send between
 * batches still reads "Sending", never "Scheduled". Mounted only for paced or
 * held campaigns, so a plain campaign never makes the extra read.
 *
 * While the count is loading (or the read fails) it shows `fallback`, the row's
 * ordinary line, so the row never shows a wrong or empty state.
 */
import React from "react";
import { StyleSheet, Text } from "react-native";

import { type } from "../../../constants/designSystem";
import { useCampaignSendProgress } from "../../../hooks/marketing/useEmailDeliverability";
import { pausedMeta, stoppedMeta } from "../../../features/marketing/deliverabilityLabels";
import { pausedMetaA11y, sendProgressKind, sendingMeta, stoppedMetaA11y } from "../../../features/marketing/deliverabilityProgressCopy";
import type { HostScheme } from "../../../hooks/useHostTheme";
import { useDeliverabilityPalette } from "./deliverabilityPalette";
import { SendProgressBar } from "./SendProgressBar";

export interface CampaignSendingMetaProps {
  campaignId: string;
  campaignName: string;
  /** The brand's emails are on hold (or this campaign was held). */
  held: boolean;
  /** The host stopped this campaign (stopped_at): until the counts say so too, keep `fallback`. */
  stopped?: boolean;
  fallback: React.ReactElement;
  /** Injected for tests. */
  nowMs?: number;
  scheme?: HostScheme;
}

export const CampaignSendingMeta: React.FC<CampaignSendingMetaProps> = ({
  campaignId,
  campaignName,
  held,
  stopped = false,
  fallback,
  nowMs,
  scheme,
}) => {
  const palette = useDeliverabilityPalette(scheme);
  const progress = useCampaignSendProgress(campaignId).data ?? null;
  const kind = sendProgressKind(progress);
  const now = nowMs ?? Date.now();

  if (stopped && kind !== "stopped") return fallback;
  if (kind === "stopped") {
    return (
      <Text
        style={[styles.meta, { color: palette.warnTitle }]}
        accessibilityLabel={stoppedMetaA11y(campaignName, progress)}
        testID="campaign-meta-stopped"
      >
        {stoppedMeta(progress)}
      </Text>
    );
  }
  // #4972 — while the brand is held, a paced send waiting for its next slot is paused too: its
  // rest goes once the pause is lifted, not "done by about …".
  if (kind === "paused" || (held && kind !== "finished")) {
    return (
      <Text
        style={[styles.meta, { color: palette.warnTitle }]}
        accessibilityLabel={pausedMetaA11y(campaignName, progress)}
        testID="campaign-meta-paused"
      >
        {pausedMeta(progress)}
      </Text>
    );
  }
  if (progress === null || kind !== "sending") return fallback;
  return (
    <>
      <Text style={[styles.meta, { color: palette.text2 }]} testID="campaign-meta-sending">
        {sendingMeta(progress, now)}
      </Text>
      <SendProgressBar progress={progress} height={4} scheme={scheme} testID="campaign-meta-bar" />
    </>
  );
};

const styles = StyleSheet.create({
  meta: { ...type.small },
});
