// Issue #4959 — plays, saved audiences and lists for the Email composer and People.
//
// Every call is an audited RPC from migration 20290302004959 (the tables have no client grants). Reading is open to
// every teammate who can send email; changing anything is for full admins, and the database refuses anyone else.
// Counts and the From options come from admin-send-email (the composer calls those through callEdgeFunction).
// Errors keep the database's code, message and detail so the sheets can tell name_taken and stale_revision apart.
import { supabase } from "../lib/supabase";

function rpcError(error, fallback) {
  const out = new Error(error?.message || fallback);
  out.code = error?.code || "";
  out.details = error?.details || null;
  return out;
}

async function call(fn, args, fallback) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw rpcError(error, fallback);
  return data;
}

/** Groups, live audiences and lists (and archived ones for admins when asked), plus can_manage. */
export function listAudiences({ includeArchived = false } = {}) {
  return call("admin_audiences_list", { p_include_archived: includeArchived }, "Couldn't load audiences.");
}

/** Create (id null) or edit a play or saved audience. Edits send the revision they started from. */
export function saveAudience({ id = null, expectedRevision = null, payload }) {
  return call("admin_audience_save", { p_id: id, p_expected_revision: expectedRevision, p_payload: payload }, "Couldn't save.");
}

export function archiveAudience({ id, expectedRevision, archived }) {
  return call("admin_audience_archive", { p_id: id, p_expected_revision: expectedRevision, p_archived: archived }, "Couldn't archive.");
}

export function audienceHistory(id) {
  return call("admin_audience_history", { p_id: id }, "Couldn't load the history.");
}

export function restoreAudience({ id, revision, expectedRevision }) {
  return call("admin_audience_restore", { p_id: id, p_revision: revision, p_expected_revision: expectedRevision }, "Couldn't restore.");
}

export function savePlayGroup(name) {
  return call("admin_play_group_save", { p_name: name }, "Couldn't add the group.");
}

/** Check rows (dryRun) or save them as a list. rows: [{ email, phone, first_name }]. */
export function buildList({ listId = null, name, source, fileName = null, rows, dryRun }) {
  return call("admin_audience_list_build", {
    p_list_id: listId,
    p_name: name || "",
    p_source: source,
    p_file_name: fileName,
    p_rows: rows,
    p_dry_run: dryRun,
  }, "Couldn't check the rows.");
}

export function rebuildList({ id, expectedRevision }) {
  return call("admin_audience_list_rebuild", { p_list_id: id, p_expected_revision: expectedRevision }, "Couldn't rebuild the list.");
}

export function archiveList({ id, archived }) {
  return call("admin_audience_list_archive", { p_list_id: id, p_archived: archived }, "Couldn't archive the list.");
}

/** Up to 200 rows of one status (not_found, invalid, duplicate, matched) of a list's current revision. */
export function listRows(id, status) {
  return call("admin_audience_list_rows", { p_list_id: id, p_status: status }, "Couldn't load the rows.");
}
