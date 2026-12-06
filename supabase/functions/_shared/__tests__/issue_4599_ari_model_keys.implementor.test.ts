// #4599: Ari reads its model keys from the ARI_MODEL_KEYS bundle secret.
// Present, missing, malformed, missing-field and whitespace cases; OpenAI
// falls back to the shared key; a provider without its field is skipped by
// the claim-check chain.

import { assertEquals } from "jsr:@std/assert@1";
import {
  ariProviderApiKey,
  parseAriModelKeys,
  resetAriModelKeysForTest,
  setAriProviderCredentialsForTest,
} from "../ariProviderCommon.ts";
import { ariClaimCheckChain } from "../ariModelRouting.ts";

function withEnv(
  values: Record<string, string | undefined>,
  body: () => void,
): void {
  const saved: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(values)) {
    saved[name] = Deno.env.get(name);
    if (value === undefined) Deno.env.delete(name);
    else Deno.env.set(name, value);
  }
  setAriProviderCredentialsForTest(null);
  resetAriModelKeysForTest();
  try {
    body();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
    resetAriModelKeysForTest();
  }
}

Deno.test("parse: a full bundle gives all three keys, trimmed", () => {
  assertEquals(
    parseAriModelKeys(
      '{"anthropic":" a-key ","openai":"o-key","amazon_bedrock":"b-key","other":"x"}',
    ),
    { anthropic: "a-key", openai: "o-key", amazon_bedrock: "b-key" },
  );
});

Deno.test("parse: missing, blank, malformed and non-object input is empty", () => {
  for (const raw of [undefined, null, "", "   ", "{not json", "[1,2]", "null", '"text"', "42"]) {
    assertEquals(parseAriModelKeys(raw), {}, String(raw));
  }
});

Deno.test("parse: empty, whitespace and non-string fields are dropped", () => {
  assertEquals(
    parseAriModelKeys('{"anthropic":"   ","openai":"","amazon_bedrock":7}'),
    {},
  );
});

Deno.test("each provider reads its own bundle field", () => {
  withEnv({
    ARI_MODEL_KEYS: '{"anthropic":"a-key","openai":"o-key","amazon_bedrock":"b-key"}',
    OPENAI_API_KEY: "shared-openai",
  }, () => {
    assertEquals(ariProviderApiKey("anthropic"), "a-key");
    assertEquals(ariProviderApiKey("amazon"), "b-key");
    assertEquals(ariProviderApiKey("openai"), "o-key");
    assertEquals(ariProviderApiKey("gemini"), null);
  });
});

Deno.test("OpenAI falls back to the shared key when the bundle has none", () => {
  withEnv({
    ARI_MODEL_KEYS: '{"anthropic":"a-key"}',
    OPENAI_API_KEY: "shared-openai",
  }, () => {
    assertEquals(ariProviderApiKey("openai"), "shared-openai");
    assertEquals(ariProviderApiKey("amazon"), null);
  });
});

Deno.test("a missing or malformed bundle means no key and never throws", () => {
  for (const raw of [undefined, "{broken"]) {
    withEnv({ ARI_MODEL_KEYS: raw, OPENAI_API_KEY: undefined }, () => {
      assertEquals(ariProviderApiKey("anthropic"), null);
      assertEquals(ariProviderApiKey("amazon"), null);
      assertEquals(ariProviderApiKey("openai"), null);
    });
  }
});

Deno.test("the bundle is parsed once per instance", () => {
  withEnv({ ARI_MODEL_KEYS: '{"anthropic":"first"}' }, () => {
    assertEquals(ariProviderApiKey("anthropic"), "first");
    Deno.env.set("ARI_MODEL_KEYS", '{"anthropic":"second"}');
    assertEquals(ariProviderApiKey("anthropic"), "first");
  });
});

Deno.test("a configured provider without its bundle field is skipped", () => {
  withEnv({
    ARI_MODEL_KEYS: '{"openai":"o-key"}',
    OPENAI_API_KEY: undefined,
  }, () => {
    const chain = ariClaimCheckChain(
      {
        chains: {
          claim_check: [
            { provider: "anthropic", model: "claude-sonnet-5-5" },
            { provider: "openai", model: "gpt-6.2-sol" },
          ],
        },
        crossCheck: false,
      },
      null,
    );
    const providers = (chain ?? []).map((target) => target.provider);
    assertEquals(providers.includes("anthropic"), false);
    assertEquals(providers[0], "openai");
    assertEquals(providers[providers.length - 1], "gemini");
  });
});
