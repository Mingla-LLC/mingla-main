// #4931: an alert that was dropped because its moment had passed is closed as "done" with reason
// "expired" (notify-outbox-drain). Stay operations may not show that as if it had gone.
// FAILS-ON-REVERT: with item.status alone the first line reads "done".
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { stayNotificationState } from "../lib/stayNotifications.js";

test("a notification closed too late says it was not sent; every other one keeps its status", () => {
  assert.equal(stayNotificationState({ status: "done", reason: "expired" }), "Not sent, too late");
  for (const status of ["pending", "processing", "retry_wait", "done", "failed", "parked"]) {
    assert.equal(stayNotificationState({ status, reason: null }), status);
    assert.equal(stayNotificationState({ status }), status);
  }
});

test("the Stay reservation page uses it for its notifications", () => {
  const panel = fs.readFileSync(new URL("../components/stay/StayOperationsPanel.jsx", import.meta.url), "utf8");
  assert.match(panel, /import \{ stayNotificationState \} from "\.\.\/\.\.\/lib\/stayNotifications";/);
  assert.match(panel, /\$\{stayNotificationState\(item\)\} · \$\{item\.attempts\} attempt/);
  assert.doesNotMatch(panel, /\$\{item\.status\}/);
});
