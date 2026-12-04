/**
 * #4734 wave 3 (D7) — Ari keeps its own look; a link in an Ari answer or in
 * your own message becomes tappable through the Host chat kit's link pieces,
 * which Ari's bubbles load once on their own (never imported statically).
 *
 * FAILS ON REVERT: draw plain runs as bare text again (drop <Linked>) and the
 * first test fails; make the bubbles linkify with their own rule instead of
 * the kit's and the adversarial test fails.
 */
import React from "react";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../AriOrb", () => ({ AriOrb: () => null }));
jest.mock("../SemanticRevealText", () => ({ SemanticRevealText: () => null }));
const mockAlert = jest.fn();
jest.mock("../../ui/showAlert", () => ({ showAlert: (...args: unknown[]) => mockAlert(...args) }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ChatBubble } = require("../ChatBubble") as { ChatBubble: React.FC<Record<string, unknown>> };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ariKit = require("../ariChatKit") as typeof import("../ariChatKit");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (fn: () => Promise<void>) => Promise<void>;
  create: (el: React.ReactElement) => { toJSON: () => JsonNode; unmount: () => void };
};

interface JsonElement { type: string; props: Record<string, unknown>; children: JsonNode[] | null }
type JsonNode = JsonElement | JsonNode[] | string | null;

function links(node: JsonNode, out: JsonElement[] = []): JsonElement[] {
  if (Array.isArray(node)) node.forEach((child) => links(child, out));
  else if (node && typeof node === "object") {
    if (node.props.accessibilityRole === "link") out.push(node);
    (node.children ?? []).forEach((child) => links(child, out));
  }
  return out;
}
function words(node: JsonNode, out: string[] = []): string[] {
  if (typeof node === "string") out.push(node);
  else if (Array.isArray(node)) node.forEach((child) => words(child, out));
  else if (node && typeof node === "object") (node.children ?? []).forEach((child) => words(child, out));
  return out;
}

async function render(props: Record<string, unknown>): Promise<JsonNode> {
  let tree: { toJSON: () => JsonNode } | null = null;
  await act(async () => {
    tree = create(<ChatBubble {...props} />);
  });
  // The bubbles' own import() of the kit resolves.
  await act(async () => {
    await ariKit.loadAriChatKit();
  });
  return (tree as unknown as { toJSON: () => JsonNode }).toJSON();
}

describe("#4734 Ari links through the Host chat kit", () => {
  it("a link in an Ari answer and in your own message is a tappable link; the words around it stay", async () => {
    const answer = await render({ role: "assistant", text: "Your page is live at www.usemingla.com/e/rooftop today." });
    expect(links(answer).map((node) => words(node).join(""))).toEqual(["www.usemingla.com/e/rooftop"]);
    expect(words(answer).join("")).toBe("Your page is live at www.usemingla.com/e/rooftop today.");
    const mine = await render({ role: "user", text: "Check **https://host.usemingla.com/events** please" });
    expect(links(mine).map((node) => words(node).join(""))).toEqual(["https://host.usemingla.com/events"]);
  });

  it("adversarial (SC-7/8): javascript:, data:, an email and file.txt never become links; a failed open says so", async () => {
    const tree = await render({ role: "assistant", text: "javascript:alert(1) data:text/html,x a@b.com file.txt e.g. 1.2.3" });
    expect(links(tree)).toEqual([]);
    // A refused url (not http(s) or mingla-business://) is told, never silent.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const kit = (await ariKit.loadAriChatKit()) as Parameters<typeof ariKit.openAriChatLink>[0];
    await act(async () => {
      ariKit.openAriChatLink(kit, "javascript:alert(1)", "Couldn't open this link.");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockAlert).toHaveBeenCalledWith("Couldn't open this link.", undefined, undefined, { kind: "warn" });
  });
});
