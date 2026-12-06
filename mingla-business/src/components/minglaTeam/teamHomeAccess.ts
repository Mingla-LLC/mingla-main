/**
 * #4734 SC-20 / D14: who opens the Mingla team chat home. Pure.
 *
 * An Admin teammate (team_badge staff) gets Chats and Updates, plus Support
 * when they are on the support rota. Someone on the rota who is not an Admin
 * teammate gets the home with the Support tab ONLY: team chats and updates
 * stay closed to them (and the server refuses their team reads anyway).
 * Nobody else gets past the lock. No data becomes readable that RLS did not
 * already allow: the Support tab reads the same is_support_staff() queue the
 * old /support/inbox console did.
 */
export function teamHomeAccess(team: { staff: boolean }, support: { isStaff: boolean }): "full" | "support_only" | "locked" {
  if (team.staff) return "full";
  return support.isStaff ? "support_only" : "locked";
}
