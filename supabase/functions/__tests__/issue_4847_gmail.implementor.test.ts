// #4847 E5 gmail-sync — implementor suite (SC-39 server side). A local RSA key stands in for Google's.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  bytesToB64url,
  handleGmail,
  parseGmail,
  verifyGoogleOidc,
} from "../gmail-sync/handler.ts";

const enc = new TextEncoder();
const kp = await crypto.subtle.generateKey(
  {
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  },
  true,
  ["sign", "verify"],
);
const jwk = {
  ...(await crypto.subtle.exportKey("jwk", kp.publicKey)),
  kid: "k1",
};
const jwks = () => Promise.resolve({ keys: [jwk] });
const NOW = 1_800_000_000;
const AUD = "https://example.test/functions/v1/gmail-sync?mode=push";
const SA = "gmail-push@example-project.iam.gserviceaccount.test";

async function oidc(claims: Record<string, unknown>): Promise<string> {
  const h = bytesToB64url(
    enc.encode(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" })),
  );
  const c = bytesToB64url(
    enc.encode(
      JSON.stringify({
        iss: "https://accounts.google.com",
        aud: AUD,
        email: SA,
        email_verified: true,
        iat: NOW,
        exp: NOW + 3600,
        ...claims,
      }),
    ),
  );
  const s = new Uint8Array(
    await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      kp.privateKey,
      enc.encode(`${h}.${c}`),
    ),
  );
  return `${h}.${c}.${bytesToB64url(s)}`;
}

Deno.test("OIDC: Google's signature, issuer, audience and the push account are all checked", async () => {
  const exp = { audience: AUD, email: SA };
  assert(await verifyGoogleOidc(await oidc({}), exp, jwks, NOW));
  assertEquals(
    await verifyGoogleOidc(
      await oidc({ aud: "https://other.test/" }),
      exp,
      jwks,
      NOW,
    ),
    null,
  );
  assertEquals(
    await verifyGoogleOidc(
      await oidc({ email: "someone@else.test" }),
      exp,
      jwks,
      NOW,
    ),
    null,
  );
  assertEquals(
    await verifyGoogleOidc(
      await oidc({ iss: "https://evil.test" }),
      exp,
      jwks,
      NOW,
    ),
    null,
  );
  assertEquals(
    await verifyGoogleOidc(await oidc({ exp: NOW - 3600 }), exp, jwks, NOW),
    null,
  );
  const t = await oidc({});
  assertEquals(
    await verifyGoogleOidc(t.slice(0, -4) + "AAAA", exp, jwks, NOW),
    null,
  );
});

const b64 = (s: string) => bytesToB64url(enc.encode(s));
const message = {
  id: "g1",
  threadId: "t1",
  internalDate: String(Date.UTC(2029, 0, 14, 9)),
  payload: {
    mimeType: "multipart/mixed",
    headers: [
      { name: "From", value: "Tunde <Tunde@Lantern-P6.test>" },
      { name: "To", value: "kemi@usemingla.com" },
      { name: "Subject", value: "Re: Two things left" },
      { name: "Message-ID", value: "<m1@lantern-p6.test>" },
    ],
    parts: [{
      mimeType: "text/plain",
      body: { data: b64("Here is the logo.") },
    }, { mimeType: "image/png", filename: "logo.png", body: { size: 10 } }],
  },
};

Deno.test("parseGmail keeps addresses lower-case, the plain body and attachment names only", () => {
  const p = parseGmail(message);
  assertEquals([
    p.from,
    (p.to as string[])[0],
    p.subject,
    p.body,
    (p.attachment_names as string[])[0],
  ], [
    "tunde@lantern-p6.test",
    "kemi@usemingla.com",
    "Re: Two things left",
    "Here is the logo.",
    "logo.png",
  ]);
});

function gdeps(calls: { name: string; args: Record<string, unknown> }[]) {
  return {
    isCron: () => Promise.resolve(false),
    settings: () =>
      Promise.resolve({ push_audience: AUD, push_service_account: SA }),
    jwks,
    now: () => NOW * 1000,
    rpc: (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      // #4943: a push claims the mailbox's sync lease (one call) instead of listing every mailbox, and reports the
      // pass with gmail_push_finish instead of gmail_sync_state_set.
      if (name === "gmail_push_claim") {
        return Promise.resolve({
          data: { state: "run", token: "00000000-0000-4000-8000-000000000001", history_id: "100" },
          error: null,
        });
      }
      if (name === "gmail_push_finish") {
        return Promise.resolve({ data: { state: "done", pending: false }, error: null });
      }
      if (name === "gmail_ingest_message") {
        return Promise.resolve({ data: { logged: 1 }, error: null });
      }
      return Promise.resolve({ data: {}, error: null });
    },
    token: () => Promise.resolve("gmail-token"),
    wanted: (_box: string, heads: { id: string }[]) => Promise.resolve(new Set(heads.map((h) => h.id))),
    fetcher: ((url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("/history?")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              history: [{ id: "101", messagesAdded: [{ message: { id: "g1" } }] }],
              historyId: "105",
            }),
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify(message)));
    }) as typeof fetch,
    log: () => {},
  };
}
const push = (token: string) =>
  new Request(AUD, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({
      message: {
        data: b64(
          JSON.stringify({
            emailAddress: "kemi@usemingla.com",
            historyId: 101,
          }),
        ),
      },
    }),
  });

Deno.test("a push reads the new message, hands it to the database and moves the history id on", async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const res = await handleGmail(await push(await oidc({})), gdeps(calls));
  assertEquals(res.status, 200);
  assertEquals(
    (calls.find((c) => c.name === "gmail_ingest_message")!.args.p_msg as Record<
      string,
      unknown
    >).from,
    "tunde@lantern-p6.test",
  );
  // #4943: the history id saved is the last history record the pass read (not the notification's own id, which
  // an old redelivered notification could carry backwards), and only through gmail_push_finish.
  const fin = calls.find((c) => c.name === "gmail_push_finish")!.args;
  assertEquals([fin.p_history_id, fin.p_error, fin.p_more], ["101", null, false]);
  assertEquals(calls.some((c) => c.name === "gmail_sync_state_set" || c.name === "gmail_sync_mailboxes"), false);
});

Deno.test("a push with a wrong OIDC audience is refused with 401 and nothing is read", async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const res = await handleGmail(
    await push(await oidc({ aud: "https://elsewhere.test/" })),
    gdeps(calls),
  );
  assertEquals(res.status, 401);
  assertEquals(calls.length, 0);
});

Deno.test("renew and backfill need the scheduled caller", async () => {
  const res = await handleGmail(
    new Request("https://x.test/?mode=backfill", {
      method: "POST",
      headers: { authorization: "Bearer x" },
    }),
    gdeps([]),
  );
  assertEquals(res.status, 401);
});
