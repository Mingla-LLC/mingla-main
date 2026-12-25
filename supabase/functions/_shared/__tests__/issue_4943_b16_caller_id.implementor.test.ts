// #4943 B16: callerId with the real Supabase library, a real ES256 key and a fake auth server.
// FAILS-ON-REVERT: skip the lifetime rule and "a week-long token" fails; trust the claims without
// checking them and "forged", "expired" and "not a person" fail.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { callerId } from "../callerId.ts";

const ANA = "49430000-0000-4000-b016-000000000001";
const b64 = (value: Uint8Array | string) =>
  btoa(typeof value === "string" ? value : String.fromCharCode(...value))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const newKey = () => crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);

async function sign(key: CryptoKeyPair, claims: Record<string, unknown>, header: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64(JSON.stringify({ alg: "ES256", typ: "JWT", kid: "k1", ...header }))}.${
    b64(JSON.stringify({ sub: ANA, role: "authenticated", aud: "authenticated", iat: now, exp: now + 3600, ...claims }))}`;
  const mark = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, new TextEncoder().encode(body));
  return `${body}.${b64(new Uint8Array(mark))}`;
}

/** An auth server that publishes `key` (or none) and answers the full check with `user`. */
async function server(key: CryptoKeyPair | null, user: { id: string } | null) {
  const asked: string[] = [];
  const keys = key ? [{ ...await crypto.subtle.exportKey("jwk", key.publicKey), kid: "k1", alg: "ES256", use: "sig" }] : [];
  // A fresh address per case: the library keeps keys per project for ten minutes.
  const client = createClient(`https://${crypto.randomUUID()}.test`, "anon", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (input) => {
        const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
        asked.push(path.split("/").pop()!);
        if (path.endsWith("jwks.json")) return Promise.resolve(Response.json({ keys }));
        return Promise.resolve(user ? Response.json(user) : Response.json({ code: 403, msg: "bad session" }, { status: 403 }));
      },
    },
  });
  return { client, asked };
}
const test = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name: `#4943 B16 ${name}`, fn, sanitizeOps: false, sanitizeResources: false });

test("a one-hour token with the project's key is checked here, never asking for the user", async () => {
  const key = await newKey();
  const { client, asked } = await server(key, null);
  assertEquals(await callerId(client, `Bearer ${await sign(key, {})}`), ANA);
  assertEquals(asked, ["jwks.json"]);
});

test("a forged token is refused", async () => {
  const { client } = await server(await newKey(), null);
  assertEquals(await callerId(client, `Bearer ${await sign(await newKey(), {})}`), null);
});

test("a changed token is refused", async () => {
  const key = await newKey();
  const { client } = await server(key, null);
  const [head, , mark] = (await sign(key, {})).split(".");
  const now = Math.floor(Date.now() / 1000);
  const other = b64(JSON.stringify({ sub: ANA.replace(/1$/, "2"), role: "authenticated", iat: now, exp: now + 3600 }));
  assertEquals(await callerId(client, `Bearer ${head}.${other}.${mark}`), null);
});

test("an expired token is refused", async () => {
  const key = await newKey();
  const { client } = await server(key, { id: ANA });
  const now = Math.floor(Date.now() / 1000);
  assertEquals(await callerId(client, `Bearer ${await sign(key, { iat: now - 3700, exp: now - 100 })}`), null);
});

test("a week-long token always gets the full check, so a signed-out one is refused", async () => {
  const key = await newKey();
  const now = Math.floor(Date.now() / 1000);
  const week = await sign(key, { iat: now, exp: now + 7 * 86400 });
  const out = await server(key, null);
  assertEquals(await callerId(out.client, `Bearer ${week}`), null);
  const live = await server(key, { id: ANA });
  assertEquals(await callerId(live.client, `Bearer ${week}`), ANA);
  assertEquals(live.asked, ["user"]);
});

test("today's shared-secret tokens still get the full check", async () => {
  const key = await newKey();
  const old = await sign(key, {}, { alg: "HS256", kid: undefined });
  const live = await server(null, { id: ANA });
  assertEquals(await callerId(live.client, `Bearer ${old}`), ANA);
  assertEquals(live.asked, ["user"]);
  assertEquals(await callerId((await server(null, null)).client, `Bearer ${old}`), null);
});

test("a token that is not a person's, or no token, is nobody", async () => {
  const key = await newKey();
  const { client } = await server(key, { id: ANA });
  assertEquals(await callerId(client, `Bearer ${await sign(key, { role: "anon" })}`), null);
  assertEquals(await callerId(client, `Bearer ${await sign(key, { sub: undefined })}`), null);
  for (const header of [null, "", "Bearer ", "Basic abc"]) assertEquals(await callerId(client, header), null);
  assertEquals(await callerId((await server(key, null)).client, "Bearer nonsense"), null);
});
