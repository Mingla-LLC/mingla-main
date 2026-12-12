// MINGLA-INVARIANT: I-ARI-HISTORY-KEEPS-EVERY-READ | issue #4599 | Every earlier tool row reaches the next turn's model input with its tool_name and every top-level number and flag of its result, whatever its size; the prompt's brand list states the real total, says when it is partial, always names the brand the host is on first, and lists brands in one stable order shared with list_brands.
//
// Live failure this guards (12-12, Haiku, demo brand): turn 1 read 76 brands;
// the 8,774-char read became `{ summary }` with no tool_name, agent-chat
// skipped it, and turn 2 said "I said you have 76 brands, but I never called
// the brand list tool. Your account context shows 18 brands".
//
// FAILS-ON-REVERT: H1/H2 fail when boundedToolResults falls back to
// `{ summary }`; P1 fails without the count note; P2 fails when the active
// brand is looked up in the 20-slice; O1 fails without the sort.

import {
  assert,
  assertEquals,
  assertMatch,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { selectAriHistoryWindow } from "../ariConversationBrief.ts";
import { toNeutralTranscript } from "../ariProviderTranscript.ts";
import { AGENT_TOOLS } from "../agentTools.ts";
import {
  type AccessibleAgentBrand,
  ariPromptBrands,
  resolveAccessibleAgentBrands,
} from "../agentTenantScope.ts";
import { type BrandSummary, buildSystemPrompt } from "../agentSystemPrompt.ts";
import type { GeminiContentMessage } from "../agentGeminiContents.ts";

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function accessible(n: number): AccessibleAgentBrand[] {
  return Array.from({ length: n }, (_, i) => ({
    id: uuid(i),
    name: `Placeholder Brand ${String(i + 1).padStart(2, "0")}`,
    slug: `placeholder-${i + 1}`,
    default_currency: "NGN",
    cover_media_url: null,
    role: "brand_admin",
    effective_rank: 50,
  }));
}

function summary(brand: AccessibleAgentBrand): BrandSummary {
  return {
    id: brand.id,
    name: brand.name,
    slug: brand.slug,
    defaultCurrency: brand.default_currency,
    hasCover: false,
    hasBlockingEvents: false,
    role: brand.role,
    effectiveRank: brand.effective_rank,
  };
}

/** agent-chat's history loop (index.ts, "Build contents"), kept in step by S1. */
function contentsFrom(rows: ReturnType<typeof selectAriHistoryWindow>) {
  const contents: GeminiContentMessage[] = [];
  type Row = {
    role: string;
    content?: { text?: string } | null;
    tool_results?: { tool_name?: string; result?: unknown } | null;
  };
  for (const m of rows as Row[]) {
    if (m.role === "user") {
      contents.push({ role: "user", parts: [{ text: m.content?.text ?? "" }] });
    } else if (m.role === "assistant" && typeof m.content?.text === "string") {
      contents.push({ role: "model", parts: [{ text: m.content.text }] });
    } else if (m.role === "tool") {
      const tr = m.tool_results;
      if (tr?.tool_name) {
        contents.push({
          role: "user",
          parts: [{
            functionResponse: {
              name: tr.tool_name,
              response: { result: tr.result ?? tr },
            },
          }],
        });
      }
    }
  }
  return contents;
}

const LIVE_ROWS = [
  {
    role: "user",
    content: { text: "Which brands do I have on Mingla?" },
    prompt_version: "tenant-v1",
  },
  {
    role: "tool",
    content: {},
    tool_results: {
      tool_name: "list_brands",
      result: {
        total: 76,
        brands: accessible(50).map(({ cover_media_url: _c, ...b }) => b),
        has_more: true,
      },
    },
    prompt_version: "tenant-v1",
  },
  {
    role: "assistant",
    content: {
      text:
        "You have 76 brands on Mingla. These are the first 50, and 26 more.",
    },
    prompt_version: "tenant-v1",
  },
];

Deno.test("#4599 H1: every Ari tool's oversized read keeps tool_name and its counts in the window", () => {
  assert(AGENT_TOOLS.length > 20);
  for (const tool of AGENT_TOOLS) {
    const row = {
      role: "tool",
      tool_results: {
        tool_name: tool.name,
        result: {
          total: 76,
          has_more: true,
          status: "ok",
          event: { id: uuid(1), title: "Placeholder Event", sold_count: 4 },
          items: Array.from({ length: 200 }, (_, i) => ({
            id: uuid(i),
            name: `Item ${i}`,
            detail: "x".repeat(200),
          })),
          blob: "y".repeat(5_000),
        },
      },
    };
    assert(JSON.stringify(row.tool_results).length > 1_500);
    const [, kept] = selectAriHistoryWindow([
      { role: "user", content: { text: "q" } },
      row,
    ]);
    const tr = kept.tool_results as {
      tool_name?: string;
      result?: {
        total?: number;
        has_more?: boolean;
        status?: string;
        event?: { id?: string; sold_count?: number };
        items?: unknown[];
        items_not_copied_to_history?: { items?: number };
      };
    };
    assertEquals(tr.tool_name, tool.name, tool.name);
    assertEquals(tr.result?.total, 76, tool.name);
    assertEquals(tr.result?.has_more, true, tool.name);
    assertEquals(tr.result?.status, "ok", tool.name);
    assertEquals(tr.result?.event?.id, uuid(1), tool.name);
    assertEquals(tr.result?.event?.sold_count, 4, tool.name);
    const items = tr.result?.items ?? [];
    assert(items.length > 0, tool.name);
    assertEquals(
      items.length + (tr.result?.items_not_copied_to_history?.items ?? 0),
      200,
      tool.name,
    );
    assert(!("blob" in (tr.result ?? {})), "long text is not a fact");
    assert(JSON.stringify(tr).length <= 1_500, tool.name);
  }
});

Deno.test("#4599 H1b: a non-object result and a nameless row stay bounded", () => {
  const [, text] = selectAriHistoryWindow([
    { role: "user", content: { text: "q" } },
    {
      role: "tool",
      tool_results: {
        tool_name: "search_mingla_guide",
        result: "z".repeat(9_000),
      },
    },
  ]);
  const tr = text.tool_results as { tool_name?: string };
  assertEquals(tr.tool_name, "search_mingla_guide");
  assert(JSON.stringify(tr).length <= 1_500);
  const [, nameless] = selectAriHistoryWindow([
    { role: "user", content: { text: "q" } },
    { role: "tool", tool_results: { payload: "x".repeat(2_000) } },
  ]);
  assert(JSON.stringify(nameless.tool_results).length <= 1_500);
});

Deno.test("#4599 H2: the live turn-1 brand read reaches turn 2's Claude transcript with total 76", () => {
  const window = selectAriHistoryWindow(LIVE_ROWS);
  const contents = contentsFrom(window);
  contents.push({
    role: "user",
    parts: [{ text: "Which of my brands have events this weekend?" }],
  });
  const transcript = JSON.stringify(toNeutralTranscript(contents, "toolu_"));
  assertStringIncludes(transcript, "list_brands");
  assertMatch(transcript, /\\?"total\\?":76/);
  assertMatch(transcript, /\\?"has_more\\?":true/);
});

Deno.test("#4599 H3: agent-chat still skips only rows with no tool_name (the loop H2 mirrors)", () => {
  const source = Deno.readTextFileSync(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  assertStringIncludes(source, "if (tr?.tool_name) {");
  assertStringIncludes(source, "response: { result: tr.result ?? tr },");
  assertStringIncludes(source, ": selectAriHistoryWindow(mergedHistory);");
});

Deno.test("#4599 P1: a partial brand list says the total and that the rest exist", () => {
  const all = accessible(76);
  const { active, brands } = ariPromptBrands(all, all[59].id);
  const list = brands.map(summary);
  const prompt = buildSystemPrompt(null, list, {
    injectStrictReminder: false,
    business: {
      brands: list,
      brandsTotal: all.length,
      activeBrand: list.find((b) => b.id === active?.id) ?? null,
      offerings: [{
        id: uuid(900),
        title: "Placeholder Event",
        kind: "event",
        status: "scheduled",
      }],
      payoutReady: null,
      roleHint: "brand_admin",
      conversationSummary: null,
    },
  });
  assertStringIncludes(
    prompt,
    "76 in total, 20 shown here and the other 56 exist too. Never count brands from this list; list_brands has the full total",
  );
  assertStringIncludes(prompt, "only the most recent ones, not a full count");
  const small = buildSystemPrompt(null, list.slice(0, 3), {
    injectStrictReminder: false,
    business: {
      brands: list.slice(0, 3),
      brandsTotal: 3,
      activeBrand: null,
      offerings: [],
      payoutReady: null,
      roleHint: null,
      conversationSummary: null,
    },
  });
  assertStringIncludes(small, "; all 3 shown):");
  assert(!small.includes("not a full count"));
});

Deno.test("#4599 P2: the active brand at position 60 of 76 is named and listed first", () => {
  const all = accessible(76);
  const { active, brands } = ariPromptBrands(all, all[59].id);
  assertEquals(active?.id, all[59].id);
  assertEquals(brands.length, 20);
  assertEquals(brands[0].id, all[59].id);
  assertEquals(new Set(brands.map((b) => b.id)).size, 20);
  const list = brands.map(summary);
  const prompt = buildSystemPrompt(null, list, {
    injectStrictReminder: false,
    business: {
      brands: list,
      brandsTotal: 76,
      activeBrand: list.find((b) => b.id === active?.id) ?? null,
      offerings: [],
      payoutReady: null,
      roleHint: "brand_admin",
      conversationSummary: null,
    },
  });
  assert(!prompt.includes("(no active brand for this conversation)"));
  assertStringIncludes(prompt, `- ${all[59].id} : "Placeholder Brand 60"`);
  // A brand the host cannot access is never made active.
  assertEquals(ariPromptBrands(all, uuid(999)).active, null);
  assertEquals(ariPromptBrands(all, null).brands[0].id, all[0].id);
});

/** A minimal supabase stand-in: every chain resolves to the table's rows. */
function fakeClient(tables: Record<string, unknown[]>) {
  return {
    from(table: string) {
      const rows = tables[table] ?? [];
      const chain: Record<string, unknown> = {};
      for (const method of ["select", "eq", "is", "not", "in", "order"]) {
        chain[method] = () => chain;
      }
      chain.then = (resolve: (value: unknown) => unknown) =>
        resolve({ data: rows, error: null });
      return chain;
    },
  };
}

Deno.test("#4599 O1: brand order is the same whatever order the database returns rows in", async () => {
  const userId = uuid(500);
  const owned = [
    {
      id: uuid(3),
      name: "harmattan Placeholder",
      slug: "h",
      default_currency: null,
      cover_media_url: null,
    },
    {
      id: uuid(4),
      name: "Alpha Placeholder",
      slug: "a",
      default_currency: null,
      cover_media_url: null,
    },
  ];
  const members = [
    {
      brand_id: uuid(5),
      role: "brand_admin",
      brand: {
        id: uuid(5),
        name: "Zulu Placeholder",
        slug: "z",
        default_currency: null,
        cover_media_url: null,
        deleted_at: null,
      },
    },
    {
      brand_id: uuid(6),
      role: "brand_admin",
      brand: {
        id: uuid(6),
        name: "beta Placeholder",
        slug: "b",
        default_currency: null,
        cover_media_url: null,
        deleted_at: null,
      },
    },
    {
      brand_id: uuid(7),
      role: "brand_admin",
      brand: {
        id: uuid(7),
        name: "Beta Placeholder",
        slug: "b2",
        default_currency: null,
        cover_media_url: null,
        deleted_at: null,
      },
    },
  ];
  const first = await resolveAccessibleAgentBrands(
    fakeClient({ brands: owned, brand_team_members: members }) as never,
    userId,
  );
  const second = await resolveAccessibleAgentBrands(
    fakeClient({
      brands: [...owned].reverse(),
      brand_team_members: [...members].reverse(),
    }) as never,
    userId,
  );
  assertEquals(first.map((b) => b.id), second.map((b) => b.id));
  // Owners (rank 60) first, then by name ignoring case, then by id.
  assertEquals(first.map((b) => b.name), [
    "Alpha Placeholder",
    "harmattan Placeholder",
    "beta Placeholder",
    "Beta Placeholder",
    "Zulu Placeholder",
  ]);
});
