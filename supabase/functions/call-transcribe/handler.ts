// #4847 E3 call-transcribe — a transcript and a summary for each stored call (S29.4 to S29.9).
//
// Scheduled caller only, and only while ops_settings.call_ai.on is true. Two steps per call:
//   1. the transcribe model hears the recording (inline audio, 60 s timeout) and writes it out;
//   2. the summary model reads the transcript with the card's names, the team's names, the six
//      outcomes (with call_back and spoke_follow_up told apart) and the rubric questions, and
//      answers JSON only. That JSON is checked here; anything off the schema is ai_status=failed.
// The database applies a confident outcome or asks the caller one question (crm_call_ai_result).
// Model ids are config (ops_settings.call_ai); the key is the existing GEMINI_API_KEY.
// Logs carry call ids only, never transcript text.
import { audioMimeType } from "../_shared/audioMime.ts";
import { fetchWithTimeout, json } from "../_shared/outreachHttp.ts";
import {
  GEMINI_MODEL_ID,
  geminiGenerateContentUrl,
} from "../_shared/geminiModel.ts";

export type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message?: string } | null }>;
export const OUTCOMES = [
  "demo_booked",
  "spoke_follow_up",
  "call_back",
  "no_answer",
  "not_interested",
  "wrong_number",
] as const;
export const MAX_INLINE_AUDIO = 20 * 1024 * 1024;

export interface Summary {
  summary: string;
  outcome: typeof OUTCOMES[number] | null;
  confidence: number;
  next_contact_at: string | null;
  promises: string[];
  answers: { key: string; answer: string }[];
  unsure: string[];
  cut_off: boolean;
}

/** The schema check. Returns the cleaned summary or null when anything is off. */
export function checkSummary(v: unknown): Summary | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const strs = (x: unknown) =>
    Array.isArray(x) &&
    x.every((s) => typeof s === "string" && s.length <= 300);
  if (
    typeof o.summary !== "string" || o.summary.length < 1 ||
    o.summary.length > 2000
  ) return null;
  if (
    o.outcome !== null &&
    !(OUTCOMES as readonly string[]).includes(String(o.outcome))
  ) return null;
  if (
    typeof o.confidence !== "number" ||
    !(o.confidence >= 0 && o.confidence <= 1)
  ) return null;
  if (
    o.next_contact_at !== null && o.next_contact_at !== undefined &&
    (typeof o.next_contact_at !== "string" ||
      Number.isNaN(Date.parse(o.next_contact_at)))
  ) return null;
  if (!strs(o.promises ?? []) || !strs(o.unsure ?? [])) return null;
  const answers = o.answers ?? [];
  if (
    !Array.isArray(answers) ||
    !answers.every((a) =>
      a && typeof a === "object" &&
      typeof (a as Record<string, unknown>).key === "string" &&
      typeof (a as Record<string, unknown>).answer === "string"
    )
  ) return null;
  if (typeof o.cut_off !== "boolean") return null;
  return {
    summary: o.summary,
    outcome: (o.outcome ?? null) as Summary["outcome"],
    confidence: o.confidence,
    next_contact_at: (o.next_contact_at as string | null | undefined) ?? null,
    promises: (o.promises as string[] | undefined) ?? [],
    answers: answers as Summary["answers"],
    unsure: (o.unsure as string[] | undefined) ?? [],
    cut_off: o.cut_off,
  };
}

export interface CallContext {
  call_id: string;
  recording_path: string | null;
  business: string | null;
  contact: string | null;
  team: string[];
  questions: { key: string; text: string }[];
  model: { transcribe_model?: string; summary_model?: string } | null;
}

export function summaryPrompt(ctx: CallContext, transcript: string): string {
  return [
    "You read one sales call between the Mingla team and a host (a venue, restaurant or event organiser).",
    `The business on the card: ${ctx.business ?? "unknown"}. Contact: ${
      ctx.contact ?? "unknown"
    }.`,
    `People on the Mingla team: ${
      ctx.team.join(", ") || "unknown"
    }. Use these spellings for names.`,
    "Pick the outcome from exactly these, or null if none fits:",
    "- demo_booked: a demo date and time was agreed on the call.",
    "- spoke_follow_up: a real conversation happened and Mingla follows up; nobody named a time to ring back.",
    "- call_back: the host asked to be rung back at a time they named (for example 'call me Friday at 2'), with little else said.",
    "- no_answer: nobody spoke for the host (voicemail, ringing out).",
    "- not_interested: the host said no.",
    "- wrong_number: the person is not the business on the card.",
    "Grading questions to listen for (answer only what was said): " +
    (ctx.questions.map((q) => `${q.key}: ${q.text}`).join(" | ") || "none"),
    'Answer JSON only: {"summary": string (2 to 4 short sentences), "outcome": one of the six or null,',
    '"confidence": 0 to 1, "next_contact_at": ISO date-time the host named or null, "promises": [what the Mingla caller',
    'promised to do, short imperative lines], "answers": [{"key", "answer"}], "unsure": [what you are unsure of],',
    '"cut_off": true if the recording ends mid-conversation}.',
    "Transcript:",
    transcript,
  ].join("\n");
}

export interface TranscribeDeps {
  isCron: (authorization: string | null) => Promise<boolean>;
  geminiKey: () => string | null;
  rpc: Rpc;
  download: (path: string) => Promise<Uint8Array | null>;
  fetcher?: typeof fetch;
  log?: (line: string) => void;
}

async function gemini(
  fetcher: typeof fetch,
  key: string,
  model: string,
  parts: unknown[],
  jsonOut: boolean,
  ms: number,
): Promise<string> {
  const res = await fetchWithTimeout(
    fetcher,
    geminiGenerateContentUrl(encodeURIComponent(model)),
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: jsonOut
          ? { responseMimeType: "application/json", temperature: 0 }
          : { temperature: 0 },
      }),
    },
    ms,
  );
  if (!res.ok) throw new Error(`model ${res.status}`);
  const out = await res.json() as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  const text =
    out.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ??
      "";
  if (!text) throw new Error("model gave no text");
  return text;
}

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

export async function handleTranscribe(
  req: Request,
  deps: TranscribeDeps,
): Promise<Response> {
  const log = deps.log ?? ((l: string) => console.log(l));
  if (req.method !== "POST") {
    return json(405, { ok: false, code: "method", message: "POST only." });
  }
  if (!(await deps.isCron(req.headers.get("authorization")))) {
    return json(401, {
      ok: false,
      code: "unauthorized",
      message: "Scheduled caller only.",
    });
  }
  const due = await deps.rpc("crm_calls_ai_due", { p_limit: 5 });
  if (due.error) {
    return json(500, {
      ok: false,
      code: "read_failed",
      message: due.error.message,
    });
  }
  const d = due.data as { on: boolean; calls: string[] };
  if (!d.on) return json(200, { ok: true, skipped: "off" });
  const key = deps.geminiKey();
  if (!key) {
    return json(503, {
      ok: false,
      code: "keys_missing",
      message: "GEMINI_API_KEY is not set.",
    });
  }
  const fetcher = deps.fetcher ?? fetch;
  let done = 0, failed = 0;
  for (const callId of d.calls) {
    const fail = async (why: string) => {
      failed++;
      log(`[call-transcribe] call ${callId}: ${why.slice(0, 120)}`);
      await deps.rpc("crm_call_ai_result", {
        p_call: callId,
        p_status: "failed",
        p_error: why.slice(0, 300),
      });
    };
    try {
      const c = await deps.rpc("crm_call_ai_context", { p_call: callId });
      if (c.error) {
        await fail(c.error.message ?? "context");
        continue;
      }
      const ctx = c.data as CallContext;
      if (!ctx.recording_path) {
        await fail("no recording");
        continue;
      }
      const audio = await deps.download(ctx.recording_path);
      if (!audio) {
        await fail("recording not found in storage");
        continue;
      }
      if (audio.length > MAX_INLINE_AUDIO) {
        await fail("recording over 20 MB for inline audio");
        continue;
      }
      // Model ids are config (ops_settings.call_ai); the repo's pinned model is the fallback.
      const tModel = ctx.model?.transcribe_model ?? GEMINI_MODEL_ID;
      const sModel = ctx.model?.summary_model ?? GEMINI_MODEL_ID;
      const names = [ctx.business, ctx.contact, ...ctx.team].filter(Boolean)
        .join(", ");
      const transcript = await gemini(
        fetcher,
        key,
        tModel,
        [
          {
            inline_data: { mime_type: audioMimeType(audio), data: b64(audio) },
          },
          {
            text:
              `Transcribe this phone call word for word. Label speakers as Mingla and Host. Names you may hear: ${names}.`,
          },
        ],
        false,
        60_000,
      );
      const raw = await gemini(
        fetcher,
        key,
        sModel,
        [{ text: summaryPrompt(ctx, transcript) }],
        true,
        30_000,
      );
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
      const summary = checkSummary(parsed);
      if (!summary) {
        await fail("the model's answer did not match the schema");
        continue;
      }
      const r = await deps.rpc("crm_call_ai_result", {
        p_call: callId,
        p_status: "done",
        p_model: `${tModel}+${sModel}`,
        p_transcript: transcript,
        p_summary: summary,
      });
      if (r.error) {
        await fail(r.error.message ?? "store");
        continue;
      }
      done++;
    } catch (e) {
      await fail(String((e as Error).message ?? e));
    }
  }
  return json(200, { ok: true, done, failed });
}
