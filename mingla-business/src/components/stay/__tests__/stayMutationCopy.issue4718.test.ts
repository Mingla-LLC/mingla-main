/**
 * #4718 — what the Room / Place editor says when a save is refused. Only a
 * real transport failure may mention the connection; every refusal the server
 * names gets its own sentence. Runs in the REQUIRED host jest suite.
 */
const mockInvoke = jest.fn();
jest.mock("../../../services/supabase", () => ({
  supabase: { functions: { invoke: mockInvoke } },
}));

import { manageStayInventory } from "../../../services/stayInventoryService";
import { stayMutationCopy } from "../stayMutationCopy";

const copy = (message: string): string => stayMutationCopy(new Error(message));
const CONNECTION = /connection/i;

describe("#4718 refusal copy", () => {
  it.each([
    ["stay_value_out_of_range:description", "The description is too long. Keep it to 5,000 characters."],
    ["stay_value_out_of_range:name", "The name is too long. Keep it to 120 characters."],
    ["stay_value_out_of_range:fee_label", "The fee name is too long. Keep it to 80 characters."],
    ["stay_value_out_of_range:unit_name", "A room name is too long. Keep each to 120 characters."],
    ["stay_value_out_of_range:quantity", "Use a number between 1 and 10,000 for how many you have."],
    ["stay_value_out_of_range:capacity", "Use a number between 1 and 100,000 for capacity."],
    ["stay_value_out_of_range:max_guests", "Use a number between 1 and 1,000 for guests per booking."],
  ])("names the field for %s", (code, expected) => {
    expect(copy(code)).toBe(expected);
  });

  it("explains an out-of-range value with no known field", () => {
    expect(copy("stay_value_out_of_range")).toMatch(/outside what a Room or Place allows/);
    expect(copy("stay_value_out_of_range:mystery")).toMatch(/outside what a Room or Place allows/);
  });

  it.each([
    "stay_text_unsupported_characters",
    "stay_unit_quantity_exceeded",
    "stay_named_unit_not_allowed",
    "stay_units_require_archive",
    "stay_invalid_bulk_request",
    "request_too_large",
    "stay_venue_not_approved",
    "stay_authoring_disabled",
    "stay_media_set_changed",
    "stay_media_object_invalid",
    "stay_idempotency_conflict",
  ])("gives %s its own sentence, never the connection", (code) => {
    const text = copy(code);
    expect(text).not.toMatch(CONNECTION);
    expect(text).not.toMatch(/didn’t save on our side/);
  });

  it("keeps the shipped copy for codes that already had it (regression)", () => {
    expect(copy("stay_version_conflict")).toBe("This Stay changed elsewhere. Reload before trying again.");
    expect(copy("forbidden")).toBe("Your staff permission does not allow this change.");
    expect(copy("currency_mismatch")).toBe("The price must use this brand’s currency.");
    expect(copy("paid_currency_not_ready")).toBe("Connect a bank or choose the brand’s draft currency first.");
    expect(copy("stay_currency_required")).toBe("Connect a bank or choose the brand’s draft currency first.");
    expect(copy("stay_inventory_has_bookings")).toMatch(/upcoming bookings/);
    expect(copy("stay_room_count_below_bookings")).toMatch(/already booked/);
    expect(copy("stay_publish_incomplete")).toMatch(/^Publish the Stay first/);
  });

  it("does not let an earlier rule shadow a later code", () => {
    expect(copy("stay_unit_quantity_exceeded")).toMatch(/more room names than rooms/);
    expect(copy("stay_units_require_archive")).toMatch(/Remove the named rooms first/);
  });

  it("never blames the connection when the server answered", () => {
    for (const code of ["internal_error", "stay_some_new_code", "invalid_json"]) {
      const text = stayMutationCopy(new Error(code), { keptOnDevice: true });
      expect(text).not.toMatch(CONNECTION);
      expect(text).toMatch(/kept on this device/);
    }
  });

  it("blames the connection only for a transport failure", () => {
    expect(copy("Failed to send a request to the Edge Function")).toMatch(CONNECTION);
    expect(stayMutationCopy("not an error")).toMatch(CONNECTION);
  });

  it("promises a kept draft only where the editor keeps one", () => {
    // Status changes, availability and photo removal keep no draft.
    for (const message of [
      "internal_error",
      "unauthorized",
      "Failed to send a request to the Edge Function",
    ]) {
      expect(copy(message)).not.toMatch(/kept on this device/);
      expect(stayMutationCopy(new Error(message), { keptOnDevice: true })).toMatch(
        /What you typed is kept on this device\./,
      );
    }
  });

  it("gives every code manage-stay-inventory can return a sentence of its own", () => {
    // Read from the edge function itself, so a code added there without
    // copy here fails this test instead of reaching a host as a shrug.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("fs") as typeof import("fs");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("path") as typeof import("path");
    const source = fs.readFileSync(
      path.join(__dirname, "../../../../../supabase/functions/manage-stay-inventory/index.ts"),
      "utf8",
    );
    const list = source.slice(
      source.indexOf("const known = ["),
      source.indexOf("].find((code) => raw.includes(code))"),
    );
    const codes = [...list.matchAll(/^\s+"([a-z0-9_]+)",$/gm)].map((match) => match[1]);
    expect(codes.length).toBeGreaterThan(40);
    const generic = copy("stay_some_new_code");
    for (const code of [...codes, "stay_value_out_of_range", "stay_text_unsupported_characters"]) {
      const text = copy(code);
      expect({ code, generic: text === generic }).toEqual({ code, generic: false });
      expect({ code, connection: CONNECTION.test(text) }).toEqual({ code, connection: false });
    }
  });
});

describe("#4718 the service carries the refused field", () => {
  beforeEach(() => mockInvoke.mockReset());

  const refuse = (body: unknown) =>
    mockInvoke.mockResolvedValue({
      data: null,
      error: {
        message: "Edge Function returned a non-2xx status code",
        context: {
          json: () =>
            body instanceof Error ? Promise.reject(body) : Promise.resolve(body),
        },
      },
    });

  const failure = async (): Promise<string> => {
    try {
      await manageStayInventory({ action: "get", venueId: "venue-1" });
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error("expected a refusal");
  };

  it("joins code and field", async () => {
    refuse({ code: "stay_value_out_of_range", field: "description" });
    expect(await failure()).toBe("stay_value_out_of_range:description");
  });

  it("keeps the bare code when there is no field, or the field is not a plain name", async () => {
    refuse({ code: "stay_value_out_of_range" });
    expect(await failure()).toBe("stay_value_out_of_range");
    refuse({ code: "stay_value_out_of_range", field: "desc<script>" });
    expect(await failure()).toBe("stay_value_out_of_range");
    refuse({ code: "stay_value_out_of_range", field: 7 });
    expect(await failure()).toBe("stay_value_out_of_range");
  });

  it("falls back to the raw message when the body cannot be read", async () => {
    refuse(new SyntaxError("Unexpected token"));
    expect(await failure()).toBe("Edge Function returned a non-2xx status code");
  });
});
