// Issue #3281 (one-day-left events) — Admin → API Health shows "Events buyers
// can't buy": "All clear", or "<n> event(s)" with each event named, and a
// listed event puts the row with the problems at the top.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { platformProblems, providerStatus, sortProviders, unsellableEventsTile } from "../lib/systemPages.js";

const tile = (status, detail) => ({
  service_key: "unsellable_events",
  display_name: "Events buyers can't buy",
  sort_order: 75,
  layers: { passive: { status, detail, checked_at: "2026-12-08T13:30:00Z" } },
});

const quiet_alerting = () => ({
  service_key: "twilio",
  alert_state: "alerting",
  layers: { synthetic: { status: "unknown", checked_at: "2026-12-08T13:30:00Z" } },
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
    // #3281 bundle 4 — a check that ran and could not read is not "Never checked".
    assert.equal(providerStatus(tile("unknown", { error: "x" })).label, "Unknown");
  });

  it("a failed read is Unknown, a warning, and sorts above healthy rows and never-checked rows", () => {
    const failed = tile("unknown", { error: "read_failed" });
    assert.deepEqual(providerStatus(failed), { key: "unreadable", label: "Unknown", variant: "warning", rank: 3.5 });
    assert.deepEqual(unsellableEventsTile(failed), { count: null, label: null, events: [] });
    const ok = { service_key: "stripe", sort_order: 1, layers: { synthetic: { status: "healthy", checked_at: "2026-12-08T13:30:00Z" } } };
    const never = { service_key: "resend", sort_order: 2, layers: {} };
    assert.deepEqual(sortProviders([ok, never, failed]).map((s) => s.service_key), ["unsellable_events", "resend", "stripe"]);
  });

  it("another provider whose check gave no answer reads Unknown without a warning", () => {
    const svc = { service_key: "twilio", display_name: "Twilio", layers: { synthetic: { status: "unknown", checked_at: "2026-12-08T13:30:00Z" } } };
    assert.deepEqual(providerStatus(svc), { key: "unreadable", label: "Unknown", variant: "default", rank: 4 });
    // A layer with no time is not a check that ran.
    assert.equal(providerStatus({ service_key: "twilio", layers: { synthetic: { status: "unknown" } } }).label, "Never checked");
    assert.equal(providerStatus({ service_key: "twilio", layers: { synthetic: { status: "unknown", checked_at: "not a date" } } }).label, "Never checked");
    // One answering layer still decides the row.
    const mixed = { service_key: "twilio", layers: { synthetic: { status: "unknown", checked_at: "2026-12-08T13:30:00Z" }, passive: { status: "healthy", checked_at: "2026-12-08T13:00:00Z" } } };
    assert.equal(providerStatus(mixed).label, "OK");
  });

  it("the problems list names unread checks apart from checks that never ran", () => {
    const failed = tile("unknown", { error: "read_failed" });
    const quiet = { service_key: "twilio", display_name: "Twilio", layers: { synthetic: { status: "unknown", checked_at: "2026-12-08T13:30:00Z" } } };
    const never = { service_key: "resend", display_name: "Resend", layers: {} };
    const out = platformProblems({ services: [failed, quiet, never] });
    const unread = out.find((p) => p.key === "unreadable");
    assert.equal(unread.title, "Events buyers can't buy, Twilio were checked but gave no answer");
    assert.equal(unread.tone, "warning");
    assert.equal(unread.detail, "The last check ran and couldn't tell, so this is not an all clear.");
    // A provider with no display name is named by its key.
    const nameless = { service_key: "mapbox", layers: { synthetic: { status: "unknown", checked_at: "2026-12-08T13:30:00Z" } } };
    assert.equal(platformProblems({ services: [nameless] }).find((p) => p.key === "unreadable").title, "mapbox was checked but gave no answer");
    // Something that is down still reads Down, whatever its last check said.
    assert.equal(providerStatus({ ...quiet_alerting() }).label, "Down");
    assert.equal(unread.badge, "Unknown");
    assert.equal(out.find((p) => p.key === "never-checked").title, "Resend has never been checked");
    const one = platformProblems({ services: [quiet] });
    assert.equal(one.find((p) => p.key === "unreadable").title, "Twilio was checked but gave no answer");
    assert.equal(one.find((p) => p.key === "unreadable").tone, "default");
    assert.equal(one.some((p) => p.key === "never-checked"), false);
    assert.equal(platformProblems({ services: [never] }).some((p) => p.key === "unreadable"), false);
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
