import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { ariThread, color, space, type } from "../../constants/designSystem";
import type { AriWorkTrailV1 } from "../../services/agentChatService";

const OUTCOMES = new Set(["ok", "empty", "failed"]);

export function parseAriWorkTrail(value: unknown): AriWorkTrailV1 | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    row.v !== 1 ||
    !Array.isArray(row.steps) ||
    row.steps.length === 0 ||
    row.steps.length > 8 ||
    typeof row.checked_count !== "number" ||
    !Number.isInteger(row.checked_count) ||
    row.checked_count < 0 ||
    typeof row.elapsed_ms !== "number" ||
    !Number.isFinite(row.elapsed_ms) ||
    row.elapsed_ms < 0
  )
    return null;
  const steps = row.steps.flatMap((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const step = value as Record<string, unknown>;
    if (
      typeof step.label_key !== "string" ||
      typeof step.label !== "string" ||
      !step.label.trim() ||
      step.label.length > 80 ||
      !OUTCOMES.has(String(step.outcome))
    )
      return [];
    return [
      {
        label_key: step.label_key,
        label: step.label.trim(),
        outcome: step.outcome as "ok" | "empty" | "failed",
      },
    ];
  });
  if (steps.length !== row.steps.length) return null;
  return {
    v: 1,
    steps,
    checked_count: row.checked_count,
    elapsed_ms: Math.floor(row.elapsed_ms),
  };
}

export function ariWorkTrailElapsedMs(args: {
  ownerCreatedAt?: string | null;
  assistantCreatedAt?: string | null;
  fallbackMs: number;
}): number {
  const owner = Date.parse(args.ownerCreatedAt ?? "");
  const assistant = Date.parse(args.assistantCreatedAt ?? "");
  return Number.isFinite(owner) &&
    Number.isFinite(assistant) &&
    assistant >= owner
    ? assistant - owner
    : Math.max(0, args.fallbackMs);
}

export const AriWorkTrail: React.FC<{
  trail: AriWorkTrailV1;
  wallElapsedMs?: number;
}> = ({ trail, wallElapsedMs }) => {
  const [expanded, setExpanded] = useState(false);
  const seconds = Math.max(
    1,
    Math.round((wallElapsedMs ?? trail.elapsed_ms) / 1_000),
  );
  return (
    <View style={styles.wrap}>
      <Pressable
        onPress={() => setExpanded((current) => !current)}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`Ari checked ${trail.checked_count} items in ${seconds} seconds`}
        style={styles.summary}
      >
        <Text style={styles.heading}>
          Checked {trail.checked_count}{" "}
          {trail.checked_count === 1 ? "thing" : "things"} · {seconds}s
        </Text>
        <Text
          accessible={false}
          style={[styles.chevron, expanded && styles.chevronExpanded]}
        >
          ›
        </Text>
      </Pressable>
      {expanded
        ? trail.steps.map((step, index) => (
            <Text key={`${step.label_key}:${index}`} style={styles.step}>
              {step.outcome === "failed" ? "Couldn’t check" : "Checked"} ·{" "}
              {step.label}
            </Text>
          ))
        : null}
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: {
    marginLeft: 24 + ariThread.orbGap,
    marginTop: space[1],
    maxWidth: ariThread.bubbleMaxWidth,
    gap: 2,
  },
  summary: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    paddingVertical: space[1],
  },
  heading: {
    ...type.label,
    color: color.text2,
  },
  chevron: {
    ...type.label,
    color: color.text2,
  },
  chevronExpanded: {
    transform: [{ rotate: "90deg" }],
  },
  step: {
    ...type.caption,
    color: color.text3,
    paddingLeft: space[2],
  },
});
