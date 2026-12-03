// Ari multi-model — one provider-neutral reading of Ari's transcript.
//
// Ari stores and builds every conversation in Gemini's `contents` shape
// (role user/model, text / inlineData / functionCall / functionResponse
// parts). Rather than rewrite the 11k-line agent-chat around a new shape, the
// other providers' adapters translate FROM that shape at the edge, and this
// module does the part they share:
//
//   1. Consecutive same-role turns merge (agent-chat appends each tool
//      observation as its own user turn).
//   2. Tool calls and results are PAIRED. Claude and OpenAI both refuse a
//      request where a call has no result or a result has no call, and both
//      need an id that ties the two together; Gemini's shape has no ids. Each
//      call in a model turn is matched, by name in order, to a result in the
//      user turn right after it, and the pair gets a synthesized id. Anything
//      left unpaired is rewritten as a plain-words record of the step, the
//      same repair agentGeminiContents.ts applies for Gemini (#3605): the
//      model keeps what it knew, the provider gets a shape it accepts.
//   3. The transcript starts and ends on a user turn. Both providers need the
//      first turn to be the user's, and the current Claude models reject a
//      trailing assistant turn (prefill) outright.
//
// Gemini's opaque thoughtSignature is dropped here: it means nothing to
// another provider. The other providers' own reasoning state is not carried
// across calls either: Ari rebuilds and edits its history between calls, and
// Claude's preserved-thinking check rejects replayed thinking whose history
// was edited, so the neutral transcript sends text and tool calls only.

import type { GeminiContentMessage } from "./agentGemini.ts";
import {
  HISTORY_CALL_NOTE,
  HISTORY_RESULT_NOTE,
} from "./agentGeminiContents.ts";

export type NeutralPart =
  | { kind: "text"; text: string }
  | { kind: "inline"; mimeType: string; data: string }
  | { kind: "call"; id: string; name: string; args: Record<string, unknown> }
  | {
    kind: "result";
    id: string;
    name: string;
    response: Record<string, unknown>;
  };

export interface NeutralTurn {
  role: "user" | "assistant";
  parts: NeutralPart[];
}

/** Said in place of a missing user turn at the start or end. */
export const NEUTRAL_CONTINUE_TEXT = "Continue.";

type GeminiPart = GeminiContentMessage["parts"][number];

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value ?? null) ?? "null";
  } catch {
    return "null";
  }
}

function plainRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function mergeTurns(
  contents: readonly GeminiContentMessage[],
): Array<{ role: "user" | "assistant"; parts: GeminiPart[] }> {
  const merged: Array<{ role: "user" | "assistant"; parts: GeminiPart[] }> = [];
  for (const content of contents) {
    const role = content.role === "model" ? "assistant" : "user";
    const parts = Array.isArray(content.parts) ? content.parts : [];
    if (parts.length === 0) continue;
    const last = merged.at(-1);
    if (last && last.role === role) last.parts.push(...parts);
    else merged.push({ role, parts: [...parts] });
  }
  return merged;
}

/**
 * The neutral, paired transcript. `idPrefix` keeps ids in each provider's
 * expected alphabet (Claude: toolu_…, OpenAI: call_…).
 */
export function toNeutralTranscript(
  contents: readonly GeminiContentMessage[],
  idPrefix: string,
): NeutralTurn[] {
  const merged = mergeTurns(contents);
  const out: NeutralTurn[] = [];
  // Results the previous assistant turn is waiting for: name -> queue of ids.
  let pending = new Map<string, string[]>();

  merged.forEach((turn, turnIndex) => {
    const parts: NeutralPart[] = [];
    if (turn.role === "assistant") {
      const next = merged[turnIndex + 1];
      // How many results of each tool the following user turn carries.
      const available = new Map<string, number>();
      if (next?.role === "user") {
        for (const part of next.parts) {
          if ("functionResponse" in part && part.functionResponse) {
            const name = part.functionResponse.name;
            available.set(name, (available.get(name) ?? 0) + 1);
          }
        }
      }
      const waiting = new Map<string, string[]>();
      let callIndex = 0;
      for (const part of turn.parts) {
        if ("functionCall" in part && part.functionCall) {
          const name = part.functionCall.name;
          const left = available.get(name) ?? 0;
          if (left > 0) {
            available.set(name, left - 1);
            const id = `${idPrefix}${turnIndex}_${callIndex++}`;
            parts.push({
              kind: "call",
              id,
              name,
              args: plainRecord(part.functionCall.args),
            });
            waiting.set(name, [...(waiting.get(name) ?? []), id]);
          } else {
            parts.push({
              kind: "text",
              text: `${HISTORY_CALL_NOTE} ${name} with ${
                safeJson(part.functionCall.args)
              }.`,
            });
          }
        } else if ("text" in part && typeof part.text === "string") {
          if (part.text.trim()) parts.push({ kind: "text", text: part.text });
        } else if ("functionResponse" in part && part.functionResponse) {
          // A result inside a model turn cannot be paired; keep its words.
          parts.push({
            kind: "text",
            text:
              `${HISTORY_RESULT_NOTE} ${part.functionResponse.name} returned: ${
                safeJson(part.functionResponse.response)
              }`,
          });
        }
        // inlineData in a model turn has no meaning to either provider.
      }
      pending = waiting;
    } else {
      const results: NeutralPart[] = [];
      for (const part of turn.parts) {
        if ("functionResponse" in part && part.functionResponse) {
          const name = part.functionResponse.name;
          const ids = pending.get(name);
          const id = ids?.shift();
          if (id) {
            results.push({
              kind: "result",
              id,
              name,
              response: plainRecord(part.functionResponse.response),
            });
          } else {
            parts.push({
              kind: "text",
              text: `${HISTORY_RESULT_NOTE} ${name} returned: ${
                safeJson(part.functionResponse.response)
              }`,
            });
          }
        } else if ("inlineData" in part && part.inlineData) {
          parts.push({
            kind: "inline",
            mimeType: part.inlineData.mimeType,
            data: part.inlineData.data,
          });
        } else if ("text" in part && typeof part.text === "string") {
          if (part.text.trim()) parts.push({ kind: "text", text: part.text });
        } else if ("functionCall" in part && part.functionCall) {
          parts.push({
            kind: "text",
            text: `${HISTORY_CALL_NOTE} ${part.functionCall.name} with ${
              safeJson(part.functionCall.args)
            }.`,
          });
        }
      }
      // Both providers want the results first in the turn that answers a call.
      parts.unshift(...results);
      pending = new Map();
    }
    if (parts.length > 0) out.push({ role: turn.role, parts });
  });

  // Dropping an empty turn can leave two same-role turns side by side.
  const compact: NeutralTurn[] = [];
  for (const turn of out) {
    const last = compact.at(-1);
    if (last && last.role === turn.role) last.parts.push(...turn.parts);
    else compact.push({ role: turn.role, parts: [...turn.parts] });
  }
  if (compact[0]?.role !== "user") {
    compact.unshift({
      role: "user",
      parts: [{ kind: "text", text: NEUTRAL_CONTINUE_TEXT }],
    });
  }
  if (compact.at(-1)?.role !== "user") {
    compact.push({
      role: "user",
      parts: [{ kind: "text", text: NEUTRAL_CONTINUE_TEXT }],
    });
  }
  return compact;
}

/** Every inline attachment type in a transcript, lower-cased. */
export function inlineMimeTypes(
  contents: readonly GeminiContentMessage[],
): string[] {
  const types = new Set<string>();
  for (const content of contents) {
    for (const part of content.parts ?? []) {
      if ("inlineData" in part && part.inlineData?.mimeType) {
        types.add(part.inlineData.mimeType.toLowerCase());
      }
    }
  }
  return [...types];
}

/** A text attachment's words; invalid base64 or UTF-8 reads as empty. */
export function decodeTextAttachment(data: string): string {
  try {
    const binary = atob(data);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return "";
  }
}

/**
 * Ari's tool and response schemas use Gemini's typed subset. Both other
 * providers take standard JSON Schema; this converts and drops the keywords a
 * strict validator on either side may refuse. The caller still validates
 * every value the model returns, so a dropped bound is a hint lost, not a
 * check lost.
 */
const DROPPED_SCHEMA_KEYWORDS = new Set([
  "propertyOrdering",
  "nullable",
  "example",
  "default",
  "title",
  "format",
  "pattern",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "minProperties",
  "maxProperties",
]);

export function toProviderJsonSchema(
  schema: unknown,
  options: { closeObjects: boolean },
): unknown {
  if (Array.isArray(schema)) {
    return schema.map((entry) => toProviderJsonSchema(entry, options));
  }
  if (!schema || typeof schema !== "object") return schema;
  const source = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (DROPPED_SCHEMA_KEYWORDS.has(key)) continue;
    if (key === "type" && typeof value === "string") {
      const lower = value.toLowerCase();
      out.type = source.nullable === true ? [lower, "null"] : lower;
      continue;
    }
    if (key === "enum" && Array.isArray(value)) {
      out.enum = source.nullable === true && !value.includes(null)
        ? [...value, null]
        : [...value];
      continue;
    }
    if (key === "properties" && value && typeof value === "object") {
      out.properties = Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map((
          [name, child],
        ) => [name, toProviderJsonSchema(child, options)]),
      );
      continue;
    }
    if (key === "items" || key === "anyOf") {
      out[key] = toProviderJsonSchema(value, options);
      continue;
    }
    out[key] = value;
  }
  const isObject = out.type === "object" ||
    (Array.isArray(out.type) && out.type.includes("object"));
  if (isObject) {
    if (!out.properties) out.properties = {};
    if (options.closeObjects) out.additionalProperties = false;
  }
  return out;
}
