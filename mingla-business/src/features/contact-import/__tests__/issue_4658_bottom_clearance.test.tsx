// MINGLA-INVARIANT: I-4658-IMPORT-CLEARS-TAB-BAR-AND-HOME-BAR | issue #4658 | Every contact-import step reserves bottom clearance above the home indicator, and /people/import hides the floating tab bar on phones.
import fs from "node:fs";
import path from "node:path";

// #4658 — the Confirm button sat behind the floating tab bar and home bar.
// The default jest config is node-only (no RN renderer), so like the sibling
// contact-import suites these pin the shipped source structure.

const root = path.resolve(__dirname, "../../../../..");
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), "utf8");
const flow = read("mingla-business/src/features/contact-import/ContactImportFlow.tsx");
const layout = read("mingla-business/app/(tabs)/_layout.tsx");
const manual = read("mingla-business/src/components/people/ManualGroupFlow.tsx");

describe("#4658 T2 bottom clearance on every step", () => {
  it("derives clearance from the safe-area bottom inset, zero inset in sheet mode", () => {
    expect(flow).toContain('import { useSafeAreaInsets } from "react-native-safe-area-context";');
    expect(flow).toContain('bottomInsetMode = "screen"');
    expect(flow).toMatch(
      /const bottomClearance =\s*\(bottomInsetMode === "sheet" \? 0 : insets\.bottom\) \+ space\[4\];/,
    );
  });
  it("applies it to the columns, preview and result lists", () => {
    const hits = flow.match(/contentContainerStyle=\{\{ paddingBottom: bottomClearance \}\}/g) ?? [];
    expect(hits).toHaveLength(3);
  });
  it("applies it to the importing and file steps", () => {
    expect(flow).toContain("style={[s.center, { paddingBottom: bottomClearance }]}");
    expect(flow).toContain("contentContainerStyle={[s.section, { paddingBottom: bottomClearance }]}");
    expect(flow).toContain('keyboardShouldPersistTaps="handled"');
  });
  it("pads the Map columns header like the rows", () => {
    expect(flow).toMatch(/columnsHeader: \{\s*paddingHorizontal: space\[4\],\s*paddingTop: space\[4\],\s*gap: space\[2\],/);
    expect(flow).toContain("ListHeaderComponent={\n            <View style={s.columnsHeader}>");
  });
  it("the manual-group sheet mounts the flow in sheet mode", () => {
    expect(manual).toContain('bottomInsetMode: "sheet" as const');
  });
});

describe("#4658 T3 no raw string child in a View on the file step", () => {
  it("has no stray {\" \"} text node", () => {
    expect(flow).not.toContain('{" "}\n      {api.inspect.isPending');
    expect(flow).not.toMatch(/\)\}\{" "\}\s*\n\s*\{api\.inspect\.isPending/);
  });
  it("renders the file step in a ScrollView", () => {
    expect(flow).toMatch(/<ScrollView\s+contentContainerStyle=\{\[s\.section/);
  });
});

describe("#4658 T4 shell hides the tab bar through the shared predicate", () => {
  it("computes hideBottomNav via isFocusedRouteWithoutTabBar", () => {
    expect(layout).toContain("isFocusedRouteWithoutTabBar(pathname) && !isWideDesktop");
    expect(layout).not.toContain('pathname === "/analytics"');
  });
});
