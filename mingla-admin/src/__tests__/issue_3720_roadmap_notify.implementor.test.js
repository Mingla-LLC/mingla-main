import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => readFileSync(join(ROOT, relative), "utf8");
// [TEST-MOD #4420] the Roadmap screen (components/community/RoadmapPanel.jsx) is
// retired, so its two UI checks left with it. The roadmap RPCs stay in the
// service (Host apps on current builds still read the roadmap).
// [TEST-MOD #4931] the Announcements panel is retired too (a push is the one kind of
// message; its numbers are in Push, Sent), so its two checks left with it.
const service = read("services/communityService.js");

describe("#3720 roadmap notification is one deliberate campaign action", () => {
  it("uses dedicated preview, send and status RPCs", () => {
    assert.match(service, /community_roadmap_notification_preview/);
    assert.match(service, /community_notify_roadmap_change/);
    assert.match(service, /community_get_roadmap_notification_status/);
  });
});
