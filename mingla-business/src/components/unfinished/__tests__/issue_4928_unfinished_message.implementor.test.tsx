/**
 * #4928 S4 — Message and Message all (SC-F1, SC-F2): the route, the page's "Message all {n}",
 * the locked composer, its templates, the send (one request id, continued while the server says
 * done:false) and every refusal said in words, against mocked host RPCs and marketing-send.
 *
 *   R1  routing: the page's Message all and the sheet's Message open the composer link, which
 *       round-trips through parseUnfinishedComposeParams, is never one of the Blast composer's
 *       own audiences, and the composer route hands it to the Message composer
 *   R2  "Message all {n}" counts only the people who can be reached; "{k} unsubscribed is left
 *       out." shows only when k > 0; nobody reachable, no button
 *   C1  the composer is locked to "To: Unfinished checkouts · {Event}" with the quote's chips;
 *       no audience can be picked; one person shows their name
 *   C2  only the methods somebody can get are offered (push off when nobody has the app)
 *   C3  each method starts with its "Finish your booking" template
 *   C4  send: one clientRequestId per session, the same on a retry and on each continuation
 *       (done:false); success shows who was reached and who was not, and refreshes the
 *       summary, lists and quotes
 *   C5  every refusal code has its own words (no silent failure)
 *   C6  the switch off / nobody reachable: no send button
 *
 * FAILS-ON-REVERT: count waiting instead of reachable and R2 reads "Message all 4"; let the Blast
 * parser accept `unfinished:` and R1 fails; make a new request id per press and C4 sees two ids;
 * drop the continuation loop and C4 sends once; map a code to "" and C5 fails.
 */
import React from "react";
import fs from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Node = { props: Record<string, unknown>; children: Array<Node | string>; type: unknown };
type Renderer = {
  root: { findAllByProps: (p: Record<string, unknown>) => Node[]; findAll: (f: (n: Node) => boolean) => Node[] };
  unmount: () => void;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

const EVENT_ID = "49280000-0000-4000-8000-0000000004e1";
const KEN = "49280000-0000-4000-8000-00000000b001";

const rpc = jest.fn<(name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>>();
const invoke = jest.fn<(name: string, opts: { body: Record<string, unknown> }) => Promise<{ data: unknown; error: unknown }>>();
// ORCH-1004: the #4928 reads wait for the restored session (isAuthReady); the session is ready here.
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true }) }));
jest.mock("../../../services/supabase", () => ({
  supabase: {
    rpc: (name: string, args: Record<string, unknown>) => rpc(name, args),
    functions: { invoke: (name: string, opts: { body: Record<string, unknown> }) => invoke(name, opts) },
  },
}));
jest.mock("../../../hooks/useHostTheme", () => {
  const actual = jest.requireActual("../../../hooks/useHostTheme") as typeof import("../../../hooks/useHostTheme");
  return { ...actual, useHostTheme: () => actual.DARK_THEME };
});
jest.mock("../../../hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({ isWideDesktop: false, isWeb: false, width: 390, isShort: false }),
}));
jest.mock("../../../wrappers/SmartScrollView", () => {
  const { View } = require("react-native");
  return { ScrollView: ({ children }: { children: React.ReactNode }) => <View>{children}</View> };
});
jest.mock("../../../wrappers/SmartKeyboardAvoidingView", () => {
  const { View } = require("react-native");
  return { KeyboardAvoidingView: ({ children }: { children: React.ReactNode }) => <View>{children}</View> };
});
let uuidN = 0;
jest.mock("../../../lib/secureId", () => ({
  newUuid: () => `49280000-0000-4000-8000-${String(++uuidN).padStart(12, "0")}`,
}));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/Spinner", () => ({ Spinner: () => null }));
jest.mock("../../ui/Sheet", () => {
  const { View } = require("react-native");
  return {
    Sheet: (props: { visible: boolean; children: React.ReactNode }) =>
      props.visible ? <View testID="sheet-open">{props.children}</View> : null,
  };
});
jest.mock("../../ui/Toast", () => {
  const { Text } = require("react-native");
  return {
    Toast: (props: { visible: boolean; message: string }) =>
      props.visible ? <Text testID="toast">{props.message}</Text> : null,
  };
});
jest.mock("react-native", () => {
  const actual = jest.requireActual("react-native") as Record<string, unknown>;
  const ReactActual = jest.requireActual("react") as typeof React;
  const View = actual.View as React.ComponentType<{ testID?: string; children?: React.ReactNode }>;
  const Flat = (props: {
    data: unknown[];
    renderItem: (i: { item: unknown; index: number }) => React.ReactElement;
    keyExtractor: (i: unknown) => string;
    ListHeaderComponent?: React.ReactElement;
    ListEmptyComponent?: React.ReactElement;
    ListFooterComponent?: React.ReactElement | null;
    testID?: string;
  }) =>
    ReactActual.createElement(
      View,
      { testID: props.testID },
      props.ListHeaderComponent,
      props.data.length === 0
        ? props.ListEmptyComponent
        : props.data.map((item, index) =>
            ReactActual.createElement(ReactActual.Fragment, { key: props.keyExtractor(item) }, props.renderItem({ item, index })),
          ),
      props.ListFooterComponent,
    );
  return { ...actual, FlatList: Flat };
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { UnfinishedCheckoutsScreen } from "../UnfinishedCheckoutsScreen";
import { UnfinishedMessageComposer } from "../UnfinishedMessageComposer";
import { messageAllNote } from "../unfinishedCopy";
import { sendErrorMessage } from "../unfinishedMessageCopy";
import { parseAudienceParam } from "../../../hooks/marketing/parseAudienceParam";
import { parseUnfinishedComposeParams } from "../../../hooks/marketing/unfinishedComposeParams";
import { unfinishedComposeHref } from "../../../hooks/marketing/unfinishedComposeHref";
import { FINISH_BOOKING_TEMPLATE } from "../../../services/marketing/finishBookingTemplate";
import {
  reachableFor,
  reachableMethods,
  type UnfinishedMessageErrorCode,
} from "../../../services/unfinishedMessageService";
import { parseUnfinishedMessageQuote } from "../../../services/unfinishedHostService";
import { unfinishedKeys } from "../../../hooks/unfinishedCheckoutKeys";

const textOf = (node: Node | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const allText = (t: Renderer): string => textOf(t.root as unknown as Node);
const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};
const pressable = (t: Renderer, id: string): Node | undefined =>
  t.root.findAllByProps({ testID: id }).find((n) => typeof n.props.onPress === "function");
const press = async (t: Renderer, id: string): Promise<void> => {
  const node = pressable(t, id);
  if (node === undefined) throw new Error(`no pressable ${id}`);
  await act(async () => {
    (node.props.onPress as () => void)();
  });
  await settle();
};
const inputValue = (t: Renderer, id: string): string => {
  const node = t.root.findAllByProps({ testID: id }).find((n) => typeof n.props.onChangeText === "function");
  if (node === undefined) throw new Error(`no input ${id}`);
  return String(node.props.value);
};

let quoteAnswer: Record<string, unknown>;
let summaryAnswer: Record<string, unknown>;
const QUOTE = {
  flagOn: true,
  eventTitle: "Rooftop Supper",
  waiting: 4,
  recentlyMessaged: 0,
  byPush: 1,
  byEmail: 1,
  bySms: 1,
  reachable: 3,
  unsubscribed: 1,
  leftOut: 1,
  personName: null,
};

let tree: Renderer | null = null;
let client: QueryClient;
const wrap = (node: React.ReactElement): React.ReactElement => (
  <QueryClientProvider client={client}>{node}</QueryClientProvider>
);
const mount = async (node: React.ReactElement): Promise<Renderer> => {
  await act(async () => {
    tree = TestRenderer.create(wrap(node));
  });
  await settle();
  return tree as Renderer;
};
const onBack = jest.fn();
const composer = (personId: string | null = null): React.ReactElement => (
  <UnfinishedMessageComposer eventId={EVENT_ID} personId={personId} brandName="Harmattan Club" onBack={onBack} />
);

beforeEach(() => {
  rpc.mockReset();
  invoke.mockReset();
  onBack.mockReset();
  uuidN = 0;
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  quoteAnswer = { ...QUOTE };
  summaryAnswer = { flagOn: true, waiting: 4, reminded: 1, paidAfterReminder: 0, recoveredMinor: 0, currency: "NGN", remindersOn: true };
  rpc.mockImplementation(async (name) => {
    if (name === "biz_marketing_unfinished_quote_v1") return { data: quoteAnswer, error: null };
    if (name === "biz_unfinished_checkout_summary") return { data: summaryAnswer, error: null };
    if (name === "biz_unfinished_checkouts_list") return { data: { rows: [], nextCursor: null, flagOn: true }, error: null };
    return { data: null, error: { message: `unexpected ${name}` } };
  });
});
afterEach(async () => {
  if (tree !== null) {
    const t = tree;
    await act(async () => t.unmount());
    tree = null;
  }
});

describe("#4928 S4 — Message routing", () => {
  test("R1 the composer link round-trips, is not a Blast audience, and the route hands it to the Message composer", () => {
    const all = unfinishedComposeHref(EVENT_ID, null);
    const one = unfinishedComposeHref(EVENT_ID, KEN);
    expect(all).toBe(`/marketing/campaigns/compose?audience=unfinished:${EVENT_ID}`);
    const q = (href: string): Record<string, string> =>
      Object.fromEntries(new URLSearchParams(href.split("?")[1] ?? "").entries());
    expect(parseUnfinishedComposeParams(q(all))).toEqual({ eventId: EVENT_ID, personId: null });
    expect(parseUnfinishedComposeParams(q(one))).toEqual({ eventId: EVENT_ID, personId: KEN });
    // The Blast composer's own audience parser never takes it (it would open an unaimed Blast).
    expect(parseAudienceParam(q(all).audience)).toBeNull();
    // Other links and bad ids are not the Message composer.
    expect(parseUnfinishedComposeParams({ audience: `event:${EVENT_ID}` })).toBeNull();
    expect(parseUnfinishedComposeParams({ audience: "unfinished:nope" })).toBeNull();
    expect(parseUnfinishedComposeParams({ audience: `unfinished:${EVENT_ID}`, people: "nope" })).toBeNull();
    // The composer route chooses the Message composer from the link before the Blast screen.
    const route = fs.readFileSync(
      path.join(__dirname, "../../../../app/(tabs)/marketing/campaigns/compose.tsx"),
      "utf8",
    );
    const entry = route.slice(route.indexOf("export default function ComposeCampaignRoute"));
    expect(entry).toMatch(/parseUnfinishedComposeParams\(/);
    expect(entry.indexOf("<UnfinishedMessageComposer")).toBeGreaterThan(0);
    expect(entry.indexOf("<UnfinishedMessageComposer")).toBeLessThan(entry.indexOf("return <BlastComposeScreen />"));
    // And the Unfinished page pushes exactly that link.
    const page = fs.readFileSync(path.join(__dirname, "../../../../app/event/[id]/unfinished/index.tsx"), "utf8");
    expect(page).toMatch(/router\.push\(unfinishedComposeHref\(eventId, personId\)/);
  });

  test("R1b Message all and the sheet's Message call onMessage with everyone / the one person", async () => {
    const onMessage = jest.fn();
    rpc.mockImplementation(async (name) => {
      if (name === "biz_marketing_unfinished_quote_v1") return { data: quoteAnswer, error: null };
      if (name === "biz_unfinished_checkout_summary") return { data: summaryAnswer, error: null };
      if (name === "biz_unfinished_checkouts_list") {
        return {
          data: {
            rows: [{
              id: KEN, name: "Ken Example", cartLines: [{ label: "VIP seat", qty: 1 }], totalMinor: 4725000,
              currency: "NGN", step: "details", leftAt: new Date().toISOString(), status: "waiting",
              reachableBy: ["email"], nextReminder: null, lastReminder: null, timeline: [],
            }],
            nextCursor: null,
            flagOn: true,
          },
          error: null,
        };
      }
      return { data: null, error: { message: `unexpected ${name}` } };
    });
    const t = await mount(
      <UnfinishedCheckoutsScreen eventId={EVENT_ID} eventName="Rooftop Supper" roleReady canRead canEdit
        onBack={() => undefined} onOpenSettings={() => undefined} onMessage={onMessage} />,
    );
    await press(t, "unfinished-message-all");
    expect(onMessage).toHaveBeenLastCalledWith(null);
    await press(t, `unfinished-row-${KEN}`);
    await press(t, "unfinished-sheet-message");
    expect(onMessage).toHaveBeenLastCalledWith(KEN);
  });
});

describe("#4928 S4 — Message all on the page", () => {
  const page = (): React.ReactElement => (
    <UnfinishedCheckoutsScreen eventId={EVENT_ID} eventName="Rooftop Supper" roleReady canRead canEdit
      onBack={() => undefined} onOpenSettings={() => undefined} onMessage={() => undefined} />
  );

  test("R2 n is the people who can be reached, with the unsubscribed subline", async () => {
    const t = await mount(page());
    expect(textOf(t.root.findAllByProps({ testID: "unfinished-message-all" })[0])).toBe("Message all 3");
    expect(textOf(t.root.findAllByProps({ testID: "unfinished-message-all-note" })[0])).toBe(
      "Only people still waiting. 1 unsubscribed is left out.",
    );
    expect(rpc).toHaveBeenCalledWith("biz_marketing_unfinished_quote_v1", { p_event_id: EVENT_ID, p_unfinished_ids: null });
  });

  test("R2b the subline is hidden when nobody is unsubscribed; nobody reachable, no button", async () => {
    quoteAnswer = { ...QUOTE, unsubscribed: 0, leftOut: 0 };
    let t = await mount(page());
    expect(textOf(t.root.findAllByProps({ testID: "unfinished-message-all-note" })[0])).toBe("Only people still waiting.");
    expect(messageAllNote(0)).not.toMatch(/unsubscribed/);
    expect(messageAllNote(2)).toBe("Only people still waiting. 2 unsubscribed are left out.");
    await act(async () => (tree as Renderer).unmount());
    tree = null;
    client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    quoteAnswer = { ...QUOTE, byPush: 0, byEmail: 0, bySms: 0, reachable: 0, unsubscribed: 4, leftOut: 4 };
    t = await mount(page());
    expect(t.root.findAllByProps({ testID: "unfinished-message-all" })).toHaveLength(0);
  });
});

describe("#4928 S4 — the Message composer", () => {
  test("C1 the audience is locked to unfinished checkouts on this event, with the quote's chips", async () => {
    const t = await mount(composer());
    expect(textOf(t.root.findAllByProps({ testID: "unfinished-composer-to" })[0])).toBe("Unfinished checkouts · Rooftop Supper");
    const text = allText(t);
    for (const chip of ["3 still waiting", "1 by push", "1 by email", "1 by SMS"]) expect(text).toContain(chip);
    expect(text).toContain("Left out: 1 unsubscribed.");
    expect(text).toContain("New blast");
    // Nothing on screen picks or changes the audience.
    expect(t.root.findAll((n) => typeof n.props.testID === "string" && /audience-(pick|change)/.test(String(n.props.testID)))).toHaveLength(0);
    expect(text).not.toMatch(/@|\+234/);
  });

  test("C1b one person: their name and only their count", async () => {
    quoteAnswer = { ...QUOTE, waiting: 1, byPush: 0, byEmail: 1, bySms: 0, reachable: 1, unsubscribed: 0, leftOut: 0, personName: "Ken Example" };
    const t = await mount(composer(KEN));
    expect(textOf(t.root.findAllByProps({ testID: "unfinished-composer-person" })[0])).toBe("Ken Example");
    expect(rpc).toHaveBeenCalledWith("biz_marketing_unfinished_quote_v1", { p_event_id: EVENT_ID, p_unfinished_ids: [KEN] });
  });

  test("C2 only the methods somebody can get are offered", async () => {
    quoteAnswer = { ...QUOTE, byPush: 0, reachable: 2 };
    const t = await mount(composer());
    expect(t.root.findAllByProps({ testID: "composer-edit-tab-email" }).length).toBeGreaterThan(0);
    expect(t.root.findAllByProps({ testID: "composer-edit-tab-sms" }).length).toBeGreaterThan(0);
    expect(t.root.findAllByProps({ testID: "composer-edit-tab-push" })).toHaveLength(0);
    expect(t.root.findAllByProps({ testID: "composer-add-method-push" })).toHaveLength(0);
    expect(allText(t)).toContain("nobody waiting has the Mingla app");
  });

  test("C3 each method starts with its Finish your booking template", async () => {
    const t = await mount(composer());
    // Push leads (the first method somebody can get).
    expect(inputValue(t, "unfinished-composer-push-title")).toBe(FINISH_BOOKING_TEMPLATE.push.title);
    expect(inputValue(t, "unfinished-composer-push-body")).toBe(FINISH_BOOKING_TEMPLATE.push.body);
    await press(t, "composer-edit-tab-email");
    expect(inputValue(t, "unfinished-composer-email-title")).toBe(FINISH_BOOKING_TEMPLATE.email.subject);
    expect(inputValue(t, "unfinished-composer-email-body")).toBe(FINISH_BOOKING_TEMPLATE.email.body);
    await press(t, "composer-edit-tab-sms");
    expect(inputValue(t, "unfinished-composer-sms-body")).toBe(FINISH_BOOKING_TEMPLATE.sms.body);
    expect(allText(t)).toContain("Finish your booking ›");
  });

  test("C4 one request id per session: a retry and every continuation reuse it; success refreshes the page's reads", async () => {
    const invalidate = jest.spyOn(QueryClient.prototype, "invalidateQueries");
    // First press: no connection. Second press: the server needs two runs (done:false, then done).
    invoke
      .mockResolvedValueOnce({ data: null, error: { name: "FunctionsFetchError", message: "fetch failed" } })
      .mockResolvedValueOnce({
        data: { replay: false, done: false, sent: 2, failed: 0, byMethod: { push: 1, email: 1, sms: 0 }, dropped: 0, droppedReasons: {}, previewSkipped: 0 },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { replay: true, done: true, sent: 3, failed: 0, byMethod: { push: 1, email: 1, sms: 1 }, dropped: 1, droppedReasons: { paid: 1 }, previewSkipped: 0 },
        error: null,
      });
    const t = await mount(composer());
    await press(t, "unfinished-composer-review-button");
    expect(allText(t)).toContain("Send to 3 people by Push, Email, SMS?");
    await press(t, "unfinished-composer-send");
    expect(textOf(t.root.findAllByProps({ testID: "toast" })[0])).toBe("No connection. Try again: nobody gets it twice.");
    await press(t, "unfinished-composer-review-button");
    await press(t, "unfinished-composer-send");
    expect(invoke).toHaveBeenCalledTimes(3);
    const ids = invoke.mock.calls.map((c) => c[1].body.client_request_id);
    expect(new Set(ids).size).toBe(1);
    expect(invoke.mock.calls[0][1].body).toMatchObject({
      action: "send_unfinished_v1",
      event_id: EVENT_ID,
      unfinished_ids: null,
      methods: {
        push: { title: FINISH_BOOKING_TEMPLATE.push.title, body: FINISH_BOOKING_TEMPLATE.push.body },
        email: { subject: FINISH_BOOKING_TEMPLATE.email.subject, body: FINISH_BOOKING_TEMPLATE.email.body },
        sms: { body: FINISH_BOOKING_TEMPLATE.sms.body },
      },
    });
    expect(textOf(t.root.findAllByProps({ testID: "unfinished-composer-sent" })[0])).toBe("Sent to 3 people");
    expect(allText(t)).toContain("1 paid or left before it went.");
    const keys = invalidate.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown }).queryKey));
    expect(keys).toEqual(expect.arrayContaining([
      JSON.stringify(unfinishedKeys.summary(EVENT_ID)),
      JSON.stringify(unfinishedKeys.lists(EVENT_ID)),
      JSON.stringify(unfinishedKeys.messageQuotes(EVENT_ID)),
    ]));
    invalidate.mockRestore();
    await press(t, "unfinished-composer-finish");
    expect(onBack).toHaveBeenCalled();
  });

  test.each<[UnfinishedMessageErrorCode, number, string]>([
    ["UNFINISHED_MESSAGE_FORBIDDEN", 403, "Only marketing managers and above can message unfinished checkouts."],
    ["UNFINISHED_MESSAGE_OFF", 409, "Messaging unfinished checkouts is switched off right now. Nothing was sent."],
    ["UNFINISHED_MESSAGE_INVALID", 400, "Something in this message isn't right. Check every method has words, then try again."],
    ["UNFINISHED_MESSAGE_FAILED", 500, "Couldn't send. Try again: nobody gets it twice."],
  ])("C5 the server's %s is said in words on a toast", async (code, status, words) => {
    invoke.mockResolvedValueOnce({
      data: null,
      error: { name: "FunctionsHttpError", context: { status, json: async () => ({ error: code }) } },
    });
    const t = await mount(composer());
    await press(t, "unfinished-composer-review-button");
    await press(t, "unfinished-composer-send");
    expect(textOf(t.root.findAllByProps({ testID: "toast" })[0])).toBe(words);
  });

  test("C5b every code has words, and a partial send says how many went", () => {
    const codes: UnfinishedMessageErrorCode[] = [
      "UNFINISHED_MESSAGE_FORBIDDEN",
      "UNFINISHED_MESSAGE_OFF",
      "UNFINISHED_MESSAGE_INVALID",
      "UNFINISHED_MESSAGE_FAILED",
      "UNFINISHED_MESSAGE_NETWORK",
      "UNFINISHED_MESSAGE_INCOMPLETE",
    ];
    for (const code of codes) expect(sendErrorMessage(code, null).length).toBeGreaterThan(10);
    const partial = { sent: 40, failed: 0, byMethod: { push: 0, email: 40, sms: 0 }, dropped: 0, droppedReasons: {}, previewSkipped: 0, replay: false, done: false };
    expect(sendErrorMessage("UNFINISHED_MESSAGE_INCOMPLETE", partial)).toMatch(/^Sent to 40 so far\. .*Tap Send again/);
  });

  test("C5c an empty method is caught before sending", async () => {
    const t = await mount(composer());
    const body = t.root.findAllByProps({ testID: "unfinished-composer-push-body" }).find((n) => typeof n.props.onChangeText === "function");
    await act(async () => {
      (body?.props.onChangeText as (v: string) => void)("   ");
    });
    await press(t, "unfinished-composer-review-button");
    expect(textOf(t.root.findAllByProps({ testID: "toast" })[0])).toBe("Add words to the Push message before sending.");
    expect(invoke).not.toHaveBeenCalled();
  });

  test("C6 the switch off, or nobody reachable: no send button", async () => {
    quoteAnswer = { ...QUOTE, flagOn: false, byPush: 0, byEmail: 0, bySms: 0, reachable: 0 };
    let t = await mount(composer());
    expect(allText(t)).toContain("Messaging unfinished checkouts is switched off right now.");
    expect(pressable(t, "unfinished-composer-review-button")).toBeUndefined();
    await act(async () => (tree as Renderer).unmount());
    tree = null;
    client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    quoteAnswer = { ...QUOTE, byPush: 0, byEmail: 0, bySms: 0, reachable: 0, unsubscribed: 4, leftOut: 4 };
    t = await mount(composer());
    expect(allText(t)).toContain("Nobody waiting can be messaged right now.");
    expect(pressable(t, "unfinished-composer-review-button")).toBeUndefined();
  });

  test("C6b a refused quote (scanner) says who can message; no retry loop", async () => {
    rpc.mockImplementation(async () => ({ data: null, error: { code: "42501", message: "insufficient_permission" } }));
    const t = await mount(composer());
    expect(allText(t)).toContain("Only marketing managers and above can message unfinished checkouts.");
    expect(pressable(t, "unfinished-composer-retry")).toBeUndefined();
  });
});

describe("#4928 S4 rework — the S4 test findings", () => {
  test("P1-1 a send that leaves nobody reachable still shows its result (the quote is NOT mocked away: it refetches to 0)", async () => {
    invoke.mockImplementationOnce(async () => {
      // Everyone it reached is now inside the 24-hour window: the refetched quote says nobody.
      quoteAnswer = { ...QUOTE, byPush: 0, byEmail: 0, bySms: 0, reachable: 0, recentlyMessaged: 3, reachBy: {} };
      return {
        data: { replay: false, done: true, sent: 3, failed: 0, byMethod: { push: 1, email: 1, sms: 1 }, dropped: 0, droppedReasons: {}, previewSkipped: 0 },
        error: null,
      };
    });
    const t = await mount(composer());
    const quoteCallsBefore = rpc.mock.calls.filter((c) => c[0] === "biz_marketing_unfinished_quote_v1").length;
    await press(t, "unfinished-composer-review-button");
    await press(t, "unfinished-composer-send");
    // The quote really was read again after the send, and it now answers 0.
    expect(rpc.mock.calls.filter((c) => c[0] === "biz_marketing_unfinished_quote_v1").length).toBeGreaterThan(quoteCallsBefore);
    expect(client.getQueryData<{ reachable: number }>(unfinishedKeys.messageQuote(EVENT_ID, null))?.reachable).toBe(0);
    expect(textOf(t.root.findAllByProps({ testID: "unfinished-composer-sent" })[0])).toBe("Sent to 3 people");
    expect(allText(t)).not.toContain("Nobody waiting can be messaged right now.");
  });

  test("P1-1 a refused send whose refetched quote shows the switch off still says why on a toast", async () => {
    invoke.mockImplementationOnce(async () => {
      quoteAnswer = { ...QUOTE, flagOn: false, byPush: 0, byEmail: 0, bySms: 0, reachable: 0 };
      return { data: null, error: { name: "FunctionsHttpError", context: { status: 409, json: async () => ({ error: "UNFINISHED_MESSAGE_OFF" }) } } };
    });
    const t = await mount(composer());
    await press(t, "unfinished-composer-review-button");
    await press(t, "unfinished-composer-send");
    expect(allText(t)).toContain("Messaging unfinished checkouts is switched off right now.");
    expect(textOf(t.root.findAllByProps({ testID: "toast" })[0])).toBe(
      "Messaging unfinished checkouts is switched off right now. Nothing was sent.",
    );
  });

  test("P2-3 Review counts only the people the methods left on reach", async () => {
    // 5 reachable: 2 by push (one of them also by email), 1 by email, 2 by SMS only.
    quoteAnswer = {
      ...QUOTE, waiting: 5, byPush: 2, byEmail: 1, bySms: 2, reachable: 5, unsubscribed: 0, leftOut: 0,
      reachBy: { push: 1, "push+email": 1, email: 1, sms: 2 },
    };
    const t = await mount(composer());
    await press(t, "unfinished-composer-review-button");
    expect(textOf(t.root.findAllByProps({ testID: "unfinished-composer-review-text" })[0])).toBe("Send to 5 people by Push, Email, SMS?");
    await press(t, "unfinished-composer-keep-editing");
    // Push off: the push-only person is not reached; the push+email person falls to email.
    await press(t, "composer-edit-tab-push");
    await press(t, "composer-remove-method-push");
    await press(t, "unfinished-composer-review-button");
    expect(textOf(t.root.findAllByProps({ testID: "unfinished-composer-review-text" })[0])).toBe("Send to 4 people by Email, SMS?");
    await press(t, "unfinished-composer-keep-editing");
    // SMS off too: only the two who can get email.
    await press(t, "composer-edit-tab-sms");
    await press(t, "composer-remove-method-sms");
    await press(t, "unfinished-composer-review-button");
    expect(textOf(t.root.findAllByProps({ testID: "unfinished-composer-review-text" })[0])).toBe("Send to 2 people by Email?");
  });

  test("P2-3 the counts are pure: reachableFor and reachableMethods", () => {
    const base = parseUnfinishedMessageQuote({
      ...QUOTE, byPush: 1, byEmail: 2, bySms: 2, reachable: 5,
      reachBy: { "push+email": 1, "email+sms": 1, email: 1, sms: 2 },
    });
    expect(reachableFor(base, new Set(["push", "email", "sms"] as const))).toBe(5);
    expect(reachableFor(base, new Set(["email"] as const))).toBe(3);
    expect(reachableFor(base, new Set(["sms"] as const))).toBe(3);
    expect(reachableFor(base, new Set(["push"] as const))).toBe(1);
    // An older answer without reachBy never overstates: the best-method counts of what is on.
    const old = parseUnfinishedMessageQuote(QUOTE);
    expect(old.reachBy).toBeNull();
    expect(reachableFor(old, new Set(["email", "sms"] as const))).toBe(2);
    // A method anyone can get is offered, even when it is nobody's best one.
    const allPush = parseUnfinishedMessageQuote({ ...QUOTE, byPush: 2, byEmail: 0, bySms: 0, reachable: 2, reachBy: { "push+email": 2 } });
    expect(reachableMethods(allPush)).toEqual(["push", "email"]);
    // A malformed key is ignored.
    expect(parseUnfinishedMessageQuote({ ...QUOTE, reachBy: { "fax": 3, "+sms": 1, sms: 1 } }).reachBy).toEqual({ sms: 1 });
  });

  test("P3-4 the push tab reads \"Push · free\" (design), and Done sits centred in the column", async () => {
    const t = await mount(composer());
    const pushTab = t.root.findAllByProps({ testID: "composer-edit-tab-push" })[0];
    // The tab's words (its ✕ to take the method off sits beside them).
    expect(textOf(pushTab).replace("✕", "")).toBe("Push · free");
    expect(pushTab.props.accessibilityLabel).toBe("Edit the Push message");
    const button = t.root.findAllByProps({ testID: "unfinished-composer-review-button" })[0];
    const style = (typeof button.props.style === "function" ? button.props.style({ pressed: false }) : button.props.style) as unknown[];
    const flat = Object.assign({}, ...(style.flat(3).filter(Boolean) as Record<string, unknown>[]));
    expect(flat.alignSelf).toBe("center");
    expect(flat.maxWidth).toBe(480);
  });

  // #4928 polish: the Review card's two buttons are the same width (Keep editing used to stretch
  // past Send now), and the sticky bar's button sits in the same 720 column as the steps above it.
  // FAILS-ON-REVERT: give Keep editing alignSelf "stretch" again, or drop the sticky bar's column.
  test("P3-5 Review: Send now and Keep editing share one width; the sticky bar shares the column", async () => {
    const flatOf = (n: Node | undefined): Record<string, unknown> => {
      const raw = n === undefined ? [] : typeof n.props.style === "function" ? n.props.style({ pressed: false }) : n.props.style;
      return Object.assign({}, ...([raw].flat(4).filter(Boolean) as Record<string, unknown>[]));
    };
    const t = await mount(composer());
    const sticky = flatOf(t.root.findAllByProps({ testID: "unfinished-composer-sticky" })[0]);
    expect(sticky.maxWidth).toBe(720);
    expect(sticky.alignSelf).toBe("center");
    await press(t, "unfinished-composer-review-button");
    const send = flatOf(pressable(t, "unfinished-composer-send"));
    const keep = flatOf(pressable(t, "unfinished-composer-keep-editing"));
    for (const k of ["alignSelf", "maxWidth", "width"]) expect([k, keep[k]]).toEqual([k, send[k]]);
    expect(send.maxWidth).toBe(480);
  });
});
