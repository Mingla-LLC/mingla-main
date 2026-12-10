// #4842 M3: the server refuses an invite for a creator whose bank can't be paid
// in the gig's currency (`creator_cannot_be_paid:<CUR>`). The host reads the
// approved words with the gig's currency, never "Something went wrong".
// FAILS-ON-REVERT: without payableWords the host sees the fallback.
import { programErrorCode, programErrorMessage } from "../creatorProgramFormat";

describe("#4842 creator_cannot_be_paid", () => {
  it("names the gig's currency from a raised error", () => {
    expect(programErrorMessage(new Error("creator_cannot_be_paid:GBP"))).toBe("This creator can't be paid in GBP.");
  });

  it("reads an ok:false body and a bare code", () => {
    expect(programErrorMessage({ error: "creator_cannot_be_paid:NGN" })).toBe("This creator can't be paid in NGN.");
    expect(programErrorMessage("creator_cannot_be_paid")).toBe("This creator can't be paid in this gig's currency.");
  });

  it("keeps the code readable for callers", () => {
    expect(programErrorCode(new Error("creator_cannot_be_paid:GBP"))).toBe("creator_cannot_be_paid");
    expect(programErrorMessage(new Error("gig_full"))).toBe("Every creator slot on this gig is already filled.");
  });
});
