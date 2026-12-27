// Issue #4931 — the server calls for alerts the team builds. The one file that
// knows these function names and shapes; the builder and the Push page use
// nothing else for them. `custom_ready` in admin_push_alerts_v1 says the
// functions exist: until then the page offers no way to build one
// (customAlertsReady), so nobody meets a screen that can't save.
//
// A custom alert, as the server answers it:
//   { id, name, app, starts, wait, conditions, title, body, button, opens,
//     how_often, sound, state, paused_reason, waiting, sent_30d, phone,
//     opened_30d, revision, updated_at, updated_by_name }
// The lists behind app, starts, wait, conditions and opens: lib/customAlerts.js.
import { supabase } from "../lib/supabase";
import { CommunicationsError } from "../lib/communicationsErrors";

function unwrap({ data, error }) {
  if (error) throw new CommunicationsError(error);
  return data;
}

/** Can alerts be built yet? `answer` is admin_push_alerts_v1's. */
export const customAlertsReady = (answer) => answer?.custom_ready === true;

/** Has someone stopped them all at once? Only a plain "no" counts: an older server says nothing, and then nobody knows. */
export const customAlertsStopped = (answer) => answer?.custom_on === false;

/** No id makes a new one. `changes` may be one key, such as { state: "paused" }. Answers the alert plus `dropped`. */
export async function saveCustomAlert(id, revision, changes) {
  return unwrap(await supabase.rpc("admin_custom_alert_save_v1", { p_id: id, p_revision: revision, p_alert: changes }));
}

/** Deletes it, or puts it back as it was (Undo). */
export async function deleteCustomAlert(id, deleted = true) {
  return unwrap(await supabase.rpc("admin_custom_alert_delete_v1", { p_id: id, p_deleted: deleted }));
}

/** The last 30 days: { happened, reached, fits, people_per_day }; null = it couldn't count that. */
export async function countCustomAlert(rule) {
  return unwrap(await supabase.rpc("admin_custom_alert_count_v1", { p_alert: rule }));
}

/** One to your own phone, with these unsaved words. */
export async function testCustomAlert(alert) {
  return unwrap(await supabase.rpc("admin_custom_alert_test_v1", { p_alert: alert }));
}
