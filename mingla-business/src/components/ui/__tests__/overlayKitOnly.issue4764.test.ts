// MINGLA-INVARIANT: I-4764-OVERLAYS-USE-THE-KIT | issue #4764 | Every Host pop-up, sheet and menu opens through the ui kit (Modal, Sheet, TopSheet, Menu), never React Native's bare Modal, so one surface and one backdrop apply on iOS and Android; only kit owners and named full-screen views are exempt.
/**
 * #4764 — Seth, 13 Dec: on Android the Discard pop-up faded into the dimmed
 * screen, and ~32 screens had built their own pop-ups with React Native's bare
 * `Modal`, each painting its own panel and backdrop. A fix to the shared
 * surface (`Material kind="sheet"`) could not reach them, so they drifted.
 *
 * This check fails the build when a file outside the kit imports React
 * Native's `Modal`, unless it is a kit owner or a named full-screen view (a
 * photo viewer or a full-screen flow is not a pop-up). `PENDING_MIGRATION`
 * lists files still being moved; it may only get SHORTER: a listed file that
 * no longer imports the bare Modal fails too, so the list has to be trimmed.
 *
 * Also: the Android sheet surface must be visible on its own (lighter fill
 * than the page, a real 1pt edge), because there is no blur to lift it.
 *
 * FAILS ON REVERT: add `import { Modal } from "react-native"` to any screen,
 * or put the sheet's Android fill back to graphite 900 with a hairline rim.
 */
import { readdirSync, readFileSync, statSync } from "fs";
import { join, relative, sep } from "path";

import { describe, expect, test } from "@jest/globals";

import { materials } from "../../../constants/designSystem";

const ROOT = join(__dirname, "..", "..", "..", "..");

/** Kit files that own React Native's Modal on purpose. */
const KIT_OWNERS = new Set<string>([
  "src/components/ui/Modal.tsx",
  "src/components/ui/SheetMobile.tsx",
  // The kit's one transparent layer: Popover, Menu, TopSheet hosts sit on it.
  "src/components/ui/OverlayLayer.tsx",
  // Kept off the reanimated Modal so the buyer-web Follow chunks stay light (#3682).
  "src/components/ui/SimpleConfirmDialog.tsx",
]);

/** Full-screen views: not pop-ups, so no panel or backdrop to share. */
const FULL_SCREEN: Record<string, string> = {
  "app/(tabs)/marketing/campaigns/compose.tsx":
    "Inbox/Message preview is a page sheet with its own status-bar inset (#4656), not a dim pop-up",
  "src/components/door/tap/TapToPayAwarenessModal.tsx":
    "Tap to Pay intro is a full-screen page (Apple Tap to Pay rules), no backdrop",
  "src/components/media/MediaViewerShell.tsx":
    "full-screen photo and video viewer with its own bars",
  "src/components/programs/ShowcaseStrip.tsx": "full-screen showcase player",
  "src/components/sites/plan/PlanPreviewChooser.tsx":
    "full-screen site plan preview; its confirm step uses the kit Sheet",
  "src/components/sites/website/WebsiteApp.tsx": "full-screen website preview",
  "src/components/stripe/NativePayoutsFlow.tsx":
    "full-screen Stripe payouts flow",
  "src/components/support/SupportMedia.tsx": "full-size screenshot viewer",
  "src/components/trip/IntakeAnswerFilePreview.tsx": "full-screen file preview",
};

/**
 * Own native window, kept for a pinned keyboard or App Store behaviour, but the
 * panel and dimming are still the kit's: each must draw `<Material kind="sheet"`
 * and the `scrim.modal` backdrop (asserted below).
 */
const KIT_SURFACE_OWN_WINDOW: Record<string, string> = {
  "src/components/ari/AiDisclosureModal.tsx":
    "App Store 2.1(a) escape-route guard pins its structure (ORCH-1246/1248)",
  "src/components/brand/BrandPaystackOnboardView.tsx":
    "bank picker keyboard tuning on Android and iOS (#1834, #1841, #1890)",
  "src/components/partner/PartnerPaystackOnboardForm.tsx":
    "bank picker keyboard tuning on the partner payout rail (ORCH-1165, #1834)",
};

/** Still being moved onto the kit. This list may only shrink. */
const PENDING_MIGRATION = new Set<string>([]);

const RN_IMPORT =
  /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["']react-native["']/g;

const importsBareModal = (source: string): boolean => {
  for (const match of source.matchAll(RN_IMPORT)) {
    const names = match[1]
      .split(",")
      .map((part) =>
        part
          .trim()
          .split(/\s+as\s+/)[0]
          ?.trim(),
      )
      .filter(Boolean);
    if (names.includes("Modal")) return true;
  }
  return false;
};

const collect = (dir: string, out: string[]): void => {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "__tests__") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      collect(full, out);
    } else if (
      /\.(ts|tsx)$/.test(name) &&
      !/\.web\.tsx?$/.test(name) &&
      !/\.test\./.test(name)
    ) {
      out.push(full);
    }
  }
};

const bareModalUsers = (): string[] => {
  const files: string[] = [];
  collect(join(ROOT, "app"), files);
  collect(join(ROOT, "src"), files);
  return files
    .filter((file) => importsBareModal(readFileSync(file, "utf8")))
    .map((file) => relative(ROOT, file).split(sep).join("/"))
    .sort();
};

describe("I-4764-OVERLAYS-USE-THE-KIT", () => {
  const users = bareModalUsers();

  test("the import detector sees single-line, multi-line and aliased imports", () => {
    expect(importsBareModal('import { Modal } from "react-native";')).toBe(
      true,
    );
    expect(
      importsBareModal(
        'import {\n  View,\n  Modal as RNModal,\n} from "react-native";',
      ),
    ).toBe(true);
    expect(
      importsBareModal('import { ModalProps, View } from "react-native";'),
    ).toBe(false);
    expect(importsBareModal('import { Modal } from "../ui/Modal";')).toBe(
      false,
    );
  });

  test("no screen opens React Native's bare Modal outside the kit", () => {
    const strays = users.filter(
      (file) =>
        !KIT_OWNERS.has(file) &&
        !(file in FULL_SCREEN) &&
        !(file in KIT_SURFACE_OWN_WINDOW) &&
        !PENDING_MIGRATION.has(file),
    );
    expect(strays).toEqual([]);
  });

  test("the pending list only shrinks: a moved file must leave it", () => {
    const moved = [...PENDING_MIGRATION].filter(
      (file) => !users.includes(file),
    );
    expect(moved).toEqual([]);
  });

  test("every exemption still exists and says why", () => {
    for (const [file, reason] of [
      ...Object.entries(FULL_SCREEN),
      ...Object.entries(KIT_SURFACE_OWN_WINDOW),
    ]) {
      expect(users).toContain(file);
      expect(reason.trim().length).toBeGreaterThan(10);
    }
  });

  test("own-window pop-ups still draw the kit surface and the kit dimming", () => {
    for (const file of Object.keys(KIT_SURFACE_OWN_WINDOW)) {
      const source = readFileSync(join(ROOT, file), "utf8");
      expect({
        file,
        surface: /<Material\s+kind="sheet"/.test(source),
      }).toEqual({ file, surface: true });
      expect({ file, scrim: source.includes("scrim.modal") }).toEqual({
        file,
        scrim: true,
      });
    }
  });

  test("no screen keeps a private pop-up backdrop colour", () => {
    const files: string[] = [];
    collect(join(ROOT, "app"), files);
    collect(join(ROOT, "src"), files);
    const privateScrim = files.filter((file) =>
      readFileSync(file, "utf8").includes("brandGroupChat.scrim"),
    );
    expect(privateScrim).toEqual([]);
  });
});

describe("the Android sheet surface stands on its own", () => {
  const sheet = materials.sheet;

  test("Android fills the sheet with the card-3 grey, not the near-black dialog grey", () => {
    expect(sheet.solidFill).toBe("#2b2b30");
  });

  test("Android draws a real 1pt edge and a top highlight (no hairline)", () => {
    expect(sheet.solidRim).toEqual({
      top: "rgba(255, 255, 255, 0.12)",
      edge: "rgba(255, 255, 255, 0.16)",
      edgeWidth: 1,
    });
  });

  test("iOS keeps its glass recipe unchanged", () => {
    expect(sheet.glassFill).toBe("rgba(30, 30, 34, 0.94)");
    expect(sheet.rim.edge).toBe("rgba(255, 255, 255, 0.07)");
  });
});
