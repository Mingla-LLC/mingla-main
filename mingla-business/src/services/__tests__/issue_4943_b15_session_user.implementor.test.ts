// #4943 B15: services read the signed-in person from the held session. Signed out
// gives each service its own signed-out answer, without a crash or a network check.
// FAILS-ON-REVERT: put `supabase.auth.getUser()` back in a service and its case fails.

const mockGetSession = jest.fn();
const mockGetUser = jest.fn(() => Promise.reject(new Error("the auth server was asked")));
const mockFrom = jest.fn(() => { throw new Error("the database was asked while signed out"); });

jest.mock("../supabase", () => ({
  supabase: {
    auth: { getSession: () => mockGetSession(), getUser: () => mockGetUser() },
    from: () => mockFrom(),
    rpc: () => mockFrom(),
    functions: { invoke: () => mockFrom() },
  },
}));

/* eslint-disable import/first */
import { fetchProfile } from "../agentChatService";
import { fetchMyGuestChatMuted, markBrandGuestChatRead, setMyGuestChatMuted } from "../groupChatService";
import { listPartnerBrandLinks } from "../partnerBrandLinksService";
import { getPartnerStripeStatus } from "../partnerStripeService";
import { fetchMyPayoutAccount } from "../promoterReferralService";
import { getSessionUser } from "../sessionUser";
/* eslint-enable import/first */

describe("#4943 the held session names the person", () => {
  beforeEach(() => jest.clearAllMocks());

  it("returns the session's person without asking the auth server", async () => {
    const user = { id: "host-1", email: "h@example.com" };
    mockGetSession.mockResolvedValue({ data: { session: { user } }, error: null });
    await expect(getSessionUser()).resolves.toEqual({ data: { user }, error: null });
    expect(mockGetUser).not.toHaveBeenCalled();
  });

  it.each([
    ["signed out", { data: { session: null }, error: null }],
    ["a session that could not be refreshed", { data: { session: null }, error: new Error("expired") }],
  ])("%s: every service gives its signed-out answer", async (_name, answer) => {
    mockGetSession.mockResolvedValue(answer);
    await expect(fetchProfile()).resolves.toBeNull();
    await expect(markBrandGuestChatRead("c")).resolves.toEqual({ error: "Not signed in" });
    await expect(setMyGuestChatMuted("c", true)).resolves.toEqual({ error: "Not signed in" });
    await expect(fetchMyGuestChatMuted("c")).rejects.toThrow("Not signed in");
    await expect(listPartnerBrandLinks()).rejects.toThrow("not_authenticated");
    await expect(getPartnerStripeStatus()).rejects.toThrow("not_authenticated");
    await expect(fetchMyPayoutAccount()).resolves.toEqual({ state: "none", country: null });
    expect(mockGetUser).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
  });
});
