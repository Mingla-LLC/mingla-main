/**
 * #4720 item 8: a live room keeps a photo.
 *
 * The server (20281226004720) moves a live room's cover to the next ready
 * photo on removal and refuses only the last ready photo of a live room with
 * stay_live_cover_required. The media strip mirrors that: the X on a live
 * room's only ready photo is disabled, announced as disabled, and the reason
 * is shown and read out.
 *
 * Fails on revert: drop the lock from the media strip and the
 * disabled/accessibilityHint/reason assertions fail.
 */
import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "fs";
import { join } from "path";

const SOURCE = readFileSync(join(__dirname, "..", "StayInventoryManager.tsx"), "utf8");
const MIGRATION = readFileSync(
  join(
    __dirname,
    "..",
    "..",
    "..",
    "..",
    "..",
    "supabase",
    "migrations",
    "20281226004720_issue_4720_host_demo_polish.sql",
  ),
  "utf8",
);
const REASON = "A live room needs a photo. Add another first, or pause the room.";

describe("#4720 live room last photo", () => {
  test("the lock is computed from the live status and the remaining ready photos", () => {
    // #4718 moved the editor onto the record it last saved (ownRecord).
    expect(SOURCE).toContain('(ownRecord?.status ?? existing?.status) === "live"');
    expect(SOURCE).toContain("const visibleMedia = (ownRecord?.media ?? [])");
    expect(SOURCE).toMatch(
      /visibleMedia\.filter\(\(item\) => item\.status === "ready"\)\.length <= 1/,
    );
    expect(SOURCE).toContain('liveLastPhotoLocked && item.status === "ready"');
  });

  test("the X is disabled with an accessible reason", () => {
    expect(SOURCE).toContain(REASON);
    expect(SOURCE).toContain("disabled={removeLocked || removeMedia.isPending}");
    expect(SOURCE).toMatch(/accessibilityHint=\{\s*removeLocked \? LIVE_LAST_PHOTO_REASON : undefined\s*\}/);
    expect(SOURCE).toMatch(/accessibilityState=\{\{\s*disabled: removeLocked \|\| removeMedia\.isPending,\s*\}\}/);
    expect(SOURCE).toContain('testID="stay-media-live-last-photo-reason"');
  });

  test("the server promotes the next ready photo instead of refusing a live cover", () => {
    expect(MIGRATION).toContain("SET is_cover = true, updated_at = now()");
    expect(MIGRATION).toContain("ORDER BY m.sort_order, m.created_at, m.id");
    expect(MIGRATION).toMatch(/AND NOT EXISTS \(\s*SELECT 1\s*FROM public\.stay_offering_media other/);
  });
});
