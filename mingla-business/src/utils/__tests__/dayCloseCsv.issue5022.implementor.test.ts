/**
 * Issue #5022: the day's export lists what refunds did.
 *
 *  1. One row for each refund movement: its day and time, its words, its sign.
 *  2. New columns at the end; the old ones keep their names, order and sums.
 *  3. A server that sends no refund movements gives the file it always gave.
 *
 * FAILS ON REVERT: each test names the rule it holds.
 */
jest.mock("../../services/supabase", () => ({ supabase: { functions: { invoke: jest.fn() }, from: jest.fn() } }));
jest.mock("../guestCsvExport", () => ({ exportCsvText: jest.fn(async () => ({ method: "downloaded" })) }));

import { mapDayExport } from "../../services/venueDayCloseService";
import { serializeDayCloseCsv } from "../dayCloseCsv";

const ADA = { userId: "u1", kind: "person", name: "Ada" };
const payment = (over: Record<string, unknown> = {}) => ({
  paymentId: "p1", reference: "D80FA9C3", paidAtLocal: "2026-12-27 20:00", check: "Table 3", method: "scan_card", amountMinor: 900,
  serviceChargeMinor: 0, tipMinor: 100, guestFeeMinor: 0, refundedMinor: 1000, refundStatus: "returned", takenBy: ADA, server: ADA,
  paidAfterCancel: false, late: false, ...over,
});
const move = (kind: string, method: string, sign: 1 | -1, at: string, over: Record<string, unknown> = {}) => ({
  paymentId: "p1", reference: "D80FA9C3", atLocal: at, check: "Table 3", kind, method, amountMinor: sign * 900, tipMinor: sign * 100, by: ADA, late: false, ...over,
});
const day = (over: Record<string, unknown>) =>
  mapDayExport({ venueName: "Harmattan Club", businessDate: "2026-12-27", currency: "USD", rows: [payment()], ...over });
const table = (over: Record<string, unknown>): string[][] =>
  serializeDayCloseCsv(day(over)).split("\r\n").filter((l) => l !== "").map((l) => l.split(","));

const OLD = "Paid at,Reference,Check,Payment type,Currency,Amount,Service charge,Tip,Guest-paid fee,Refunded,Taken by,Served by,Late (after close),Paid after cancel";
const NEW = ["Refund time", "Refund", "Refund reference", "Refund check", "Refund type", "Refund currency", "Refund amount", "Refund tip", "Refund by", "Refund late (after close)"];
const PAID = "2026-12-27 20:00,D80FA9C3,Table 3,Scan to pay - card,USD,9.00,0.00,1.00,0.00,10.00,Ada,Ada,No,No";
const FAILED_THEN_CASH = [
  move("refund", "scan_card", -1, "2026-12-27 21:00"),
  move("failed", "scan_card", 1, "2026-12-27 21:05"),
  move("given_back", "cash", -1, "2026-12-27 21:10", { late: true }),
];

test("a server without refund movements: the same file, byte for byte", () => {
  expect(serializeDayCloseCsv(day({}))).toBe(`${OLD}\r\n${PAID}\r\n`);
});

test("the refund, its failure and the money given back are rows of their own, dated and signed", () => {
  const rows = table({ refundRows: FAILED_THEN_CASH }).slice(2).map((r) => r.slice(14));
  expect(rows).toEqual([
    ["2026-12-27 21:00", "Refund sent", "D80FA9C3", "Table 3", "Scan to pay - card", "USD", "-9.00", "-1.00", "Ada", "No"],
    ["2026-12-27 21:05", "Refund didn't go through", "D80FA9C3", "Table 3", "Scan to pay - card", "USD", "9.00", "1.00", "Ada", "No"],
    ["2026-12-27 21:10", "Refunded", "D80FA9C3", "Table 3", "Cash", "USD", "-9.00", "-1.00", "Ada", "Yes"],
  ]);
});

test("new columns come last; the old columns and the payment rows are as they were", () => {
  const rows = table({ refundRows: FAILED_THEN_CASH });
  expect(rows[0].slice(0, 14).join(",")).toBe(OLD);
  expect(rows[0].slice(14)).toEqual(NEW);
  expect(rows[1].slice(0, 14).join(",")).toBe(PAID);
  expect(rows.every((r) => r.length === 24)).toBe(true);
});

test("adding up any column counts nothing twice", () => {
  const rows = table({ refundRows: FAILED_THEN_CASH }).slice(1);
  const sum = (name: string): number => {
    const at = [...OLD.split(","), ...NEW].indexOf(name);
    return rows.reduce((total, r) => total + Number(r[at] === "" ? 0 : r[at]), 0);
  };
  expect([sum("Amount"), sum("Tip"), sum("Refunded"), sum("Refund amount"), sum("Refund tip")]).toEqual([9, 1, 10, -9, -1]);
  // A refund row is never taken for a payment, nor a payment for a refund.
  expect(rows.map((r) => [r.slice(0, 14).every((c) => c === ""), r.slice(14).every((c) => c === "")]))
    .toEqual([[false, true], [true, false], [true, false], [true, false]]);
});

test.each([
  ["refund", "cash", "Refunded"], ["refund", "own_machine", "Refunded"], ["refund", "tap", "Refund sent"], ["retried", "scan_card", "Refund sent"],
  ["paid_late", "scan_card", "Refunded"], ["paid_after", "scan_card", "Card refund also went through"], ["something_new", "scan_card", "Other"],
])("a %s by %s says %s", (kind, method, said) => {
  expect(table({ refundRows: [move(kind, method, -1, "2026-12-27 21:00")] })[2][15]).toBe(said);
});

test("a day with no refunds keeps the same columns; a refund of an earlier day's payment still shows", () => {
  expect(table({ refundRows: [] }).map((r) => r.length)).toEqual([24, 24]);
  expect(table({ rows: [], refundRows: [FAILED_THEN_CASH[1]] })[1][20]).toBe("9.00");
});

test("a check name can't run as a formula, and minus amounts stay numbers", () => {
  const csv = serializeDayCloseCsv(day({ refundRows: [move("refund", "cash", -1, "2026-12-27 21:00", { check: "=1+1" })] }));
  expect(csv).toContain(",\"'=1+1\",Cash,USD,-9.00,-1.00,Ada,No\r\n");
});
