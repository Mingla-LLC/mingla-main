/** Issue #4637 — one bounded tool selection contract for both Ari paths. */

import { withBrandSetupTools } from "./agentBrandSetupTools.ts";
import type { AgentTool } from "./agentToolHelpers.ts";
import { isEventSettingsRequest } from "./ariAnswerShape.ts";
import {
  ARI_TOOLSET_KEYS,
  type AriToolsetKey,
  selectAriTools,
  toolBelongsTo,
} from "./agentToolsets.ts";

export interface AriTurnToolSelectionInput {
  all: readonly AgentTool[];
  toolsets: readonly AriToolsetKey[];
  text: string;
  maxTools: 12 | 16 | number;
  activeBrand: { default_currency: string | null } | null;
  targetToolName?: string | null;
  selected?: readonly AgentTool[];
}

/**
 * Select at most `maxTools` domain tools plus request_tools. Callers may pass
 * a special-lane selection; the same brand, target and event-settings rules
 * are then applied without changing that lane's ordering.
 */
export function selectTurnTools(
  input: AriTurnToolSelectionInput,
): AgentTool[] {
  const chosen = [
    ...(input.selected ?? selectAriTools(
      input.all,
      input.toolsets,
      input.maxTools,
      input.text,
    )),
  ];
  const byName = (name: string) => input.all.find((tool) => tool.name === name);

  const withSetup = withBrandSetupTools(
    chosen,
    input.all,
    input.activeBrand,
  );
  const unique = new Map<string, AgentTool>();
  for (const tool of withSetup) unique.set(tool.name, tool);
  const pinnedNames = new Set(
    withBrandSetupTools([], input.all, input.activeBrand).map((tool) =>
      tool.name
    ),
  );
  if (input.targetToolName) pinnedNames.add(input.targetToolName);
  if (isEventSettingsRequest(input.text)) pinnedNames.add("list_events");
  if (
    unique.has("list_events") || pinnedNames.has("list_events")
  ) {
    pinnedNames.add("get_event_settings");
  }
  pinnedNames.add("request_tools");
  for (const name of pinnedNames) {
    const tool = byName(name);
    if (tool) unique.set(name, tool);
  }

  const requestedTarget = input.targetToolName
    ? byName(input.targetToolName)
    : undefined;
  const staleDiscovery = new Set([
    "search_capabilities",
    "search_mingla_guide",
    "get_capability_inventory",
  ]);
  // A registered target in this process is more current than discovery data.
  // Put it first and do not let a stale guide claim it is unavailable.
  const domain = [
    ...(requestedTarget ? [requestedTarget] : []),
    ...[...unique.values()].filter((tool) =>
      tool.name !== "request_tools" &&
      tool.name !== requestedTarget?.name &&
      (!requestedTarget || !staleDiscovery.has(tool.name))
    ),
  ];
  const window = domain.slice(0, input.maxTools);
  for (const name of pinnedNames) {
    if (name === "request_tools" || window.some((tool) => tool.name === name)) {
      continue;
    }
    const required = unique.get(name);
    if (!required) continue;
    const replaceAt = window.findLastIndex((tool) =>
      !pinnedNames.has(tool.name)
    );
    if (replaceAt >= 0) window[replaceAt] = required;
    else if (window.length < input.maxTools) window.push(required);
  }
  const requestTools = unique.get("request_tools");
  return [...window, ...(requestTools ? [requestTools] : [])];
}

/** Fail-closed registry census used by the #4637 gate. */
export function unreachableAriToolNames(
  tools: readonly AgentTool[],
): string[] {
  return tools.flatMap((tool) =>
    ARI_TOOLSET_KEYS.some((key) => toolBelongsTo(tool.name, key))
      ? []
      : [tool.name]
  );
}
