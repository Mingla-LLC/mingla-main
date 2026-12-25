import type { AuthError, User } from "@supabase/supabase-js";
import { supabase } from "./supabase";

/**
 * Who is signed in, from the session this app already holds.
 *
 * MINGLA-INVARIANT: I-4943-SESSION-USER-NOT-NETWORK | issue #4943 | code that only
 * needs the signed-in person's id or email reads the held session.
 * `auth.getUser()` asks the auth server every time, so it is kept for the few
 * places that must know the account still exists (the gate's allowlist).
 * The database checks the token itself on every read and write, so this answer
 * never grants access; it only names the caller.
 * Gate: .github/scripts/strict-grep/i-4943-getuser-allowlist.mjs
 *
 * Same shape as `auth.getUser()`: signed out means `data.user` is null.
 */
export async function getSessionUser(): Promise<{ data: { user: User | null }; error: AuthError | null }> {
  const { data, error } = await supabase.auth.getSession();
  return { data: { user: data?.session?.user ?? null }, error };
}
