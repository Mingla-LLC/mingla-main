// MINGLA-INVARIANT: I-ARI-ANSWER-KEEPS-LINE-BREAKS | issue #4599 | The claim-check pipeline never flattens the newlines of a reply, so markdown lists and headings reach the host intact.

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { preserveOwnerUncertainty } from "../ariAnswerShape.ts";
import { verifyAriTruthClaims } from "../ariClaimCheck.ts";

const LIST_REPLY = [
  "Here are your events:",
  "",
  "* **Sunday Rooftop Sessions** (Scheduled)",
  "  * Next Date: 12 Dec",
  "",
  "---",
  "",
  "### Drafts",
  "* **Lantern Night** (Draft)",
].join("\n");

const pipeline = (answerText: string): string => {
  const safe = preserveOwnerUncertainty({
    ownerText: "what events do I have?",
    answerText,
  });
  return verifyAriTruthClaims({
    text: safe,
    ownerTexts: ["what events do I have?"],
    observations: [],
  }).text;
};

Deno.test("#4599 a markdown list reply keeps every newline through the claim check", () => {
  const out = pipeline(LIST_REPLY);
  assertEquals(out.split("\n").filter((l) => l.trim() === "---").length, 1);
  assertEquals(out.includes("\n### Drafts\n* **Lantern Night**"), true);
  assertEquals(
    out.includes("\n* **Sunday Rooftop Sessions** (Scheduled)\n"),
    true,
  );
  assertEquals(out.split("\n").length >= 8, true);
});

Deno.test("#4599 removing an invented-action sentence keeps the surrounding lines", () => {
  const text = [
    "### Events",
    "* **Lantern Night** (Draft)",
    "I have contacted the venue about it.",
    "",
    "* **Sunday Rooftop Sessions** (Scheduled)",
  ].join("\n");
  const out = preserveOwnerUncertainty({
    ownerText: "what events do I have?",
    answerText: text,
  });
  assertEquals(out.includes("contacted"), false);
  assertEquals(out.includes("### Events\n"), true);
  assertEquals(
    out.includes("\n\n* **Sunday Rooftop Sessions** (Scheduled)"),
    true,
  );
});

Deno.test("#4599 a removed list sentence leaves no blank line in the list", () => {
  const out = pipeline(
    "* Item one.\n* I have contacted the venue for you.\n* Item three.",
  );
  assertEquals(out, "* Item one.\n* Item three.");
});

Deno.test("#4599 a replaced list item keeps its marker", () => {
  const out = verifyAriTruthClaims({
    text: "* Item one.\n* Turnout was 87%.\n* Item three.",
    ownerTexts: ["how did it go?"],
    observations: [],
  }).text;
  assertEquals(out.split("\n").length, 3);
  assertEquals(/^\* I don't have a confirmed figure/m.test(out), true);
});

Deno.test("#4599 repeated structure lines are never deduplicated", () => {
  const text = [
    "Code one:",
    "```",
    "npm run build",
    "```",
    "Code two:",
    "```",
    "npm run test",
    "```",
    "",
    "| Event | Status |",
    "| --- | --- |",
    "| A | On |",
    "",
    "| Event | Status |",
    "| --- | --- |",
    "| B | Off |",
    "",
    "---",
    "Middle section.",
    "---",
  ].join("\n");
  assertEquals(pipeline(text), text);
});
