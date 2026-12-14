/**
 * #3355 — Ari feedback is explicit, compact, and independent of icon shims.
 *
 * #4599 — "Was this useful? Yes / Improve" on every message is retired by the
 * approved design contract (§5.8): the latest answer carries one action row
 * (Copy, Share, Good, Not good, Try again) wired to the SAME
 * `ari-message-feedback` path. This suite now proves that row instead.
 */
import fs from "node:fs";
import path from "node:path";
import React from "react";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

jest.mock("react-native", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require("react");
  const base = jest.requireActual("react-native");
  const FlatList = (props: Record<string, unknown>): React.ReactElement => {
    const data = (props.data as unknown[]) ?? [];
    const renderItem = props.renderItem as
      | ((info: { item: unknown; index: number }) => React.ReactNode)
      | undefined;
    const cells = data.map((item, index) =>
      ReactModule.createElement(
        "MockCell",
        { key: String(index) },
        renderItem ? renderItem({ item, index }) : null,
      )
    );
    return ReactModule.createElement("FlatList", null, cells);
  };
  return { ...base, FlatList };
});

jest.mock("../ChatBubble", () => ({
  ChatBubble: (props: { text: string }) =>
    React.createElement("ChatBubbleStub", props),
}));
jest.mock("../ToolProposalCard", () => ({
  ToolProposalCard: () => React.createElement("ToolProposalCardStub"),
}));
jest.mock("../ResponseCard", () => ({
  ResponseCard: () => React.createElement("ResponseCardStub"),
}));
jest.mock("../QuickReplyChips", () => ({
  QuickReplyChips: () => React.createElement("QuickReplyChipsStub"),
}));
jest.mock("../ClarifyingCard", () => ({
  ClarifyingCard: () => React.createElement("ClarifyingCardStub"),
}));
jest.mock("../MultiSelectPrompt", () => ({
  MultiSelectPrompt: () => React.createElement("MultiSelectPromptStub"),
}));
jest.mock("lucide-react-native", () => ({
  Check: () => React.createElement("CheckStub"),
  ChevronRight: () => React.createElement("ChevronRightStub"),
  Copy: () => React.createElement("CopyStub"),
  RotateCw: () => React.createElement("RotateCwStub"),
  Share2: () => React.createElement("ShareStub"),
  ThumbsDown: () => React.createElement("ThumbsDownStub"),
  ThumbsUp: () => React.createElement("ThumbsUpStub"),
  X: () => React.createElement("XStub"),
}));
jest.mock("../AriOrb", () => ({ AriOrb: () => null }));

// The repository intentionally omits @types/react-test-renderer.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (work: () => void | Promise<void>) => void | Promise<void>;
  create: (node: React.ReactElement) => { toJSON: () => JsonNode };
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { MessageList } = require("../MessageList") as {
  MessageList: React.ComponentType<Record<string, unknown>>;
};

interface JsonElement {
  type: string;
  props: Record<string, unknown>;
  children: JsonNode[] | null;
}
type JsonNode = JsonElement | string | null;

const isElement = (node: JsonNode): node is JsonElement =>
  typeof node === "object" && node !== null &&
  typeof (node as JsonElement).type === "string";

function collect(node: JsonNode, out: JsonElement[] = []): JsonElement[] {
  if (!isElement(node)) return out;
  out.push(node);
  for (const child of node.children ?? []) collect(child, out);
  return out;
}

function textOf(node: JsonNode, out: string[] = []): string {
  if (typeof node === "string") out.push(node);
  else if (isElement(node)) {
    for (const child of node.children ?? []) textOf(child, out);
  }
  return out.join(" ");
}

const globalWithRaf = globalThis as unknown as {
  requestAnimationFrame?: (cb: (time: number) => void) => number;
};
globalWithRaf.requestAnimationFrame ??= (cb) => {
  cb(0);
  return 0;
};

const source = fs.readFileSync(
  path.join(__dirname, "../MessageList.tsx"),
  "utf8",
);
const settingsSource = fs.readFileSync(
  path.join(__dirname, "../../../screens/ari/AriSettingsScreen.tsx"),
  "utf8",
);
const proposalSource = fs.readFileSync(
  path.join(__dirname, "../ToolProposalCard.tsx"),
  "utf8",
);
const responseCardSource = fs.readFileSync(
  path.join(__dirname, "../ResponseCard.tsx"),
  "utf8",
);
const actionsSource = fs.readFileSync(
  path.join(__dirname, "../AriAnswerActions.tsx"),
  "utf8",
);
// #4599: the action-row icons left the eager web shim; on web they resolve
// through the platform sibling `ariAnswerIcons.web.ts` (lazy Ari chunk).
const webActionIcons = fs.readFileSync(
  path.join(__dirname, "../ariAnswerIcons.web.ts"),
  "utf8",
);

describe("#3355 mounted Ari reply feedback", () => {
  test("shows named actions and saves a positive decision in the real thread", async () => {
    const onFeedback = jest.fn().mockResolvedValue(undefined);
    let tree: { toJSON: () => JsonNode } | null = null;
    await act(async () => {
      tree = create(
        React.createElement(MessageList, {
          messages: [
            {
              id: "assistant-1",
              role: "assistant",
              content: { text: "Here is the finished brief." },
              tool_calls: null,
              tool_results: null,
              created_at: "2026-10-29T12:00:00.000Z",
            },
          ],
          pendingAction: null,
          isExecuting: false,
          onConfirm: async () => ({ ok: true }),
          onCancel: () => undefined,
          onFeedback,
        }),
      );
    });

    const rendered = (): JsonNode =>
      (tree as unknown as { toJSON: () => JsonNode }).toJSON();
    const controls = collect(rendered());
    const good = controls.find(
      (node) => node.props.accessibilityLabel === "Good answer",
    );
    const notGood = controls.find(
      (node) => node.props.accessibilityLabel === "Not a good answer",
    );

    expect(textOf(rendered())).not.toContain("Was this useful?");
    expect(good?.props.accessibilityRole).toBe("button");
    expect(notGood?.props.accessibilityRole).toBe("button");

    await act(async () => {
      (good?.props.onPress as () => void)();
      await Promise.resolve();
    });
    expect(onFeedback).toHaveBeenCalledWith("assistant-1", "positive", undefined);
    expect(
      collect(rendered()).find(
        (node) => node.props.accessibilityLabel === "Good answer",
      )?.props.accessibilityState,
    ).toEqual({ selected: true });

    // Not good opens the reason chips; a reason saves through the same path.
    await act(async () => {
      (notGood?.props.onPress as () => void)();
    });
    const reason = collect(rendered()).find(
      (node) => node.props.accessibilityLabel === "Ari feedback: Wrong numbers",
    );
    await act(async () => {
      (reason?.props.onPress as () => void)();
      await Promise.resolve();
    });
    expect(onFeedback).toHaveBeenLastCalledWith(
      "assistant-1",
      "negative",
      "inaccurate",
    );
    expect(textOf(rendered())).toContain("Thanks, this helps Ari improve.");
  });
});

describe("#3355 Ari reply feedback controls", () => {
  test("the retired 'Was this useful?' block is gone from the thread", () => {
    expect(source).not.toContain("Was this useful?");
    expect(source).not.toContain("feedbackButton");
  });

  test("thumbs icons are real on web, never the question-mark fallback", () => {
    expect(actionsSource).toMatch(/ThumbsUp/);
    expect(actionsSource).toMatch(
      /import \{[^}]*\bThumbsUp\b[^}]*\} from "\.\/ariAnswerIcons";/,
    );
    expect(webActionIcons).toMatch(
      /export const ThumbsUp = iconOf\(\s*require\("lucide-react\/dist\/esm\/icons\/thumbs-up\.js"\)/,
    );
    expect(webActionIcons).toMatch(
      /export const ThumbsDown = iconOf\(\s*require\("lucide-react\/dist\/esm\/icons\/thumbs-down\.js"\)/,
    );
    // Never the whole icon barrel.
    expect(webActionIcons).not.toMatch(/require\("lucide-react"\)/);
    expect(actionsSource).toContain('accessibilityLabel="Good answer"');
    expect(actionsSource).toContain('accessibilityLabel="Not a good answer"');
  });

  test("keeps a compact visual control with a 44px effective hit target", () => {
    // 36 visible + 4 hitSlop each side = 44.
    expect(actionsSource).toMatch(/width: ariThread\.actionBtn/);
    expect(actionsSource).toMatch(
      /HIT_SLOP = \{ top: 4, bottom: 4, left: 4, right: 4 \}/,
    );
  });

  test("does not render generic tool-completion badges", () => {
    expect(source).toContain("!toolResultNeedsThreadRow(m.tool_results)");
    expect(source).not.toContain('let label = "Done"');
    expect(responseCardSource).not.toContain(">Done</Text>");
    expect(proposalSource).toContain('accessibilityLabel="View result"');
    expect(proposalSource).not.toContain('accessibilityLabel="Done"');
  });

  test("keeps saved-task diagnostic codes out of host settings", () => {
    expect(settingsSource).toContain("jobErrorCopy(job.last_error_code)");
    expect(settingsSource).toContain(
      'return "This step needs attention before it can continue."',
    );
    expect(settingsSource).not.toContain(
      "Needs attention: {job.last_error_code}",
    );
  });

  test("exposes memory and durable-task controls as named buttons", () => {
    for (const label of [
      'accessibilityLabel="Cancel memory edit"',
      "accessibilityLabel={`Edit ${labelForMemoryKind(note.kind)} memory`}",
      // #3355 Wave D: "What Ari remembers" names the action Delete.
      "accessibilityLabel={`Delete ${labelForMemoryKind(note.kind)} memory`}",
      "accessibilityLabel={`Resume ${job.goal_summary}`}",
      "accessibilityLabel={`Pause ${job.goal_summary}`}",
      "accessibilityLabel={`Cancel ${job.goal_summary}`}",
    ]) {
      expect(settingsSource).toContain(label);
    }
    expect(settingsSource).toContain('accessibilityRole="button"');
    expect(settingsSource).toContain("accessibilityState={{");
  });

  test("proposal summaries show the selected brand name, never a UUID fragment", () => {
    // #4599 compact card: the brand's name sits in the header meta
    // ("New event · Harmattan Club"); an unknown brand is left out.
    expect(proposalSource).toContain("brandNamesById[liveArgs.brand_id]");
    expect(proposalSource).not.toContain(
      'value: String(args.brand_id).slice(0, 8) + "…"',
    );
  });
});
