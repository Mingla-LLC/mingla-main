import { describe, expect, test } from "@jest/globals";

import { communityMarkdownToPlainText } from "../communityMarkdown";

describe("#3720 Community plain-text rendering", () => {
  test("removes headings, emphasis, code, links and HTML without losing words", () => {
    expect(
      communityMarkdownToPlainText(
        "### **Hello**\nRead `this` [guide](https://usemingla.com) <b>now</b>.",
      ),
    ).toBe("Hello Read this guide now.");
  });

  test("never leaves the formatting symbols reported by users", () => {
    const rendered = communityMarkdownToPlainText("## `Code` and **bold**");
    expect(rendered).not.toMatch(/###|\*\*|`/);
  });
});
