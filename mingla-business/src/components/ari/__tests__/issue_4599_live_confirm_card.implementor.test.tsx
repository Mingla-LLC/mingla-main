/**
 * #4599 follow-up (live check 12-13) — the LIVE confirm card
 * (ToolProposalCard) wears the canonical Ari card: the shared header (icon
 * well + the item's name), no "Review before Ari acts" line, no uppercase
 * eyebrow ("CREATE EVENT"), a paper primary pill (never the orange fill), an
 * outline Edit and one-line labels. Behaviour is unchanged: Edit still
 * expands in place and Confirm still confirms. Also: a receipt header's
 * subtitle wraps up to three lines instead of being cut after one.
 * FAILS ON REVERT: restore the GlassChrome frame, the eyebrow or the
 * userBubble fill; or set the header meta back to numberOfLines={1}.
 */
import React from "react";
import { StyleSheet } from "react-native";

import { ariPalette, color } from "../../../constants/designSystem";

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  findAll: (predicate: (node: Node) => boolean) => Node[];
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => {
    root: Node;
    unmount: () => void;
  };
  act: (callback: () => Promise<void> | void) => Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../../services/lazyHostAdPlanService", () => ({
  loadHostAdPlanService: () => new Promise(() => undefined),
}));
jest.mock("../../ui/CoverPickerSheet", () => ({ CoverPickerSheet: "CoverPickerSheet" }));
jest.mock("../AriOrb", () => ({ AriOrb: "AriOrb" }));
jest.mock("../ToolEditForm", () => ({
  ToolEditForm: "ToolEditForm",
  isToolProposalEditable: () => true,
}));
jest.mock("../../../hooks/useBrands", () => ({
  useBrandCascadePreview: () => ({ data: null, isLoading: false }),
}));
jest.mock("../../../diagnostics/reportNonFatal", () => ({ reportNonFatal: jest.fn() }));
jest.mock("lucide-react-native", () => ({
  AlertTriangle: "AlertTriangle", Pencil: "Pencil", Play: "Play", Plus: "Plus", X: "X",
}));

// eslint-disable-next-line import/first
import { ToolProposalCard } from "../ToolProposalCard";
// eslint-disable-next-line import/first
import { AriCardHeader } from "../renditions/AriCardHeader";

const mount = async (
  toolName: string,
  args: Record<string, unknown>,
  onConfirm = jest.fn(async () => ({ ok: true })),
) => {
  let renderer!: ReturnType<typeof TestRenderer.create>;
  await TestRenderer.act(async () => {
    renderer = TestRenderer.create(
      <ToolProposalCard
        toolName={toolName}
        args={args}
        isExecuting={false}
        onConfirm={onConfirm}
        onCancel={() => undefined}
        proposalId="33333333-3333-4333-8333-333333333333"
      />,
    );
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
  return renderer;
};

const textOf = (node: Node): string => {
  const children = node.props.children;
  if (Array.isArray(children)) return children.filter((c) => typeof c === "string").join("");
  return typeof children === "string" ? children : "";
};

const texts = (root: Node): Node[] => root.findAll((node) => node.type === "Text");

const flat = (style: unknown): Record<string, unknown> =>
  (StyleSheet.flatten(
    typeof style === "function"
      ? (style as (state: { pressed: boolean }) => unknown)({ pressed: false })
      : style,
  ) ?? {}) as Record<string, unknown>;

const EVENT_ARGS = {
  brand_id: "6f7d1c52-0d4e-4a43-9a0e-1f6b7f2a9b10",
  title: "Detty December Weekend",
};

describe("#4599 the live confirm card is the canonical card", () => {
  it("has the shared header with the item's name and no eyebrow line", async () => {
    const renderer = await mount("create_event", EVENT_ARGS);
    const all = texts(renderer.root).map(textOf);
    expect(all).not.toContain("Review before Ari acts");
    expect(all).not.toContain("CREATE EVENT");
    // No uppercase eyebrow of any kind.
    expect(all.filter((t) => t.length > 3 && t === t.toUpperCase() && /[A-Z]/.test(t))).toEqual([]);
    const header = texts(renderer.root).filter(
      (node) => node.props.accessibilityRole === "header",
    );
    expect(header.map(textOf)).toEqual(["Detty December Weekend"]);
    expect(
      renderer.root.findAll((node) => node.props.testID === "ari-card-header-icon"),
    ).not.toHaveLength(0);
    // The canonical frame (AriCardFrame), not GlassChrome.
    const frame = renderer.root.findAll(
      (node) => node.type === "View" && node.props.testID === "ari-proposal-card",
    );
    expect(frame).toHaveLength(1);
    expect(flat(frame[0].props.style).borderRadius).toBe(16);
    renderer.unmount();
  });

  it("its primary is the paper pill with ink text, never the orange fill", async () => {
    const onConfirm = jest.fn(async () => ({ ok: true }));
    const renderer = await mount("create_event", EVENT_ARGS, onConfirm);
    const confirm = renderer.root.findAll(
      (node) =>
        node.props.testID === "ari-proposal-confirm" &&
        typeof node.props.onPress === "function",
    )[0];
    expect(confirm).toBeDefined();
    const fill = flat(confirm.props.style).backgroundColor;
    expect(fill).toBe(color.paper);
    expect(fill).not.toBe(color.accent);
    expect(fill).not.toBe(ariPalette.userBubble);
    const label = confirm.findAll((node) => node.type === "Text")[0];
    expect(flat(label.props.style).color).toBe(color.ink);
    expect(label.props.numberOfLines).toBe(1);
    // The verb stays on the button and its accessibility label.
    expect(textOf(label)).toBe("Create event");
    expect(confirm.props.accessibilityLabel).toBe("Create event");
    await TestRenderer.act(async () => {
      (confirm.props.onPress as () => void)();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    renderer.unmount();
  });

  it("Edit is an outline footer action that still expands in place; every label is one line", async () => {
    const renderer = await mount("create_event", EVENT_ARGS);
    const edit = renderer.root.findAll(
      (node) =>
        node.props.accessibilityLabel === "Edit proposal" &&
        typeof node.props.onPress === "function",
    )[0];
    expect(edit).toBeDefined();
    expect(flat(edit.props.style).borderWidth).toBe(1);
    expect(flat(edit.props.style).backgroundColor).toBe("transparent");
    // #4599 compact card (design section 6): one row, Cancel as muted text
    // on the left, then Edit (outline) and the primary.
    const confirm = renderer.root.findAll(
      (node) =>
        node.props.testID === "ari-proposal-confirm" &&
        typeof node.props.onPress === "function",
    )[0];
    let row: Node | null = (confirm as unknown as { parent: Node | null }).parent;
    while (row && typeof row.type !== "string") {
      row = (row as unknown as { parent: Node | null }).parent;
    }
    const rowButtons = (row as Node).findAll(
      (node) =>
        typeof node.type !== "string" &&
        node.props.accessibilityRole === "button" &&
        typeof node.props.onPress === "function",
    );
    expect(rowButtons.map((node) => node.props.accessibilityLabel)).toEqual([
      "Cancel proposal",
      "Edit proposal",
      "Create event",
    ]);
    for (const label of ["Cancel", "Edit", "Create event"]) {
      const node = texts(renderer.root).find((n) => textOf(n) === label);
      expect(node?.props.numberOfLines).toBe(1);
    }
    await TestRenderer.act(async () => {
      (edit.props.onPress as () => void)();
    });
    // #4599 P9: while the form is open its own footer (Discard / Save
    // changes) is the only action row; the card's row steps aside.
    expect(
      renderer.root.findAll(
        (node) =>
          node.props.testID === "ari-proposal-confirm" &&
          typeof node.props.onPress === "function",
      ),
    ).toHaveLength(0);
    const form = renderer.root.findAll((node) => node.type === "ToolEditForm")[0];
    expect(typeof form.props.onSave).toBe("function");
    expect(typeof form.props.onDiscard).toBe("function");
    expect(renderer.root.findAll((node) => node.type === "ToolEditForm")).not.toHaveLength(0);
    renderer.unmount();
  });
});

describe("#4599 the receipt header subtitle wraps", () => {
  it("lets the subtitle run to three lines instead of one", async () => {
    let renderer!: ReturnType<typeof TestRenderer.create>;
    await TestRenderer.act(async () => {
      renderer = TestRenderer.create(
        <AriCardHeader
          icon="check"
          tone="success"
          title="Detty December Weekend created"
          meta="This is the event now recorded in Mingla. It is still private to the host workspace until you publish it."
        />,
      );
    });
    const meta = renderer.root.findAll(
      (node) => node.type === "Text" && node.props.testID === "ari-card-meta",
    );
    expect(meta).toHaveLength(1);
    expect(meta[0].props.numberOfLines as number).toBeGreaterThanOrEqual(3);
    renderer.unmount();
  });
});

// #4599 (12-13 live check): the Visibility row showed the stored "private".
describe("#4599 confirm card visibility words", () => {
  it("maps stored visibility to the event screens' words", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { visibilityLabel } = require("../ToolProposalCard");
    expect(visibilityLabel("private")).toBe("Guest list only");
    expect(visibilityLabel("public")).toBe("Anyone can find it");
    expect(visibilityLabel("unlisted")).toBe("Only people with the link");
    expect(visibilityLabel("something_new")).toBe("something_new");
  });

  it("stays equal to the event screens' VISIBILITY_OPTIONS", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ARI_VISIBILITY_WORDS } = require("../ToolProposalCard");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { VISIBILITY_OPTIONS } = require("../../event/visibilityChoices");
    expect(ARI_VISIBILITY_WORDS).toEqual(
      Object.fromEntries(
        VISIBILITY_OPTIONS.map((o: { id: string; label: string }) => [o.id, o.label]),
      ),
    );
  });
});
