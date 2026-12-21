// #4912 bundle C — Admin › Explorer app › New explorer nudge. The server calls
// behind the page. Each returns the server's answer or throws an Error
// carrying its code; no failure becomes an empty answer here. Staff only: the
// server checks is_admin_user.
import { supabase } from "../lib/supabase";

function thrown(error) {
  const err = new Error(error?.message || "The server did not answer.");
  err.code = error?.code;
  return err;
}

/** { on, cities, copy, counts, testAccounts } */
export async function fetchExplorerSaveNudge() {
  const { data, error } = await supabase.rpc("admin_explorer_save_nudge");
  if (error) throw thrown(error);
  if (data === null || data === undefined || typeof data !== "object") {
    const err = new Error("The server sent nothing back.");
    err.code = "empty";
    throw err;
  }
  return data;
}

/** Saves one message's copy. cityId null is the copy for everyone else. Four empty boxes clear it. */
export async function saveExplorerSaveNudgeCopy(cityId, step, draft) {
  const { data, error } = await supabase.rpc("admin_explorer_save_nudge_set_copy", {
    p_city_id: cityId || null,
    p_step: step,
    p_push_title: draft?.pushTitle ?? "",
    p_push_body: draft?.pushBody ?? "",
    p_email_subject: draft?.emailSubject ?? "",
    p_email_body: draft?.emailBody ?? "",
  });
  if (error) throw thrown(error);
  return data;
}

export async function setExplorerSaveNudgeTestAccount(email, on) {
  const { data, error } = await supabase.rpc("admin_explorer_save_nudge_set_test_account", {
    p_email: String(email ?? "").trim(),
    p_on: Boolean(on),
  });
  if (error) throw thrown(error);
  return data;
}

/** Friendly words for the server's refusals. */
export function explorerSaveNudgeErrorWords(error) {
  const msg = String(error?.message || "");
  const code = String(error?.code || "");
  if (code === "42501" || /not_authorized|permission denied/.test(msg)) return "Only Mingla admins can open or change this.";
  if (code === "PGRST202" || code === "42883" || /could not find the function|does not exist/i.test(msg)) {
    return "This page is not switched on yet. It needs its database update first.";
  }
  if (/no_account/.test(msg)) return "No account uses that email.";
  if (/too_many_test_accounts/.test(msg)) return "There are already 20 test accounts. Remove one first.";
  if (/copy_incomplete/.test(msg)) return "Fill in all four boxes, or clear all four to remove this message.";
  if (/copy_too_long/.test(msg)) return "One of the boxes is too long.";
  if (/city_not_live/.test(msg)) return "That city is no longer live. Reload the page.";
  if (/invalid_step|invalid_request/.test(msg)) return "That could not be saved. Reload the page and try again.";
  if (code === "57014" || /statement timeout|canceling statement/i.test(msg)) return "The server took too long. Try again.";
  if (/Failed to fetch|NetworkError|network/i.test(msg)) return "You look offline. Check your connection and try again.";
  return msg || "Something went wrong. Try again.";
}
