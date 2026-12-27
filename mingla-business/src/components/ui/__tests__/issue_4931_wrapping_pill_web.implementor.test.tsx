/**
 * #4931 R6-2 — on Host web a pill whose words wrap grows with them. Read from the
 * CSS react-native-web writes: an undefined height leaves the one-line 24 there.
 */
import { expect, jest, test } from "@jest/globals";
import React from "react";

jest.mock("react-native", () => jest.requireActual("react-native-web"));
jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: { View: jest.requireActual<{ View: unknown }>("react-native-web").View },
  Easing: {}, cancelAnimation: () => undefined, useAnimatedStyle: () => ({}), useReducedMotion: () => true,
  useSharedValue: (value: number) => ({ value }), withRepeat: () => 0, withTiming: () => 0,
}));

import { Pill } from "../Pill";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { renderToStaticMarkup } = require("react-dom/server") as { renderToStaticMarkup: (node: React.ReactElement) => string };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppRegistry } = require("react-native-web") as {
  AppRegistry: { registerComponent: (name: string, of: () => React.ComponentType) => void; getApplication: (name: string) => { element: React.ReactElement; getStyleElement: () => React.ReactElement } };
};

/** The pill's own values, in the order the browser applies them. */
function box(node: React.ReactElement): Record<string, string> {
  AppRegistry.registerComponent("Pill", () => () => node);
  const app = AppRegistry.getApplication("Pill");
  const html = renderToStaticMarkup(app.element);
  const css = renderToStaticMarkup(app.getStyleElement()).replace(/&quot;/g, '"');
  const tag = /<[^>]*data-testid="pill"[^>]*>/.exec(html)![0];
  const classes = new Set(/class="([^"]*)"/.exec(tag)![1].split(" "));
  const out: Record<string, string> = {};
  for (const [, name, body] of css.matchAll(/\.([\w-]+)\{([^}]*)\}/g)) {
    if (!classes.has(name)) continue;
    for (const part of body.split(";").filter(Boolean)) {
      const [key, ...value] = part.split(":");
      out[key.trim()] = value.join(":").trim();
    }
  }
  return out;
}

test("a wrapping pill has no fixed height, and is never lower than one line", () => {
  const pill = box(<Pill testID="pill" variant="info" wrap>{"This dispute was answered. The buyer's bank decides now."}</Pill>);
  expect(pill.height).toBe("auto");
  expect(pill["min-height"]).toBe("24px");
});

test("every other pill keeps its one line of 24", () => {
  const pill = box(<Pill testID="pill" variant="info">Live</Pill>);
  expect(pill.height).toBe("24px");
  expect(pill["max-width"]).toBeUndefined();
});
