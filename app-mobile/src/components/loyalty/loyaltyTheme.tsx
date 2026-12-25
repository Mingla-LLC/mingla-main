/**
 * #5022 — colours for the loyalty screens. The app's Profile and Purchases are
 * dark, so dark is what people get; the light set is ready for the day the app
 * follows the phone's own setting, and only `LoyaltyLook` has to say so.
 */
import React, { createContext, useContext } from "react";

import { PURCHASE_SHEET_COLORS } from "../purchases/purchaseSheetTheme";

export interface LoyaltyColors {
  screen: string;
  card: string;
  sheet: string;
  border: string;
  text: string;
  textSoft: string;
  fill: string;
  accent: string;
  /** Words and marks on the accent. */
  onAccent: string;
  /** The accent as words on the screen. */
  accentText: string;
  accentTint: string;
  handle: string;
}

const DARK: LoyaltyColors = {
  screen: PURCHASE_SHEET_COLORS.screen,
  card: PURCHASE_SHEET_COLORS.card,
  sheet: PURCHASE_SHEET_COLORS.sheet,
  border: PURCHASE_SHEET_COLORS.border,
  text: PURCHASE_SHEET_COLORS.text,
  textSoft: "rgba(255,255,255,0.72)",
  fill: "rgba(255,255,255,0.10)",
  accent: PURCHASE_SHEET_COLORS.accent,
  onAccent: "#1a0f06",
  accentText: "#f59a56",
  accentTint: PURCHASE_SHEET_COLORS.accentTint,
  handle: "rgba(255,255,255,0.26)",
};

const LIGHT: LoyaltyColors = {
  screen: "#f4f4f7",
  card: "#ffffff",
  sheet: "#ffffff",
  border: "rgba(0,0,0,0.10)",
  text: "#111114",
  textSoft: "#56565e",
  fill: "rgba(0,0,0,0.06)",
  accent: PURCHASE_SHEET_COLORS.accent,
  onAccent: "#1a0f06",
  accentText: "#9a4309",
  accentTint: "#fdeee2",
  handle: "rgba(0,0,0,0.22)",
};

const LookContext = createContext<LoyaltyColors>(DARK);

export function LoyaltyLook({
  look,
  children,
}: {
  look: "dark" | "light";
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <LookContext.Provider value={look === "light" ? LIGHT : DARK}>{children}</LookContext.Provider>
  );
}

export function useLoyaltyColors(): LoyaltyColors {
  return useContext(LookContext);
}
