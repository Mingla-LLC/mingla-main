/**
 * Issue #4637 — source-derived identity for a recorded Ari evaluation.
 *
 * The prompt, model and declarations come from the same modules the edge
 * runtime uses. The digest is deliberately two-level: each complete model
 * declaration is canonicalized and hashed, then the name/hash rows are
 * sorted by ASCII code unit and hashed again. This keeps the attestation
 * compact while making any declaration drift visible.
 */

import {
  ariTurnAgentTools,
  ariTurnToolDeclarations,
} from "../../../supabase/functions/_shared/ariRolloutTurn.ts";
import { PROMPT_VERSION } from "../../../supabase/functions/_shared/agentSystemPrompt.ts";
import { GEMINI_MODEL_ID } from "../../../supabase/functions/_shared/geminiModel.ts";

type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | {
      [key: string]: JsonValue;
    };

export function canonicalJson(value: JsonValue): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function compareAscii(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export async function ariRuntimeIdentity() {
  const declarations = ariTurnToolDeclarations(ariTurnAgentTools(true), true);
  const duplicateNames = declarations
    .map((item) => item.name)
    .filter((name, index, names) => names.indexOf(name) !== index);
  if (duplicateNames.length > 0) {
    throw new Error(
      `duplicate Ari tool declarations: ${[...new Set(duplicateNames)].join(
        ", ",
      )}`,
    );
  }
  const declarationRows = await Promise.all(
    declarations.map(async (item) => ({
      name: item.name,
      declaration_hash: await sha256Hex(
        canonicalJson(item as unknown as JsonValue),
      ),
    })),
  );
  declarationRows.sort((left, right) => compareAscii(left.name, right.name));
  return {
    prompt_version: PROMPT_VERSION,
    model_id: GEMINI_MODEL_ID,
    tool_registry_digest: await sha256Hex(
      canonicalJson(declarationRows as unknown as JsonValue),
    ),
    tool_count: declarationRows.length,
  };
}

if (import.meta.main) {
  console.log(JSON.stringify(await ariRuntimeIdentity()));
}
