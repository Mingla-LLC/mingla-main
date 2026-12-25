/**
 * #5023 — "The evening": the curve rises when more events start, and the line is you.
 * Nothing moves, so there is nothing to switch off for reduced motion. The picture is hidden from
 * screen readers; the tile around it says the same thing in words (`curveInWords`).
 */
import React, { useId, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Svg, { Defs, LinearGradient, Path, RadialGradient, Rect, Stop } from "react-native-svg";

import { radius, space, type } from "../../constants/designSystem";
import type { HostTheme } from "../../hooks/useHostTheme";
import type { CityReportItem } from "../../types/cityReport";
import { axisLabels, curvePath, curveShape, CURVE_HEIGHT, partFor, shortTime } from "../../utils/cityReport";
import type { CityReportPalette } from "./cityReportTheme";

const DOT = 13;
const LABEL_WIDTH = 132;

export const CityReportCurve: React.FC<{
  items: readonly CityReportItem[];
  selfTime: string | null;
  theme: HostTheme;
  palette: CityReportPalette;
  /** The side padding of the card around it, so the axis lines up with the text. */
  inset?: number;
}> = ({ items, selfTime, theme, palette, inset = space[4] }) => {
  const id = useId().replace(/:/g, "");
  const [width, setWidth] = useState(320);
  const shape = useMemo(() => curveShape(items, selfTime), [items, selfTime]);
  const line = curvePath(shape.points, width);
  const [first, , last] = axisLabels(partFor(selfTime));
  const selfX = shape.self === null ? null : Math.min(width - DOT, Math.max(DOT, shape.self.x * width));
  const labelLeft =
    selfX === null ? 0 : Math.min(width - LABEL_WIDTH - inset, Math.max(inset, selfX - LABEL_WIDTH / 2));
  const labelAlign =
    selfX === null || labelLeft === selfX - LABEL_WIDTH / 2 ? "center" : labelLeft === inset ? "left" : "right";
  // The end labels step aside when "You, 6 PM" sits on top of them.
  const showFirst = selfX === null || selfX > width * 0.32;
  const showLast = selfX === null || selfX < width * 0.68;
  return (
    <View
      onLayout={(event) => {
        const next = Math.round(event.nativeEvent.layout.width);
        if (next > 0) setWidth(next);
      }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      testID="city-report-curve"
    >
      <View style={styles.plot}>
        <Svg width={width} height={CURVE_HEIGHT} viewBox={`0 0 ${width} ${CURVE_HEIGHT}`}>
          <Defs>
            <LinearGradient id={`${id}f`} x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={palette.area} stopOpacity={palette.areaOpacity} />
              <Stop offset="1" stopColor={palette.edge} stopOpacity={0} />
            </LinearGradient>
            <LinearGradient id={`${id}s`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2={width} y2="0">
              <Stop offset="0" stopColor={palette.edge} stopOpacity={0.25} />
              <Stop offset="0.22" stopColor={palette.peak} stopOpacity={1} />
              <Stop offset="0.7" stopColor={palette.late} stopOpacity={1} />
              <Stop offset="1" stopColor={palette.edge} stopOpacity={0.25} />
            </LinearGradient>
            <RadialGradient id={`${id}g`} cx="50%" cy="110%" rx="60%" ry="100%" fx="50%" fy="110%">
              <Stop offset="0" stopColor={palette.edge} stopOpacity={palette.glowOpacity} />
              <Stop offset="1" stopColor={palette.edge} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Rect x="0" y="0" width={width} height={CURVE_HEIGHT} fill={`url(#${id}g)`} />
          <Path d={`${line} L${width},${CURVE_HEIGHT} L0,${CURVE_HEIGHT}Z`} fill={`url(#${id}f)`} />
          <Path d={line} fill="none" stroke={`url(#${id}s)`} strokeWidth={2.5} strokeLinejoin="round" />
        </Svg>
        {selfX === null || shape.self === null ? null : (
          <>
            <View style={[styles.marker, { left: selfX - 0.75, backgroundColor: palette.marker }]} />
            <View
              style={[
                styles.halo,
                { left: selfX - DOT / 2 - 4, top: shape.self.y - DOT / 2 - 4, backgroundColor: palette.halo },
              ]}
            >
              <View style={[styles.dot, { backgroundColor: palette.marker }]} />
            </View>
          </>
        )}
      </View>
      <View style={[styles.axis, { paddingHorizontal: inset }]}>
        <Text style={[styles.axisText, { color: theme.text2 }]}>{showFirst ? first : ""}</Text>
        <Text style={[styles.axisText, { color: theme.text2 }]}>{showLast ? last : ""}</Text>
        {selfX === null || selfTime === null ? null : (
          <Text
            style={[styles.axisText, styles.you, { left: labelLeft, textAlign: labelAlign, color: theme.text1 }]}
          >
            {`You, ${shortTime(selfTime)}`}
          </Text>
        )}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  plot: { height: CURVE_HEIGHT },
  marker: { position: "absolute", top: 0, bottom: 0, width: 1.5, opacity: 0.7 },
  halo: {
    position: "absolute",
    width: DOT + 8,
    height: DOT + 8,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  dot: { width: DOT, height: DOT, borderRadius: radius.full },
  axis: { flexDirection: "row", justifyContent: "space-between", marginTop: space[2] },
  axisText: { ...type.caption, fontWeight: "400" },
  you: { position: "absolute", top: 0, width: LABEL_WIDTH, fontWeight: "600" },
});
