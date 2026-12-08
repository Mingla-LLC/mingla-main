// Issue #3281 (one-day-left events) — Admin → API Health shows "Events buyers
// can't buy": "All clear", or "<n> event(s)" with each event named, and a
// listed event puts the row with the problems at the top.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { providerStatus, sortProviders, unsellableEventsTile } from "../lib/systemPages.js";

const tile = (status, detail) => ({
  service_key: "unsellable_events",
  display_name: "Events buyers can't buy",
  sort_order: 75,
  layers: { passive: { status, detail, checked_at: "2026-12-08T13:30:00Z" } },
});

describe("#3281 Events buyers can't buy", () => {
  it("says All clear when nothing is listed", () => {
    const svc = tile("healthy", { count: 0, events: [] });
    assert.deepEqual(unsellableEventsTile(svc), { count: 0, label: "All clear", events: [] });
    assert.equal(providerStatus(svc).label, "All clear");
    assert.equal(providerStatus(svc).variant, "success");
  });

  it("counts and names listed events, and sorts them first", () => {
    const svc = tile("down", {
      count: 1,
      events: [{ id: "e1", title: "Festival of African Cuisine: Lagos Edition", reasons: ["multi_date_under_two_dates"] }],
    });
    const t = unsellableEventsTile(svc);
    assert.equal(t.label, "1 event");
    assert.deepEqual(t.events.map((e) => e.title), ["Festival of African Cuisine: Lagos Edition"]);
    assert.equal(providerStatus(svc).variant, "error");
    const two = tile("down", { count: 2, events: [{ id: "a", title: "A" }, { id: "b", title: "B" }] });
    assert.equal(unsellableEventsTile(two).label, "2 events");
    const ok = { service_key: "stripe", sort_order: 1, layers: { synthetic: { status: "healthy" } } };
    assert.equal(sortProviders([ok, svc])[0].service_key, "unsellable_events");
  });

  it("is never 'All clear' without a real check", () => {
    const never = { service_key: "unsellable_events", layers: {} };
    assert.equal(providerStatus(never).label, "Never checked");
    assert.equal(providerStatus(tile("unknown", { error: "x" })).label, "Never checked");
  });

  it("leaves every other provider unchanged", () => {
    assert.equal(unsellableEventsTile({ service_key: "stripe", layers: {} }), null);
    assert.equal(providerStatus({ service_key: "stripe", layers: { synthetic: { status: "healthy" } } }).label, "OK");
  });

  it("the page names the events under the row", () => {
    const src = fs.readFileSync(new URL("../pages/PlatformHealthPage.jsx", import.meta.url), "utf8");
    assert.match(src, /unsellableEventsTile\(svc\)/);
    assert.match(src, /unsellable\.events\.map\(\(e\) => e\.title\)/);
  });
});
