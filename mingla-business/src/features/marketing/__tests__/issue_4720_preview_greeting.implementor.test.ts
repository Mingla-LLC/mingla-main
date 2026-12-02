/**
 * #4720 — the email preview greets the first person of the PICKED audience,
 * else the neutral "[first name]"; never a stranger from the whole Book.
 */
import { previewGreetingFirstName } from "../blastSendModel";
import { GUEST_LABELS } from "../sentPreviewModel";

describe("#4720 preview greeting", () => {
  it("uses the picked buyer lane's first person", () => {
    expect(previewGreetingFirstName({
      pickedKeys: ["brand_buyers"],
      firstAudienceName: "Ada Obi",
      firstBookName: "Mingla Team",
    })).toBe("Ada");
  });
  it("an event / RSVP lane with buyer rows greets its first buyer", () => {
    expect(previewGreetingFirstName({
      pickedKeys: ["event:e1"],
      firstAudienceName: "Tunde Bello",
      firstBookName: "Mingla Team",
    })).toBe("Tunde");
  });
  it("an event / RSVP lane with no buyer rows shows the label, not the Book", () => {
    expect(previewGreetingFirstName({
      pickedKeys: ["event:e1"],
      firstAudienceName: null,
      firstBookName: "Mingla Team",
    })).toBe(GUEST_LABELS.first_name);
  });
  it("the Book (alone or in a mix) may greet its own first person (#3682)", () => {
    expect(previewGreetingFirstName({ pickedKeys: ["book"], firstAudienceName: null, firstBookName: "Kemi Ade" })).toBe("Kemi");
    expect(previewGreetingFirstName({ pickedKeys: ["followers", "book"], firstAudienceName: null, firstBookName: "Kemi" })).toBe("Kemi");
  });
  it("followers, friends of followers and saved groups never borrow a Book stranger", () => {
    for (const keys of [["followers"], ["extended"], ["group:g1"], []]) {
      expect(previewGreetingFirstName({ pickedKeys: keys, firstAudienceName: null, firstBookName: "Mingla" })).toBe("[first name]");
    }
  });
  it("a blank name falls back to the label", () => {
    expect(previewGreetingFirstName({ pickedKeys: ["book"], firstAudienceName: "   ", firstBookName: null })).toBe(GUEST_LABELS.first_name);
  });
});
