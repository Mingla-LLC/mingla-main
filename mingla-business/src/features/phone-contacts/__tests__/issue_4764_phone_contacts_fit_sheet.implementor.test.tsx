/**
 * #4764 — the small steps fit and scroll with their buttons pinned, and going
 * from the picker to consent resizes the ONE open sheet. Unmounting it and
 * mounting another would close the sheet and open it again in front of the host.
 * FAILS ON REVERT: "half" with no scroll, or a different sheet component per step.
 */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

const mockMounts: string[] = [];
const LONG = "I have permission to add these people. ".repeat(40);
jest.mock("../../../components/ui/Sheet", () => ({
  Sheet: (props: Record<string, unknown>) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const react = require("react") as typeof import("react");
    react.useEffect(() => { mockMounts.push("sheet"); }, []);
    return react.createElement("SheetProbe", props, props.children as React.ReactNode);
  },
}));
jest.mock("../../../components/ui/MeasuredSheetLayout", () => ({
  MeasuredSheetLayout: (props: Record<string, unknown>) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const react = require("react") as typeof import("react");
    return react.createElement("LayoutProbe", props,
      react.createElement("FitScroll", null, props.children as React.ReactNode),
      react.createElement("FitFooter", null, props.footer as React.ReactNode));
  },
}));
jest.mock("../../../components/ui/Button", () => ({ Button: "ButtonProbe" }));
jest.mock("../../../components/ui/useShareNetworkState", () => ({ useShareNetworkState: () => true }));
jest.mock("../../../hooks/useHostTheme", () => ({ useHostTheme: () => ({ text1: "#fff", text2: "#ccc", line: "#333" }) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 20, bottom: 34, left: 0, right: 0 }) }));
jest.mock("../../invites/textEveryone/TextInvitesConfirmSheet", () => ({ TextInvitesConfirmSheet: (): null => null }));
jest.mock("../phoneContactsCsvFile", () => ({ writePhoneContactsCsvFile: jest.fn() }), { virtual: true });
jest.mock("../PhoneContactsPicker", () => ({ PhoneContactsPicker: "PickerProbe" }));
jest.mock("../phoneContactsSource", () => ({
  getPhoneContactsPermission: async () => "granted",
  readPhoneContacts: async () => [],
  requestPhoneContactsPermission: async () => "granted",
  chooseMorePhoneContacts: async () => false,
}), { virtual: true });
jest.mock("../../../services/phoneContactsImportService", () => ({
  defaultPhoneImportDeps: () => ({}),
  PhoneContactsImportError: class extends Error {},
  preparePhoneContactsImport: async () => ({ consent: { text: LONG } }),
  runPhoneContactsImport: jest.fn(),
}));

/* eslint-disable import/first */
import { PhoneContactsFlow } from "../PhoneContactsFlow";
/* eslint-enable import/first */

interface Node { type: unknown; props: Record<string, unknown>; findAll(p: (n: Node) => boolean): Node[] }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as { create(el: React.ReactElement): { root: Node }; act(cb: () => unknown): Promise<void> };
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("#4764 phone contacts", () => {
  test("picker to consent keeps one open sheet, sized to the consent step", async () => {
    let tree!: { root: Node };
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(<PhoneContactsFlow visible brandId="b" brandName="Harmattan Club" mode="book" onClose={jest.fn()} onAdded={jest.fn()} />);
    });
    const one = (type: string): Node => tree.root.findAll((n) => n.type === type)[0]!;
    expect(one("SheetProbe").props.snapPoint).toBe("full");
    await TestRenderer.act(async () => {
      (one("PickerProbe").props.onSubmit as (l: unknown[], now: boolean) => void)([], false);
    });
    expect(one("SheetProbe").props.testID).toBe("phone-contacts-consent-sheet");
    expect(mockMounts).toEqual(["sheet"]);
    expect(one("FitScroll").findAll((n) => n.props.children === LONG).length).toBeGreaterThan(0);
    expect(one("FitScroll").findAll((n) => n.type === "ButtonProbe")).toHaveLength(0);
    expect(one("FitFooter").findAll((n) => n.type === "ButtonProbe")).toHaveLength(2);
    await TestRenderer.act(async () => { (one("LayoutProbe").props.onNaturalHeight as (h: number) => void)(300); });
    expect(one("SheetProbe").props.snapPoint).toBe(24 + 300 + 24 + 34);
  });
});
