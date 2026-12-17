/**
 * #4928 S3 — the few colours the Unfinished page needs beyond the Host theme (`useHostTheme`):
 * the quiet and warn status chips, the raised inner card and the recovered amount, in light
 * (paper) and dark. Every value is an existing design-system token.
 */
import { color } from "../../constants/designSystem";
import type { HostTheme } from "../../hooks/useHostTheme";

export interface UnfinishedPalette {
  chipFill: string;
  chipText: string;
  warnFill: string;
  warnText: string;
  raised: string;
  amount: string;
}

export const unfinishedPalette = (theme: HostTheme): UnfinishedPalette =>
  theme.scheme === "light"
    ? {
        // S3 test P4: the page canvas is this colour, so chips had no visible pill. The paper
        // line tone reads as a pill on the canvas and on cards, with text2 still legible.
        chipFill: color.paperUi.line,
        chipText: color.paperUi.text1,
        warnFill: color.onPaper.warningFill,
        warnText: color.onPaper.accent,
        raised: color.paperUi.canvas,
        amount: color.onPaper.accent,
      }
    : {
        chipFill: color.fill.tile,
        chipText: color.text2,
        warnFill: color.solidTint.warning,
        warnText: color.warningText,
        raised: color.fill.inset,
        amount: color.accentText,
      };
