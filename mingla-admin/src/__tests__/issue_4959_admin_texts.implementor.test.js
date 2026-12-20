// Issue #4959 — Admin texts on the Email screen (spec §5, §7 SC-1, SC-9..SC-12, SC-14, SC-15).
//
//   T-A1  the meter's segment maths matches the provider encoder on the shared case table (SC-9): 160 GSM-7
//         characters is 1 text, 161 is 2, "€" counts 2, an emoji switches to 70 / 67.
//   T-A2  meter states and words, the longest footer, "Mingla:" first, tokens, links, cost words.
//   T-A3  the ticks: the count tick (Everyone or > 1,000), the cost tick ($25+ or 2+ texts), one label, what the
//         server receives for text and for Both (SC-10).
//   T-A4  count lines per channel, the reason order, what blocks review.
//   T-A5  a text draft round-trips (any teammate can save one, SC-11); an email draft is stored exactly as before.
//   T-A6  the screen: Email / Text / Both switch, Text hides Subject and shows "Sends as", Both shows both editors
//         (SC-1); the send button is locked for non-admins (SC-11); one viewport (data-fit-view, panes scroll, SC-14);
//         every new button keeps its label on one line (SC-15).
//   T-A7  rendered: a text row in the Emails list (sent / held / failed) and a text's page (failed reasons, by
//         country, Not confirmed) (SC-12).
//
// Run: node --test src/__tests__/issue_4959_admin_texts.implementor.test.js
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { workspacePackagesPlugin } from "./_workspacePackagesPlugin.mjs";
import {
  LINK_FOOTER,
  STOP_FOOTER,
  addBrand,
  computeSegments,
  costLine,
  countLine,
  formatMinor,
  longLinks,
  longestFooter,
  sanitizeGsm7,
  startsWithBrand,
  TEXT_REASON_LABELS,
  textBlocker,
  textConfirmFields,
  textErrorMessage,
  textListCount,
  textExportRows,
  textListLine,
  textMeter,
  textTicks,
  unfixableChars,
  unsupportedTokens,
} from "../lib/textMessage.js";
import { composerStateFromDraft, draftPayload } from "../lib/emailDrafts.js";
import { filterTemplates, templateDraft } from "../lib/emailTemplatePane.js";
import { clearSendKey, sendKeyFor, sendKeySlot } from "../lib/textSendKey.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, "..");
const REPO = path.resolve(SRC, "..", "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

describe("#4959 T-A1 the meter counts like the provider (SC-9)", () => {
  it("matches every case in the shared #4273 segment table", () => {
    const table = JSON.parse(fs.readFileSync(path.join(REPO, "supabase/functions/__tests__/fixtures/issue4273_sms_segment_cases.json"), "utf8"));
    assert.ok(table.cases.length >= 40);
    for (const row of table.cases) {
      const body = row.parts.map(([text, times]) => text.repeat(times)).join("");
      assert.equal(computeSegments(body), row.segments, row.id);
    }
  });
  it("160 GSM characters is 1 text, 161 is 2, a euro sign counts 2, an emoji switches to 70 / 67", () => {
    assert.equal(computeSegments("a".repeat(160)), 1);
    assert.equal(computeSegments("a".repeat(161)), 2);
    assert.equal(computeSegments("€".repeat(80)), 1);
    assert.equal(computeSegments("€".repeat(81)), 2);
    assert.equal(computeSegments("a".repeat(69) + "😀"), 2);
    assert.equal(computeSegments("a".repeat(70) + "é"), 1, "é is GSM-7");
    assert.equal(computeSegments("a".repeat(70) + "ç"), 2, "ç forces UCS-2: 71 > 70");
  });
});

describe("#4959 T-A2 the text editor's words", () => {
  it("the meter: ok, then amber at 2–3 texts, red above 3", () => {
    const one = textMeter("Mingla: hi", ["termii"]);
    assert.equal(one.state, "ok");
    assert.match(one.label, /^\d+\/160 · 1 text$/);
    const two = textMeter("Mingla: " + "a".repeat(140), ["termii"]);
    assert.equal(two.state, "warn");
    assert.equal(two.note, "2 texts each · cost doubles");
    assert.match(two.label, /\/306 · 2 texts$/);
    const four = textMeter("Mingla: " + "a".repeat(450), ["termii"]);
    assert.equal(four.state, "block");
    assert.equal(four.note, "Too long: 3 texts max");
    const uni = textMeter("Mingla: 😀", ["termii"]);
    assert.equal(uni.encoding, "ucs2");
    assert.match(uni.label, /\/70 · 1 text$/);
  });
  it("{first_name} counts as 10 characters and the longest footer among reached countries is counted", () => {
    const named = textMeter("Mingla: {first_name}", ["toll_free"]);
    const plain = textMeter("Mingla: xxxxxxxxxx", ["toll_free"]);
    assert.equal(named.length, plain.length);
    assert.equal(longestFooter(["toll_free"]), STOP_FOOTER);
    assert.equal(longestFooter(["toll_free", "termii"]), LINK_FOOTER);
    assert.equal(longestFooter([]), LINK_FOOTER, "no estimate yet: the longer footer");
    assert.ok(LINK_FOOTER.length > STOP_FOOTER.length);
  });
  it("brand first, only {first_name}, the GSM fix, long links, money in its own currency", () => {
    assert.equal(startsWithBrand("  Mingla: hi"), true);
    assert.equal(addBrand("hi there"), "Mingla: hi there");
    assert.equal(addBrand("Mingla: hi"), "Mingla: hi");
    assert.deepEqual(unsupportedTokens("Mingla: {first_name} {city} {city}"), ["{city}"]);
    assert.equal(sanitizeGsm7("“Hi” — it’s…"), '"Hi" - it\'s...');
    assert.deepEqual(unfixableChars("Mingla: “ok” 😀"), ["😀"]);
    assert.deepEqual(longLinks("Mingla: see https://usemingla.com/e/lagos/rooftop-night-special-2027 now").map((l) => l.length), [56]);
    assert.equal(formatMinor("NGN", 701000), "₦7,010");
    assert.equal(formatMinor("USD", 118), "$1.18");
    assert.equal(costLine({ subtotals: [{ currency: "NGN", minor: 701000 }, { currency: "USD", minor: 118 }] }), "About ₦7,010 + $1.18");
  });
});

describe("#4959 T-A3 the review ticks (SC-10)", () => {
  const base = { can_text: 1402, max_segments: 1, cost: { usd_minor: 607, currencies: ["NGN", "USD"] }, count_tick: false, cost_tick: false };
  it("no tick under $25, one text each, not Everyone and 1,000 or fewer", () => {
    assert.equal(textTicks({ ...base, can_text: 900 }).needed, false);
  });
  it("the count tick, the cost tick, or both in one sentence", () => {
    assert.equal(textTicks({ ...base, count_tick: true }).label, "I checked the count: send 1,402 texts.");
    assert.equal(textTicks({ ...base, cost_tick: true, cost: { usd_minor: 2500, currencies: ["USD"] } }).label, "I checked the cost: about $25.00.");
    assert.equal(textTicks({ ...base, cost: { usd_minor: 9900, currencies: ["USD"] } }).cost, false, "the server's cost_tick decides; the screen never guesses");
    assert.equal(textTicks({ ...base, max_segments: 2 }).cost, true, "2 texts each needs the cost tick");
    assert.equal(textTicks({ ...base, count_tick: true, cost_tick: true, cost: { usd_minor: 3000, currencies: ["USD"] } }).label, "I checked: send 1,402 texts, about $30.00.");
  });
  it("what create_campaign receives: the text count (confirmedTextCount for Both) and the reviewed cost", () => {
    const est = { ...base, count_tick: true, cost_tick: true };
    assert.deepEqual(textConfirmFields(est, true, "text"), { confirmedCount: 1402, confirmedCostUsdMinor: 607, confirmedCurrencies: ["NGN", "USD"] });
    assert.deepEqual(textConfirmFields(est, true, "both"), { confirmedTextCount: 1402, confirmedCostUsdMinor: 607, confirmedCurrencies: ["NGN", "USD"] });
    assert.deepEqual(textConfirmFields(est, false, "text"), {});
  });
});

describe("#4959 T-A4 counts, reasons and blockers", () => {
  it("the count line per channel", () => {
    const text = { can_text: 1402, left_out: 318, held: 26 };
    assert.deepEqual(countLine("text", { text }), { main: "1,402 can be texted", extra: "318 left out", held: "26 held" });
    assert.deepEqual(countLine("text", { text: { can_text: 0, left_out: 9, held: 0 } }), { main: "0 can be texted", extra: "everyone is left out", held: null });
    assert.equal(countLine("both", { email: { will_receive: 461, matched: 515 }, text }).main, "461 emails · 1,402 texts");
    assert.equal(countLine("email", { email: { will_receive: 461, matched: 515 } }).extra, "54 left out");
  });
  it("the reasons in the server's order", () => {
    assert.deepEqual(TEXT_REASON_LABELS.map(([key]) => key), ["no_phone", "number_wrong", "no_consent", "opted_out", "internal", "country_off", "goal_reached", "duplicate", "has_email"]);
    assert.deepEqual(TEXT_REASON_LABELS.slice(0, 8).map(([, label]) => label), ["No phone number", "Number looks wrong", "Didn't agree to marketing", "Opted out of texts", "Staff and test", "Country not switched on", "Reached the goal", "Same number twice"]);
  });
  it("what blocks review, in order", () => {
    const ok = { can_text: 5, by_country: [{ route: "termii" }] };
    assert.equal(textBlocker("", ok), "Add the text");
    assert.equal(textBlocker("Hi", ok), "Texts start with “Mingla:” so people know who it's from.");
    assert.equal(textBlocker("Mingla: {city}", ok), "Texts can only use the first name. Remove the other codes.");
    assert.equal(textBlocker("Mingla: " + "a".repeat(460), ok), "Too long: 3 texts max");
    assert.equal(textBlocker("Mingla: hi", null, { estimateError: new Error("cost_unavailable:sms_rate_book_missing") }), "Prices couldn't load. Try again in a minute.");
    assert.equal(textBlocker("Mingla: hi", { can_text: 0 }), "Nobody in this audience can be texted.");
    assert.equal(textBlocker("Mingla: hi", ok), null);
    assert.equal(textErrorMessage(new Error("text_admin_only")), "Only full admins send texts. Save it and mark it Ready for review.");
  });
});

describe("#4959 T-A5 drafts keep the channel and the text (SC-11)", () => {
  it("a text draft round-trips; an email draft is stored as before", () => {
    const payload = draftPayload({ subject: "", documentValue: [], selection: { type: "people", filter: { track: "explorers" } }, chips: [], fromKey: "mingla", status: "draft", channel: "text", textBody: "Mingla: hi {first_name}" });
    assert.equal(payload.audience.channel, "text");
    assert.equal(payload.audience.text_body, "Mingla: hi {first_name}");
    const state = composerStateFromDraft(payload);
    assert.equal(state.channel, "text");
    assert.equal(state.textBody, "Mingla: hi {first_name}");
    const email = draftPayload({ subject: "s", documentValue: [], selection: null, chips: [], fromKey: "mingla", status: "draft" });
    assert.deepEqual(email.audience, { audienceMode: "none", from_key: "mingla" });
    assert.equal(composerStateFromDraft(email).channel, "email");
  });
});

describe("#4959 T-A6 the screen (SC-1, SC-11, SC-14, SC-15)", () => {
  const composer = read("components/email/EmailComposer.jsx");
  const page = read("pages/EmailPage.jsx");
  const sw = read("components/email/ChannelSwitch.jsx");
  it("Email / Text / Both is a radiogroup with arrow keys; Text hides Subject and shows Sends as; Both shows both editors", () => {
    assert.match(sw, /role="radiogroup"/);
    assert.match(sw, /ArrowRight/);
    assert.match(sw, /\{ id: "email", label: "Email"[\s\S]+\{ id: "text", label: "Text"[\s\S]+\{ id: "both", label: "Both"/);
    assert.match(composer, /\{usesEmail && \(\s*<div className="relative min-w-\[160px\] flex-1">\s*<label htmlFor="email-subject"/);
    assert.match(composer, /\{usesText && <SendsAsChip/);
    assert.match(composer, /\{channel === "both" && \(\s*<div className="grid gap-4 lg:grid-cols-\[minmax\(0,1\.4fr\)_minmax\(300px,1fr\)\]">[\s\S]+\{emailEditor\}[\s\S]+\{textEditor\}/);
    assert.match(composer, /const usesText = channel !== "email";/);
  });
  it("the count line is the server's text_estimate, and create_campaign carries the channel", () => {
    assert.match(composer, /action: "text_estimate"/);
    assert.match(composer, /summaryOverride=\{usesText \? \(\s*<TextCountLine/);
    assert.match(composer, /action: "create_campaign",\s*channel,/);
  });
  it("non-admins can save a text draft but the send is locked, client and server side", () => {
    assert.match(composer, /const textLockedForMe = usesText && !isAdmin;/);
    assert.match(composer, /disabled=\{\(usesEmail && !providerConfigured\) \|\| sending \|\| textLockedForMe\}/);
    assert.match(composer, /title=\{textLockedForMe \? "Only full admins send texts" : undefined\}/);
    assert.match(composer, /if \(!isAdmin\) return "Only full admins send texts\. Save it and mark it Ready for review\.";/);
  });
  it("one viewport: the page is a fixed screen at 1024×600 and up; panes scroll inside", () => {
    assert.match(page, /const query = "\(min-width: 1024px\) and \(min-height: 600px\)";/);
    assert.match(page, /data-fit-view=\{fits \? "" : undefined\}/);
    assert.match(composer, /min-h-0 flex-1 overflow-y-auto p-4" data-email-body-pane/);
    assert.match(read("components/email/campaigns/EmailsListView.jsx"), /min-h-0 flex-1 overflow-y-auto" data-emails-list-body/);
    assert.match(page, /min-h-0 flex-1 overflow-y-auto" data-unsubscribes-table/);
    // the global rule that makes a data-fit-view page one screen (Work and Messages use it too)
    assert.match(read("globals.css"), /\[data-workspace-view\]:has\(\[data-fit-view\]\) \{[\s\S]*?overflow: hidden;/);
  });
  it("every new button keeps its label on one line", () => {
    const files = ["components/email/ChannelSwitch.jsx", "components/email/SendsAsChip.jsx", "components/email/TextEditor.jsx", "components/email/TextPreview.jsx", "components/email/TextReachPopover.jsx", "components/email/campaigns/TextDetailPage.jsx"];
    for (const file of files) {
      const src = read(file);
      for (const m of src.matchAll(/<button\b[^>]*className=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
        const cls = m[1] || m[2];
        const iconOnly = /grid h-7 w-7|grid h-\[22px\]/.test(cls);
        assert.ok(iconOnly || /whitespace-nowrap/.test(cls), `${file}: a button can wrap: ${cls.slice(0, 80)}`);
      }
    }
    assert.match(read("components/ui/Button.jsx"), /inline-flex max-w-full items-center justify-center overflow-hidden whitespace-nowrap/);
  });
});

let h;
before(async () => {
  const esbuild = await import("esbuild");
  const fake = {
    name: "fake-supabase",
    setup(build) {
      build.onResolve({ filter: /lib\/supabase(\.js)?$/ }, () => ({ path: "fake-supabase", namespace: "fake" }));
      build.onLoad({ filter: /.*/, namespace: "fake" }, () => ({
        loader: "js",
        contents: `
export const supabase = { rpc: () => Promise.resolve({ data: null, error: null }), from: () => ({ select: () => Promise.resolve({ data: [], error: null }) }), auth: { getSession: () => Promise.resolve({ data: { session: null } }), refreshSession: () => Promise.resolve({}), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } };
export const SESSION_EXPIRED_MESSAGE = "Your session expired.";
export const SUPABASE_URL = "https://fake.test"; export const SUPABASE_ANON_KEY = "fake";
export async function invokeWithRefresh() { return { data: null, error: null }; }
`,
      }));
    },
  };
  const contents = `
import { renderToStaticMarkup } from "react-dom/server";
import { EmailsListBody } from "../components/email/campaigns/EmailsListView.jsx";
import { TextDetailBody } from "../components/email/campaigns/TextDetailPage.jsx";
import { EmailBodyEditor } from "../components/email/EmailBodyEditor.jsx";
import { ToastProvider } from "../context/ToastContext.jsx";
export function list(props) { return renderToStaticMarkup(<EmailsListBody now={Date.parse("2026-12-19T12:00:00Z")} onFilter={() => {}} onQuery={() => {}} onRetry={() => {}} onOpen={() => {}} onWrite={() => {}} onPage={() => {}} {...props} />); }
export function detail(props) { return renderToStaticMarkup(<TextDetailBody onBack={() => {}} onRetry={() => {}} {...props} />); }
export function editor(props) { return renderToStaticMarkup(<ToastProvider><EmailBodyEditor value={[]} onChange={() => {}} tokens={[]} emptyDocument={() => []} {...props} /></ToastProvider>); }
`;
  const out = await esbuild.build({
    stdin: { contents, resolveDir: HERE, sourcefile: "issue4959.harness.jsx", loader: "jsx" },
    bundle: true, write: false, platform: "node", format: "esm", jsx: "automatic", logLevel: "silent",
    plugins: [fake, workspacePackagesPlugin],
    loader: { ".js": "jsx", ".png": "dataurl", ".svg": "dataurl", ".css": "empty" },
    banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
  });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "issue4959-texts-")), "harness.mjs");
  fs.writeFileSync(file, out.outputFiles[0].text);
  h = await import(pathToFileURL(file).href);
});

const decode = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

describe("#4959 T-A7 the Emails list and a text's page (SC-12)", () => {
  const textRow = {
    id: "49590000-0000-4000-a000-0000000000e9", channel: "text", subject: "Mingla: Lagos this weekend, rooftops and more", preheader: null,
    state: "sending", state_label: "Sending", audience: { mode: "everyone" }, recipient_type: "bulk", matched: 1720, will_receive: 1402,
    accepted: 1376, failed: 9, text_max_segments: 1, started_at: "2026-12-19T09:00:00Z",
    text_counts: { total: 1402, sent: 1376, delivered: 902, held: 26, failed: 9, countries: ["NG", "GB"] },
  };
  it("a text row: the text tile, its line and sent / held / failed", () => {
    assert.equal(textListLine(textRow), "Text · 1 text each · Nigeria, UK");
    assert.deepEqual(textListCount(textRow), { big: "1,376", words: "sent", small: "/ 1,402 · 26 held · 9 failed" });
    const html = decode(h.list({ status: "ready", rows: [textRow], counts: { all: 1, scheduled: 0, sending: 1, sent: 0, attention: 0, cancelled: 0 }, total: 1, isAdmin: true, channel: "text" }));
    assert.match(html, /data-text-tile/);
    assert.match(html, /Text · 1 text each · Nigeria, UK/);
    assert.match(html, /1,376<\/b> sent/);
    assert.match(html, /26 held · 9 failed/);
    assert.match(html, /aria-pressed="true"[^>]*>Text</);
    assert.match(html, /Search subject or text/);
  });
  it("a text's page: delivered, Not confirmed, held, failed reasons, by country, cost per currency", () => {
    const detail = {
      campaign: { id: textRow.id, state: "sending", state_label: "Sending", text_body: "Mingla: Lagos this weekend {first_name}", text_max_segments: 1, created_at: "2026-12-19T09:00:00Z", by_name: "Ari" },
      delivery: {
        sent: 1376, delivered: 902, not_confirmed: 474, held: 26, held_until: "2026-12-20T07:00:00.000Z", failed: 9, opted_out_after: 3,
        failed_reasons: [{ reason: "invalid_recipient", count: 5 }, { reason: "provider_unavailable", count: 2 }, { reason: "outcome_unknown", count: 2 }],
        by_country: [{ country: "NG", sent: 1355, delivered: 881, failed: 9, held: 26 }, { country: "GB", sent: 21, delivered: 21, failed: 0, held: 0 }],
        cost_actual: [{ currency: "NGN", minor: 688000 }, { currency: "USD", minor: 118 }],
      },
      partner: { id: "49590000-0000-4000-a000-0000000000ea", channel: "email" },
    };
    const html = decode(h.detail({ status: "ready", detail }));
    assert.match(html, /Not confirmed<\/span><b[^>]*>474/);
    assert.match(html, /Delivered<\/span><b[^>]*>902/);
    assert.match(html, /Held \(Nigeria: from 08:00 Lagos\)/);
    assert.match(html, /Number not reachable<\/span><b[^>]*>5/);
    assert.match(html, /Provider didn't answer/);
    assert.match(html, /Nigeria<\/td><td[^>]*>1,355/);
    assert.match(html, /₦6,880 \+ \$1\.18/);
    assert.match(html, /Also sent as email →/);
    assert.match(html, /Mingla: Lagos this weekend Maya\n\nStop: usemingla\.com\/u\/•••••/);
    assert.match(decode(h.detail({ status: "error", error: new Error("email_admin_only") })), /Only admins see sent texts\./);
  });
});

describe("#4959 rework: layout, idempotency, Send test, Export, Templates", () => {
  const composer = read("components/email/EmailComposer.jsx");
  const page = read("pages/EmailPage.jsx");
  it("D1: row 2 is one line from 1280; From is a chip whose popover holds the whole FromSelect (Replies go to inside it)", () => {
    assert.match(composer, /px-4 py-2\.5 xl:flex-nowrap" data-email-row2/);
    assert.match(composer, /id="email-from-chip"/);
    assert.match(composer, /className=\{fromOpen \? "absolute left-0 top-full[^"]*" : "hidden"\}>\s*<FromSelect/);
    assert.doesNotMatch(read("components/email/FromSelect.jsx"), /#4959 rework/, "FromSelect.jsx is untouched");
  });
  it("D2: header buttons never shrink; the draft status line hides below 1440", () => {
    assert.match(page, /id="email-header-actions" className="flex shrink-0 items-center justify-end whitespace-nowrap \[&_button\]:shrink-0"/);
    assert.match(composer, /\$\{headerSlot \? "hidden min-\[1440px\]:block" : ""\}/);
    assert.equal((composer.match(/<Button className="shrink-0" variant="secondary" size="sm"/g) || []).length, 3);
    assert.match(page, /\[&_\[data-page-header=inline\]_h1\]:text-\[28px\]/, "the 28px title");
  });
  it("D5: one key per reviewed send goes to create_campaign", () => {
    assert.match(composer, /setSendKey\(sendKeyFor\(sessionStore\(\), draft\?\.id, sendKeyMessage\(\), \(\) => crypto\.randomUUID\(\)\)\);\s*setReviewOpen\(true\);/);
    assert.match(composer, /clearSendKey\(sessionStore\(\), draft\?\.id, sendKeyMessage\(\)\);/);
    assert.match(composer, /channel,\s*clientKey: sendKey,/);
  });
  it("D7: the Emails filter row stays on one line from 1280; the Text filter has its own empty state", () => {
    const listSrc = read("components/email/campaigns/EmailsListView.jsx");
    assert.match(listSrc, /xl:flex-nowrap" data-emails-filter-row/);
    const html = h.list({ status: "ready", rows: [], counts: { all: 0, scheduled: 0, sending: 0, sent: 0, attention: 0, cancelled: 0 }, total: 0, isAdmin: true, channel: "text" });
    assert.match(html, /No texts yet/);
    assert.match(html, /Write a text/);
  });
  it("+N filters: the first chip shows, the rest collapse", () => {
    const row = read("components/email/AudienceRow.jsx");
    assert.match(row, /\+\{items\.length\} \{items\.length === 1 \? "filter" : "filters"\}/);
    assert.match(row, /const \[first, \.\.\.rest\] = all;/);
  });
  it("Templates: two panes; search and channel filter; Use opens Write on the right channel", () => {
    const list = [{ id: "1", name: "B text", channel: "text", body: "Mingla: hi" }, { id: "2", name: "A email", subject: "Hello", body: "x", body_document: { version: 1, blocks: [{ type: "rich_text", html: "<p>x</p>" }] } }];
    assert.deepEqual(filterTemplates(list).map((t) => t.id), ["2", "1"]);
    assert.deepEqual(filterTemplates(list, { channel: "text" }).map((t) => t.id), ["1"]);
    assert.deepEqual(filterTemplates(list, { query: "hello" }).map((t) => t.id), ["2"]);
    assert.equal(templateDraft(list[0]).audience.channel, "text");
    assert.equal(templateDraft(list[0]).audience.text_body, "Mingla: hi");
    assert.equal(templateDraft(list[1]).document.length, 1);
    assert.match(page, /\{activeSubTab === "templates" && \(\s*<TemplatesPane/);
  });
  it("Export counts and Send test on a text's page", () => {
    const rows = textExportRows({ campaign: { matched_count: 10 }, delivery: { sent: 8, delivered: 5, not_confirmed: 3, held: 1, failed: 1, opted_out_after: 0, failed_reasons: [{ reason: "route_not_set_up", count: 1 }], by_country: [{ country: "NG", sent: 8, delivered: 5, failed: 1, held: 1 }], cost_actual: [{ currency: "NGN", minor: 4000 }] } });
    assert.deepEqual(rows.slice(0, 4), [{ measure: "Matched", count: 10 }, { measure: "Sent", count: 8 }, { measure: "Delivered", count: 5 }, { measure: "Not confirmed", count: 3 }]);
    assert.ok(rows.some((r) => r.measure === "Failed: Network refused (route not set up)" && r.count === 1));
    assert.ok(rows.some((r) => r.measure === "Nigeria: held" && r.count === 1));
    const detailSrc = read("components/email/campaigns/TextDetailPage.jsx");
    assert.match(detailSrc, /action: "text_send_test", campaignId \}/, "no phone number is ever sent from the screen");
    assert.match(detailSrc, /\{isAdmin && <Button variant="secondary" size="sm" onClick=\{onSendTest\}/);
  });
});

describe("#4959 retest item 3: the send key survives a reload, per draft and message, and clears after a create", () => {
  const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };
  it("a reload and resubmit of the same message reuses the key; another message or draft gets its own; a create clears it", () => {
    const session = store();
    let n = 0;
    const make = () => `00000000-0000-4000-8000-00000000000${++n}`;
    const msg = { channel: "text", textBody: "Mingla: hi", audience: { mode: "everyone" } };
    const first = sendKeyFor(session, "draft-1", msg, make);
    // The page reloads: a new composer reads the same tab's sessionStorage.
    assert.equal(sendKeyFor(session, "draft-1", { ...msg }, make), first);
    assert.notEqual(sendKeyFor(session, "draft-1", { ...msg, textBody: "Mingla: other" }, make), first, "a changed message never reuses the key");
    assert.notEqual(sendKeyFor(session, "draft-2", msg, make), first, "another draft never reuses it");
    assert.ok(sendKeySlot("draft-1", msg).startsWith("mingla_admin_text_send_key:draft-1:"));
    clearSendKey(session, "draft-1", msg);
    assert.notEqual(sendKeyFor(session, "draft-1", msg, make), first, "after a successful create the next send is new");
    const broken = { getItem: () => { throw new Error("no storage"); }, setItem: () => { throw new Error("no storage"); } };
    assert.match(sendKeyFor(broken, null, msg, make), /^0{8}-/, "no storage still gives a key");
  });
});

describe("#4959 retest items 1, 4, 5 (layout)", () => {
  it("1: the tabs never shrink or scroll; header labels collapse to icons with tooltips below 1280, whole when shown", () => {
    const page = read("pages/EmailPage.jsx");
    const composer = read("components/email/EmailComposer.jsx");
    assert.match(page, /<div className="shrink-0 \[&_\.admin-control-scroll\]:overflow-visible" data-email-tabs>\{tabs\}<\/div>/);
    assert.doesNotMatch(page, /min-w-0 shrink \[&_nav\]:min-w-0/);
    for (const label of ["Drafts", "Ready for review"]) assert.match(composer, new RegExp(`title="${label}" aria-label=`));
    assert.equal((composer.match(/<span className=\{headerSlot \? "hidden min-\[1280px\]:inline" : ""\}>/g) || []).length, 3, "three labels hide whole below 1280, never cut");
  });
  it("4: the count line keeps one line; the words truncate with the full sentence as the tooltip; (why) stays whole", () => {
    const row = read("components/email/AudienceRow.jsx");
    const text = read("components/email/TextReachPopover.jsx");
    assert.match(row, /min-\[1280px\]:flex-nowrap \[&>\*:not\(\[data-audience-summary\]\)\]:shrink-0" data-audience-row/);
    assert.match(row, /<span className="min-w-0 truncate" title=\{`\$\{fmt\(state\.willReceive\)\} will receive · \$\{fmt\(state\.leftOut\)\} left out`\}>/);
    assert.match(text, /<span className="min-w-0 truncate" title=\{\[line\.main, line\.extra, line\.held\]/);
    assert.match(text, /className="shrink-0 whitespace-nowrap text-\[var\(--color-text-primary\)\] underline">\(why\)/);
  });
  it("5: the toolbar never scrolls sideways; every insert tool is also in the More menu", () => {
    const html = h.editor({ imageUpload: () => {}, onPickBlogPost: () => {} });
    assert.doesNotMatch(html, /overflow-x-auto/);
    const menu = html.slice(html.indexOf("data-email-more-tools"));
    for (const tool of ["Add image", "Add GIF", "Add divider", "Add blog post"]) assert.match(menu, new RegExp(`title="${tool}"`), tool);
  });
});
