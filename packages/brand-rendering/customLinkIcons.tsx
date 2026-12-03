// #4737 — the auto icon for a brand's own link (D6). The glyphs come from the
// same stroke icon set the brand page's social row already uses
// (lucide-react-native, a peer dependency of this package), so no new icon
// library and one stroke style across socials and links.
// #4737 rework (P1-1): only glyphs the business-web lucide shim already
// carries, because that shim's icon map is eager boot code (each new glyph
// there costs boot bytes on every guest page).
import React from "react";
import {
  CalendarCheck,
  FileText,
  Flag,
  Globe2,
  Music2,
  Play,
  ShoppingBag,
  Ticket,
} from "lucide-react-native";
import type { LucideIcon } from "lucide-react-native";

import { customLinkIconKind, type CustomLinkIconKind } from "./customLinks";

const ICONS: Record<CustomLinkIconKind, LucideIcon> = {
  music: Music2,
  ticket: Ticket,
  booking: CalendarCheck,
  video: Play,
  shop: ShoppingBag,
  newsletter: FileText,
  map: Flag,
  link: Globe2,
};

export interface CustomLinkIconProps {
  url: string;
  color: string;
  size?: number;
}

export const CustomLinkIcon: React.FC<CustomLinkIconProps> = ({
  url,
  color,
  size = 18,
}: CustomLinkIconProps) => {
  const Icon = ICONS[customLinkIconKind(url)];
  return <Icon size={size} color={color} strokeWidth={1.9} />;
};
