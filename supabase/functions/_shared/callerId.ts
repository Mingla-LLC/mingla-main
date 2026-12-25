// #4943 B16: who is calling, for functions that only need the person's id.
//
// A token signed with the project's public-key pair and living at most MAX_LOCAL_TOKEN_SECONDS is
// checked here, with no call to the auth server. Every other token gets the full check
// (auth.getUser): one signed with the old shared secret, a long-lived one, or one with an unknown key.
//
// The trade: a local check accepts a session that was signed out elsewhere until its token expires.
// So money, identity, phone and email decisions never use this file; the list of functions that may
// is in .github/scripts/strict-grep/i-4943-local-token-check.mjs.

export const MAX_LOCAL_TOKEN_SECONDS = 3600;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface AuthClient {
  auth: {
    // deno-lint-ignore no-explicit-any
    getUser: (token: string) => Promise<any>;
    // deno-lint-ignore no-explicit-any
    getClaims: (token: string) => Promise<any>;
  };
}

/** How long the token was issued for. Read before it is verified, so only used to pick a check. */
function lifetimeSeconds(token: string): number {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const { exp, iat } = JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, "=")));
    return typeof exp === "number" && typeof iat === "number" && exp >= iat ? exp - iat : Infinity;
  } catch {
    return Infinity;
  }
}

/** The signed-in caller's id, or null when the header holds no valid signed-in token. */
export async function callerId(client: AuthClient, authorization: string | null): Promise<string | null> {
  const token = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return null;
  if (lifetimeSeconds(token) > MAX_LOCAL_TOKEN_SECONDS) {
    const { data, error } = await client.auth.getUser(token);
    return error || !data?.user ? null : data.user.id;
  }
  const { data, error } = await client.auth.getClaims(token);
  const claims = data?.claims;
  if (error || claims?.role !== "authenticated" || !UUID.test(String(claims.sub))) return null;
  return claims.sub;
}
