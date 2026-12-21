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

/**
 * Check rows (dryRun: the upload review) or save them as a list. rows: [{ email, phone, first_name, last_name,
 * business }]. #4959: leadLabel (host, creator, local, explorer) and pipeline (hosts, creators) say who the people
 * are and where their cards go; the uploader owns the cards.
 */
export function buildList({ listId = null, name, source, fileName = null, rows, dryRun, leadLabel = "host", pipeline = "hosts" }) {
  return call("admin_audience_list_build", {
    p_list_id: listId,
    p_name: name || "",
    p_source: source,
    p_file_name: fileName,
    p_rows: rows,
    p_dry_run: dryRun,
    p_lead_label: leadLabel,
    p_pipeline: pipeline,
  }, "Couldn't check the rows.");
}

/** #4959: one batch of a saved list's new people and cards (the server stops well inside its time limit). */
export function addListPeopleBatch({ id, revision, limit = 150 }) {
  return call("admin_audience_list_add_people", { p_list_id: id, p_revision: revision, p_limit: limit },
    "Couldn't add the people on this list.");
}

/**
 * #4959: add every new person on a list, a batch at a time, until none are left. onProgress({ done, total }) after
 * each batch, then refreshes People once (admin_audience_list_finish). Returns the last answer (list, failed_total,
 * first_error, and refresh_error when People could not be refreshed). A batch that adds nothing while rows remain
 * stops the loop with an error, never spins.
 */
export async function addListPeople({ id, revision, total, onProgress }) {
  let done = 0;
  let last = null;
  for (;;) {
    last = await addListPeopleBatch({ id, revision });
    done += Number(last?.done || 0);
    onProgress?.({ done, total: Math.max(Number(total) || 0, done + Number(last?.remaining || 0)) });
    if (!Number(last?.remaining)) break;
    if (!Number(last?.done)) throw new Error("Adding stopped before the end. Try again.");
  }
  // People (and the send) read the People rows from a cache: refresh it once so the new people count straight away.
  try {
    await call("admin_audience_list_finish", { p_list_id: id }, "Couldn't refresh People.");
  } catch (error) {
    return { ...last, refresh_error: error?.message || "Couldn't refresh People." };
  }
  return last;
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
