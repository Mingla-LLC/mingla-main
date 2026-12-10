import type { CreatorPackage } from '../../services/creatorProgramService';
import type { PayoutCountry } from '../../services/payoutService';

/** #4842: the screen's words, from the approved design. */
export const RATES_NO_BANK = 'Add your bank first. Your rates use your bank’s currency.';
export const ratesCurrencyLine = (country: string, currency: string): string => `Paid to your bank in ${country}, so your rates are in ${currency}.`;
export const ratesRepriceBanner = (currency: string): string => `Your bank pays in ${currency}. Set these rates in ${currency} so hosts can book you.`;

/** #4842: a saved rate whose currency is not the bank's can't be booked until it is repriced. */
export function needsReprice(p: CreatorPackage, bankCurrency: string): boolean {
  return typeof p.needs_reprice === 'boolean' ? p.needs_reprice : p.currency.toUpperCase() !== bankCurrency;
}

/** #4842 M1: the gig board's footer. Only a Naira bank gets it, where the list is narrowest. */
export function boardPayoutLine(bank: PayoutCountry | null): string | null {
  return bank && bank.currency === 'NGN' ? `Showing gigs paid in ${bank.currency}, to your bank in ${bank.name}.` : null;
}
