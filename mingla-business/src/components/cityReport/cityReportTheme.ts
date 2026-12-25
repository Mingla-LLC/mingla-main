/**
 * #5023 — the colours City report needs beyond the Host theme, light (paper) and dark. Every value
 * is a design-system token.
 *
 * Mounted with `useHostShellTheme` (dark) because the pages around it have not had their light
 * phase; `useCityReportTheme` is the one line to change when they do.
 */
import { color } from "../../constants/designSystem";
import { useHostShellTheme, type HostTheme } from "../../hooks/useHostTheme";

export const useCityReportTheme = (): HostTheme => useHostShellTheme();

export interface CityReportPalette {
  /** Curve: line ends, line middle, line late, area top and glow. */
  edge: string;
  peak: string;
  late: string;
  area: string;
  areaOpacity: number;
  glowOpacity: number;
  marker: string;
  halo: string;
  well: string;
  track: string;
  barYou: string;
  barBig: string;
  barOther: string;
  pillFill: string;
  pillText: string;
  goodFill: string;
  goodText: string;
  warnFill: string;
  warnText: string;
  chipOnFill: string;
  chipOnText: string;
}

export const cityReportPalette = (theme: HostTheme): CityReportPalette =>
  theme.scheme === "light"
    ? {
        edge: color.accent,
        peak: color.accent,
        late: color.accent,
        area: color.accent,
        areaOpacity: 0.28,
        glowOpacity: 0.08,
        marker: color.paperUi.text1,
        halo: color.paperUi.track,
        well: color.paperUi.tile,
        track: color.paperUi.track,
        barYou: color.paperUi.text1,
        barBig: color.accent,
        barOther: color.paperUi.text3,
        pillFill: color.paperUi.tile,
        pillText: color.paperUi.text1,
        goodFill: color.paperUi.successFill,
        goodText: color.onPaper.success,
        warnFill: color.onPaper.warningFill,
        warnText: color.onPaper.accent,
        chipOnFill: color.paperUi.text1,
        chipOnText: color.paperUi.card,
      }
    : {
        edge: color.accent,
        peak: color.warningText,
        late: color.accentText,
        area: color.warningText,
        areaOpacity: 0.5,
        glowOpacity: 0.15,
        marker: color.paper,
        halo: color.linkUnderline,
        well: color.fill.tile,
        track: color.fill.tile,
        barYou: color.paper,
        barBig: color.warningText,
        barOther: color.text2,
        pillFill: color.fill.tile,
        pillText: color.text2,
        goodFill: color.solidTint.success,
        goodText: color.successText,
        warnFill: color.solidTint.warning,
        warnText: color.warningText,
        chipOnFill: color.paper,
        chipOnText: color.textOnSelected,
      };
