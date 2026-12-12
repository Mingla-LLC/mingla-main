import React from "react";
import fs from "fs";
import path from "path";

// `react-dom/server` ships no bundled types here; require it the way the
// ORCH-1137 shim suite does.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { renderToStaticMarkup } = require("react-dom/server") as {
  renderToStaticMarkup: (el: React.ReactElement) => string;
};

/**
 * #4599 tester (adversarial). 19a7c22b44 moved the Ari answer-row icons
 * (Copy, Share2, ThumbsUp, ThumbsDown) out of the eager business-web icon
 * shim into `ariAnswerIcons.web.ts`. Angles the implementor did not cover:
 *  - each web export really renders a lucide <svg> (not undefined, not blank),
 *    so the default/esModule interop of the deep ESM modules holds;
 *  - the native entry and the web entry export the same names, so a name
 *    added on one side cannot silently be undefined on the other;
 *  - the eager shim no longer registers these four (the point of the move).
 * fails-on-revert: deleting the `.web.ts` file fails the render test; adding
 * the four back to USED_ICONS fails the shim test.
 */

// #4599 one checked answer: Info (the scope line's info-circle) joined the
// lazy Ari icon module on the same terms.
const ICONS = ["Copy", "Info", "Share2", "ThumbsDown", "ThumbsUp"] as const;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const web = require("../ariAnswerIcons.web") as Record<string, unknown>;

describe("#4599 Ari answer-row icons on business web", () => {
  it.each(ICONS)("%s renders a real lucide svg", (name) => {
    const icon = web[name];
    expect(typeof icon === "function" || typeof icon === "object").toBe(true);
    const markup = renderToStaticMarkup(
      React.createElement(icon as React.ElementType, {
        size: 17,
        color: "#111",
        strokeWidth: 2,
      }),
    );
    expect(markup).toMatch(/^<svg[^>]*class="lucide/);
    expect(markup).toMatch(/<(path|rect|line|circle|polyline)\b/);
  });

  it("the native and web entries export exactly the same names", () => {
    const nativeSource = fs.readFileSync(
      path.join(__dirname, "../ariAnswerIcons.ts"),
      "utf8",
    );
    const nativeNames = /export \{([^}]*)\} from "lucide-react-native"/
      .exec(nativeSource)?.[1]
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean)
      .sort();
    expect(nativeNames).toEqual([...ICONS].sort());
    expect(Object.keys(web).sort()).toEqual([...ICONS].sort());
  });

  it("the eager web shim does not carry the lazy Ari icons", () => {
    const shim = fs.readFileSync(
      path.join(__dirname, "../../../shims/lucideReactNativeWebStub.js"),
      "utf8",
    );
    for (const name of ICONS) {
      expect(shim).not.toMatch(new RegExp(`^\\s+${name}: `, "m"));
    }
  });
});
