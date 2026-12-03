// #4737 — the auto icon for a brand's own link (D6). The glyphs come from the
// same stroke icon set the brand page's social row already uses
// (lucide-react-native, a peer dependency of this package), so no new icon
// library and one stroke style across socials and links.
import React from "react";
import {
  CalendarCheck,
  Link2,
  MapPin,
  Music2,
  Newspaper,
  ShoppingBag,
  SquarePlay,
  Ticket,
} from "lucide-react-native";
import type { LucideIcon } from "lucide-react-native";

import { customLinkIconKind, type CustomLinkIconKind } from "./customLinks";

const ICONS: Record<CustomLinkIconKind, LucideIcon> = {
  music: Music2,
  ticket: Ticket,
  booking: CalendarCheck,
  video: SquarePlay,
  shop: ShoppingBag,
  newsletter: Newspaper,
  map: MapPin,
  link: Link2,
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
