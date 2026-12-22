// Issue #4962 — Email health in Mingla Admin.
//
//   A-1  the reasons: lift / hold / let-one-go / move-by-hand need 20 characters, a setting change, one
//        suppression lift and a promotion need 10; the counter reads "n of N characters minimum"
//   A-2  the status chips: Healthy / Warned / Held / Probation, the dashed "would" chip in Shadow, worst first
//   A-3  rates against the lines; the lines come from the setting, never typed here
//   A-4  Sends from: reasons, graduation rows, the move button words
//   A-5  settings: Off, Shadow, On (Health holds also has Warn only); news. is Off or On
//   A-6  the page: wired to the menu, the one header, every RPC the migration defines, each write sends a reason
//   A-7  FromSelect shows the server's address (news. or campaigns.), nothing fixed
//   A-8  the 7-day trend: one point per day from the server, the tripped metric first, crossing-day label
//   A-9  #4972: the let-go audit row and form name the campaign; the probation words come from the
//        settings; the brand detail reads again on every page load
//
// Run: node --test src/__tests__/issue_4962_email_health.implementor.test.js
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ADDRESS_USED_FOR,
  MODE_SETTINGS,
  REASON_MIN,
  addressRampLabel,
  auditEventText,
  brandStatus,
  currentMode,
  emailHealthErrorMessage,
  exemptFormHelp,
  graduationRows,
  isEmailLike,
  metricWords,
  modeLabel,
  pct,
  probationDetail,
  probationLabel,
  probationTerms,
  rateTone,
  reasonCounter,
  reasonOk,
  settingChangeLine,
  sortBrands,
  thresholdLines,
  tierAddress,
  tierMoveLabel,
  tierMoveTarget,
  tierReason,
  TREND_METRICS,
  trendDayLabel,
  trendMetricFor,
  trendPoints,
  trendSummary,
} from "../lib/emailHealth.js";
import { NAV_GROUPS } from "../lib/constants.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const MIGRATIONS = path.resolve(SRC, "../../supabase/migrations");
const MIGRATION = fs.readdirSync(MIGRATIONS).filter((f) => /^20290315014962_.*\.sql$/.test(f)).map((f) => fs.readFileSync(path.join(MIGRATIONS, f), "utf8")).join("\n");

describe("A-1 reasons", () => {
  it("the minimums match the database's", () => {
    assert.deepEqual(REASON_MIN, { liftHold: 20, placeHold: 20, exemptCampaign: 20, moveTier: 20, setting: 10, liftSuppression: 10, promoteSuppressions: 10 });
    // The database refuses a shorter reason on every one of these.
    assert.equal((MIGRATION.match(/char_length\(btrim\(p_reason\)\) < 20/g) || []).length, 4);
    assert.equal((MIGRATION.match(/char_length\(btrim\(p_reason\)\) < 10/g) || []).length, 3);
  });
  it("a lift needs 20 characters once trimmed", () => {
    assert.equal(reasonOk("liftHold", "x".repeat(19)), false);
    assert.equal(reasonOk("liftHold", "x".repeat(20)), true);
    assert.equal(reasonOk("liftHold", `   ${"x".repeat(19)}   `), false);
    assert.equal(reasonOk("setting", "x".repeat(9)), false);
    assert.equal(reasonOk("setting", "x".repeat(10)), true);
    assert.equal(reasonOk("nope", "x".repeat(50)), false);
    assert.equal(reasonOk("liftHold", null), false);
  });
  it("the counter says n of N characters minimum", () => {
    assert.equal(reasonCounter("liftHold", ""), "0 of 20 characters minimum");
    assert.equal(reasonCounter("setting", "abc"), "3 of 10 characters minimum");
  });
});

describe("A-2 status chips", () => {
  const now = Date.parse("2026-12-19T12:00:00Z");
  it("held, warned, probation, healthy", () => {
    assert.equal(brandStatus({ state: "held" }, now).label, "Held");
    assert.equal(brandStatus({ state: "warning" }, now).label, "Warned");
    assert.equal(brandStatus({ state: "ok" }, now).label, "Healthy");
    const p = brandStatus({ state: "ok", probation_until: "2026-12-23T12:00:00Z" }, now);
    assert.equal(p.label, "Probation");
    assert.equal(p.daysLeft, 4);
    assert.equal(brandStatus({ state: "ok", probation_until: "2026-12-01T00:00:00Z" }, now).label, "Healthy");
  });
  it("Shadow shows what the rules WOULD do, as a separate dashed chip, never as the real state", () => {
    const s = brandStatus({ state: "ok", shadow_state: "warning" }, now);
    assert.equal(s.label, "Healthy");
    assert.equal(s.would, "Would warn");
    assert.equal(brandStatus({ state: "ok", shadow_state: "held" }, now).would, "Would hold");
    assert.equal(brandStatus({ state: "held", shadow_state: "held" }, now).would, null);
  });
  it("worst first", () => {
    const rows = sortBrands([
      { brand_name: "ok", state: "ok", unsubscribe_rate: 0.001 },
      { brand_name: "held", state: "held", unsubscribe_rate: 0.01 },
      { brand_name: "warn", state: "warning", unsubscribe_rate: 0.006 },
    ]);
    assert.deepEqual(rows.map((r) => r.brand_name), ["held", "warn", "ok"]);
  });
  it("the words for the metric that tripped never name a person", () => {
    assert.equal(metricWords("unsubscribe"), "unsubscribes");
    assert.equal(metricWords("complaint"), "spam reports");
    assert.equal(metricWords("manual"), "a staff hold");
  });
});

describe("A-3 rates and lines", () => {
  it("pct", () => {
    assert.equal(pct(0.013), "1.3%");
    assert.equal(pct(0.0008, 2), "0.08%");
    assert.equal(pct(null), "—");
    assert.equal(pct(undefined), "—");
  });
  it("tone against warn and hold", () => {
    assert.equal(rateTone(0.001, 0.005, 0.01), "ok");
    assert.equal(rateTone(0.005, 0.005, 0.01), "near");
    assert.equal(rateTone(0.012, 0.005, 0.01), "over");
    assert.equal(rateTone(0.5, null, null), "ok");
  });
  it("the lines are read from the reputation_thresholds setting", () => {
    const lines = thresholdLines([{ key: "reputation_thresholds", value: { unsubscribe: { warn: 0.005, hold: 0.01 }, bounce: { warn: 0.03, hold: 0.07 } } }]);
    assert.deepEqual(lines.unsubscribe, { warn: 0.005, hold: 0.01 });
    assert.deepEqual(lines.fatigue, { warn: null, hold: null });
    assert.deepEqual(thresholdLines(null).bounce, { warn: null, hold: null });
  });
});

describe("A-4 Sends from", () => {
  it("each reason has its words, and an unknown one reads as a dash", () => {
    for (const r of ["new_brand", "established", "grandfathered", "probation", "probation_extended", "staff"]) {
      assert.ok(tierReason(r).label.length > 0 && tierReason(r).why.length > 0);
    }
    assert.equal(tierReason("???").label, "—");
    assert.equal(tierReason("new_brand").label, "New brand");
    assert.equal(tierReason("staff").label, "Moved by staff");
  });
  it("addresses and the move button", () => {
    assert.equal(tierAddress("updates"), "updates.usemingla.com");
    assert.equal(tierAddress("campaigns"), "campaigns.usemingla.com");
    assert.equal(tierMoveLabel("updates"), "Move to campaigns.");
    assert.equal(tierMoveLabel("campaigns"), "Move to updates.");
    assert.equal(tierMoveTarget("updates"), "campaigns");
  });
  it("graduation rows carry the bar's lines", () => {
    const rows = graduationRows({ campaigns: 2, min_campaigns: 3, days_since_first: 13, min_days_since_first: 21, delivered: 241, min_delivered: 300, bounce_rate: 0.006, max_bounce_rate: 0.02, unsubscribe_rate: 0.002, max_unsub_rate: 0.005, warning_free: true });
    assert.deepEqual(rows.map((r) => [r.label, r.value]), [
      ["Campaigns", "2 of 3"], ["Days", "13 of 21"], ["Delivered", "241 of 300"], ["Bounce <2%", "0.6%"], ["Unsub <0.5%", "0.2%"], ["No warning (days)", "clear"],
    ]);
    assert.equal(rows[0].met, false);
    assert.equal(rows[3].met, true);
    assert.deepEqual(graduationRows(null), []);
  });
  it("addresses carry their use, and news. over its ramp never waits", () => {
    assert.equal(ADDRESS_USED_FOR["news.usemingla.com"], "Mingla Admin campaigns");
    assert.equal(addressRampLabel({ domain: "news.usemingla.com", sent_today: 930, daily_allowance: 800 }), "930 of 800 · never waits");
    assert.equal(addressRampLabel({ domain: "campaigns.usemingla.com", sent_today: 3120, daily_allowance: 4800 }), "3,120 of 4,800");
  });
});

describe("A-5 settings", () => {
  it("every switch is a key the database knows and moves between its legal values", () => {
    assert.deepEqual(MODE_SETTINGS.map((s) => s.key), ["pacing_mode", "engagement_order_mode", "reputation_mode", "suppression_mode", "sending_tiers_mode", "news_domain_mode"]);
    for (const s of MODE_SETTINGS) assert.ok(MIGRATION.includes(`'${s.key}'`), `${s.key} is a setting in the migration`);
    assert.deepEqual(MODE_SETTINGS.find((s) => s.key === "reputation_mode").modes, ["off", "shadow", "warn_only", "on"]);
    assert.deepEqual(MODE_SETTINGS.find((s) => s.key === "news_domain_mode").modes, ["off", "on"]);
    assert.deepEqual(MODE_SETTINGS.find((s) => s.key === "pacing_mode").modes, ["off", "shadow", "on"]);
  });
  it("modes read as words, the current one from the list", () => {
    assert.equal(modeLabel("warn_only"), "Warn only");
    assert.equal(currentMode([{ key: "pacing_mode", value: "shadow" }], "pacing_mode"), "shadow");
    assert.equal(currentMode([], "pacing_mode"), "off");
    assert.equal(settingChangeLine({ key: "pacing_mode", old_value: "off", new_value: "shadow" }), "pacing_mode: Off → Shadow");
  });
  it("server refusals become words", () => {
    assert.equal(emailHealthErrorMessage(new Error("reason_required")), "Add a longer reason first.");
    assert.equal(emailHealthErrorMessage(new Error("brand_not_held")), "This brand is not held any more.");
    assert.equal(emailHealthErrorMessage(new Error("boom")), "Something went wrong. Try again in a moment.");
    assert.equal(isEmailLike("a@b.co"), true);
    assert.equal(isEmailLike("nope"), false);
  });
});

describe("A-6 the page", () => {
  const PAGE = read("pages/EmailHealthPage.jsx");
  const SECTIONS = read("components/emailHealth/EmailHealthSections.jsx");
  const SERVICE = read("services/emailHealthService.js");
  it("is in the Communications menu, after Website pages (Blog stays beside Email, #4137), and App draws it", () => {
    const comms = NAV_GROUPS.find((g) => g.label === "Communications");
    const ids = comms.items.map((i) => i.id);
    assert.equal(ids.indexOf("email-health"), ids.indexOf("website-pages") + 1);
    assert.equal(ids[ids.length - 1], "feature-guide");
    assert.equal(ids.indexOf("blog"), ids.indexOf("email") + 1);
    assert.match(read("App.jsx"), /"email-health": EmailHealthPage/);
    assert.match(read("components/layout/Sidebar.jsx"), /ShieldCheck/);
  });
  it("draws the one page header and takes no frame of its own", () => {
    assert.match(PAGE, /<PageHeader\b/);
    assert.equal((PAGE.match(/^ {2}return \($/gm) || []).length, 1);
  });
  it("every RPC it calls exists in the migration with those argument names", () => {
    const calls = [...SERVICE.matchAll(/rpc\("(admin_[a-z_0-9]+)"(?:, \{([^}]*)\})?\)/g)];
    assert.ok(calls.length >= 11);
    for (const [, name, args] of calls) {
      assert.ok(new RegExp(`FUNCTION public\\.${name}\\(`).test(MIGRATION), `${name} is defined`);
      for (const arg of (args || "").split(",").map((a) => a.trim().split(":")[0]).filter(Boolean)) {
        assert.ok(MIGRATION.includes(arg), `${name}: ${arg} is an argument`);
      }
    }
  });
  it("each write is gated on its reason length and sends the trimmed reason", () => {
    for (const kind of ["liftHold", "placeHold", "exemptCampaign", "moveTier", "setting", "liftSuppression", "promoteSuppressions"]) {
      assert.match(SECTIONS, new RegExp(`reasonOk\\("${kind}"`), `${kind} gates its button`);
    }
    assert.match(SECTIONS, /liftBrandEmailHold\(brandId, liftReason\.trim\(\), probation\)/);
    assert.match(SECTIONS, /useState\(true\)/, "probation is ticked by default");
    // #4972: the probation words come from the settings (probationLabel / probationDetail, A-9).
    assert.match(SECTIONS, /\{probationLabel\(probationRules\)\}/);
    assert.match(SECTIONS, /aria-live="polite"/, "the counter is read out");
  });
  it("never names a guest", () => {
    for (const source of [PAGE, SECTIONS]) {
      assert.equal(/recipient_email|contact_email|complainer/i.test(source), false);
    }
  });
});

describe("A-7 the Admin From picker shows the server's address", () => {
  it("nothing in FromSelect fixes campaigns. or news.; the fallback mirrors the server's default", () => {
    const source = read("components/email/FromSelect.jsx");
    assert.match(source, /selected\.from_email/);
    assert.equal(/@news\.usemingla\.com/.test(source), false);
    assert.match(read("lib/adminEmailSender.js"), /hello@campaigns\.usemingla\.com/);
  });
});

describe("A-8 the 7-day trend", () => {
  const day = (d, sent, unsub) => ({ day: d, sent, unsubscribe_rate: unsub, bounce_rate: 0.01, complaint_rate: 0, fatigue_rate: 0 });
  const trend = [
    day("2026-12-13", 400, 0.002), day("2026-12-14", 0, 0), day("2026-12-15", 380, 0.004),
    day("2026-12-16", 410, 0.007), day("2026-12-17", 390, 0.013), day("2026-12-18", 420, 0.011), day("2026-12-19", 120, 0.006),
  ];
  const line = { warn: 0.005, hold: 0.01 };
  it("one point per server day; a day with no sends has no rate (never a fake 0%)", () => {
    const points = trendPoints(trend, "unsubscribe");
    assert.equal(points.length, 7);
    assert.deepEqual(points[1], { day: "2026-12-14", sent: 0, rate: null });
    assert.equal(points[4].rate, 0.013);
    assert.deepEqual(trendPoints(null, "unsubscribe"), []);
  });
  it("opens on the metric that tripped the brand, else unsubscribe", () => {
    assert.equal(trendMetricFor("bounce"), "bounce");
    assert.equal(trendMetricFor("complaint"), "complaint");
    assert.equal(trendMetricFor("manual"), "unsubscribe");
    assert.equal(trendMetricFor(null), "unsubscribe");
    assert.deepEqual(TREND_METRICS.map((m) => m.key), ["unsubscribe_rate", "fatigue_rate", "bounce_rate", "complaint_rate"]);
  });
  it("the text label names the crossing days (the chart is never the only place the answer lives)", () => {
    const points = trendPoints(trend, "unsubscribe");
    assert.equal(trendSummary(points, line, "Unsubscribe"), "Unsubscribe rate over 7 days, crossing the warn line on Dec 16 and the hold line on Dec 17");
    assert.equal(trendSummary(trendPoints(trend, "bounce"), { warn: 0.03, hold: 0.07 }, "Bounce"), "Bounce rate over 7 days, under the warn line every day");
    assert.equal(trendSummary(trendPoints([day("2026-12-19", 0, 0)], "unsubscribe"), line, "Unsubscribe"), "Unsubscribe rate over 7 days: no sends");
    assert.equal(trendDayLabel("2026-12-01"), "Dec 1");
  });
  it("the drawer reads the server's trend and thresholds (admin_brand_email_health_v1)", () => {
    assert.match(MIGRATION, /'trend', \(SELECT COALESCE\(jsonb_agg\(jsonb_build_object\('day', g\.d::date\)/);
    const ui = read("components/emailHealth/EmailHealthSections.jsx");
    assert.match(ui, /<TrendChart key=\{brandId\} trend=\{detail\.trend\}/);
    assert.match(ui, /role="img" aria-label=\{summary\}/);
  });
});

describe("A-9 #4972 let go, probation and a fresh brand detail", () => {
  it("the let-go audit row names the campaign, never held → held", () => {
    const e = { mode: "staff", from_state: "held", to_state: "held", metric: "manual", reason: "Venue change notice to every holder",
      metrics: { exempt_campaign_id: "c1", exempt_campaign_name: "Held test blast" } };
    assert.equal(auditEventText(e), 'Staff: let "Held test blast" go while the brand stays held · Venue change notice to every holder');
    const older = { ...e, metrics: { exempt_campaign_id: "c1" } };
    assert.equal(auditEventText(older, { c1: "Held test blast" }), 'Staff: let "Held test blast" go while the brand stays held · Venue change notice to every holder');
    assert.equal(auditEventText(older), "Staff: let one campaign go while the brand stays held · Venue change notice to every holder");
    assert.equal(auditEventText({ mode: "staff", from_state: "held", to_state: "ok", metric: null, reason: null }), "Staff: held → ok");
  });
  it("the let-go form names the campaign it is for", () => {
    assert.equal(exemptFormHelp("Held test blast"), '"Held test blast" goes out while the brand stays held. Saved to the audit list.');
    const ui = read("components/emailHealth/EmailHealthSections.jsx");
    assert.match(ui, /help=\{exemptFormHelp\(campaigns\.find\(\(c\) => c\.campaign_id === exemptFor\)\?\.name\)\}/);
    assert.doesNotMatch(ui, /help="One campaign goes out while the brand stays held/);
    assert.match(MIGRATION, /jsonb_build_object\('exempt_campaign_id', p_campaign_id, 'exempt_campaign_name', v_name\)/);
  });
  it("probation reads the real settings, never a typed 500 or 7", () => {
    const terms = probationTerms([{ key: "probation_days", value: 7 }, { key: "pacing_brand_daily_floor", value: 100 }]);
    assert.deepEqual(terms, { days: 7, dailyLimit: 100 });
    assert.equal(probationLabel(terms), "Probation for 7 days");
    assert.equal(probationDetail(terms), "Daily limit stays at 100 and guests with no recent interest are skipped. Untick only if you are sure.");
    assert.equal(probationDetail(probationTerms([{ key: "pacing_brand_daily_floor", value: 1500 }])).startsWith("Daily limit stays at 1,500 "), true);
    const ui = read("components/emailHealth/EmailHealthSections.jsx");
    assert.doesNotMatch(ui, /Daily limit stays at 500/);
    assert.doesNotMatch(ui, /Probation for 7 days/);
  });
  it("the brand detail reads its brand again whenever the page loads (Refresh, any write)", () => {
    const ui = read("components/emailHealth/EmailHealthSections.jsx");
    const page = read("pages/EmailHealthPage.jsx");
    assert.match(ui, /useEffect\(\(\) => \{ load\(\); \}, \[load, version\]\);/);
    assert.match(page, /setVersion\(\(v\) => v \+ 1\);/);
    assert.match(page, /version=\{version\}/);
    assert.match(page, /probationRules=\{probation\}/);
  });
  it("Waiting counts a waiting Message all (still sending, resume time set)", () => {
    assert.match(MIGRATION, /OR \(c\.status = 'sending' AND c\.email_resume_at IS NOT NULL\)/);
  });
});

