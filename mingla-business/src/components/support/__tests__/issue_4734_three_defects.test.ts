/**
 * #4734 three small device defects. FAILS ON REVERT:
 *  1 staff saw the host-facing "Mingla replied" banner;
 *  2 a resolved empty thread said "Your request is with us";
 *  3 the team tab label wrapped onto two lines.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const core = readFileSync(join(__dirname, "..", "SupportThreadCore.tsx"), "utf8");
const team = readFileSync(join(__dirname, "..", "..", "minglaTeam", "TeamScreens.tsx"), "utf8");

describe("#4734 three defects", () => {
  test("staff never see the host's open-status banner", () => {
    expect(core).toMatch(/!\(staffMode && \(banner\.kind === "waiting_mingla" \|\| banner\.kind === "mingla_replied"\)\)/);
  });
  test("a resolved or closed thread does not say it is with us", () => {
    expect(core).toMatch(/ticket\?\.status === "resolved" \|\| ticket\?\.status === "closed" \? null : <Text style=\{styles\.threadEmptyText\}>/);
  });
  test("team tab labels stay on one line", () => {
    expect(team).toMatch(/<Text numberOfLines=\{1\} adjustsFontSizeToFit minimumFontScale=\{0\.8\}[^>]*style=\{\[styles\.segmentText/);
    expect(team).toMatch(/segmentButton: \{ flex: 1, minWidth: 0,/);
  });
});
