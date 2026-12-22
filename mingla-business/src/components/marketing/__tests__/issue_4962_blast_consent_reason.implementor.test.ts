/**
 * #4962 — the Blast lists say why someone can't be marketed to, from the send's
 * own verdict (issue_4273_decided_people.consent_reason), and the brand list
 * reads the server roster instead of computing consent from orders and
 * unsubscribes.
 */
const rpc = jest.fn();
const from = jest.fn();
jest.mock("../../../services/supabase", () => ({ supabase: { rpc, from } }));

import { buyerRowConsentLine } from "../BuyerRow";
import { toConsentReason } from "../../../services/marketing/marketingAudienceService";
import { getEventRoster } from "../../../services/marketing/eventRosterService";
import { resolveBrandBuyers } from "../../../services/marketing/brandRosterService";
import type { BuyerConsentSummary, BuyerRowData } from "../../../types/marketing";

const BRAND = "49620000-0000-4000-8000-000000000010";

const row = (consent: Partial<BuyerConsentSummary>): BuyerRowData => ({
  contact_key: "k", display_name: "Ada", masked_email: null, raw_email: null, masked_phone: null, raw_phone: null,
  order_count: 1, total_spend_minor: 0, total_spend_currency: "USD", last_event_id: null, last_event_name: null,
  last_purchase_at: null,
  consent: { email_marketing_ok: false, sms_marketing_ok: false, unsubscribed_brand_scope: false, unsubscribed_global_scope: false, ...consent },
});

describe("#4962 buyerRowConsentLine reads the server's reason", () => {
  test("ok lines are unchanged", () => {
    expect(buyerRowConsentLine(row({ email_marketing_ok: true, sms_marketing_ok: true, email_reason: "ok", sms_reason: "ok" })))
      .toEqual({ text: "marketing OK · SMS OK", tone: "ok" });
    expect(buyerRowConsentLine(row({ email_marketing_ok: true, email_reason: "ok", sms_reason: "no_contact" })))
      .toEqual({ text: "marketing OK", tone: "ok" });
  });
  test("withheld says they said no to marketing", () => {
    expect(buyerRowConsentLine(row({ email_reason: "withheld", sms_reason: "no_contact" })))
      .toEqual({ text: "said no to marketing", tone: "muted" });
  });
  test("no usable contact says so", () => {
    expect(buyerRowConsentLine(row({ email_reason: "no_contact", sms_reason: "no_contact" })))
      .toEqual({ text: "no email or phone", tone: "muted" });
  });
  test("#4972 a suppressed address says it can't receive email", () => {
    expect(buyerRowConsentLine(row({ email_reason: "undeliverable", sms_reason: "no_contact" })))
      .toEqual({ text: "can't receive email", tone: "muted" });
  });
  test("#4972 the service keeps the undeliverable reason", () => {
    expect(toConsentReason("undeliverable")).toBe("undeliverable");
    expect(toConsentReason("complaint")).toBeUndefined();
  });
  test("unsubscribed lines are unchanged", () => {
    expect(buyerRowConsentLine(row({ unsubscribed_brand_scope: true, email_reason: "unsubscribed" })))
      .toEqual({ text: "unsubscribed", tone: "muted" });
    expect(buyerRowConsentLine(row({ unsubscribed_global_scope: true, email_reason: "unsubscribed" })))
      .toEqual({ text: "unsubscribed (all brands)", tone: "muted" });
  });
  test("being added and duplicate review still win; no reason keeps the old fallback", () => {
    expect(buyerRowConsentLine(row({ being_added: true, email_reason: "withheld" })).text)
      .toBe("Adding to your Book · ready in a few minutes");
    expect(buyerRowConsentLine(row({ pending_review: true, email_reason: "no_contact" })).text)
      .toBe("waiting on a duplicate check");
    expect(buyerRowConsentLine(row({})).text).toBe("transactional only");
  });
});

describe("#4962 the lists carry the reasons", () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  test("brand Blasts list: one server roster, reach counted from its verdict, no client consent math", async () => {
    rpc.mockResolvedValueOnce({
      data: { rows: [
        { key: "bo@example.test", name: "Bo", email: "bo@example.test", phone: "+12025550444", orderCount: 2,
          totalSpendMinor: 4000, currency: "USD", lastAt: "2026-12-18T00:00:00Z", lastEventId: "e1",
          lastEventName: "Harmattan Night", emailOk: true, smsOk: true, emailReason: "ok", smsReason: "ok" },
        { key: "wil@example.test", name: "Wil", email: "wil@example.test", phone: null, orderCount: 1,
          totalSpendMinor: 1000, currency: "USD", lastAt: "2026-12-16T00:00:00Z", lastEventId: "e1",
          lastEventName: "Harmattan Night", emailOk: false, smsOk: false, emailReason: "withheld", smsReason: "no_contact" },
        { key: "uma@example.test", name: "Uma", email: "uma@example.test", phone: null, orderCount: 1,
          totalSpendMinor: 1000, currency: "USD", lastAt: "2026-12-15T00:00:00Z", lastEventId: "e1",
          lastEventName: "Harmattan Night", emailOk: false, smsOk: false, emailReason: "unsubscribed", smsReason: "no_contact" },
      ] },
      error: null,
    });
    const result = await resolveBrandBuyers(BRAND);
    expect(rpc).toHaveBeenCalledWith("biz_marketing_brand_roster_v1", { p_brand_id: BRAND });
    expect(from).not.toHaveBeenCalled();
    expect(result.reach).toEqual({ total: 3, reachable_email: 1, reachable_sms: 1 });
    expect(result.rows.map((r) => buyerRowConsentLine(r).text)).toEqual([
      "marketing OK · SMS OK", "said no to marketing", "unsubscribed",
    ]);
    expect(result.rows[0]).toMatchObject({ order_count: 2, total_spend_minor: 4000, last_event_name: "Harmattan Night", masked_email: "bo**@example.test" });
  });

  test("a failed roster read throws (the screen shows its error state)", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "book_blast_forbidden", code: "42501" } });
    await expect(resolveBrandBuyers(BRAND)).rejects.toMatchObject({ code: "42501" });
  });

  test("event roster: withheld is no longer shown as unsubscribed", async () => {
    rpc.mockResolvedValueOnce({
      data: { eventTitle: "Night", rows: [
        { key: "buyer:a", name: "Wil", role: "buyer", email: "wil@example.test", phone: null, orderCount: 1,
          totalSpendMinor: 1000, currency: "USD", lastAt: null, emailOk: false, emailRefused: true, smsOk: false,
          emailReason: "withheld", smsReason: "no_contact" },
      ] },
      error: null,
    });
    const rows = await getEventRoster({ actor_id: BRAND, brand_id: BRAND, event_id: BRAND });
    expect(rows[0].consent).toMatchObject({ unsubscribed_brand_scope: false, email_reason: "withheld", sms_reason: "no_contact" });
    expect(buyerRowConsentLine(rows[0]).text).toBe("said no to marketing");
  });

  test("#4972 event roster: a bounced buyer reads can't receive email, never no email or phone", async () => {
    rpc.mockResolvedValueOnce({
      data: { eventTitle: "Night", rows: [
        { key: "buyer:b", name: "Ann", role: "buyer", email: "ann@example.test", phone: null, orderCount: 1,
          totalSpendMinor: 1000, currency: "USD", lastAt: null, emailOk: false, emailRefused: true, smsOk: false,
          emailReason: "undeliverable", smsReason: "no_contact" },
      ] },
      error: null,
    });
    const rows = await getEventRoster({ actor_id: BRAND, brand_id: BRAND, event_id: BRAND });
    expect(rows[0].consent).toMatchObject({ email_reason: "undeliverable", sms_reason: "no_contact" });
    expect(buyerRowConsentLine(rows[0]).text).toBe("can't receive email");
  });
});
