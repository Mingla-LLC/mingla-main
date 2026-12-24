/**
 * #3720 made a queue for pushes that waited for the morning. Nothing waits any more (#4931), but the
 * queue stayed: every guest notification goes through it. This keeps the queue working and the hold gone.
 */
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";

const FUNCTIONS = new URL("../../", import.meta.url);
const read = (path: string) => Deno.readTextFileSync(new URL(path, FUNCTIONS));
const code = (path: string) => read(path).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

Deno.test("#3720 the queue: its category is seeded, claimed and sent by the drain", () => {
  const migration = read("../migrations/20271014003720_issue_3720_quiet_hours_outbox_defer.sql");
  for (const word of ["legacy_quiet_hours_push", "retry_wait", "next_attempt_at", "claim_notification_outbox"]) {
    assertStringIncludes(migration, word);
  }
  assertStringIncludes(code("notify-outbox-drain/index.ts"), '"legacy_quiet_hours_push"');
});

Deno.test("#4931 the dispatcher and the drain never read the hour to decide whether to send", () => {
  for (const path of ["notify-dispatch/index.ts", "notify-outbox-drain/index.ts", "_shared/notifyV2.ts", "_shared/push/ownSender.ts"]) {
    const source = code(path);
    assert(!/"quiet_hours"|isQuietHours|QuietUntil|nightSend|ringAtNight/.test(source), path);
  }
});

Deno.test("#4931 the Nigerian networks' hours live in one file, and nothing else keeps night hours", () => {
  const holds: string[] = [];
  const walk = (dir: URL) => {
    for (const entry of Deno.readDirSync(dir)) {
      const url = new URL(entry.name + (entry.isDirectory ? "/" : ""), dir);
      if (entry.isDirectory) {
        if (entry.name !== "__tests__" && entry.name !== "node_modules") walk(url);
      } else if (entry.name.endsWith(".ts") && !entry.name.includes(".test.")) {
        const path = url.href.slice(FUNCTIONS.href.length);
        if (/quietHoursUntil|isQuietHours|isWithinQuietHours|isWithinSmsWindow|smsWindowOpen|quiet_hours_unreachable/.test(code(path))) holds.push(path);
      }
    }
  };
  walk(FUNCTIONS);
  assertEquals(holds, []);
});
