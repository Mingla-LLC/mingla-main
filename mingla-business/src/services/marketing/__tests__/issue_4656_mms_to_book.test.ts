/**
 * #4656 — picture texts to Book audiences (app side).
 *
 * Ready to send says who gets the photo inside the text, who gets a link to
 * it, and how many of the month's texts the send uses (a picture text counts
 * 3). The composer's photo note says where photos go. A photo the server
 * refuses reads as "remove it and add it again", never "could not be verified".
 */
import * as fs from "fs";
import * as path from "path";

import { bookPricingErrorCopy, smsPhotoSplitLine } from "../campaignSendCopy";

describe("#4656 Ready to send: the photo split line", () => {
  it("is absent when the text carries no photo or there is no quote", () => {
    expect(smsPhotoSplitLine(null)).toBeNull();
    expect(smsPhotoSplitLine(undefined)).toBeNull();
    expect(smsPhotoSplitLine({ reachableCount: 3 })).toBeNull();
    expect(smsPhotoSplitLine({ reachableCount: 3, mmsCount: 0, photoLinkCount: 0, allowanceUnits: 3 })).toBeNull();
  });

  it("names both groups and counts a picture text as 3", () => {
    expect(
      smsPhotoSplitLine({ reachableCount: 3, mmsCount: 1, photoLinkCount: 2, allowanceUnits: 5 }),
    ).toBe("1 with the photo · 2 with a link to it. Uses 5 of this month's texts (photo texts count as 3).");
  });

  it("links only: each still uses one text", () => {
    expect(
      smsPhotoSplitLine({ reachableCount: 2, mmsCount: 0, photoLinkCount: 2, allowanceUnits: 2 }),
    ).toBe("2 with a link to it. Uses 2 of this month's texts.");
  });

  it("falls back to reachable + 2 per picture text when the server sent no units", () => {
    expect(smsPhotoSplitLine({ reachableCount: 2, mmsCount: 2 })).toBe(
      "2 with the photo. Uses 6 of this month's texts (photo texts count as 3).",
    );
  });
});

describe("#4656 a refused photo has plain words", () => {
  it("asks the host to re-add the photo, and the old 'could not be verified' line is gone", () => {
    expect(bookPricingErrorCopy("BOOK_BLAST_MMS_MEDIA_INVALID")).toBe(
      "One of the photos can't be sent. Remove it and add it again.",
    );
    expect(bookPricingErrorCopy("BOOK_BLAST_MMS_NOT_SUPPORTED")).toBeNull();
  });
});

describe("#4656 wiring", () => {
  const root = path.join(__dirname, "../../../..");
  const compose = fs.readFileSync(path.join(root, "app/(tabs)/marketing/campaigns/compose.tsx"), "utf8");
  const card = fs.readFileSync(path.join(root, "src/components/marketing/SmsComposeCard.tsx"), "utf8");

  it("Ready to send's SMS row carries the split line next to the unpriced line", () => {
    expect(compose).toContain("[unpricedSmsLine(quote?.unpricedCount), smsPhotoSplitLine(quote)]");
  });

  it("the composer note says US and Canada get the photo, everyone else a link", () => {
    expect(card).toContain("US and Canadian numbers get the photo;");
    expect(card).toContain("other countries, Nigeria included, get a link to it.");
    expect(card).not.toContain("Nigerian numbers get the words only");
  });
});
