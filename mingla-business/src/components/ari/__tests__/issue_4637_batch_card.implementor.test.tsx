/**
 * #4637 — one compact, selectable batch card at phone width.
 * FAILS ON REVERT: removing the five-row fold, count-aware primary action,
 * all-on default, or forwarding the selected indexes breaks this test.
 */
import React from "react";
import fs from "node:fs";
import path from "node:path";
import { StyleSheet } from "react-native";

import { AriBatchProposalCard } from "../AriBatchProposalCard";
import { ariBatchReceiptCard } from "../ariBatchReceipt";

type Node = { type: unknown; props: Record<string, unknown> };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => {
    root: { findAll: (predicate: (node: Node) => boolean) => Node[] };
    unmount: () => void;
  };
  act: (callback: () => Promise<void> | void) => Promise<void>;
};
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const batch = {
  shared: [
    { label: "Value", value: "10%" },
    { label: "Applies to", value: "Rooftop Social regular tickets" },
  ],
  items: Array.from({ length: 14 }, (_, index) => ({
    index,
    args_summary: [
      { label: "Code", value: `HOST${index + 1}` },
      { label: "Name", value: `Promoter ${index + 1}` },
    ],
  })),
};

const visible = (renderer: ReturnType<typeof TestRenderer.create>): string =>
  renderer.root
    .findAll((node) => node.type === "Text")
    .map((node) => node.props.children)
    .flat(Infinity)
    .filter(
      (value): value is string | number =>
        typeof value === "string" || typeof value === "number",
    )
    .map(String)
    .join(" | ");

describe("#4637 batch confirmation card", () => {
  it("starts all on, folds after five, and confirms only selected rows", async () => {
    const confirmed: number[][] = [];
    let renderer!: ReturnType<typeof TestRenderer.create>;
    await TestRenderer.act(async () => {
      renderer = TestRenderer.create(
        <AriBatchProposalCard
          batch={batch}
          toolName="create_discount"
          isExecuting={false}
          onCancel={() => undefined}
          onConfirm={async (_edited, _keep, indexes) => {
            confirmed.push(indexes ?? []);
            return { ok: true };
          }}
        />,
      );
    });

    expect(visible(renderer)).toContain("14 promoter codes");
    expect(visible(renderer)).toContain("14 on");
    expect(visible(renderer)).toContain("Show all 14");
    expect(visible(renderer)).toContain("Create 14 codes");
    expect(visible(renderer)).not.toContain("HOST6");

    const edit = renderer.root.findAll(
      (node) => node.props.accessibilityLabel === "Edit batch selection",
    )[0];
    const showAllControl = renderer.root.findAll(
      (node) => node.props.accessibilityLabel === "Show all 14",
    )[0];
    expect(
      (StyleSheet.flatten(edit.props.style as object) as { minHeight?: number })
        .minHeight,
    ).toBe(44);
    expect(
      (
        StyleSheet.flatten(showAllControl.props.style as object) as {
          minHeight?: number;
        }
      ).minHeight,
    ).toBe(44);

    const host5 = renderer.root.findAll(
      (node) => node.props.accessibilityLabel === "Include HOST5",
    )[0];
    await TestRenderer.act(async () => {
      (host5.props.onPress as () => void)();
    });
    expect(visible(renderer)).toContain("13 on");
    expect(visible(renderer)).toContain("Create 13 codes");

    const showAll = renderer.root.findAll(
      (node) => node.props.accessibilityLabel === "Show all 14",
    )[0];
    await TestRenderer.act(async () => {
      (showAll.props.onPress as () => void)();
    });
    expect(visible(renderer)).toContain("HOST14");

    const confirm = renderer.root.findAll(
      (node) => node.props.accessibilityLabel === "Create 13 codes",
    )[0];
    await TestRenderer.act(async () => {
      (confirm.props.onPress as () => void)();
      await Promise.resolve();
    });
    expect(confirmed).toEqual([[0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13]]);
    await TestRenderer.act(async () => renderer.unmount());
  });

  it("disables confirmation when select all is switched off", async () => {
    let renderer!: ReturnType<typeof TestRenderer.create>;
    await TestRenderer.act(async () => {
      renderer = TestRenderer.create(
        <AriBatchProposalCard
          batch={batch}
          toolName="create_discount"
          isExecuting={false}
          onCancel={() => undefined}
          onConfirm={async () => ({ ok: true })}
        />,
      );
    });
    const selectAll = renderer.root.findAll(
      (node) => node.props.accessibilityLabel === "Select all codes",
    )[0];
    await TestRenderer.act(async () => {
      (selectAll.props.onPress as () => void)();
    });
    const primary = renderer.root.findAll(
      (node) => node.props.accessibilityLabel === "Pick at least one",
    )[0];
    expect(primary.props.accessibilityState).toEqual({ disabled: true });
    await TestRenderer.act(async () => renderer.unmount());
  });

  it("renders the atomic terminal result when no assistant receipt exists", () => {
    const toolResults = {
      tool_name: "create_discount",
      outcome: "executed",
      pending_action_id: "46370000-0000-4000-8000-000000000099",
      result: {
        batch: {
          total: 3,
          succeeded: 1,
          failed: 1,
          skipped: 1,
          items: [
            { index: 0, code: "HOST1", status: "done" },
            {
              index: 1,
              code: "HOST2",
              status: "not_done",
              reason: "That code already exists.",
            },
            {
              index: 2,
              code: "HOST3",
              status: "not_done",
              reason: "Skipped before confirmation.",
            },
          ],
        },
      },
    };
    const messageList = fs.readFileSync(
      path.resolve(__dirname, "../MessageList.tsx"),
      "utf8",
    );
    expect(messageList).toContain(
      "if (ariBatchReceiptCard(tr) !== null) return true;",
    );
    expect(messageList).toContain('eyebrow="BATCH RESULT"');
    expect(messageList).not.toContain('eyebrow="BATCH COMPLETE"');
    expect(ariBatchReceiptCard(toolResults)).toEqual({
      title: "Created 1 of 3 discount codes",
      rows: [
        { label: "Created", value: "1 of 3" },
        {
          label: "Not created",
          value: "HOST2: That code already exists.",
        },
        { label: "Skipped", value: "1" },
      ],
    });
  });

  // [TEST-MOD-APPROVED #4599] the "Corrected" chip, its hit slop and the iOS
  // "Ari corrected this answer." announcement are retired (design: a fixed
  // answer is counted in the done line, a replaced draft crossfades). The
  // Continue control keeps its touch target.
  it("keeps streaming recovery controls touchable and shows no correction chip", () => {
    const messageList = fs.readFileSync(
      path.resolve(__dirname, "../MessageList.tsx"),
      "utf8",
    );
    expect(messageList).toContain("hitSlop={STREAM_CONTINUE_HIT_SLOP}");
    expect(messageList).toContain("top: 16");
    expect(messageList).toContain("bottom: 16");
    expect(messageList).not.toContain("STREAM_CORRECTION_HIT_SLOP");
    expect(messageList).not.toContain("Ari corrected this answer.");
    expect(messageList).not.toContain(">Corrected<");
    expect(messageList).toContain("<AriCorrectionCrossfade");
  });
});
