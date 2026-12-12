import fs from "node:fs";
import path from "node:path";
import { buildTurnoutInput } from "../turnoutInput";

const root = path.resolve(__dirname, "../../..");
const read = (relative: string): string =>
  fs.readFileSync(path.join(root, relative), "utf8");
const day = (offset: number): string => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return date.toISOString().slice(0, 10);
};

describe("#1742 pre-publish intelligence happy path", () => {
  it("maps Experience identity, first stop, date, price and capacity through the single turnout builder", () => {
    const result = buildTurnoutInput({
      kind: "experience",
      title: "Lagos Art Walk",
      intents: ["romantic", "group-fun"],
      stops: [
        {
          clientId: "one",
          placeId: null,
          placeName: "Art Roost",
          address: "2 Alexander Avenue",
          city: "Lagos",
          region: null,
          countryCode: "NG",
          lat: 6.4,
          lng: 3.4,
          imageUrls: [],
          startTime: "18:00",
          priceMajor: "0",
          description: "Meet here",
        },
      ],
      when: {
        whenMode: "single",
        date: day(30),
        doorsOpen: "18:00",
        endsAt: "21:00",
        timezone: "Africa/Lagos",
        recurrenceRule: null,
        multiDates: null,
      },
      pricingMode: "whole",
      resolvedTotalMajor: 25000,
      isFree: false,
      capacity: "50",
      unlimited: false,
      brandDefaultCurrency: "NGN",
    });
    expect(result).toMatchObject({
      ok: true,
      input: {
        title: "Lagos Art Walk",
        category: "Romantic, Group Fun",
        city: "Lagos",
        venue_name: "Art Roost",
        date: day(30),
        start_time: "18:00",
        ticket_price: 25000,
        capacity: 50,
        currency: "NGN",
      },
    });
  });

  it("keeps the publish handlers intact while routing only the new Experience publish tap through the fail-soft gate", () => {
    const experience = read(
      "src/components/experience/ExperienceCreatorWizard.tsx",
    );
    expect(experience).toContain("const handleSubmit = useCallback(");
    // [TEST-MOD-APPROVED #1780] The Publish tap first refreshes the invite plan
    // (beginPublish), which then routes through the same fail-soft intel gate.
    expect(experience).toContain("onPress={() => void beginPublish()}");
    expect(experience).toContain("maybeOpenIntelGate();");
    expect(experience).toContain("autoRunEnabled={false}");
    expect(experience).toContain('label="Save as draft"');
    expect(experience).toContain("onPress={() => void handleSubmit(false)}");
    expect(experience).toContain('label="Save changes"');
    expect(experience).toContain("onPress={() => void handleLiveSave()}");
  });

  it("mounts enriched Review intelligence first and speaks every non-success state without blocking publish", () => {
    for (const file of [
      "src/components/event/CreatorStep7Preview.tsx",
      "src/components/rsvp/RsvpStep7Preview.tsx",
    ]) {
      const source = read(file);
      expect(source).toContain("<LazyTurnoutGateSection />");
      expect(source.indexOf("<LazyTurnoutGateSection />")).toBeLessThan(
        source.indexOf("<ThemeControlRow"),
      );
      expect(source).not.toContain('<TurnoutForecastCard surface="preview" />');
    }
    // #4856 design v3: one compact card speaks every non-success state in a
    // slim row; none blocks publish. The host headcount estimate is gone.
    const gate = read("src/components/intel/TurnoutCompactCard.tsx");
    expect(gate).toContain("Offline · checks when you're back");
    expect(gate).toContain("Check didn't finish · publish anyway");
    expect(gate).toContain("Today's checks used · back tomorrow");
    expect(gate).toContain("Turnout check ready");
    const sheet = read("src/components/intel/PrePublishGateSheet.tsx");
    expect(sheet).toContain('label="Publish now"');
    expect(sheet).toContain("<TurnoutCompactCard");
    expect(sheet).not.toContain("About how many people could join?");
  });
});
