/** #5022 — where each loyalty screen lives. */
import type { LoyaltyProgramKind } from "@mingla/loyalty-contract";

const enc = encodeURIComponent;
export const loyaltyHref = {
  card: (brandId: string): string => `/brand/${enc(brandId)}/loyalty`,
  program: (brandId: string, programId: string): string => `/brand/${enc(brandId)}/loyalty/program/${enc(programId)}`,
  add: (brandId: string, kind: LoyaltyProgramKind): string => `/brand/${enc(brandId)}/loyalty/edit?kind=${kind}`,
  edit: (brandId: string, programId: string): string =>
    `/brand/${enc(brandId)}/loyalty/edit?program=${enc(programId)}`,
  regulars: (brandId: string): string => `/brand/${enc(brandId)}/loyalty/regulars`,
  regular: (brandId: string, holderId: string): string => `/brand/${enc(brandId)}/loyalty/regulars/${enc(holderId)}`,
  requests: (brandId: string): string => `/brand/${enc(brandId)}/loyalty/requests`,
  came: (brandId: string, eventId: string): string => `/brand/${enc(brandId)}/loyalty/came/${enc(eventId)}`,
};

/** One route param, however the router hands it over. */
export function oneParam(value: string | string[] | undefined): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  return first ? first : null;
}
