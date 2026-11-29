/**
 * Issue #3645 (bundle C) — the guest's /pay/door/<code> page, refused at
 * create with 422 `checkout_below_provider_minimum`: the code's total is under
 * the payment provider's minimum, so ticket-checkout-create stops before any
 * provider call.
 *
 * Rendered with the REAL page, the REAL DoorPayCodeError (doorPayCodeCore)
 * and the REAL lazily loaded sentence (TicketProviderMinimumNotice, #3493);
 * only the service calls, consent write and form chrome are mocked. The guest
 * fills the form, ticks the terms and taps Continue; the page must show
 * `doorCodeProviderMinimumCopy` with the server's floor (ask the host for a
 * new code, not charged) — never the generic "Something went wrong" line,
 * and never the cart's "remove the code / add tickets" wording.
 *
 * FAILS ON REVERT: change or drop the page's
 * `error.code === "checkout_below_provider_minimum"` branch and D-1 / D-2 read
 * the generic failure sentence instead.
 */
import React from "react";
import {
  doorCodeProviderMinimumCopy,
} from "@mingla/offering-rendering/ticketProviderMinimum";

// react-test-renderer ships no types in this app.
interface ReactTestInstance {
  type: unknown;
  props: Record<string, any>;
  children: (ReactTestInstance | string)[];
  findAll: (predicate: (node: ReactTestInstance) => boolean) => ReactTestInstance[];
}
interface ReactTestRenderer {
  root: ReactTestInstance;
  unmount: () => void;
}
const renderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => ReactTestRenderer;
  act: (callback: () => void | Promise<void>) => void | Promise<void>;
};
const { act } = renderer;

const mockCreate = jest.fn();

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ code: "K7Q2M9XA" }),
  usePathname: () => "/pay/door/K7Q2M9XA",
}));
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual("react-native");
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});
jest.mock("../../../hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({ isWideDesktop: false, isWeb: true, width: 390, isShort: false }),
}));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/Spinner", () => ({ Spinner: () => null }));
jest.mock("../../ui/GlassCard", () => {
  const { View } = jest.requireActual("react-native");
  return {
    GlassCard: ({ children, testID }: { children: React.ReactNode; testID?: string }) => (
      <View testID={testID}>{children}</View>
    ),
  };
});
// The two text fields: a plain host element the test can type into.
jest.mock("../../ui/Input", () => {
  const { View } = jest.requireActual("react-native");
  return {
    Input: ({
      accessibilityLabel,
      onChangeText,
    }: {
      accessibilityLabel: string;
      onChangeText: (next: string) => void;
    }) => (
      <View
        testID={`input-${accessibilityLabel}`}
        accessibilityLabel={accessibilityLabel}
        onChangeText={onChangeText}
      />
    ),
  };
});
// A valid Nigerian number, as the real field would produce.
jest.mock("../../ui/PhoneField", () => ({
  PhoneField: () => null,
  usePhoneEntry: () => ({
    reset: jest.fn(),
    e164: "+2348012345678",
    countryIso: "NG",
    isEmpty: false,
  }),
}));
jest.mock("../../ui/Button", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    Button: ({ label, onPress, testID }: { label: string; onPress: () => void; testID?: string }) => (
      <Text onPress={onPress} testID={testID}>
        {label}
      </Text>
    ),
  };
});
jest.mock("../../../services/consentService", () => ({
  recordConsent: jest.fn(async () => ({ ok: true })),
}));
jest.mock("../../../services/doorPayCodeService", () => {
  // The REAL error class, so the page's instanceof and fields are the real ones.
  const { DoorPayCodeError } = jest.requireActual("../../../services/doorPayCodeCore");
  return {
    DoorPayCodeError,
    createDoorCodeCheckout: (...args: unknown[]) => mockCreate(...args),
    viewDoorPayCode: jest.fn(async () => ({
      status: "open",
      eventId: "event-1",
      eventDateId: null,
      eventName: "Lagos Late Show",
      eventStartsAt: null,
      venueLabel: null,
      brandName: "Late Show",
      lines: [{ ticketTypeId: "tier-1", name: "Entry", quantity: 1, unitCents: 6000 }],
      subtotalCents: 6000,
      feeCents: 0,
      totalCents: 6000,
      currency: "NGN",
      expiresAt: null,
      provider: "paystack",
      latePayment: null,
    })),
  };
});

// eslint-disable-next-line import/first
import DoorPayGuestPage from "../../../../app/pay/door/[code]";
// eslint-disable-next-line import/first
import { DoorPayCodeError } from "../../../services/doorPayCodeCore";

const FLOOR = { minCents: 10000, currency: "NGN" };

const mounted: ReactTestRenderer[] = [];
afterEach(() => {
  act(() => {
    for (let tree = mounted.pop(); tree; tree = mounted.pop()) tree.unmount();
  });
  mockCreate.mockReset();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const mount = async (): Promise<ReactTestRenderer> => {
  let tree: ReactTestRenderer | null = null;
  await act(async () => {
    tree = renderer.create(<DoorPayGuestPage />);
  });
  await settle();
  mounted.push(tree!);
  return tree!;
};

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const screenText = (tree: ReactTestRenderer): string =>
  tree.root
    .findAll((n) => typeof n.type === "string" && n.type === "Text")
    .map(textOf)
    .join("\n");
const host = (tree: ReactTestRenderer, predicate: (n: ReactTestInstance) => boolean) => {
  const found = tree.root.findAll((n) => typeof n.type === "string" && predicate(n))[0];
  if (found === undefined) throw new Error("element not rendered");
  return found;
};

/** Name, email, terms, then Continue — exactly what the guest does. */
const submit = async (tree: ReactTestRenderer): Promise<void> => {
  await act(async () => {
    host(tree, (n) => n.props.testID === "input-Full name, required").props.onChangeText(
      "Ada Okafor",
    );
  });
  await act(async () => {
    host(tree, (n) => n.props.testID === "input-Email address, required").props.onChangeText(
      "ada@example.com",
    );
  });
  await act(async () => {
    // The terms Pressable (composite: its host View carries no onPress).
    const terms = tree.root.findAll(
      (n) => n.props.accessibilityRole === "checkbox" && typeof n.props.onPress === "function",
    )[0];
    if (terms === undefined) throw new Error("terms checkbox not rendered");
    terms.props.onPress();
  });
  await act(async () => {
    host(tree, (n) => n.props.testID === "door-pay-continue").props.onPress();
  });
  await settle();
};

describe("#3645 door pay page: the code is under the provider's minimum", () => {
  test("D-1 the refusal names the server's floor and says to ask the host", async () => {
    mockCreate.mockRejectedValue(
      // The service attaches the floor to the refusal (doorPayCodeServiceImpl).
      Object.assign(new DoorPayCodeError("checkout_below_provider_minimum", 422), FLOOR),
    );
    const tree = await mount();
    await submit(tree);

    expect(mockCreate).toHaveBeenCalledTimes(1);
    const text = screenText(tree);
    expect(text).toContain(doorCodeProviderMinimumCopy(FLOOR));
    expect(text).toContain("₦100.00");
    expect(text).toContain("Ask the host for a new code.");
    expect(text).toContain("You have not been charged.");
    expect(text).not.toContain("Something went wrong");
    expect(text).not.toContain("Remove the code");
    expect(text).not.toContain("checkout_below_provider_minimum");
  });

  test("D-2 a refusal without a readable floor still gets the door sentence", async () => {
    mockCreate.mockRejectedValue(new DoorPayCodeError("checkout_below_provider_minimum", 422));
    const tree = await mount();
    await submit(tree);

    const text = screenText(tree);
    expect(text).toContain(doorCodeProviderMinimumCopy(undefined));
    expect(text).not.toContain("Something went wrong");
  });

  test("D-3 any other refusal keeps the generic line (the branch is token-keyed)", async () => {
    mockCreate.mockRejectedValue(new DoorPayCodeError("request_failed", 500));
    const tree = await mount();
    await submit(tree);

    const text = screenText(tree);
    expect(text).toContain("Something went wrong starting your payment.");
    expect(text).not.toContain("smallest amount the payment provider");
  });
});
