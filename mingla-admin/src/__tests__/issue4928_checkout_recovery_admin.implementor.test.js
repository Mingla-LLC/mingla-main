// #4928 S6 Admin › Money › Checkout recovery (spec §4.7, SC-G1, SC-G2).
// The model is tested pure; the page's parts are rendered from their real source
// (esbuild + react-dom/server, the #4452 harness) with the services stubbed, so
// no network is touched. The service is run against a stubbed supabase client.
//
//   CR-1  the route and the menu: #/checkout-recovery under Money, right after
//         Payments, staff only (the admin_console default), its icon registered
//   CR-2  the five stats and the table with the design's column names
//         ("Left checkout", "Paid later") and traffic words; empty and switch-off words
//   CR-3  the people list: no email, phone or WhatsApp link in what it draws,
//         outcome badges, where they stopped, the Work card link
//   CR-4  the switch row and its dialog words; the service sends the reason
//   CR-5  the service: the right RPC and arguments, a refusal is thrown (never
//         an empty answer), and every refusal has words
//
// Run: node --test src/__tests__/issue4928_checkout_recovery_admin.implementor.test.js (from mingla-admin).
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildHarness, readSrc } from "./support/issue4452Harness.js";
import { NAV_GROUPS } from "../lib/constants.js";
import { areaForPage, AREA } from "../lib/access.js";

let h;
let svc;
const calls = [];
let answer = { data: null, error: null };

before(async () => {
  h = await buildHarness(`
import { renderToStaticMarkup as r } from "react-dom/server";
import * as M from "../../lib/checkoutRecoveryModel.js";
import { RecoveryStats, RecoveryTable, PeopleList, SwitchRow } from "../../pages/CheckoutRecoveryPage.jsx";
export { M };
export const stats = (p) => r(<RecoveryStats {...p} />);
export const table = (p) => r(<RecoveryTable onOpen={() => {}} {...p} />);
export const people = (p) => r(<PeopleList {...p} />);
export const sw = (p) => r(<SwitchRow onAsk={() => {}} {...p} />);
`, {
    name: "issue4928-recovery",
    stubs: {
      "context/ToastContext": "export const useToast = () => ({ addToast() {} });",
      "services/checkoutRecoveryService": "export const checkoutRecoveryErrorWords = (e) => e?.message || 'x'; export const fetchCheckoutRecoveryPeople = () => new Promise(() => {}); export const fetchCheckoutRecoverySummary = () => new Promise(() => {}); export const setCheckoutRecoveryEnabled = async () => ({});",
    },
  });
  svc = await buildHarness(`export * from "../../services/checkoutRecoveryService.js";`, {
    name: "issue4928-recovery-svc",
    stubs: {
      "lib/supabase": "export const supabase = { rpc: async (name, params) => { globalThis.__cr_calls.push({ name, params }); return globalThis.__cr_answer; } };",
    },
  });
  globalThis.__cr_calls = calls;
  Object.defineProperty(globalThis, "__cr_answer", { get: () => answer, configurable: true });
});

const SUMMARY_ROW = {
  eventId: "e1", eventTitle: "Rooftop Supper · Night 4", brandId: "b1", brandName: "Harmattan Club", country: "NG",
  leftCheckout: 6, hasEmail: 5, paidLater: 2, boughtAfterReminder: 2, recoveredMinor: 10550000, currency: "NGN",
  traffic: "mingla_ad",
};

describe("#4928 CR-1 route, menu and access", () => {
  it("is in the Money menu right after Payments, with a registered icon", () => {
    const money = NAV_GROUPS.find((g) => g.label === "Money");
    const ids = money.items.map((i) => i.id);
    assert.equal(ids[ids.indexOf("business-payments") + 1], "checkout-recovery");
    const item = money.items.find((i) => i.id === "checkout-recovery");
    assert.equal(item.label, "Checkout recovery");
    assert.equal(item.icon, "ShoppingCart");
    const sidebar = readSrc("components/layout/Sidebar.jsx");
    assert.equal((sidebar.match(/\bShoppingCart,/g) || []).length, 2, "imported and in the icon map");
  });
  it("opens at #/checkout-recovery and is staff only (admin_console)", () => {
    const app = readSrc("App.jsx");
    assert.match(app, /"checkout-recovery": CheckoutRecoveryPage/);
    assert.match(app, /import \{ CheckoutRecoveryPage \} from "\.\/pages\/CheckoutRecoveryPage"/);
    assert.equal(areaForPage("checkout-recovery"), AREA.ADMIN_CONSOLE);
  });
});

describe("#4928 CR-2 stats and table", () => {
  it("draws the five stats with the design's words; recovered never sums currencies", () => {
    const html = h.stats({ stats: { leftCheckout: 12, couldBeEmailed: 9, boughtAfterReminder: 3, unsubscribed: 1,
      recovered: [{ currency: "NGN", minor: 13715000 }, { currency: "USD", minor: 31000 }] } });
    for (const w of ["Left checkout", "Could be emailed", "Bought after a reminder", "Recovered", "Unsubscribed"]) assert.match(html, new RegExp(w));
    assert.match(html, />12</);
    assert.match(html, /₦137,150 · \$310/);
    assert.equal(h.M.recoveredWords([]), "—");
  });
  it("draws the table with the design's columns and traffic words", () => {
    const html = h.table({ rows: [SUMMARY_ROW, { ...SUMMARY_ROW, eventId: "e2", traffic: "host_ad", recoveredMinor: 0 },
      { ...SUMMARY_ROW, eventId: "e3", traffic: "none" }], flagOn: true });
    for (const c of ["Host · event", "Left checkout", "Has email", "Paid later", "Recovered", "Traffic"]) assert.match(html, new RegExp(c));
    assert.match(html, /Harmattan Club/);
    assert.match(html, /Rooftop Supper · Night 4/);
    assert.match(html, /₦105,500/);
    assert.match(html, /₦0/);
    assert.match(html, /Mingla ad/);
    assert.match(html, /Host&#x27;s own|Host's own/);
    assert.match(html, /No ad/);
    assert.equal((html.match(/data-recovery-row=/g) || []).length, 3);
  });
  it("says so when nobody left, and that the switch is off when it is", () => {
    assert.match(h.table({ rows: [], flagOn: true }), /Nobody left checkout in this period\./);
    assert.doesNotMatch(h.table({ rows: [], flagOn: true }), /is off/);
    assert.match(h.table({ rows: [], flagOn: false }), /Checkout recovery is off, so nothing new is being saved\./);
  });
});

describe("#4928 CR-3 people list without contact", () => {
  const data = { event: { id: "e1", title: "Rooftop Supper", brandName: "Harmattan Club" }, rows: [
    { id: "p1", name: "Ken Example", cartLines: [{ label: "VIP seat", qty: 1 }], totalMinor: 4725000, currency: "NGN",
      step: "details", status: "reminded", outcome: "waiting", traffic: "mingla_ad", leftAt: new Date().toISOString(),
      workCard: { id: "c1", number: 812, open: true }, reachableBy: ["email", "sms"] },
    { id: "p2", name: null, cartLines: [{ label: "General", qty: 2 }], totalMinor: 3165000, currency: "NGN",
      step: "payment", status: "waiting", outcome: "recovered", traffic: "none", leftAt: new Date().toISOString(), workCard: null },
  ] };
  it("shows names, carts, where they stopped, outcome and the Work card link", () => {
    const html = h.people({ data });
    assert.match(html, /Ken Example/);
    assert.match(html, /Name not given/);
    assert.match(html, /1 × VIP seat · ₦47,250/);
    assert.match(html, /at Your details/);
    assert.match(html, /at Payment/);
    assert.match(html, /Waiting/);
    assert.match(html, /Recovered/);
    assert.match(html, /Reminded/);
    assert.match(html, /href="#\/work-board\?card=c1"/);
    assert.match(html, /Open Work card 812/);
  });
  it("draws no email, phone or WhatsApp link, and says where the phone is", () => {
    const html = h.people({ data });
    assert.doesNotMatch(html, /@|wa\.me|\+234|tel:|mailto:/);
    assert.match(html, /no email or phone/);
    assert.match(h.people({ data: { rows: [] } }), /Nobody from this event is on the list any more\./);
  });
  it("the page source never reads a contact key", () => {
    const src = readSrc("pages/CheckoutRecoveryPage.jsx");
    assert.doesNotMatch(src, /\.(email|phone|phone_e164|phoneE164|contact)\b/);
  });
});

describe("#4928 CR-4 the switch", () => {
  it("draws on and off with what each means", () => {
    const on = h.sw({ on: true });
    assert.match(on, /role="switch"/);
    assert.match(on, /aria-checked="true"/);
    assert.match(on, /On: checkouts save as people type/);
    const off = h.sw({ on: false });
    assert.match(off, /aria-checked="false"/);
    assert.match(off, /Off: nothing new is saved/);
  });
  it("asks before turning on or off", () => {
    assert.equal(h.M.switchQuestion(true).confirm, "Turn on");
    assert.match(h.M.switchQuestion(true).body, /Counsel/);
    assert.equal(h.M.switchQuestion(false).confirm, "Turn off");
  });
});

describe("#4928 CR-5 the service", () => {
  it("asks the summary for the chosen period, host and country", async () => {
    calls.length = 0;
    answer = { data: { stats: {}, rows: [] }, error: null };
    const now = new Date("2026-12-17T12:00:00Z");
    await svc.fetchCheckoutRecoverySummary({ days: 30, brandId: "b1", country: "NG" }, now);
    assert.deepEqual(calls[0], { name: "admin_unfinished_checkouts_summary",
      params: { p_from: "2026-11-17T12:00:00.000Z", p_to: null, p_brand_id: "b1", p_country: "NG" } });
    await svc.fetchCheckoutRecoverySummary({}, now);
    assert.deepEqual(calls[1].params, { p_from: "2026-12-10T12:00:00.000Z", p_to: null, p_brand_id: null, p_country: null });
  });
  it("asks one event's people and sends the switch with its reason", async () => {
    calls.length = 0;
    answer = { data: { rows: [] }, error: null };
    await svc.fetchCheckoutRecoveryPeople("e1");
    await svc.setCheckoutRecoveryEnabled(true, "Counsel signed off");
    assert.deepEqual(calls, [
      { name: "admin_unfinished_checkouts_people", params: { p_event_id: "e1" } },
      { name: "admin_checkout_recovery_set_enabled", params: { p_on: true, p_reason: "Counsel signed off" } },
    ]);
  });
  it("throws a refusal with its code (never an empty answer), and has words for each", async () => {
    answer = { data: null, error: { code: "42501", message: "not_authorized" } };
    await assert.rejects(() => svc.fetchCheckoutRecoveryPeople("e1"), (e) => e.code === "42501");
    answer = { data: null, error: null };
    await assert.rejects(() => svc.fetchCheckoutRecoverySummary({}), (e) => e.code === "empty");
    assert.equal(svc.checkoutRecoveryErrorWords({ code: "42501", message: "not_authorized" }), "Only Mingla admins can open checkout recovery.");
    assert.equal(svc.checkoutRecoveryErrorWords({ code: "P0001", message: "reason_required" }), "Add a reason first.");
    assert.match(svc.checkoutRecoveryErrorWords({ code: "22023", message: "invalid_request" }), /filters/);
    assert.match(svc.checkoutRecoveryErrorWords({ code: "P0002", message: "not_found" }), /gone/);
    assert.match(svc.checkoutRecoveryErrorWords({ message: "Failed to fetch" }), /offline/);
  });
});
