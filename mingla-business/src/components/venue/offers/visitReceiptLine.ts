/** The receipt line. While something is still owed it says how much was paid, never just "Paid". */
export const visitReceiptLine = (input: {
  email: string;
  paidMinor: number;
  dueMinor: number;
  format: (minor: number) => string;
}): string =>
  input.dueMinor > 0
    ? `${input.format(input.paidMinor)} paid. Receipt sent to ${input.email}`
    : `Paid · receipt sent to ${input.email}`;
