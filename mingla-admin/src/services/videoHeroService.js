// #4238 — the form video hero in Admin: the media library (the #4636 site-video
// bucket, through siteCms) and the form report's Video section. Every call
// returns the server's data or throws its error.
import { supabase, SUPABASE_URL } from "../lib/supabase";
import { siteCms } from "./siteCmsService";
import { FormsError } from "./formsService";

export const heroCms = siteCms(supabase);
export const HERO_SUPABASE_URL = SUPABASE_URL;

/** { rows: [{ key, people, sent, booked, became_host }], video_half, depth, split, missing, as_of } */
export async function formVideoReport(formId, from, to) {
  const { data, error } = await supabase.rpc("admin_form_video_report", { p_form_id: formId, p_from: from, p_to: to });
  if (error) throw new FormsError(error.code || "server", error.message || "Something on the server failed.", error.details || null);
  return data;
}
