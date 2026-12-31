// MINGLA-INVARIANT: I-4931-DISPUTE-OPENS-MESSAGE-MINGLA | issue #4931 | Every host dispute alert, row or push, opens that dispute's conversation with Mingla.
/**
 * #4931 — every Host push in the plan's table opens its exact item, and a
 * missing id never dead-ends. A tap switches brand first, or says plainly why
 * it cannot.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

jest.mock("../../store/currentBrandStore", () => ({
  useCurrentBrandStore: { getState: () => ({ currentBrandId: "99999999-9999-4999-8999-999999999999" }) },
}));
jest.mock("../supabase", () => ({ supabase: {} }));
jest.mock("../mixpanelService", () => ({ mixpanelService: { track: jest.fn() } }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));

import { buttonFor } from "../../components/notifications/hostActions";
import { openPushData, PUSH_NOTICES, type PushOpenDeps } from "../pushOpen";
import { OUTSIDE_BRANDS, resolvePushOpen } from "../pushTargets";

const id = (n: number): string => `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`;
const BRAND = id(1);
const EVENT = id(2);
const ORDER = id(3);
const VENUE = id(4);
const CONV = id(5);
const MSG = id(6);
const ITEM = id(7);
const CURRENT = "99999999-9999-4999-8999-999999999999";
const ME = id(8);

const rows: [string, Record<string, unknown>, string][] = [
  ["business.order_paid", { eventId: EVENT, orderId: ORDER }, `/event/${EVENT}/orders/${ORDER}`],
  ["business.refund_processed", { eventId: EVENT, orderId: ORDER }, `/event/${EVENT}/orders/${ORDER}`],
  ["business.event_sold_out", { eventId: EVENT }, `/event/${EVENT}`],
  ["business.free_ticket_claimed", { eventId: EVENT, orderId: ORDER }, `/event/${EVENT}/guests/order-${ORDER}`],
  ["business.free_ticket_claimed", { eventId: EVENT, guestId: `door-${ITEM}` }, `/event/${EVENT}/guests/door-${ITEM}`],
  ["business.rsvp_new", { eventId: EVENT, rsvp_id: ITEM }, `/rsvp/${EVENT}/guests?guest=${ITEM}`],
  ["business.rsvp_approval_requested", { eventId: EVENT, guestId: ITEM }, `/rsvp/${EVENT}/guests?guest=${ITEM}`],
  ["business.installment_failed", { eventId: EVENT, orderId: ORDER }, `/trip/${EVENT}/money?order=${ORDER}`],
  ["business.payout_paid", { brandId: BRAND, releaseId: ITEM, payoutId: "po_1" }, `/brand/${BRAND}/payments/${ITEM}`],
  // The conversation with Mingla about it: Stripe's id, Paystack's number, and the link each alert carries.
  ["business.dispute_opened", { brandId: BRAND, disputeId: "dp_1", deepLink: "mingla-business://payments" }, "/support/dispute/dp_1"],
  ["business.dispute_action_needed", { brandId: BRAND, disputeId: "7001", deepLink: "mingla-business://payments" }, "/support/dispute/7001"],
  ["business.dispute_due_soon", { disputeId: "dp_1", deepLink: `mingla-business://brand/${BRAND}/payments` }, "/support/dispute/dp_1"],
  ["business.dispute_won", { disputeId: "dp_1", deepLink: `mingla-business://brand/${BRAND}/payments` }, "/support/dispute/dp_1"],
  ["business.dispute_lost", { disputeId: "7001", deepLink: `mingla-business://brand/${BRAND}/payments` }, "/support/dispute/7001"],
  ["business.discount_limit_80", { brandId: BRAND, discountId: ITEM }, `/brand/${BRAND}/discounts?focus=${ITEM}`],
  ["business.claim_decision", { brandId: BRAND, deepLink: `mingla-business://brand/${BRAND}/listing?venue=${VENUE}` }, `/brand/${BRAND}/listing?venue=${VENUE}`],
  ["business.brand_guest_message", { conversationId: CONV, messageId: MSG }, `/messages/${CONV}?focusMessageId=${MSG}`],
  ["business.brand_group_message", { conversationId: CONV, messageId: MSG }, `/messages/${CONV}?focusMessageId=${MSG}`],
  ["business.brand_enquiry_message", { enquiryId: ITEM, messageId: MSG }, `/messages/enquiry/${ITEM}?focusMessageId=${MSG}`],
  ["business.team_message", { threadId: ITEM, messageId: MSG }, `/team?thread=${ITEM}&focusMessageId=${MSG}`],
  ["business.team_mention", { deepLink: `mingla-business://team/mention/${ITEM}` }, `/team?tab=mentions&mention=${ITEM}`],
  ["business.venue_order_placed", { venueId: VENUE, orderId: ORDER }, `/venue/${VENUE}?module=orders&item=${ORDER}`],
  ["business.venue_order_unacknowledged", { venueId: VENUE, venueOrderId: ORDER }, `/venue/${VENUE}?module=orders&item=${ORDER}`],
  ["business.venue_order_ready", { venueId: VENUE, saleId: ITEM }, `/venue/${VENUE}/till?checks=1&check=${ITEM}`],
  ["business.stay_request_received", { venueId: VENUE, stay_group_id: ITEM }, `/venue/${VENUE}?module=requests&item=${ITEM}`],
  ["business.door_tap_not_completed", { eventId: EVENT, saleId: ITEM }, `/event/${EVENT}/door/${ITEM}`],
  ["business.gig.interest", { brandId: BRAND, gig_id: ITEM }, `/brand/${BRAND}/creators/${ITEM}/interest`],
  ["business.gig.script_ready", { brandId: BRAND, contract_id: ITEM }, `/brand/${BRAND}/creators/contract/${ITEM}`],
  ["business.local.review_posted", { brandId: BRAND, creatorId: ITEM }, `/brand/${BRAND}/creators/profile/${ITEM}`],
  ["business.referral.sale", { brandId: BRAND }, `/brand/${BRAND}/referrals`],
  // #5022: every loyalty message, from its ids or from its link alone.
  ["business.loyalty_question", { brandId: BRAND, cardId: ITEM }, `/brand/${BRAND}/loyalty`],
  ["business.loyalty_stopped_for_refusals", { deepLink: `mingla-business://brand/${BRAND}/loyalty` }, `/brand/${BRAND}/loyalty`],
  ["business.loyalty_brand_delete_waits", { brand_id: BRAND }, `/brand/${BRAND}/loyalty`],
  ["business.brand_invite_pending", { invitationId: ITEM }, `/pending-brand-invite?invitationId=${ITEM}`],
  ["business.new_review", { venueId: VENUE }, `/venue/${VENUE}?module=reviews`],
  ["business.partner_transfer_completed", {}, "/partner/earnings"],
  ["business.door_duty", { eventId: EVENT, eventKind: "event", deepLink: `mingla-business://event/${EVENT}` }, `/event/${EVENT}/scanner`],
  ["business.door_duty", { eventId: EVENT, eventKind: "rsvp" }, `/rsvp/${EVENT}/scanner`],
];

describe("resolvePushOpen", () => {
  test.each(rows)("%s with its ids opens the item", (type, data, target) => {
    expect(resolvePushOpen({ type, ...data }).target).toBe(target);
  });

  test.each(rows)("%s with no ids still opens somewhere", (type) => {
    const target = resolvePushOpen({ type }).target;
    expect(target.startsWith("/")).toBe(true);
    expect(target).not.toMatch(/undefined|null/);
  });

  test.each(rows)("%s ignores ids that are not ids", (type) => {
    const junk = Object.fromEntries(
      ["brandId", "eventId", "orderId", "venueId", "conversationId", "releaseId", "discountId"].map((key) => [key, "../x?y=1"]),
    );
    expect(resolvePushOpen({ type, ...junk }).target).not.toContain("..");
  });

  // I-4931-DISPUTE-OPENS-MESSAGE-MINGLA (#4931): Every host dispute alert, row or push, opens that dispute's conversation with Mingla.
  test("a dispute with no id, or one that is not an id, opens Message Mingla and switches no brand", () => {
    for (const disputeId of [undefined, "", "../x", 7]) {
      const plan = resolvePushOpen({ type: "business.dispute_opened", brandId: BRAND, disputeId } as never);
      expect(plan.target).toBe("/account/support?tab=support&mode=person");
      expect(plan.needsBrand).toBe(false);
    }
  });

  test("old link shapes keep working, including the new creator and referral links", () => {
    expect(resolvePushOpen({ deepLink: `mingla-business://brand/${BRAND}/referrals` }).target).toBe(`/brand/${BRAND}/referrals`);
    expect(resolvePushOpen({ deepLink: `mingla-business://brand/${BRAND}/creators/contract/${ITEM}` }).target).toBe(`/brand/${BRAND}/creators/contract/${ITEM}`);
    expect(resolvePushOpen({ deepLink: `mingla-business://brand/${BRAND}/loyalty` }).target).toBe(`/brand/${BRAND}/loyalty`);
    expect(resolvePushOpen({ deepLink: `mingla-business://support/${ITEM}` }).target).toBe(`/support/${ITEM}`);
  });

  test("in the bell, a loyalty row's button opens the loyalty page (#5022)", () => {
    const row = { id: ITEM, type: "business.loyalty_question", brand_id: BRAND, data: { brandId: BRAND }, deep_link: `mingla-business://brand/${BRAND}/loyalty` };
    expect(buttonFor(row as never)).toBe("Open loyalty");
  });

  test("an item push asks for that item to be checked first", () => {
    expect(resolvePushOpen({ type: "business.order_paid", eventId: EVENT, orderId: ORDER }).check).toEqual({ table: "events", id: EVENT });
    expect(resolvePushOpen({ type: "business.new_review", venueId: VENUE }).check).toEqual({ table: "venue_listings", id: VENUE });
  });
});

// Every place an Admin push or a custom alert can open (the server's destination list).
const PLACES: [string, string, string][] = [
  ["home", "mingla-business://(tabs)/home", "/(tabs)/home"],
  ["create_event", "mingla-business://event/create", "/event/create"],
  ["payments", `mingla-business://brand/${BRAND}/payments`, `/brand/${BRAND}/payments`],
  ["website", `mingla-business://brand/${BRAND}/website`, `/brand/${BRAND}/website`],
  ["discounts", `mingla-business://brand/${BRAND}/discounts`, `/brand/${BRAND}/discounts`],
  ["followers", "mingla-business://(tabs)/marketing/people", "/(tabs)/marketing/people"],
  ["community", "mingla-business://community", "/account/support"],
];

describe.each(["business.custom_alert", "business.mingla_update"])("%s opens each place it can name", (type) => {
  test.each(PLACES)("%s", async (_name, deepLink, target) => {
    const log: string[] = [];
    const outcome = await openPushData(
      { type, notificationId: ITEM, recipientId: ME, deepLink },
      {
        brandStoreReady: async () => undefined,
        currentBrandId: () => CURRENT,
        currentUserId: async () => ME,
        recipient: async () => "mine",
        readItem: async () => ({ found: true, brandId: BRAND }),
        isOnBrand: async () => true,
        switchBrand: (brand) => log.push(`switch ${brand}`),
        closeOnTop: () => undefined,
        push: (to) => log.push(to),
        notice: (title) => log.push(title),
      },
    );
    expect(outcome).toBe("opened");
    // A brand's own page is opened as that brand; the others leave the brand alone.
    expect(log).toEqual(deepLink.includes("://brand/") ? [`switch ${BRAND}`, target] : [target]);
  });
});

describe("openPushData", () => {
  let log: string[];
  let deps: PushOpenDeps;
  beforeEach(() => {
    log = [];
    deps = {
      brandStoreReady: async () => { log.push("ready"); },
      currentBrandId: () => CURRENT,
      currentUserId: async () => ME,
      recipient: async () => "mine",
      readItem: async () => ({ found: true, brandId: BRAND }),
      isOnBrand: async () => true,
      switchBrand: (brand) => log.push(`switch ${brand}`),
      closeOnTop: () => log.push("close"),
      push: (target) => log.push(`push ${target}`),
      notice: (title) => log.push(`notice ${title}`),
    };
  });
  const paid = { type: "business.order_paid", brandId: BRAND, eventId: EVENT, orderId: ORDER, notificationId: ITEM };

  test("switches brand, closes what is on top, then opens", async () => {
    await expect(openPushData(paid, deps)).resolves.toBe("opened");
    expect(log).toEqual(["ready", `switch ${BRAND}`, "close", `push /event/${EVENT}/orders/${ORDER}`]);
  });

  test("finds the brand from the item when the push names none", async () => {
    await openPushData({ ...paid, brandId: undefined }, deps);
    expect(log).toContain(`switch ${BRAND}`);
  });

  test("a marketing tab belongs to a brand; Home and Account do not", () => {
    const at = (deepLink: string) => resolvePushOpen({ type: "x", deepLink });
    expect(at("mingla-business://account").needsBrand).toBe(false);
    expect(OUTSIDE_BRANDS.test("/(tabs)/home")).toBe(true);
    expect(OUTSIDE_BRANDS.test("/(tabs)/marketing/campaigns/1")).toBe(false);
  });

  test("not on that brand's team: a plain message, never the item", async () => {
    deps.isOnBrand = async () => false;
    await expect(openPushData(paid, deps)).resolves.toBe("not_on_team");
    expect(log).toEqual(["ready", "close", "push /(tabs)/home", `notice ${PUSH_NOTICES.notOnTeam[0]}`]);
  });

  test("floor staff still reach their venue's till", async () => {
    deps.isOnBrand = async () => false;
    await expect(openPushData({ type: "business.venue_order_ready", brandId: BRAND, venueId: VENUE }, deps)).resolves.toBe("opened");
  });

  test("door staff reach the scanner of their event, and nothing else of it", async () => {
    deps.isOnBrand = async () => false;
    await expect(openPushData({ type: "business.door_duty", brandId: BRAND, eventId: EVENT }, deps)).resolves.toBe("opened");
    expect(log.at(-1)).toBe(`push /event/${EVENT}/scanner`);
    await expect(openPushData({ ...paid, deepLink: undefined }, deps)).resolves.toBe("not_on_team");
  });

  test("a deleted item gets a plain message and Home", async () => {
    deps.readItem = async () => ({ found: false, brandId: null });
    await expect(openPushData(paid, deps)).resolves.toBe("missing");
    expect(log).toContain(`notice ${PUSH_NOTICES.missing[0]}`);
  });

  test("a read that fails does not block the tap", async () => {
    deps.readItem = async () => null;
    deps.isOnBrand = async () => null;
    await expect(openPushData(paid, deps)).resolves.toBe("opened");
  });

  test("a push naming another person opens nothing, whatever the inbox says", async () => {
    await expect(openPushData({ ...paid, recipientId: id(9) }, deps)).resolves.toBe("other_person");
    expect(log).toEqual(["ready", `notice ${PUSH_NOTICES.otherPerson[0]}`]);
    await expect(openPushData({ ...paid, recipientId: ME }, deps)).resolves.toBe("opened");
  });

  test("someone else's push opens nothing", async () => {
    deps.recipient = async () => "other";
    await expect(openPushData(paid, deps)).resolves.toBe("other_person");
    expect(log).toEqual(["ready", `notice ${PUSH_NOTICES.otherPerson[0]}`]);
  });
});
