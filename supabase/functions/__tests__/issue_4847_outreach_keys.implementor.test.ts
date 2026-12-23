// #4847 P6 — OUTREACH_CHANNEL_KEYS is read only through _shared/outreachKeys.ts, and every function
// that needs it answers 503 with a plain message until Seth adds it (Spec 5/8 §4; Standing hold).
// MINGLA-INVARIANT: I-OUTREACH-KEYS-503-UNTIL-SET | issue #4847 | a missing OUTREACH_CHANNEL_KEYS (or a
//   missing field in it) gives 503 code keys_missing from every channel function, never a crash.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  __resetOutreachKeysForTest,
  keysMissingResponse,
  outreachKey,
} from "../_shared/outreachKeys.ts";
import { safeEqual } from "../_shared/outreachHttp.ts";
import { handlePressOne } from "../pressone-events/handler.ts";
import { handleWhatsAppWebhook } from "../whatsapp-webhook/handler.ts";
import { handleRecordingFetch } from "../call-recording-fetch/handler.ts";
import { handleBackfill } from "../pressone-backfill/handler.ts";
import { handleWhatsAppSend } from "../whatsapp-send/handler.ts";
import { handleGmail } from "../gmail-sync/handler.ts";

const ok = (data: unknown = {}) => Promise.resolve({ data, error: null });
const rpc = (name: string) =>
  ok(
    name === "crm_calls_recordings_due"
      ? { may_store: true, calls: [] }
      : name === "gmail_sync_mailboxes"
      ? [{ mailbox: "a@usemingla.com" }]
      : { email: "tao@example.test", name: "Tao" },
  );
const post = (
  url = "https://x.test/",
  body = "{}",
  headers: Record<string, string> = {},
) =>
  new Request(url, {
    method: "POST",
    body,
    headers: { authorization: "Bearer t", ...headers },
  });

Deno.test("the bundle is parsed once into named fields; a missing or empty field is null", () => {
  __resetOutreachKeysForTest();
  assertEquals(outreachKey("pressone_api_key", () => undefined), null);
  __resetOutreachKeysForTest();
  assertEquals(outreachKey("pressone_api_key", () => "not json"), null);
  __resetOutreachKeysForTest();
  const env = () =>
    JSON.stringify({ pressone_api_key: "  k1  ", whatsapp_app_secret: "" });
  assertEquals(outreachKey("pressone_api_key", env), "k1");
  assertEquals(outreachKey("whatsapp_app_secret", env), null);
  __resetOutreachKeysForTest();
});

Deno.test("the 503 says what is missing and that Seth adds it", async () => {
  const r = keysMissingResponse("pressone_webhook_secret");
  assertEquals(r.status, 503);
  const b = await r.json();
  assertEquals(b.code, "keys_missing");
  assert(b.message.includes("pressone_webhook_secret"));
});

Deno.test("every channel function answers 503 while its key is missing", async () => {
  const statuses = [
    (await handlePressOne(post(), {
      secret: () => null,
      rpc,
      mode: () => Promise.resolve("process"),
    })).status,
    (await handleWhatsAppWebhook(post(), {
      appSecret: () => null,
      verifyToken: () => Promise.resolve(null),
      rpc,
    })).status,
    (await handleRecordingFetch(post(), {
      isCron: () => Promise.resolve(true),
      apiKey: () => null,
      accountId: () => Promise.resolve("acc"),
      rpc,
      userRpc: () => rpc,
      upload: () => Promise.resolve({ error: null }),
      sign: () => Promise.resolve(null),
    })).status,
    (await handleBackfill(post(), {
      apiKey: () => null,
      userRpc: () => rpc,
      rpc,
      settings: () => Promise.resolve({ account_id: "acc" }),
    })).status,
    (await handleWhatsAppSend(
      post(
        "https://x.test/",
        JSON.stringify({
          action: "send",
          thread_id: "t",
          kind: "text",
          body: "hi",
        }),
      ),
      {
        token: () => null,
        phoneNumberId: () => Promise.resolve("1"),
        rpc,
        userRpc: () => rpc,
        sign: () => Promise.resolve(null),
      },
    )).status,
    (await handleGmail(post("https://x.test/?mode=renew"), {
      isCron: () => Promise.resolve(true),
      settings: () => Promise.resolve({ topic: "projects/x/topics/y" }),
      jwks: () => Promise.resolve({ keys: [] }),
      rpc,
      token: () => Promise.resolve(null),
      wanted: (_box: string, heads: { id: string }[]) => Promise.resolve(new Set(heads.map((h) => h.id))),
    })).status,
  ];
  assertEquals(statuses, [503, 503, 503, 503, 503, 503]);
});

Deno.test("safeEqual is exact", () => {
  assert(safeEqual("abc", "abc"));
  assert(!safeEqual("abc", "abd"));
  assert(!safeEqual("abc", "abcd"));
});

// #4847 P7 (Seth, via the conductor): Gmail reuses the GOOGLE_CALENDAR_KEYS drive_storage service account; the
// OUTREACH bundle has no Google field.
Deno.test("Gmail is not in the OUTREACH bundle; its 503 names the drive_storage account", async () => {
  const { OUTREACH_KEY_FIELDS } = await import("../_shared/outreachKeys.ts");
  assertEquals([...OUTREACH_KEY_FIELDS].sort(), ["pressone_api_key", "pressone_webhook_secret", "whatsapp_app_secret", "whatsapp_system_user_token"]);
  const r = await handleGmail(post("https://x.test/?mode=renew"), {
    isCron: () => Promise.resolve(true),
    settings: () => Promise.resolve({ topic: "projects/x/topics/y" }),
    jwks: () => Promise.resolve({ keys: [] }),
    rpc,
    token: () => Promise.resolve(null),
    wanted: (_box: string, heads: { id: string }[]) => Promise.resolve(new Set(heads.map((h) => h.id))),
  });
  assertEquals(r.status, 503);
  const b = await r.json();
  assertEquals(b.code, "keys_missing");
  assert(b.message.includes("GOOGLE_CALENDAR_KEYS drive_storage"));
});

Deno.test("the delegated Gmail token is signed for one mailbox (sub) with gmail.readonly only", async () => {
  const { delegatedToken } = await import("../gmail-sync/handler.ts");
  const pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8))}\n-----END PRIVATE KEY-----\n`;
  let sent = "";
  const fetcher = ((_u: string, init?: RequestInit) => {
    sent = String(init?.body ?? "");
    return Promise.resolve(new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 })));
  }) as unknown as typeof fetch;
  const token = await delegatedToken(
    JSON.stringify({ client_email: "drive-storage@example.iam.test", private_key: pem }),
    "ada.owner@example.test",
    fetcher,
  );
  assertEquals(token, "tok");
  const assertion = new URLSearchParams(sent).get("assertion") ?? "";
  const payload = JSON.parse(atob(assertion.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  assertEquals(payload.iss, "drive-storage@example.iam.test");
  assertEquals(payload.sub, "ada.owner@example.test");
  assertEquals(payload.scope, "https://www.googleapis.com/auth/gmail.readonly");
});
