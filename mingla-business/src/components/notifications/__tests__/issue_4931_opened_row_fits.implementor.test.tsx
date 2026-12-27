/**
 * #4931 R3-6 — an opened Explorer or Host row at 320 and 375 wide, from normal to the largest
 * text, laid out with the phone's own layout engine: the team's button words are
 * whole at any length, and so is every other text of the row. Explorer's row is
 * tested here because the layout engine is only installed in this app.
 */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

import { hostRow } from "../../../test/fakeHostInbox";
import { phoneLayout } from "../../../test/phoneLayout";

jest.mock("react-native", () => {
  const actual = jest.requireActual<Record<string, unknown>>("react-native");
  return {
    ...actual,
    Platform: { ...(actual.Platform as object), OS: "ios", select: (by: Record<string, unknown>) => by.ios ?? by.native ?? by.default },
    StyleSheet: { ...(actual.StyleSheet as object), absoluteFill: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } },
  };
});
jest.mock("react-native-gesture-handler", () => {
  const pan: Record<string, () => unknown> = new Proxy({}, { get: () => () => pan });
  return { Gesture: { Pan: () => pan }, GestureDetector: ({ children }: { children: React.ReactNode }) => children };
});
// Explorer's own package: there on a Mac with both apps installed, absent in this app's CI job.
const mockI18n = {
  useTranslation: () => ({ t: (key: string) => (key.endsWith("buttons.viewEvent") ? "View event" : key.split(".").pop()), i18n: { language: "en" } }),
};
jest.mock("react-i18next", () => mockI18n, { virtual: true });
jest.mock("../../../../../app-mobile/node_modules/react-i18next", () => mockI18n, { virtual: true });
jest.mock("../../ui/Icon", () => ({ Icon: "Icon" }));
jest.mock("../../../../../app-mobile/src/components/figma/ImageWithFallback", () => ({ ImageWithFallback: "Image" }));
jest.mock("../../../../../app-mobile/src/components/ui/Icon", () => ({ Icon: "Icon" }));

/* eslint-disable @typescript-eslint/no-require-imports */
const { NotificationRow } = require("../../../../../app-mobile/src/components/notifications/NotificationRow") as {
  NotificationRow: React.ComponentType<Record<string, unknown>>;
};
const { HostInboxRow } = require("../HostInboxRow") as { HostInboxRow: React.ComponentType<Record<string, unknown>> };
const { act, create } = require("react-test-renderer") as {
  act: (run: () => void) => void;
  create: (element: React.ReactElement) => { root: unknown; unmount: () => void };
};
/* eslint-enable @typescript-eslint/no-require-imports */
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SHORT = "Explore";
const LONG = "See every new event near you this weekend and book a table";
/** At the largest text this word only fits with the chevron under it. */
const WIDE_WORD = "Directions";
const noop = (): void => undefined;

const TITLE = "Two days left";
const BODY = "Come and see what is on this weekend.";
const NOW = "2026-12-24T12:00:00Z";
const AT = "2026-12-24T10:00:00Z";

/** The same alert in each app; `plain` is the button's own name when the team typed none. */
const APPS = {
  Explorer: {
    plain: "View event",
    draw: (data: object, large: boolean): React.ReactElement => {
      const row = {
        id: "c", type: "custom_alert", title: TITLE, body: BODY, short_line: null, picture_url: null, stack: null,
        data: { deepLink: "mingla://home", ...data }, actor_id: null, related_id: null, is_read: false, created_at: AT,
      };
      return (
        <NotificationRow
          item={{ id: "c", row }} now={Date.parse(NOW)} open divided={false} large={large} reduceMotion offline={false} answering={null} failed={null}
          button="viewEvent" newsButton={() => null} onPress={noop} onGo={noop} onFold={noop} onRemove={noop} onAnswer={noop}
        />
      );
    },
  },
  Host: {
    plain: "Open trip",
    draw: (data: object, large: boolean): React.ReactElement => {
      const link = "mingla-business://trip/33333333-3333-4333-8333-333333333333";
      const row = hostRow({ id: "c", type: "business.custom_alert", title: TITLE, body: BODY, created_at: AT, deep_link: link, data: { deepLink: link, ...data } });
      return (
        <HostInboxRow
          item={{ id: "c", kind: "row", row, rows: [row], title: TITLE, line: null, unread: true }} now={new Date(NOW)} open divided={false} large={large} still
          canRemove onPress={noop} onGo={noop} onFold={noop} onRemove={noop} onOpenTeam={noop} onOpenSettings={noop}
        />
      );
    },
  },
};

describe.each(Object.keys(APPS) as (keyof typeof APPS)[])("%s", (app) => {
  // Both lists call text large from 1.35 on.
  const cases = [320, 375].flatMap((width) =>
    [1, 1.3, 1.6, 2.35, 3.12].flatMap((size) => [SHORT, LONG, WIDE_WORD, null].map((words) => [width, size, words] as const)));

  test.each(cases)("%i wide, text × %d, button %s: every word is whole and nothing is outside the row", async (width, fontScale, words) => {
    let tree!: ReturnType<typeof create>;
    act(() => { tree = create(APPS[app].draw(words ? { button: words } : {}, fontScale >= 1.35)); });
    const shown = await phoneLayout(tree, act, { width, fontScale });
    for (const text of [shown.text(words ?? APPS[app].plain), shown.text(TITLE), shown.text(BODY)]) {
      expect(text.lines.filter((line) => line.broken)).toEqual([]);
      expect(text.cut).toBe(false);
      expect(text.x).toBeGreaterThanOrEqual(0);
      expect(text.x + text.width).toBeLessThanOrEqual(width);
    }
    const go = shown.box("notification-go-c");
    const fold = shown.box("notification-fold-c");
    expect(go.height + 8).toBeGreaterThanOrEqual(44);
    expect([fold.width, fold.height]).toEqual([44, 44]);
    expect(fold.x + fold.width).toBeLessThanOrEqual(width);
    // The chevron is beside the button or under it, never on it (positions are rounded to whole points).
    expect(fold.x >= go.x + go.width || fold.y + 1 >= go.y + go.height).toBe(true);
    act(() => tree.unmount());
  });
});
