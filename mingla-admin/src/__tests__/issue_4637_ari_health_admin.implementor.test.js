// Issue #4637 Slice 7 — Admin health cohorts, quality-case eval conversion,
// and duplicate-active runtime warning.

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import {
  activeRuntimeDuplicates,
  healthCost,
  healthMillis,
  healthPercent,
  healthRouteCostSummary,
  selectAriHealth,
} from "../lib/ariHealth.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const read = (relative) =>
  fs.readFileSync(path.resolve(here, relative), "utf8");

const HEALTH = {
  "7d": {
    all: {
      completion: { rate: 0.8, completed: 4, accepted: 5 },
      second_day_return: { rate: 2 / 3, returned: 2, active: 3 },
      timing_ms: {
        first_progress: { p50: 100, p90: 300 },
        first_word: { p50: 200, p90: 400 },
        complete: { p50: 500, p90: 900 },
      },
      no_reply: { rate: 0.2, missing: 1, owner_messages: 5 },
      empty_text: { rate: 0.25, empty: 1, answered: 4 },
      cost_micros: {
        mean: 200,
        p90: 300,
        by_route_tier: {
          quick: { mean: 100, p90: 100, turns: 1 },
          considered: { mean: null, p90: null, turns: 0 },
          deep: { mean: 300, p90: 300, turns: 1 },
        },
      },
    },
    outside_hosts: { completion: { rate: 2 / 3 } },
  },
  "28d": { all: {}, outside_hosts: {} },
};

describe("#4637 Admin health helpers", () => {
  it("selects exact windows/cohorts and preserves no-data", () => {
    assert.equal(selectAriHealth(HEALTH, "7d", "all").completion.completed, 4);
    assert.equal(
      selectAriHealth(HEALTH, "7d", "outside_hosts").completion.rate,
      2 / 3,
    );
    assert.equal(selectAriHealth(HEALTH, "30d", "all"), null);
    assert.equal(healthPercent(0.8), "80%");
    assert.equal(healthPercent(null), "—");
    assert.equal(healthMillis(1200), "1,200 ms");
    assert.equal(healthCost(2500), "$0.0025");
    assert.equal(
      healthRouteCostSummary(HEALTH["7d"].all.cost_micros),
      "Quick $0.0001 (1) · Deep $0.0003 (1)",
    );
    assert.equal(healthRouteCostSummary(null), "No route-tier cost data");
  });

  it("warns only when a kind has more than one active runtime", () => {
    assert.deepEqual(
      activeRuntimeDuplicates([
        { kind: "model", status: "active", version_key: "m1" },
        { kind: "model", status: "active", version_key: "m2" },
        { kind: "prompt", status: "active", version_key: "p1" },
        { kind: "prompt", status: "candidate", version_key: "p2" },
      ]),
      [{ kind: "model", versionKeys: ["m1", "m2"] }],
    );
  });
});

describe("#4637 Admin health panel and RPCs", () => {
  let vite;
  let Panel;
  let service;
  let supabaseModule;
  let stubbedWebSocket = false;

  before(async () => {
    if (typeof globalThis.WebSocket === "undefined") {
      stubbedWebSocket = true;
      globalThis.WebSocket = class {
        constructor() {
          throw new Error("#4637 admin health test: no network");
        }
      };
    }
    vite = await createServer({
      root,
      appType: "custom",
      server: { middlewareMode: true },
      logLevel: "silent",
    });
    Panel = (await vite.ssrLoadModule("/src/components/ari/AriHealthPanel.jsx"))
      .AriHealthPanel;
    service = await vite.ssrLoadModule(
      "/src/services/ariImprovementService.js",
    );
    supabaseModule = await vite.ssrLoadModule("/src/lib/supabase.js");
  });

  after(async () => {
    await vite?.close();
    if (stubbedWebSocket) delete globalThis.WebSocket;
  });

  it("renders the independent top panel controls and all six measures", () => {
    const html = renderToStaticMarkup(
      React.createElement(Panel, {
        service: { loadAriHealth: async () => HEALTH },
      }),
    );
    for (const text of [
      "Ari health",
      "7 days",
      "28 days",
      "All",
      "Outside hosts",
      "Completed turns",
      "Second-day return",
      "First progress p50 / p90",
      "First word",
      "Complete",
      "No reply",
      "Empty answer",
      "Mean / p90 cost",
    ])
      assert.ok(html.includes(text), `missing ${text}`);
    assert.match(html, /aria-label="Health window"/);
    assert.match(html, /aria-label="Health cohort"/);
  });

  it("uses the quality RPC for health and the conversion RPC for a case", async () => {
    const calls = [];
    const original = supabaseModule.supabase.rpc;
    supabaseModule.supabase.rpc = async (name, args) => {
      calls.push([name, args]);
      if (name === "ari_admin_quality_metrics")
        return { data: { health: HEALTH }, error: null };
      return {
        data: { scenario_key: "CASE-ABCDEF123456", created: true },
        error: null,
      };
    };
    try {
      assert.deepEqual(await service.loadAriHealth(), HEALTH);
      assert.equal(
        (
          await service.turnAriQualityCaseIntoEval(
            "case-id",
            "Regression evidence",
          )
        ).created,
        true,
      );
      assert.deepEqual(calls, [
        ["ari_admin_quality_metrics", { p_days: 28 }],
        [
          "ari_admin_quality_case_to_eval",
          { p_case_id: "case-id", p_reason: "Regression evidence" },
        ],
      ]);
    } finally {
      supabaseModule.supabase.rpc = original;
    }
  });

  it("places health directly below the page header and wires both warnings/actions", () => {
    const page = read("../pages/AriImprovementLabPage.jsx");
    assert.ok(page.indexOf("<AriHealthPanel />") > page.indexOf("<PageHeader"));
    assert.ok(
      page.indexOf("<AriHealthPanel />") <
        page.indexOf("Evidence-led improvement"),
    );
    assert.match(page, /turnAriQualityCaseIntoEval/);
    assert.match(page, /Turn into eval/);
    assert.match(page, /Multiple active runtime versions/);
  });
});
