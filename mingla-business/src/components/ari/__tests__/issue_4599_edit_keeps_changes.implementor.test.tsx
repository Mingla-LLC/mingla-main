// MINGLA-INVARIANT: I-ARI-EDIT-KEEPS-CHANGES | issue #4599 | On an Ari confirm card, edits the host saved are what the card shows and what Confirm sends, whether or not the editor is still open; the event editor never shows "ISO", a UTC value ending in Z or a zone id; the card's rows come only from formatters or the server's presentation, never a stored enum, code or raw price.
//
// Live failure (12-13, demo brand Harmattan Club): Edit, change the title,
// "Done editing", Create event → the event was created with Ari's title.
// The editor's "When (ISO)" field showed "2026-12-30T18:00:00Z" for a 7 pm
// Lagos event. A ticket-tier card printed "draft", "create" and
// "5000.00 NGN"; a referral card printed "cash_share".
//
// FAILS-ON-REVERT: P9 fails if Confirm reads `editing ? editedArgs : args`
// again; the editor test fails if the ISO field comes back; P5 fails if the
// per-tool raw rows (lifecycle, action, reward_kind, toFixed(2)) come back.
import React from "react";

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  findAll: (predicate: (node: Node) => boolean) => Node[];
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => { root: Node; unmount: () => void };
  act: (callback: () => Promise<void> | void) => Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../../services/lazyHostAdPlanService", () => ({
  loadHostAdPlanService: () => new Promise(() => undefined),
}));
jest.mock("../../ui/CoverPickerSheet", () => ({ CoverPickerSheet: "CoverPickerSheet" }));
jest.mock("../AriOrb", () => ({ AriOrb: "AriOrb" }));
jest.mock("../../../hooks/useBrands", () => ({
  useBrandCascadePreview: () => ({ data: null, isLoading: false }),
}));
jest.mock("../../../diagnostics/reportNonFatal", () => ({ reportNonFatal: jest.fn() }));
jest.mock("lucide-react-native", () => ({
  AlertTriangle: "AlertTriangle", Pencil: "Pencil", Play: "Play", Plus: "Plus", X: "X",
}));
// The app's own pickers, as plain hosts: the test drives their value props.
jest.mock("../../ui/DateField", () => ({ DateField: "DateField" }));
jest.mock("../../ui/TimeField", () => ({ TimeField: "TimeField" }));

// eslint-disable-next-line import/first
import { ToolProposalCard } from "../ToolProposalCard";
// eslint-disable-next-line import/first
import {
  applyEventDraft,
  readEventDraft,
  sameArgs,
} from "../ariEventEditModel";
// eslint-disable-next-line import/first
import { ARI_DARK_THEME, ARI_LIGHT_THEME, AriThemeContext, type AriTheme } from "../ariTheme";
// eslint-disable-next-line import/first
import { StyleSheet } from "react-native";

const BRAND = "6f7d1c52-0d4e-4a43-9a0e-1f6b7f2a9b10";
const EVENT_ARGS = {
  brand_id: BRAND,
  title: "Edit check test",
  when_mode: "single",
  start_at: "2026-12-30T18:00:00Z",
  end_at: "2026-12-30T22:00:00Z",
  timezone: "Africa/Lagos",
  location_text: "Lagos",
  visibility: "public",
};

const mount = async (
  toolName: string,
  args: Record<string, unknown>,
  onConfirm = jest.fn(async (_edited?: Record<string, unknown>) => ({ ok: true })),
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
        brandNamesById={{ [BRAND]: "Harmattan Club" }}
        proposalId="33333333-3333-4333-8333-333333333333"
      />,
    );
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
  return { renderer, onConfirm };
};

const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.flatMap(strings)
    : typeof value === "string" || typeof value === "number"
      ? [String(value)]
      : [];

/** Every string the host can see or hear: text, inputs, placeholders, labels. */
const visible = (root: Node): string =>
  root
    .findAll(() => true)
    .flatMap((node) => [
      ...(node.type === "Text" ? strings(node.props.children) : []),
      ...strings(node.props.value),
      ...strings(node.props.placeholder),
      ...strings(node.props.label),
      ...strings(node.props.accessibilityLabel),
    ])
    .join(" | ");

const press = async (root: Node, testID: string): Promise<void> => {
  const target = root.findAll(
    (node) => node.props.testID === testID && typeof node.props.onPress === "function",
  )[0];
  expect(target).toBeDefined();
  await TestRenderer.act(async () => {
    (target.props.onPress as () => void)();
  });
};

const byTestID = (root: Node, testID: string): Node =>
  root.findAll((node) => node.props.testID === testID && typeof node.type === "string")[0];

describe("#4599 P9 Edit keeps the host's changes", () => {
  it("Edit, change the title, Save changes, then Confirm sends the edited title", async () => {
    const { renderer, onConfirm } = await mount("create_event", EVENT_ARGS);
    await press(renderer.root, "ari-proposal-edit");
    const title = byTestID(renderer.root, "ari-edit-title");
    await TestRenderer.act(async () => {
      (title.props.onChangeText as (v: string) => void)("Harmattan Rooftop Night");
    });
    await press(renderer.root, "ari-edit-save");
    // The editor is closed, the card shows the edited name and says so.
    expect(renderer.root.findAll((n) => n.props.testID === "ari-event-edit-form")).toHaveLength(0);
    const text = visible(renderer.root);
    expect(text).toContain("Harmattan Rooftop Night");
    expect(text).toContain("Edited");
    await press(renderer.root, "ari-proposal-confirm");
    expect(onConfirm).toHaveBeenCalledTimes(1);
    const sent = onConfirm.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.title).toBe("Harmattan Rooftop Night");
    // Untouched values go back exactly as Ari proposed them.
    expect(sent.start_at).toBe(EVENT_ARGS.start_at);
    expect(sent.timezone).toBe("Africa/Lagos");
    await TestRenderer.act(async () => renderer.unmount());
  });

  it("a changed time and who can find it reach Confirm in the stored shape", async () => {
    const { renderer, onConfirm } = await mount("create_event", EVENT_ARGS);
    await press(renderer.root, "ari-proposal-edit");
    const start = byTestID(renderer.root, "ari-edit-start");
    await TestRenderer.act(async () => {
      (start.props.onChangeValue as (v: string) => void)("20:00");
    });
    await press(renderer.root, "ari-edit-visibility-private");
    await press(renderer.root, "ari-edit-save");
    expect(visible(renderer.root)).toContain("Guest list only");
    await press(renderer.root, "ari-proposal-confirm");
    const sent = onConfirm.mock.calls[0][0] as Record<string, unknown>;
    // 8 pm Lagos time (UTC+1) is 19:00 UTC.
    expect(sent.start_at).toBe("2026-12-30T19:00:00.000Z");
    expect(sent.visibility).toBe("private");
    await TestRenderer.act(async () => renderer.unmount());
  });

  it("Discard brings back Ari's version and Confirm sends nothing edited", async () => {
    const { renderer, onConfirm } = await mount("create_event", EVENT_ARGS);
    await press(renderer.root, "ari-proposal-edit");
    const title = byTestID(renderer.root, "ari-edit-title");
    await TestRenderer.act(async () => {
      (title.props.onChangeText as (v: string) => void)("Something else");
    });
    await press(renderer.root, "ari-edit-discard");
    expect(visible(renderer.root)).not.toContain("Edited");
    await press(renderer.root, "ari-proposal-confirm");
    expect(onConfirm.mock.calls[0][0]).toBeUndefined();
    await TestRenderer.act(async () => renderer.unmount());
  });

  it("the editor's footer says Save changes on one line", async () => {
    const { renderer } = await mount("create_event", EVENT_ARGS);
    await press(renderer.root, "ari-proposal-edit");
    const save = renderer.root.findAll(
      (node) => node.props.testID === "ari-edit-save" && typeof node.props.onPress === "function",
    )[0];
    const label = save.findAll((node) => node.type === "Text")[0];
    expect(label.props.children).toBe("Save changes");
    expect(label.props.numberOfLines).toBe(1);
    await TestRenderer.act(async () => renderer.unmount());
  });
});

describe("#4599 P9 the event editor speaks the host's language", () => {
  const ZULU = /\d{2}:\d{2}(:\d{2})?(\.\d+)?Z/;

  it.each([
    ["create_event", EVENT_ARGS],
    [
      "create_rsvp",
      {
        brand_id: BRAND,
        title: "Lantern Room Supper",
        timezone: "Africa/Lagos",
        format: "in_person",
        date: "2026-12-30",
        doors_open: "19:00",
        ends_at: "23:00",
        requested_visibility: "unlisted",
      },
    ],
  ])("%s: never ISO, never a Z value, never a zone id", async (toolName, args) => {
    const { renderer } = await mount(toolName, args);
    await press(renderer.root, "ari-proposal-edit");
    const text = visible(renderer.root);
    expect(text).not.toMatch(/ISO/);
    expect(text).not.toMatch(ZULU);
    expect(text).not.toContain("Africa/Lagos");
    expect(text).toContain("Lagos time");
    // The pickers hold the local day and time on the event's clock.
    const date = renderer.root.findAll((n) => n.props.testID === "ari-edit-date")[0];
    expect(date.props.value).toBe("2026-12-30");
    const start = renderer.root.findAll((n) => n.props.testID === "ari-edit-start")[0];
    expect(start.props.value).toBe("19:00");
    for (const words of ["Anyone can find it", "Only people with the link", "Guest list only"]) {
      expect(text).toContain(words);
    }
    await TestRenderer.act(async () => renderer.unmount());
  });

  it("writes back only what changed; an end before the start ends the next day", () => {
    const initial = readEventDraft("create_event", EVENT_ARGS);
    expect(initial).toEqual({
      title: "Edit check test",
      date: "2026-12-30",
      start: "19:00",
      end: "23:00",
      place: "Lagos",
      visibility: "public",
    });
    expect(sameArgs(applyEventDraft("create_event", EVENT_ARGS, initial, initial), EVENT_ARGS)).toBe(true);
    const late = applyEventDraft("create_event", EVENT_ARGS, initial, { ...initial, end: "02:00" });
    expect(late.end_at).toBe("2026-12-31T01:00:00.000Z");
    expect(late.start_at).toBe(EVENT_ARGS.start_at);
    const rsvp = { title: "x", date: "2026-12-30", doors_open: "19:00", timezone: "Africa/Lagos" };
    const rsvpDraft = readEventDraft("create_rsvp", rsvp);
    const next = applyEventDraft("create_rsvp", rsvp, rsvpDraft, { ...rsvpDraft, visibility: "private", start: "20:30" });
    expect(next.requested_visibility).toBe("private");
    expect(next.doors_open).toBe("20:30");
    expect(next.visibility).toBeUndefined();
  });
});

describe("#4599 P5 the card shows no raw values", () => {
  it("upsert_ticket_tier with a raw proposal context prints no draft, create or 5000.00", async () => {
    const { renderer } = await mount("upsert_ticket_tier", {
      event_id: "44444444-4444-4444-8444-444444444444",
      name: "Early bird",
      __proposal_context: {
        lifecycle: "draft",
        action: "create",
        proposed_price_cents: 500000,
        effective_currency: "NGN",
        available_at: "both",
      },
    });
    const text = visible(renderer.root);
    expect(text).not.toMatch(/\bdraft\b|\bcreate\b|5000\.00/);
    expect(text).not.toMatch(/\bboth\b/);
    await TestRenderer.act(async () => renderer.unmount());
  });

  it("create_referral_offer never prints its stored reward kind", async () => {
    const { renderer } = await mount("create_referral_offer", {
      brand_id: BRAND,
      name: "Bring a friend",
      audience: "past_buyers",
      reward_kind: "cash_share",
      share_bps: 500,
      scope_kind: "brand",
    });
    const text = visible(renderer.root);
    expect(text).not.toMatch(/cash_share|cash share|past_buyers|past buyers/i);
    await TestRenderer.act(async () => renderer.unmount());
  });

  it("shows the server's rows when it sends them", async () => {
    const { renderer } = await mount("create_referral_offer", {
      reward_kind: "cash_share",
      __proposal_context: {
        presentation: {
          verb: "Create referral offer",
          title: "Bring a friend",
          fields: [{ label: "Reward", value: "A share of each sale" }],
        },
      },
    });
    const text = visible(renderer.root);
    expect(text).toContain("A share of each sale");
    expect(text).not.toMatch(/cash_share/);
    await TestRenderer.act(async () => renderer.unmount());
  });
});

describe("#4599 compact confirm card (design section 6)", () => {
  it("shows when, where and who can see it as facts, and the header names the kind and brand", async () => {
    const { renderer } = await mount("create_event", { ...EVENT_ARGS, visibility: "private" });
    const facts = renderer.root.findAll((n) => n.props.testID === "ari-proposal-facts" && typeof n.type === "string");
    expect(facts).toHaveLength(1);
    const text = visible(renderer.root);
    expect(text).toContain("Guest list only");
    expect(text).toContain("Lagos");
    expect(text).toContain("New event · Harmattan Club");
    expect(text).not.toMatch(/\bprivate\b/);
    await TestRenderer.act(async () => renderer.unmount());
  });

  it("puts Cancel, Edit and the primary in one row, every label on one line", async () => {
    const { renderer } = await mount("create_event", EVENT_ARGS);
    const confirm = renderer.root.findAll(
      (n) => n.props.testID === "ari-proposal-confirm" && typeof n.props.onPress === "function",
    )[0];
    let row: Node | null = (confirm as unknown as { parent: Node | null }).parent;
    while (row && typeof row.type !== "string") row = (row as unknown as { parent: Node | null }).parent;
    const buttons = (row as Node).findAll(
      (n) => typeof n.type !== "string" && n.props.accessibilityRole === "button" && typeof n.props.onPress === "function",
    );
    expect(buttons.map((n) => n.props.accessibilityLabel)).toEqual([
      "Cancel proposal",
      "Edit proposal",
      "Create event",
    ]);
    for (const button of buttons) {
      for (const label of button.findAll((n) => n.type === "Text")) {
        expect(label.props.numberOfLines).toBe(1);
      }
    }
    await TestRenderer.act(async () => renderer.unmount());
  });
});

describe("#4599 compact card and editor follow the Ari theme (light and dark)", () => {
  const mountThemed = async (theme: AriTheme) => {
    let renderer!: ReturnType<typeof TestRenderer.create>;
    await TestRenderer.act(async () => {
      renderer = TestRenderer.create(
        <AriThemeContext.Provider value={theme}>
          <ToolProposalCard
            toolName="create_event"
            args={EVENT_ARGS}
            isExecuting={false}
            onConfirm={async () => ({ ok: true })}
            onCancel={() => undefined}
            brandNamesById={{ [BRAND]: "Harmattan Club" }}
          />
        </AriThemeContext.Provider>,
      );
    });
    return renderer;
  };
  const flat = (style: unknown): Record<string, unknown> =>
    (StyleSheet.flatten(
      typeof style === "function" ? (style as (s: { pressed: boolean }) => unknown)({ pressed: false }) : style,
    ) ?? {}) as Record<string, unknown>;

  it.each([["dark", ARI_DARK_THEME], ["light", ARI_LIGHT_THEME]] as const)(
    "%s: the facts, the primary and the editor's Save take the theme's colours",
    async (_name, theme) => {
      const renderer = await mountThemed(theme);
      const fact = renderer.root.findAll(
        (n) => n.props.testID === "ari-proposal-fact-where" && typeof n.type === "string",
      )[0];
      const factText = fact.findAll((n) => n.type === "Text")[0];
      expect(flat(factText.props.style).color).toBe(theme.text1);
      const confirm = renderer.root.findAll(
        (n) => n.props.testID === "ari-proposal-confirm" && typeof n.props.onPress === "function",
      )[0];
      expect(flat(confirm.props.style).backgroundColor).toBe(theme.primaryFill);
      await press(renderer.root, "ari-proposal-edit");
      const save = renderer.root.findAll(
        (n) => n.props.testID === "ari-edit-save" && typeof n.props.onPress === "function",
      )[0];
      expect(flat(save.props.style).backgroundColor).toBe(theme.primaryFill);
      await TestRenderer.act(async () => renderer.unmount());
    },
  );
});
