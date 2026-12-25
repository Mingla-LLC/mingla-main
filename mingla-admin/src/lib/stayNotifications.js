/** What Stay operations says about one notification. #4931: one closed after its moment had passed was never sent. */
export function stayNotificationState({ status, reason }) {
  return reason === "expired" ? "Not sent, too late" : status;
}
