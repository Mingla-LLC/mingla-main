/**
 * #4599 compact cards (design section 6) — the 14 px line icons in front of a
 * card fact and an events-row meta line. The shared Icon set has calendar,
 * location, link, globe and users; the lock is drawn here so the shared
 * (eager) icon file does not grow. Ari chunk only.
 */
import React from "react";
import Svg, { Path, Rect } from "react-native-svg";

import { Icon } from "../ui/Icon";

export type AriFactIconName = "calendar" | "location" | "link" | "globe" | "users" | "lock";

export const AriFactIcon: React.FC<{ name: AriFactIconName; color: string; size?: number }> = ({
  name,
  color,
  size = 14,
}) => {
  if (name !== "lock") return <Icon name={name} size={size} color={color} />;
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Rect x={5} y={10.5} width={14} height={10} rx={2.5} />
      <Path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
    </Svg>
  );
};

/** The icon for who can find an event: link only, guest list only, anyone. */
export function visibilityFactIcon(value: string): AriFactIconName {
  if (value === "private") return "lock";
  if (value === "unlisted") return "link";
  return "globe";
}
