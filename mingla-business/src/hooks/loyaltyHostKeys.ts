/** #5022 — one factory for the host's loyalty reads. */
export const loyaltyHostKeys = {
  all: ["loyalty-host"] as const,
  /** Whether any of these brands has loyalty. */
  any: (brandIds: readonly string[]) => [...loyaltyHostKeys.all, "any", ...brandIds] as const,
  brand: (brandId: string) => [...loyaltyHostKeys.all, brandId] as const,
  card: (brandId: string) => [...loyaltyHostKeys.brand(brandId), "card"] as const,
  quote: (brandId: string, draft: string) => [...loyaltyHostKeys.brand(brandId), "quote", draft] as const,
  /** Outside brand(): doing the thing must not ask again what it would do. */
  stage: (brandId: string, programId?: string, action?: string, version?: number) =>
    [...loyaltyHostKeys.all, "stage", brandId, programId, action, version] as const,
  people: (brandId: string, search: string) => [...loyaltyHostKeys.brand(brandId), "people", search] as const,
  person: (brandId: string, holderId: string) => [...loyaltyHostKeys.brand(brandId), "person", holderId] as const,
  requests: (brandId: string) => [...loyaltyHostKeys.brand(brandId), "requests"] as const,
  attendance: (brandId: string, eventId: string) =>
    [...loyaltyHostKeys.brand(brandId), "attendance", eventId] as const,
  countables: (brandId: string) => [...loyaltyHostKeys.brand(brandId), "countables"] as const,
};
