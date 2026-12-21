// #4847 M60 (G-3): "About your business" for the free tools, shared by growth-tools-gate (an optional About with the
// email) and growth-tools-report (the About the full report asks for before it shows). The server function
// tool_about_save checks every question is answered and stores tool_leads.about; the tool_report_card trigger then makes
// or links the graded card. No full report is returned while tool_leads.about is empty (growth-tools-report).

export interface ToolAboutAnswers {
  icp: string;
  answers: Record<string, string>;
  country: string | null;
  region_id: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_RE = /^[a-z][a-z0-9_]{1,39}$/;

/** The About answers as a page sends them, or null when the shape is wrong. */
export function parseAbout(v: unknown): ToolAboutAnswers | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const a = v as Record<string, unknown>;
  if (typeof a.icp !== "string" || !KEY_RE.test(a.icp)) return null;
  const answers: Record<string, string> = {};
  if (a.answers !== undefined) {
    if (!a.answers || typeof a.answers !== "object" || Array.isArray(a.answers)) return null;
    for (const [k, val] of Object.entries(a.answers as Record<string, unknown>)) {
      if (!KEY_RE.test(k) || typeof val !== "string" || !/^[a-z]{1,8}$/.test(val)) return null;
      answers[k] = val;
    }
  }
  if (!("region_id" in a)) return null;
  const region = a.region_id === null || a.region_id === "" ? null : a.region_id;
  if (region !== null && (typeof region !== "string" || !UUID_RE.test(region))) return null;
  const country = typeof a.country === "string" && /^[A-Z]{2}$/.test(a.country) ? a.country : null;
  return { icp: a.icp, answers, country, region_id: region as string | null };
}

/** The missing list from tool_about_save's 22023 about_incomplete (its DETAIL is a JSON array). */
export function aboutMissing(detail: unknown): string[] {
  try {
    const parsed = JSON.parse(typeof detail === "string" ? detail : "[]");
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export type AboutSaveResult =
  | { ok: true }
  | { ok: false; status: 400; body: { error: "about_incomplete"; missing: string[] } }
  | { ok: false; status: 404; body: { error: "not_found" } }
  | { ok: false; status: 500; body: { error: "server" } };

/** Saves About through tool_about_save. A wrong shape or an incomplete About is 400 about_incomplete with what is missing. */
export async function saveAbout(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  runId: string,
  raw: unknown,
  tag: string,
): Promise<AboutSaveResult> {
  const about = parseAbout(raw);
  if (!about) return { ok: false, status: 400, body: { error: "about_incomplete", missing: ["icp", "city"] } };
  const { error } = await supabase.rpc("tool_about_save", { p_tool_lead: runId, p_about: about });
  if (!error) return { ok: true };
  if (error.code === "22023" && /about_incomplete/.test(error.message || "")) {
    return { ok: false, status: 400, body: { error: "about_incomplete", missing: aboutMissing(error.details) } };
  }
  if (error.code === "P0002") return { ok: false, status: 404, body: { error: "not_found" } };
  console.error(`[${tag}] about save failed`, error.message);
  return { ok: false, status: 500, body: { error: "server" } };
}

/** The About step for a run: {icp, icp_choices, questions, prefill, city, country, cities} from tool_about_questions. */
export async function aboutQuestions(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  runId: string,
  icpRaw: unknown,
  tag: string,
): Promise<{ status: number; body: unknown }> {
  const icp = typeof icpRaw === "string" && KEY_RE.test(icpRaw) ? icpRaw : null;
  const { data, error } = await supabase.rpc("tool_about_questions", { p_tool_lead: runId, p_icp: icp });
  if (error) {
    if (error.code === "P0002") return { status: 404, body: { error: "not_found" } };
    console.error(`[${tag}] about questions failed`, error.message);
    return { status: 500, body: { error: "server" } };
  }
  return { status: 200, body: data };
}
