// @ts-ignore shared package React resolves through each app workspace.
import React from "react";
import { AccessibilityInfo, Platform, StyleSheet } from "react-native";

import type { EventCoverMediaType } from "./types";

const MAX_DESCRIPTION_CODE_POINTS = 300;

export const normalizeHeroMediaText = (
  value: unknown,
  maximumCodePoints: number = MAX_DESCRIPTION_CODE_POINTS,
): string | null => {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/\s+/gu, " ");
  if (normalized.length === 0) return null;
  return Array.from(normalized).slice(0, maximumCodePoints).join("");
};

export interface HeroMediaAccessibleLabelInput {
  subject: string | null | undefined;
  mediaType: EventCoverMediaType | null | undefined;
  position: number;
  total: number;
  description?: string | null;
  /** issue #4921 — 1-based stop (or trip day) a photo came from. Adds "photo from stop k". */
  stopNumber?: number | null;
}

export const buildHeroMediaAccessibleLabel = ({
  subject,
  mediaType,
  position,
  total,
  description,
  stopNumber,
}: HeroMediaAccessibleLabelInput): string | null => {
  const normalizedSubject = normalizeHeroMediaText(subject);
  if (normalizedSubject === null || total < 1 || position < 1 || position > total) {
    return null;
  }
  const kind = mediaType === "video" ? "Video cover" : "Photo";
  const fromStop =
    typeof stopNumber === "number" && stopNumber >= 1
      ? `, photo from stop ${stopNumber}`
      : "";
  const fallback = `${kind} ${position} of ${total} for ${normalizedSubject}`;
  const base = `${fallback}${fromStop}`;
  const normalizedDescription = normalizeHeroMediaText(description);
  return normalizedDescription === null ? base : `${base}: ${normalizedDescription}`;
};

const useHeroMediaChangeAnnouncement = (
  activeIndex: number,
  accessibleLabel: string | null,
): string => {
  const previousIndexRef = React.useRef(activeIndex);
  const [webMessage, setWebMessage] = React.useState("");

  React.useEffect(() => {
    const previousIndex = previousIndexRef.current;
    previousIndexRef.current = activeIndex;
    if (previousIndex === activeIndex || accessibleLabel === null) return;
    const message = `Now showing ${accessibleLabel}`;
    if (Platform.OS === "web") {
      setWebMessage(message);
      return;
    }
    AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });
  }, [accessibleLabel, activeIndex]);

  return webMessage;
};

export interface HeroMediaChangeAnnouncerProps {
  activeIndex: number;
  accessibleLabel: string | null;
  testID?: string;
}

interface WebHeroMediaLiveRegionProps {
  "aria-live": "polite";
  "aria-atomic": true;
  children?: React.ReactNode;
  style: React.CSSProperties;
  testID?: string;
}

const WebHeroMediaLiveRegion = ({
  "aria-live": ariaLive,
  "aria-atomic": ariaAtomic,
  children,
  style,
  testID,
}: WebHeroMediaLiveRegionProps) =>
  React.createElement(
    "div",
    {
      "aria-live": ariaLive,
      "aria-atomic": ariaAtomic,
      "data-testid": testID,
      style,
    },
    children,
  );

export const HeroMediaChangeAnnouncer = (
  props: HeroMediaChangeAnnouncerProps,
) => {
  const { activeIndex, accessibleLabel, testID } = props;
  const message = useHeroMediaChangeAnnouncement(activeIndex, accessibleLabel);
  if (Platform.OS !== "web") return null;
  return (
    <WebHeroMediaLiveRegion
      aria-live="polite"
      aria-atomic={true}
      style={styles.visuallyHidden}
      testID={testID}
    >
      {message}
    </WebHeroMediaLiveRegion>
  );
};

const styles = StyleSheet.create({
  visuallyHidden: {
    position: "absolute",
    width: 1,
    height: 1,
    overflow: "hidden",
    opacity: 0,
  },
});
