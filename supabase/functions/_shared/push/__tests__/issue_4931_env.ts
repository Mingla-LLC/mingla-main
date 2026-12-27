// Test files can share one process, so what one sets the next one finds. This puts it back when the
// file is done.
export function setEnv(values: Record<string, string>): void {
  const before = Object.keys(values).map((name) => [name, Deno.env.get(name)] as const);
  for (const [name, value] of Object.entries(values)) Deno.env.set(name, value);
  globalThis.addEventListener("unload", () => {
    for (const [name, value] of before) value === undefined ? Deno.env.delete(name) : Deno.env.set(name, value);
  });
}
