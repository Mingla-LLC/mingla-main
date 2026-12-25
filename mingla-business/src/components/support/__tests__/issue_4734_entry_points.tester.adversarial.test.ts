/**
 * #4734 tester adversarial (no-device leg) — SC-18 / SC-19 entry points,
 * scanned across ALL of mingla-business (app/ and src/, tests excluded),
 * not just the files the implementor changed.
 *
 *   E1  Nothing navigates to the old /support/inbox console any more.
 *   E2  Staff: the only code that opens the Support tab is the M (teamBadge),
 *       the thread's Back, the push fallback and the /support/inbox redirect.
 *   E3  Only the staff queue and the push resolver open a thread in staff
 *       mode; no host-facing button can.
 *   E4  The Help & Support route is reached only through the supportHostFacing
 *       constants (one owner of the address), and Account has no support row.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..", "..", "..", "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "__tests__" || name.startsWith(".")) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(tsx?|jsx?)$/.test(name) && !/\.test\./.test(name)) out.push(full);
  }
  return out;
}

const files = [...walk(join(ROOT, "app")), ...walk(join(ROOT, "src"))].map((f) => ({ path: relative(ROOT, f), text: readFileSync(f, "utf8") }));
// Comment lines mention old routes for history; only code counts.
const code = (text: string): string => text.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
const hits = (re: RegExp): string[] => files.filter((f) => re.test(code(f.text))).map((f) => f.path).sort();

describe("E1 the old console has no callers", () => {
  test("no code pushes, replaces or links to /support/inbox (the route file itself only redirects)", () => {
    expect(hits(/["'`]\/support\/inbox/)).toEqual([]);
  });
});

describe("E2 staff reach Support from one entry (the M), plus Back and pushes", () => {
  test("every code path to /team?tab=support is accounted for", () => {
    expect(hits(/\/team\?tab=support/)).toEqual([
      // #4931: the "Mingla team" row, for someone who is only on the support rota.
      "app/notifications.tsx",
      "app/support/inbox.tsx",
      "src/components/minglaTeam/teamBadge.tsx",
      "src/components/support/SupportThreadCore.tsx",
      "src/services/businessNotificationRouting.ts",
    ]);
  });
});

describe("E3 staff mode is opened only by staff surfaces", () => {
  test("only the queue and the push resolver build a ?mode=staff address", () => {
    expect(hits(/mode=staff/)).toEqual([
      "src/components/support/SupportInboxScreen.tsx",
      "src/services/businessNotificationRouting.ts",
    ]);
  });
});

describe("E4 hosts: one owner of the Help & Support address, no Account row", () => {
  test("/account/support is spelled only in supportHostFacing.ts (and analytics source tags)", () => {
    const spelled = files
      .filter((f) => /["'`]\/account\/support/.test(code(f.text)))
      .map((f) => f.path);
    expect(spelled).toEqual(["src/constants/supportHostFacing.ts"]);
  });

  test("Account has no support row or staff card left", () => {
    const account = code(readFileSync(join(ROOT, "app/(tabs)/account.tsx"), "utf8"));
    expect(account).not.toMatch(/Help & Support|support inbox|HELP_AND_SUPPORT_ROUTE|HELP_SUPPORT_/i);
  });

  test("the four Message support buttons never open a staff surface", () => {
    for (const f of ["app/venue/create.tsx", "src/components/venue/VenueAddressMatchPrompt.tsx", "src/components/venue/VenueCreatorWizard.tsx", "src/components/sites/setup/WebsiteSetupScreen.tsx"]) {
      const text = code(readFileSync(join(ROOT, f), "utf8"));
      expect(`${f}: ${/\/team|mode=staff|support\/inbox/.test(text)}`).toBe(`${f}: false`);
    }
  });
});

// [#4734 rework 1] The scans above read source only, which the #1047 "no new
// source-only pin" gate refuses as a sole regression proof. This one runs the
// claim rules the support entries rely on.
describe("E5 the claim rules run (executed behavior)", () => {
  test("a chat is read only for me exactly when someone else holds it", async () => {
    const claim = await import("../staffInboxClaim");
    expect(claim.staffThreadReadOnly("zara", "me")).toBe(true);
    expect(claim.staffThreadReadOnly("me", "me")).toBe(false);
    expect(claim.staffThreadReadOnly(null, "me")).toBe(false);
  });
});
