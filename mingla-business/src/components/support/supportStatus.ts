/** A conversation is open while the host can still write into it. */
export const OPEN_SUPPORT_STATUSES: readonly string[] = ["new", "open", "pending"];

export function isOpenSupportStatus(status: string | null | undefined): boolean {
  return typeof status === "string" && OPEN_SUPPORT_STATUSES.includes(status);
}
