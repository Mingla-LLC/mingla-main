// #4847 B3 upload links and share links — implementor suite for the host-setup-upload actions behind
// host.usemingla.com/u/<code> (upload only) and files.usemingla.com/f/<code> (read only, for the page server).
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handleUpload } from "../host-setup-upload/handler.ts";
import { sha256Hex } from "../_shared/outreachHttp.ts";

const CODE = "Ab3dEf7hJk9m";
const BATCH = "11111111-2222-4333-8444-555555555555";
const FILE = "66666666-7777-4888-9999-aaaaaaaaaaaa";
type Call = { name: string; args: Record<string, unknown> };
type Answer = { data: unknown; error: { message: string } | null };

function deps(
  calls: Call[],
  answer: (name: string, args: Record<string, unknown>) => Answer,
) {
  return {
    rpc: (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return Promise.resolve(answer(name, args));
    },
    signUpload: (_b: string, p: string) =>
      Promise.resolve({
        url: `https://storage.test/upload/${p}`,
        token: "up-token",
      }),
    signRead: (b: string, p: string) =>
      Promise.resolve(`https://storage.test/sign/${b}/${p}?token=t`),
    limiter: new Map<string, number[]>(),
    now: () => 1_800_000_000_000,
  };
}
const post = (body: Record<string, unknown>) =>
  new Request("https://x.test/functions/v1/host-setup-upload", {
    method: "POST",
    body: JSON.stringify(body),
  });

Deno.test("upload page: read by the code's hash; the raw code never reaches the database", async () => {
  const calls: Call[] = [];
  const res = await handleUpload(
    new Request(`https://x.test/functions/v1/host-setup-upload?drop=${CODE}`),
    deps(
      calls,
      () => ({
        data: { version: "upload", business: "Lantern Room", note: "Photos" },
        error: null,
      }),
    ),
  );
  assertEquals(res.status, 200);
  assertEquals(calls[0].name, "host_upload_link_get");
  assertEquals(calls[0].args.p_hash, await sha256Hex(CODE));
  assertEquals(JSON.stringify(calls).includes(CODE), false);
  assertEquals((await res.json()).business, "Lantern Room");
});

Deno.test("upload page: a code that is not 12 letters and digits is not found, nothing is asked", async () => {
  const calls: Call[] = [];
  const res = await handleUpload(
    new Request("https://x.test/functions/v1/host-setup-upload?drop=short"),
    deps(calls, () => ({ data: null, error: null })),
  );
  assertEquals(res.status, 404);
  assertEquals(calls.length, 0);
});

Deno.test('upload page: a stopped link answers 410 "stopped", an expired one 410 "expired"', async () => {
  for (
    const [msg, code] of [["stopped: This link is closed.", "stopped"], [
      "expired: This link is closed.",
      "expired",
    ]]
  ) {
    const res = await handleUpload(
      new Request(`https://x.test/functions/v1/host-setup-upload?drop=${CODE}`),
      deps([], () => ({ data: null, error: { message: msg } })),
    );
    assertEquals(res.status, 410);
    assertEquals((await res.json()).code, code);
  }
});

Deno.test("upload: a file gets a signed upload and a thumbnail upload, in the batch", async () => {
  const calls: Call[] = [];
  const res = await handleUpload(
    post({
      drop: CODE,
      action: "file",
      name: "IMG_2201.jpg",
      mime: "image/jpeg",
      size: 2000,
      thumb: true,
      batch: BATCH,
    }),
    deps(
      calls,
      () => ({
        data: {
          file_id: FILE,
          bucket: "host-library",
          path: "r/a/b/source",
          thumb_path: "r/a/b/thumb.jpg",
        },
        error: null,
      }),
    ),
  );
  assertEquals(res.status, 200);
  const j = await res.json();
  assertEquals([j.file_id, j.upload_url, j.thumb_upload_url], [
    FILE,
    "https://storage.test/upload/r/a/b/source",
    "https://storage.test/upload/r/a/b/thumb.jpg",
  ]);
  assertEquals(calls[0].args, {
    p_hash: await sha256Hex(CODE),
    p_name: "IMG_2201.jpg",
    p_mime: "image/jpeg",
    p_size: 2000,
    p_has_thumb: true,
    p_batch: BATCH,
  });
});

Deno.test("upload: a batch id that is not a uuid is dropped, not passed on", async () => {
  const calls: Call[] = [];
  await handleUpload(
    post({
      drop: CODE,
      action: "file",
      name: "a.jpg",
      mime: "image/jpeg",
      size: 1,
      batch: "'; drop table",
    }),
    deps(
      calls,
      () => ({
        data: {
          file_id: FILE,
          bucket: "host-library",
          path: "r/a/b/source",
          thumb_path: null,
        },
        error: null,
      }),
    ),
  );
  assertEquals(calls[0].args.p_batch, null);
});

Deno.test("upload: the server's refusals reach the page in words (type, size)", async () => {
  const res = await handleUpload(
    post({
      drop: CODE,
      action: "file",
      name: "big.mov",
      mime: "video/quicktime",
      size: 200_000_000,
    }),
    deps(
      [],
      () => ({
        data: null,
        error: { message: "file_too_big: A video can be up to 100 MB." },
      }),
    ),
  );
  assertEquals(res.status, 400);
  assertEquals((await res.json()).message, "A video can be up to 100 MB.");
});

Deno.test("upload: file_done and sent go to the database with the batch", async () => {
  const calls: Call[] = [];
  const d = deps(
    calls,
    (name) => ({
      data: name === "host_upload_batch_sent"
        ? { files: 2, told: 2 }
        : { done: true, files: 1 },
      error: null,
    }),
  );
  assertEquals(
    (await handleUpload(
      post({ drop: CODE, action: "file_done", file_id: FILE, batch: BATCH }),
      d,
    )).status,
    200,
  );
  const sent = await handleUpload(
    post({ drop: CODE, action: "sent", batch: BATCH }),
    d,
  );
  assertEquals(sent.status, 200);
  assertEquals((await sent.json()).told, 2);
  assertEquals(calls.map((c) => c.name), [
    "host_upload_file_done",
    "host_upload_batch_sent",
  ]);
  assertEquals(calls[1].args.p_batch, BATCH);
});

Deno.test("upload: sent without a batch is refused; an unknown action is refused", async () => {
  const d = deps([], () => ({ data: {}, error: null }));
  assertEquals(
    (await handleUpload(post({ drop: CODE, action: "sent" }), d)).status,
    400,
  );
  assertEquals(
    (await handleUpload(post({ drop: CODE, action: "answer" }), d)).status,
    400,
  );
});

Deno.test("upload: 60 actions a minute per link, then 429", async () => {
  const d = deps([], () => ({ data: { version: "upload" }, error: null }));
  let last = 0;
  for (let i = 0; i < 61; i++) {
    last = (await handleUpload(
      new Request(
        `https://x.test/functions/v1/host-setup-upload?drop=${CODE}`,
      ),
      d,
    )).status;
  }
  assertEquals(last, 429);
});

Deno.test("share: the page server reads the title and files by the code's hash", async () => {
  const calls: Call[] = [];
  const res = await handleUpload(
    new Request(`https://x.test/functions/v1/host-setup-upload?share=${CODE}`),
    deps(
      calls,
      () => ({
        data: { version: "share", title: "Logo", files: [] },
        error: null,
      }),
    ),
  );
  assertEquals(res.status, 200);
  assertEquals([calls[0].name, calls[0].args.p_hash], [
    "host_file_share_get",
    await sha256Hex(CODE),
  ]);
});

Deno.test("share: one file answers a 5-minute link for the server to stream, with its name and type", async () => {
  const calls: Call[] = [];
  const res = await handleUpload(
    new Request(
      `https://x.test/functions/v1/host-setup-upload?share=${CODE}&file=${FILE}&variant=thumb`,
    ),
    deps(
      calls,
      () => ({
        data: {
          bucket: "host-library",
          path: "r/a/b/thumb.jpg",
          name: "logo.png",
          mime: "image/jpeg",
        },
        error: null,
      }),
    ),
  );
  const j = await res.json();
  assertEquals([res.status, j.url, j.name], [
    200,
    "https://storage.test/sign/host-library/r/a/b/thumb.jpg?token=t",
    "logo.png",
  ]);
  assertEquals(calls[0].args, {
    p_hash: await sha256Hex(CODE),
    p_file: FILE,
    p_variant: "thumb",
  });
});

Deno.test("share: read only (POST refused); a file id that is not a uuid is not found; a closed link is 410", async () => {
  const d = deps(
    [],
    () => ({ data: null, error: { message: "stopped: This link is closed." } }),
  );
  assertEquals(
    (await handleUpload(
      new Request(
        `https://x.test/functions/v1/host-setup-upload?share=${CODE}`,
        { method: "POST", body: "{}" },
      ),
      d,
    )).status,
    405,
  );
  assertEquals(
    (await handleUpload(
      new Request(
        `https://x.test/functions/v1/host-setup-upload?share=${CODE}&file=../x`,
      ),
      d,
    )).status,
    404,
  );
  assertEquals(
    (await handleUpload(
      new Request(
        `https://x.test/functions/v1/host-setup-upload?share=${CODE}`,
      ),
      d,
    )).status,
    410,
  );
});

Deno.test("the setup page's own token path is unchanged by the new links", async () => {
  const calls: Call[] = [];
  await handleUpload(
    new Request(`https://x.test/functions/v1/host-setup-upload?token=${CODE}`),
    deps(calls, () => ({ data: { version: 2 }, error: null })),
  );
  assertEquals(calls[0].name, "crm_upload_get");
});
