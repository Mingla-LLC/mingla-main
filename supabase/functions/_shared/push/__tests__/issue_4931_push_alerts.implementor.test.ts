// #4931: the Automatic list in the database is made from the code, so the page, the words and the
// sounds can never disagree. A new or changed alert needs a migration that loads the list again.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ALERTS, alertRow, detailsIn, fill, sampleOf } from "../alerts.ts";

const dir = new URL("../../../../migrations/", import.meta.url);

Deno.test("the newest list in a migration is the one in the code", () => {
  const files = [...Deno.readDirSync(dir)].map((f) => f.name).filter((f) => f.endsWith(".sql")).sort();
  const loads = files.flatMap((f) =>
    [...Deno.readTextFileSync(new URL(f, dir)).matchAll(/private\.push_alerts_load_v1\(\$alerts\$(.*?)\$alerts\$/gs)].map((m) => m[1])
  );
  assert(loads.length > 0);
  // deno-lint-ignore no-explicit-any
  const saved = JSON.parse(loads.at(-1)!) as any[];
  const want = JSON.parse(JSON.stringify(ALERTS.map(alertRow)));
  assertEquals(saved.map((a) => a.id), want.map((a: { id: string }) => a.id));
  for (const [i, alert] of saved.entries()) assertEquals(alert, want[i], alert.id);
});

Deno.test("every alert the team can reword has a name, words with samples, and a place it opens", () => {
  for (const [i, alert] of ALERTS.entries()) {
    const row = alertRow(alert, i);
    assert(row.name && row.goes && row.opens, row.id);
    assert((row.originals === null) === (row.fixed_reason !== null), `${row.id}: words, or a reason why not`);
    for (const outcome of row.originals ?? []) {
      if (!("title" in outcome)) continue;
      const samples: Record<string, string> = {};
      for (const name of detailsIn(outcome.title!, outcome.body!)) {
        samples[name] = sampleOf(row.id, name);
        assert(samples[name], `${row.id}: no sample for {${name}}`);
      }
      const shown = [fill(outcome.title!, samples), fill(outcome.body!, samples)];
      assert(shown.every((text) => text && !/[{}]|undefined/.test(text)), `${row.id}: ${shown}`);
    }
  }
});
