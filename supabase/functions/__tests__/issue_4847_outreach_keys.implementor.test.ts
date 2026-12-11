// #4847 P6 — OUTREACH_CHANNEL_KEYS is read only through _shared/outreachKeys.ts, and every function
// that needs it answers 503 with a plain message until Seth adds it (Spec 5/8 §4; Standing hold).
// MINGLA-INVARIANT: outreach-keys-503-until-set | issue #4847 | a missing OUTREACH_CHANNEL_KEYS (or a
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
    })).status,
  ];
  assertEquals(statuses, [503, 503, 503, 503, 503, 503]);
});

Deno.test("safeEqual is exact", () => {
  assert(safeEqual("abc", "abc"));
  assert(!safeEqual("abc", "abd"));
  assert(!safeEqual("abc", "abcd"));
});
