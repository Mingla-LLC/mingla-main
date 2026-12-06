/**
 * #4736 — useSoftDeleteBrand passes AuthContext's session token down to
 * softDeleteBrand (one auth instance, Constitution rule 11), mirroring
 * useDiscardDraftBrand.
 *
 * FAILS-ON-REVERT: remove the token argument in useSoftDeleteBrand and the
 * third argument arrives as undefined.
 */
import { describe, expect, jest, test } from "@jest/globals";

let capturedMutationFn: ((input: { brandId: string; accountId: string; confirmName?: string }) => Promise<unknown>) | null = null;
const mockSoftDeleteBrand = jest.fn<(...args: unknown[]) => Promise<unknown>>();
let mockSession: { access_token: string } | null = { access_token: "ctx-tok" };

jest.mock("@tanstack/react-query", () => ({
  ...(jest.requireActual("@tanstack/react-query") as object),
  useQueryClient: () => ({}),
  useMutation: (opts: { mutationFn: typeof capturedMutationFn }) => {
    capturedMutationFn = opts.mutationFn;
    return { mutateAsync: jest.fn(), isPending: false };
  },
}));
jest.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ session: mockSession, isAuthReady: true }),
}));
jest.mock("../../services/brandsService", () => ({
  ...(jest.requireActual("../../services/brandsService") as object),
  softDeleteBrand: (...args: unknown[]) => mockSoftDeleteBrand(...args),
}));

import { useSoftDeleteBrand } from "../useBrands";

describe("#4736 useSoftDeleteBrand", () => {
  test("sends AuthContext's access token with the typed-name delete", async () => {
    mockSoftDeleteBrand.mockResolvedValue({ rejected: false, brandId: "b-1" });
    useSoftDeleteBrand();
    await capturedMutationFn?.({ brandId: "b-1", accountId: "u-1", confirmName: "Lantern Room" });
    expect(mockSoftDeleteBrand).toHaveBeenCalledWith("b-1", "Lantern Room", "ctx-tok");
  });

  test("no session yet: passes null so the service runs its bounded lookup", async () => {
    mockSession = null;
    mockSoftDeleteBrand.mockClear();
    useSoftDeleteBrand();
    await capturedMutationFn?.({ brandId: "b-1", accountId: "u-1", confirmName: "Lantern Room" });
    expect(mockSoftDeleteBrand).toHaveBeenCalledWith("b-1", "Lantern Room", null);
  });
});
