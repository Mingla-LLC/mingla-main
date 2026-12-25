/* eslint-disable import/first */
// MINGLA-INVARIANT: I-5022-LOYALTY-CODE-ON-DEMAND | issue #5022 | door screens carry only DoorLoyalty, and no page imports loyalty code: it is fetched once a guest is in or the page is idle, and code that can't load leaves the screen as it is.
/**
 * #5022 — the small part every screen carries.
 * FAILS ON REVERT: import a loyalty piece into it or into a page, let a failed
 * load throw or stay failed, or load with nobody in -> red.
 */
import fs from "node:fs";
import path from "node:path";
import React from "react";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
interface Renderer {
  toJSON: () => unknown;
  update: (element: React.ReactElement) => void;
  unmount: () => void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => Renderer;
  act: (run: () => void | Promise<void>) => Promise<void>;
};
const { act } = TestRenderer;

const mockFetched: string[] = [];
let mockDown = true;
const mockCode = (name: string, parts: () => object) => {
  mockFetched.push(name);
  if (mockDown) throw new Error("Loading module failed");
  return parts();
};
const mockSays = (word: string) => () => word;
jest.mock("../loyalty/doorLoyaltyParts", () =>
  mockCode("door", () => ({ DoorLoyaltySlot: mockSays("card"), LoyaltyCardButton: mockSays("button") })),
);

const nobody = jest.fn();
type Door = typeof import("../loyalty/DoorLoyalty");
let part: Door;
let screen: Renderer | undefined;
beforeEach(() => {
  jest.resetModules();
  jest.doMock("react", () => React);
  mockFetched.length = 0;
  mockDown = true;
  part = require("../loyalty/DoorLoyalty");
});
afterEach(async () => act(async () => screen?.unmount()));

const settle = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 20));
  });
const show = async (element: React.ReactElement): Promise<unknown> => {
  await act(async () => void (screen = TestRenderer.create(<>{"door open"}{element}</>)));
  await settle();
  return screen!.toJSON();
};
const again = async (element: React.ReactElement): Promise<unknown> => {
  await act(async () => screen!.update(<>{"door open"}{element}</>));
  await settle();
  return screen!.toJSON();
};

const card = (key: number) => <part.DoorLoyalty part="DoorLoyaltySlot" eventId="e" checkIn={{ ref: `ticket:${key}` }} onClose={nobody} />;
const button = (guestName = "Ada") => <part.DoorLoyalty part="LoyaltyCardButton" eventId="e" guestName={guestName} isIn setWatch={nobody} onPress={nobody} />;

it.each<[string, string, () => React.ReactElement, () => React.ReactElement]>([
  ["the card", "card", () => card(1), () => card(2)],
  ["the button", "button", () => button(), () => button("Jo")],
])("%s that can't load leaves the screen as it is, and the next draw tries once more", async (_name, word, first, next) => {
  expect(await show(first())).toBe("door open");
  expect(mockFetched).toHaveLength(1);
  expect(await again(next())).toBe("door open");
  expect(mockFetched).toHaveLength(2);
  mockDown = false;
  expect(await again(first())).toEqual(["door open", word]);
  // Then it's here for good: a new screen has it from its first draw.
  await again(next());
  expect(mockFetched).toHaveLength(3);
  await act(async () => screen!.unmount());
  await act(async () => void (screen = TestRenderer.create(first())));
  expect(mockFetched).toHaveLength(3);
  expect(screen!.toJSON()).toBe(word);
});

it("fetches nothing while nobody is in, and once for a whole list", async () => {
  mockDown = false;
  await show(
    <>
      <part.DoorLoyalty part="DoorLoyaltySlot" eventId="e" checkIn={null} onClose={nobody} />
      <part.DoorLoyalty part="LoyaltyCardButton" eventId="e" guestName="Ada" isIn={false} setWatch={nobody} onPress={nobody} />
    </>,
  );
  expect(mockFetched).toEqual([]);
  await again(<>{["Ada", "Jo", "Kofi"].map((name) => <React.Fragment key={name}>{button(name)}</React.Fragment>)}</>);
  expect(mockFetched).toEqual(["door"]);
});

it("no page imports a loyalty piece, and the small part imports none itself", () => {
  const root = path.resolve(__dirname, "../../../..");
  // What the door screens may carry is DoorLoyalty itself, and types.
  const pieces =
    /^import\s+(?!type\b)[^;]*?from\s+"[^"]*\/(DoorLoyalty(Slot|Card)|LoyaltyCardButton|doorLoyalty\w+|doorRewardsHeight|BuyerLoyaltyLine|buyerLoyaltyWords)"/m;
  const files = (dir: string): string[] =>
    fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
      const file = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return entry.name === "__tests__" ? [] : files(file);
      return /\.tsx?$/.test(entry.name) && !/^(BuyerLoyaltyLine|buyerLoyaltyWords|DoorLoyalty(Slot|Card)|LoyaltyCardButton|doorLoyalty\w+)\./.test(entry.name) ? [file] : [];
    });
  const all = [...files("app"), ...files("src")];
  expect(all).toContain("src/components/scanner/loyalty/DoorLoyalty.tsx");
  expect(all.filter((file) => pieces.test(fs.readFileSync(path.join(root, file), "utf8")))).toEqual([]);
  // The card's own code is one more fetch, so what the lists know must not be in it.
  for (const file of ["DoorLoyaltyCard.tsx", "doorLoyaltyService.ts"]) {
    expect(fs.readFileSync(path.join(root, "src/components/scanner/loyalty", file), "utf8")).not.toMatch(/from "\.\/(doorLoyaltyOn|DoorLoyaltySlot|LoyaltyCardButton)"/);
  }
});
