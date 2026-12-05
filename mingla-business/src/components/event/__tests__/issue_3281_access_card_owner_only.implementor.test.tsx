/**
 * issue #3281 — the "Eligible buyers" card tells a brand admin plainly that only
 * the brand owner manages it. Production 2026-12-05: a brand admin editing a
 * Harmattan Club experience saw "We couldn't load who can buy this ticket" with
 * a "Try again" that could never work, because `biz_event_ticket_checkout_access_get`
 * refuses anyone below brand_owner (#2101). The server rule stays; the card now
 * shows an owner-only line on FORBIDDEN and keeps the retry for real failures.
 */
import React from "react";
import { describe, expect, jest, test } from "@jest/globals";

type AccessStub = {
  loading: boolean;
  error: unknown;
  data: undefined;
  refetch: () => void;
  addSelf: { isPending: boolean; mutate: () => void };
  addUsername: { isPending: boolean; mutate: () => void };
  removeMember: { isPending: boolean; mutate: () => void };
  setMode: { isPending: boolean; mutate: () => void };
};

let accessStub: AccessStub;

jest.mock("../../../hooks/useEventTicketCheckoutAccess", () => ({
  useEventTicketCheckoutAccess: () => accessStub,
}));
jest.mock("../../../hooks/useUnsavedChangesGuard", () => ({
  useUnsavedChangesGuard: () => undefined,
}));
jest.mock("../../../services/supabase", () => ({ supabase: {} }));
jest.mock("../../ui/Button", () => ({
  Button: (props: { testID?: string; label: string }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("Button", props),
}));
jest.mock("../../ui/Input", () => ({ Input: (): null => null }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { EventTicketCheckoutAccessCard } = require("../EventTicketCheckoutAccessCard.tsx") as typeof import("../EventTicketCheckoutAccessCard");

const idle = { isPending: false, mutate: () => undefined };

function stubWithError(error: unknown): AccessStub {
  return {
    loading: false,
    error,
    data: undefined,
    refetch: () => undefined,
    addSelf: idle,
    addUsername: idle,
    removeMember: idle,
    setMode: idle,
  };
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const renderer = require("react-test-renderer") as {
  act: (run: () => void) => void;
  create: (node: React.ReactElement) => { toJSON: () => unknown };
};

/** The rendered tree as JSON text: copy and testIDs both appear in it. */
function render(): string {
  let tree: { toJSON: () => unknown } | null = null;
  renderer.act(() => {
    tree = renderer.create(<EventTicketCheckoutAccessCard eventId="evt-3281" testID="card" />);
  });
  return JSON.stringify((tree as unknown as { toJSON: () => unknown }).toJSON());
}

describe("#3281 Eligible buyers card for a brand admin", () => {
  test("FORBIDDEN on load shows the owner-only line and no retry", () => {
    accessStub = stubWithError(new Error("FORBIDDEN"));
    const out = render();
    expect(out).toContain('"card-owner-only"');
    expect(out).toContain("Only the brand owner can see and change who may buy this ticket.");
    expect(out).not.toContain("couldn");
    expect(out).not.toContain('"card-retry"');
  });

  test("any other load failure keeps the error and its Try again", () => {
    accessStub = stubWithError(new Error("network down"));
    const out = render();
    expect(out).toContain("couldn");
    expect(out).toContain('"card-retry"');
    expect(out).not.toContain('"card-owner-only"');
  });

  test("the owner read does not retry a FORBIDDEN answer", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("node:fs") as typeof import("node:fs");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("node:path") as typeof import("node:path");
    const hook = fs.readFileSync(
      path.join(__dirname, "../../../hooks/useEventTicketCheckoutAccess.ts"),
      "utf8",
    );
    expect(hook).toContain(
      'eventTicketCheckoutAccessErrorCode(error) !== "FORBIDDEN" && failureCount < 3',
    );
  });
});
