// Issue #4677 — roles in one place. Company > Team and roles shows each
// teammate's support role beside their Admin role and sets it with the
// existing issue_3988_set_permissions (stored values support_staff.role
// "staff" / "lead"; the RPC takes off | teammate | lead). There is no new role
// store: issue_3988_admin_people is the one read.
//
// Pure module: no React, no Supabase.

/** The picker, in order: None, Support agent, Support lead. `value` is what the RPC takes. */
export const SUPPORT_CHOICES = Object.freeze([
  Object.freeze({ value: "off", label: "None", does: "No support role. Admins still see open requests." }),
  Object.freeze({ value: "teammate", label: "Support agent", does: "Sees every open request in Work, replies to hosts and closes requests." }),
  Object.freeze({ value: "lead", label: "Support lead", does: "Everything an agent does, plus reassigns requests and runs the support rota." }),
]);

/** The picker value for a row of issue_3988_admin_people. */
export function supportChoiceOf(row) {
  if (!row) return "off";
  if (row.role === "lead") return "lead";
  if (row.role === "teammate") return "teammate";
  // An owner or admin on the rota holds a support_staff row of their own.
  if (row.role === "included_rota") return "teammate";
  return "off";
}

/** The Support column's words for a row (or null: not loaded / not readable). */
export function supportColumnLabel(row) {
  if (!row) return null;
  switch (row.role) {
    case "lead": return "Support lead";
    case "teammate": return "Support agent";
    case "included_rota": return "Admin · on the rota";
    case "included": return "Admin";
    default: return "No support role";
  }
}

/** Rows of issue_3988_admin_people keyed by lower-cased email. */
export function supportRowsByEmail(rows) {
  const out = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    const email = String(row?.email || "").trim().toLowerCase();
    if (email) out[email] = row;
  }
  return out;
}

/** Can this row's support role be set now? (The person must have signed in.) */
export function supportEditable(row) {
  return !!row?.user_id && row?.team_status === "active" && row?.has_signed_in !== false;
}

/** Plain words for a refused set (issue_3988_set_permissions error codes). */
export function supportSaveError(error) {
  const text = String(error?.message || error?.code || error || "");
  if (text.includes("not_on_team")) return "They are not an active teammate yet. Set their support role once they accept the invite.";
  if (text.includes("not_authorized")) return "Only owners and admins set support roles.";
  if (text.includes("invalid_role") || text.includes("role_retired")) return "That support role is not offered any more. Reload and try again.";
  return "That didn’t save. Check your connection and try again.";
}

/** The toast after a save. */
export function supportSavedWords(email, value) {
  const label = SUPPORT_CHOICES.find((c) => c.value === value)?.label || "None";
  return value === "off" ? `${email} has no support role now.` : `${email} is a ${label} now.`;
}
