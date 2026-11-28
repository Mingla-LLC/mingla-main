/** Issue #4637 — owner copy and additive metadata for inline Ari state. */

function cleanNote(value: unknown): string {
  if (typeof value !== "string") return "that preference";
  const text = value.replace(/\s+/g, " ").trim().slice(0, 180);
  return text || "that preference";
}

export function ariInlineStateReply(
  toolName: string,
  args: Record<string, unknown>,
  brandName?: string | null,
): string {
  if (toolName === "remember_note") {
    const scope = args.scope === "brand"
      ? (brandName?.trim() || "this brand")
      : "you";
    return `Noted for ${scope}: ${cleanNote(args.text)}.`;
  }
  if (toolName === "forget_memory_note") {
    return "I removed that saved note.";
  }
  if (toolName === "update_onboarding_plan") {
    return "I updated your Ari setup plan.";
  }
  return "I saved that dated finding without changing the public brand details.";
}

export function ariInlineStateStructuredData(
  toolName: string,
  args: Record<string, unknown>,
  result: unknown,
): Record<string, unknown> {
  if (toolName !== "remember_note") return { agent_state_saved: true };
  const row = result && typeof result === "object" && !Array.isArray(result)
    ? result as Record<string, unknown>
    : null;
  return {
    memory_saved: {
      scope: args.scope === "brand" ? "brand" : "user",
      brand_id: args.scope === "brand" && typeof args.brand_id === "string"
        ? args.brand_id
        : null,
      note_id: typeof row?.id === "string" ? row.id : null,
    },
  };
}
