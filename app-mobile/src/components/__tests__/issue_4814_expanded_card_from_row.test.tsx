/**
 * #4814 — the "From <name>" row on the expanded card, and the in-window toast
 * container (RC-5). ExpandedCardModal is the project's giant sheet (2,800+
 * lines, ~60 imports); like orch-1063 and #4381 this suite pins its wiring as
 * a source contract. The row's behaviour inside the arrival flow is rendered
 * in src/components/share/__tests__/issue_4814_shared_card_arrival_host.test.tsx.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs.
 * FAILS-ON-REVERT: remove the `{sharedFrom ? <SharedFromRow … /> : null}` line,
 * the "Shared by" label, or the `overlay={sharedFrom ? <ToastContainer /> …}`
 * prop and the matching case fails.
 */
import fs from "fs";
import path from "path";

const src = fs.readFileSync(path.join(__dirname, "..", "ExpandedCardModal.tsx"), "utf8");
const types = fs.readFileSync(path.join(__dirname, "..", "..", "types", "expandedCardTypes.ts"), "utf8");
const rowFn = src.slice(src.indexOf("function SharedFromRow("), src.indexOf("const sharedFromStyles"));

describe("#4814 From row on ExpandedCardModal", () => {
  it("the prop is optional and typed { firstName, avatarUrl }", () => {
    expect(types).toMatch(/sharedFrom\?: SharedFrom \| null;/);
    expect(types).toMatch(/export interface SharedFrom \{\s*firstName: string;\s*avatarUrl: string \| null;\s*\}/);
    expect(src).toMatch(/reservationPass,\s*sharedFrom = null,/);
  });

  it("renders the row first in the sheet body, only when sharedFrom is set", () => {
    const body = src.indexOf("<InAppBrowserProvider>");
    const row = src.indexOf("{sharedFrom ? <SharedFromRow sharedFrom={sharedFrom} /> : null}");
    expect(row).toBeGreaterThan(body);
    // Nothing else renders between the provider and the row.
    expect(src.slice(body, row).replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/<InAppBrowserProvider>/, "").trim()).toBe("");
    expect(src.match(/<SharedFromRow /g)).toHaveLength(1);
  });

  it("the row says From <name>, reads Shared by <name>, and is not a button", () => {
    expect(rowFn).toContain("accessibilityLabel={`Shared by ${sharedFrom.firstName}`}");
    expect(rowFn).toContain("{`From ${sharedFrom.firstName}`}");
    expect(rowFn).not.toMatch(/accessibilityRole|onPress|Touchable|Pressable/);
    // 24pt avatar, or the initial on the brand orange.
    expect(src).toMatch(/avatar: \{ width: 24, height: 24, borderRadius: 12 \}/);
    expect(src).toMatch(/initialAvatar: \{ backgroundColor: dsColors\.primary\[500\]/);
  });

  it("mounts an in-window ToastContainer for any shared-link arrival, name or not", () => {
    // Rework P1-1: the sender's name is off by default, so the toast layer
    // must not depend on it.
    expect(src).toContain("overlay={sharedArrival || sharedFrom ? <ToastContainer /> : undefined}");
    expect(src).toMatch(/sharedFrom = null,\s*sharedArrival = false,\s*surfaceId: surfaceIdProp,\s*\}: ExpandedCardModalProps & \{/);
    expect(types).toMatch(/sharedArrival\?: boolean;/);
    expect(src.match(/<ToastContainer \/>/g)).toHaveLength(1);
  });
});
