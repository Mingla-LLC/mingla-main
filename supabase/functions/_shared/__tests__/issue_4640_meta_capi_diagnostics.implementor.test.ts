// MINGLA-INVARIANT: I-4640-META-ERROR-CLASS | issue #4640 | Meta Graph API failures persist only the documented numeric code/subcode and their recovery class; provider messages, traces and credentials never enter provider_response.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { classifyReason } from "../adSendOutcome.ts";
import type {
  ConversionSendInput,
  SenderConnection,
} from "../adConversionFire.ts";
import { sendMetaConversion } from "../metaCapi.ts";

const input: ConversionSendInput = {
  eventId: "host_call:issue-4640",
  eventName: "Schedule",
  valueCents: null,
  currency: null,
  eventSourceUrl: "https://usemingla.com/apply/host-demo-large-events",
  hashedEmail: "hashed-email",
  hashedPhone: "hashed-phone",
  fbc: null,
  fbp: "fb.1.1700000000000.4640",
  externalClickId: null,
  clientIpAddress: "192.0.2.1",
  clientUserAgent: "Mingla issue 4640 test",
  eventTimeMs: 1_700_000_000_000,
};

const connection: SenderConnection = {
  pixelId: "1949011972638955",
  tokenEnvVar: "META_CAPI_ACCESS_TOKEN",
  lane: "consumer",
};

const runtimeBundle = JSON.stringify({
  schema_version: 1,
  bunny_storage_cap_bytes: 1_000,
  bunny_traffic_cap_bytes: 2_000,
  event_cover_video_provider: "bunny",
  google_ads_api_version: "v24",
  meta_api_version: "v25.0",
  mingla_footer_address: "Mingla legal address",
  mingla_logo_url: "https://usemingla.com/brand/email/logo.png",
  termii_base_url: "https://v3.api.termii.com",
});

function metaResponse(status: number, body: unknown): typeof fetch {
  return (() =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
    )) as unknown as typeof fetch;
}

async function send(status: number, body: unknown) {
  return await sendMetaConversion(input, connection, {
    getToken: (name) =>
      name === "META_CAPI_ACCESS_TOKEN"
        ? "secret-token-that-must-never-be-recorded"
        : name === "MINGLA_RUNTIME_CONFIG_JSON"
        ? runtimeBundle
        : undefined,
    fetchImpl: metaResponse(status, body),
  });
}

Deno.test("#4640 Meta code 190/subcode 463 is a sanitized auth failure", async () => {
  const result = await send(400, {
    error: {
      message:
        "Error validating access token: secret-token-that-must-never-be-recorded",
      type: "OAuthException",
      code: 190,
      error_subcode: 463,
      fbtrace_id: "trace-must-not-be-recorded",
    },
  });

  assertEquals(result.reason, "meta_auth_190_463");
  assertEquals(classifyReason(result.reason), "auth");
  assertEquals(result.httpStatus, 400);
});

Deno.test("#4640 Meta code 100 is a sanitized payload failure", async () => {
  const result = await send(400, {
    error: { message: "Invalid parameter", code: 100 },
  });

  assertEquals(result.reason, "meta_payload_100");
  assertEquals(classifyReason(result.reason), "payload");
});

Deno.test("#4640 Meta throttling code stays retryable", async () => {
  const result = await send(400, {
    error: { message: "Too many calls", code: 4 },
  });

  assertEquals(result.reason, "meta_transient_4");
  assertEquals(classifyReason(result.reason), "transient");
});

Deno.test("#4640 malformed Meta errors fall back to their HTTP status", async () => {
  const result = await send(400, {
    error: { message: "No numeric code", code: "190" },
  });

  assertEquals(result.reason, "http_400");
  assertEquals(classifyReason(result.reason), "payload");
});
