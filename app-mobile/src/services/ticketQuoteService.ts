import type { TicketQuote } from "@mingla/offering-rendering/discountQuote";
import {
  decodeInstallmentChargeSchedule,
  installmentPlanBuyerTotal,
} from "@mingla/offering-rendering/discountQuote";

import { supabase } from "./supabase";
import { withDecodedFree } from "@mingla/offering-rendering/ticketOffer";
import { extrasRefusalIn } from "@mingla/offering-rendering/ticketExtrasRefusal";
import { decodeProviderMinimum } from "@mingla/offering-rendering/ticketProviderMinimum";
import { extractFunctionErrorFields } from "../utils/edgeFunctionError";

export interface TicketQuoteInput {
  eventId: string;
  buyer: {
    name: string;
    email: string;
    phone: string;
    marketingOptIn?: boolean;
  };
  lines: {
    ticketTypeId: string;
    quantity: number;
    paymentPlanChoice: "full" | "installments";
    byDate?: Record<string, number>;
    /** issue #3281 — extras on this ticket; the server prices them. */
    addOns?: Array<{ addOnId: string; quantity: number }>;
  }[];
  eventDateId?: string | null;
  eventDateIds?: readonly string[] | null;
  bookedStartAt?: string | null;
  bookedEndAt?: string | null;
  partySize?: number | null;
  discountCode?: string | null;
}

const quoteBuyer = (
  buyer: TicketQuoteInput["buyer"],
): TicketQuoteInput["buyer"] => ({
  ...buyer,
  name: buyer.name.trim().length >= 2 ? buyer.name : "Mingla guest",
  email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyer.email)
    ? buyer.email
    : "quote@usemingla.invalid",
  phone: /^\+[1-9]\d{7,14}$/.test(buyer.phone) ? buyer.phone : "+12025550123",
});

/** #3872 — Explorer renders this server quote and performs no money arithmetic. */
export const quoteTicketCheckout = async (
  input: TicketQuoteInput,
): Promise<TicketQuote> => {
  const { data, error } = await supabase.functions.invoke<TicketQuote>(
    "ticket-checkout-create",
    {
      body: {
        mode: "quote",
        eventId: input.eventId,
        surface: "native",
        buyer: quoteBuyer(input.buyer),
        lines: input.lines,
        ...(input.eventDateId ? { eventDateId: input.eventDateId } : {}),
        ...(input.eventDateIds && input.eventDateIds.length > 0
          ? { eventDateIds: [...input.eventDateIds] }
          : {}),
        ...(input.bookedStartAt ? { bookedStartAt: input.bookedStartAt } : {}),
        ...(input.bookedEndAt ? { bookedEndAt: input.bookedEndAt } : {}),
        ...(typeof input.partySize === "number" && input.partySize >= 1
          ? { partySize: Math.floor(input.partySize) }
          : {}),
        ...(typeof input.discountCode === "string" &&
            input.discountCode.trim().length > 0
          ? { discountCode: input.discountCode.trim() }
          : {}),
      },
    },
  );

  if (error) {
    const { token, detail } = await extractFunctionErrorFields(
      error,
      "quote_failed",
    );
    // issue #3281 — an extras refusal rides the quote's detail; surface it.
    throw new Error(extrasRefusalIn(detail) ?? token);
  }
  if (!data || data.kind !== "quote") throw new Error("quote_failed");
  const schedule = decodeInstallmentChargeSchedule(
    data.installmentChargeSchedule,
  );
  const planTotalBuyerCents = installmentPlanBuyerTotal(
    data.buyerTotalCents,
    schedule,
  );
  // issue #3645 — the server's own provider floor, read strictly: a malformed
  // value is dropped (never guessed), so the cart never shows a made-up amount.
  const providerMinimum = decodeProviderMinimum(data.providerMinimum);
  // #4830: each line's `free` is read exactly as sent; malformed reads as none.
  return {
    ...withDecodedFree(data),
    ...(schedule === undefined
      ? { installmentChargeSchedule: undefined }
      : { installmentChargeSchedule: schedule }),
    providerMinimum,
    planTotalBuyerCents,
  };
};
