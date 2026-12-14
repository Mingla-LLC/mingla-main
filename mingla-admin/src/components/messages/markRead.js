// Issue #4255 — marks one Messages notice read (a mention or a support alert),
// here and in the Host app. Shared by the quick panel's Notifications and the
// page's Alerts inbox (#4847 P9).
import * as collaboration from "../../services/teamCollaborationService";

export async function markRead(source) {
  if (!source || source.read_at) return;
  if (source.type === "mention") await collaboration.markMentionRead(source.id);
  else if (source.type === "support") await collaboration.markSupportAlertRead(source.id);
}
