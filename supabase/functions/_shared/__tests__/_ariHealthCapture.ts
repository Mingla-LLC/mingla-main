// #4599 test helper: API Health rows recordApiCall would insert, captured.

/** Runs `run` with API Health inserts captured instead of sent. */
export async function captureHealthRows(
  run: () => Promise<void>,
): Promise<Record<string, unknown>[]> {
  const saved = {
    url: Deno.env.get("SUPABASE_URL"),
    key: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
  };
  Deno.env.set("SUPABASE_URL", "http://health.test");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");
  const original = globalThis.fetch;
  const originalLog = console.log;
  const rows: Record<string, unknown>[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith("http://health.test")) {
      const raw = init?.body ??
        (input instanceof Request ? await input.text() : "");
      const parsed = JSON.parse(String(raw));
      rows.push(...(Array.isArray(parsed) ? parsed : [parsed]));
      return new Response("", { status: 201 });
    }
    return original(input, init);
  }) as typeof fetch;
  console.log = () => {};
  try {
    await run();
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    globalThis.fetch = original;
    console.log = originalLog;
    if (saved.url === undefined) Deno.env.delete("SUPABASE_URL");
    else Deno.env.set("SUPABASE_URL", saved.url);
    if (saved.key === undefined) Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
    else Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", saved.key);
  }
  return rows;
}
