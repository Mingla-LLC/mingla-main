// #4847 E12 host-setup-upload — implementor suite (SC-51 server side).
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handleUpload, tokenFrom } from "../host-setup-upload/handler.ts";
import { sha256Hex } from "../_shared/outreachHttp.ts";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
type Call = { name: string; args: Record<string, unknown> };
function deps(
  calls: Call[],
  answer: (
    name: string,
  ) => { data: unknown; error: { message: string } | null },
) {
  return {
    rpc: (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return Promise.resolve(answer(name));
    },
    signUpload: (_b: string, p: string) =>
      Promise.resolve({
        url: `https://storage.test/upload/${p}`,
        token: "up-token",
      }),
    limiter: new Map<string, number[]>(),
    now: () => 1_800_000_000_000,
  };
}

Deno.test("the page reads its five items by the token's hash; the raw token never reaches the database", async () => {
  const calls: Call[] = [];
  const res = await handleUpload(
    new Request(`https://x.test/functions/v1/host-setup-upload?token=${TOKEN}`),
    deps(
      calls,
      () => ({
        data: { brand: "Lantern Room", done: 0, total: 5, items: [] },
        error: null,
      }),
    ),
  );
  assertEquals(res.status, 200);
  assertEquals(calls[0].args.p_hash, await sha256Hex(TOKEN));
  assertEquals(JSON.stringify(calls).includes(TOKEN), false);
});

Deno.test('an expired link answers 410 "This link has expired"', async () => {
  const res = await handleUpload(
    new Request(`https://x.test/functions/v1/host-setup-upload/${TOKEN}`),
    deps(
      [],
      () => ({
        data: null,
        error: { message: "expired: This link has expired." },
      }),
    ),
  );
  assertEquals(res.status, 410);
  assertEquals((await res.json()).message, "This link has expired");
});

Deno.test("a file gets a signed upload link for its card path; an oversize one is refused", async () => {
  const ok = await handleUpload(
    new Request("https://x.test/", {
      method: "POST",
      body: JSON.stringify({
        token: TOKEN,
        action: "file",
        item: "logo",
        name: "logo.png",
        mime: "image/png",
        size: 10,
      }),
    }),
    deps(
      [],
      () => ({
        data: {
          file_id: "f1",
          bucket: "ops-work-files",
          path: "rec/f1/logo.png",
        },
        error: null,
      }),
    ),
  );
  const b = await ok.json();
  assertEquals([ok.status, b.upload_url, b.upload_token], [
    200,
    "https://storage.test/upload/rec/f1/logo.png",
    "up-token",
  ]);
  const big = await handleUpload(
    new Request("https://x.test/", {
      method: "POST",
      body: JSON.stringify({
        token: TOKEN,
        action: "file",
        item: "menu",
        name: "m.pdf",
        mime: "application/pdf",
        size: 30_000_000,
      }),
    }),
    deps(
      [],
      () => ({
        data: null,
        error: {
          message: "file_too_big: That file is over 25 MB. Send a smaller one.",
        },
      }),
    ),
  );
  assertEquals(big.status, 400);
});

Deno.test("a bad or missing token is not valid; more than 60 a minute is slowed down", async () => {
  assertEquals(
    (await handleUpload(
      new Request("https://x.test/?token=short"),
      deps([], () => ({ data: {}, error: null })),
    )).status,
    404,
  );
  const d = deps([], () => ({ data: {}, error: null }));
  let last = 0;
  for (let i = 0; i < 61; i++) {
    last =
      (await handleUpload(new Request(`https://x.test/?token=${TOKEN}`), d))
        .status;
  }
  assertEquals(last, 429);
  assertEquals(
    tokenFrom(
      new Request(`https://x.test/functions/v1/host-setup-upload/${TOKEN}`),
      null,
    ),
    TOKEN,
  );
});
