/**
 * Door sale errors, moved verbatim from doorSalesService.ts in the #4830
 * page-size pass so screens that only check `instanceof DoorSaleError` do not
 * pull the door sale reads and writes into the eager web __common chunk.
 */

export class DoorSaleError extends Error {
  readonly code: string;

  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = "DoorSaleError";
    this.code = code;
  }
}

export const rpcErrorCode = (error: { code?: string; message?: string }): string => {
  const message = error.message ?? "";
  const known = [
    "door_access_denied",
    "door_ticket_capacity_exceeded",
    "door_ticket_type_unavailable",
    "door_event_unavailable",
    "ticket_not_valid_on_chosen_days",
    "door_event_date_invalid",
    "door_refund_amount_invalid",
    "reason_invalid_length",
  ].find((code) => message.includes(code));
  return known ?? error.code ?? "door_sale_failed";
};
