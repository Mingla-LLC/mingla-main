/**
 * #4599 — Business web copy of the Ari action-row icons (see ariAnswerIcons.ts).
 * Per-icon deep module paths only (never the `lucide-react` barrel), so only
 * these four icons land in the lazy Ari chunk.
 */
import type React from "react";

type AriActionIcon = React.ComponentType<{
  size?: number;
  color?: string;
  strokeWidth?: number;
}>;

const iconOf = (mod: unknown): AriActionIcon =>
  ((mod as { __esModule?: boolean; default?: unknown })?.__esModule
    ? (mod as { default: unknown }).default
    : mod) as AriActionIcon;

/* eslint-disable @typescript-eslint/no-require-imports */
export const Copy = iconOf(require("lucide-react/dist/esm/icons/copy.js"));
export const Share2 = iconOf(require("lucide-react/dist/esm/icons/share-2.js"));
export const ThumbsDown = iconOf(
  require("lucide-react/dist/esm/icons/thumbs-down.js"),
);
export const ThumbsUp = iconOf(
  require("lucide-react/dist/esm/icons/thumbs-up.js"),
);
/* eslint-enable @typescript-eslint/no-require-imports */
