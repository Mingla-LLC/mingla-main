// #4656 — picture texts (MMS) to Book audiences.
// MINGLA-INVARIANT: I-4656-PHOTO-ONLY-WHERE-PRICED | issue #4656 | A Blast text carries the photo inside (MMS) only for a recipient whose country has an MMS price the quote sealed; every other recipient gets the words plus a "See the photo" link priced as SMS, built by the same function the quote measured.
// MINGLA-INVARIANT: I-4656-PICTURE-TEXT-COUNTS-THREE | issue #4656 | A picture text uses 3 of the brand's monthly text allowance (allowanceUnits = reachable + 2 x mmsCount); a text with the photo link uses 1.
import {
  assert,
  assertEquals,
  assertThrows,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { buildMarketingBookQuote } from "../_shared/marketingBookQuote.ts";
import {
  isAllowedMmsMediaUrl,
  MMS_MEDIA_INVALID,
  sendableMmsMediaUrls,
  smsBodyWithPhotoLink,
  smsPhotoEncodingForPhone,
  validMmsMediaUrls,
} from "../_shared/marketingSmsPhoto.ts";
import {
  MMS_RATE_ID_PREFIX,
  mmsCountriesFromRateIds,
  mmsRatesFromRows,
} from "../_shared/smsPriceTable.ts";

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
const BRAND = "1b2c3d4e-0000-4000-8000-000000004656";
const PHOTO =
  `${PROJECT}/storage/v1/object/public/brand_covers/${BRAND}/marketing-mms/mx4qk3wmxxhvxz.jpg`;
const NOW = new Date("2026-12-02T12:00:00.000Z");

const SMS_RATES = [
  {
    rateId: "twilio-us",
    provider: "twilio" as const,
    country: "US",
    currency: "USD",
    unit: "sms_segment" as const,
    minorNumerator: 83,
    minorDenominator: 100,
    effectiveAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
    sourceReference: "twilio-us",
  },
  {
    rateId: "twilio-gb",
    provider: "twilio" as const,
    country: "GB",
    currency: "USD",
    unit: "sms_segment" as const,
    minorNumerator: 560,
    minorDenominator: 100,
    effectiveAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
    sourceReference: "twilio-gb",
  },
];
const MMS_RATES = mmsRatesFromRows([
  {
    country: "US",
    provider: "twilio",
    currency: "USD",
    minor_numerator: 16,
    minor_denominator: 5,
    source: "twilio_public_page",
    source_reference: "twilio us page",
    fetched_at: "2026-12-02T00:00:00Z",
  },
]);

function candidate(id: string, phone: string) {
  return {
    brandPersonId: id,
    contactMethodId: `${id}-phone`,
    normalizedContact: phone,
    allowed: true,
    safeReasonCode: "allowed",
  };
}

const US_PERSON = candidate("11111111-1111-4111-8111-111111111111", "+14155550100");
const GB_PERSON = candidate("22222222-2222-4222-8222-222222222222", "+447700900123");

function quote(mediaUrls: string[] | undefined, mmsRates = MMS_RATES) {
  return buildMarketingBookQuote(
    {
      brandId: BRAND,
      channel: "sms",
      selectedCount: 2,
      content: {
        kind: "sms",
        body: "Doors at nine on Friday.",
        ...(mediaUrls === undefined ? {} : { media_urls: mediaUrls }),
      },
      candidates: [US_PERSON, GB_PERSON],
    },
    NOW,
    {
      trackingOrigin: "https://usemingla.com/m",
      smsRates: SMS_RATES,
      smsCountryLive: () => true,
      mmsRates,
      projectUrl: PROJECT,
      followBrand: null,
    },
  );
}

Deno.test("#4656 only this brand's own composer uploads on this project are sendable photos", () => {
  assert(isAllowedMmsMediaUrl(PHOTO, BRAND, PROJECT));
  assert(!isAllowedMmsMediaUrl(PHOTO, BRAND, null), "no project URL fails closed");
  assert(!isAllowedMmsMediaUrl(PHOTO.replace(BRAND, "9b2c3d4e-0000-4000-8000-000000004656"), BRAND, PROJECT));
  assert(!isAllowedMmsMediaUrl(PHOTO.replace("abcdefghijklmnopqrst", "attackerproject0000"), BRAND, PROJECT));
  assert(!isAllowedMmsMediaUrl(PHOTO.replace("marketing-mms", "marketing-email"), BRAND, PROJECT));
  assert(!isAllowedMmsMediaUrl(`${PHOTO}?x=1`, BRAND, PROJECT));
  assert(!isAllowedMmsMediaUrl(PHOTO.replace(".jpg", ".heic"), BRAND, PROJECT));
  assert(!isAllowedMmsMediaUrl("https://example.com/x.jpg", BRAND, PROJECT));
  assertEquals(validMmsMediaUrls({}, BRAND, PROJECT), []);
  assertEquals(validMmsMediaUrls({ media_urls: [PHOTO] }, BRAND, PROJECT), [PHOTO]);
  assertThrows(
    () => validMmsMediaUrls({ media_urls: Array(11).fill(PHOTO) }, BRAND, PROJECT),
    Error,
    MMS_MEDIA_INVALID,
  );
  assertThrows(
    () => validMmsMediaUrls({ media_urls: [PHOTO, "https://example.com/x.jpg"] }, BRAND, PROJECT),
    Error,
    MMS_MEDIA_INVALID,
  );
  assertEquals(
    sendableMmsMediaUrls([PHOTO, "https://example.com/x.jpg", 7], BRAND, PROJECT),
    [PHOTO],
  );
});

Deno.test("#4656 the photo link line names one photo or several", () => {
  assertEquals(smsBodyWithPhotoLink("Hi", []), "Hi");
  assertEquals(smsBodyWithPhotoLink("Hi", [PHOTO]), `Hi\n\nSee the photo: ${PHOTO}`);
  assertEquals(
    smsBodyWithPhotoLink("Hi", [PHOTO, PHOTO]),
    `Hi\n\nSee the photos: ${PHOTO}`,
  );
});

Deno.test("#4656 one rule per recipient: photo inside only where an MMS price exists", () => {
  const live = () => true;
  assertEquals(smsPhotoEncodingForPhone("+14155550100", false, MMS_RATES, live), "sms");
  assertEquals(smsPhotoEncodingForPhone("+14155550100", true, MMS_RATES, live), "mms");
  assertEquals(smsPhotoEncodingForPhone("+447700900123", true, MMS_RATES, live), "sms_link");
  assertEquals(smsPhotoEncodingForPhone("+2348162646567", true, MMS_RATES, live), "sms_link");
  assertEquals(smsPhotoEncodingForPhone("+14155550100", true, [], live), "sms_link");
  assertEquals(
    smsPhotoEncodingForPhone("+14155550100", true, MMS_RATES, () => false),
    "sms_link",
    "a switched-off country never gets the photo inside",
  );
});

Deno.test("#4656 MMS prices: never Nigeria, never a non-Twilio row; sealed ids read back", () => {
  const rows = mmsRatesFromRows([
    { country: "NG", provider: "twilio", currency: "USD", minor_numerator: 1, minor_denominator: 1, source: "manual", source_reference: "x", fetched_at: "2026-12-02T00:00:00Z" },
    { country: "GB", provider: "termii", currency: "USD", minor_numerator: 1, minor_denominator: 1, source: "manual", source_reference: "x", fetched_at: "2026-12-02T00:00:00Z" },
    { country: "CA", provider: "twilio", currency: "USD", minor_numerator: 16, minor_denominator: 5, source: "twilio_public_page", source_reference: "x", fetched_at: "2026-12-02T00:00:00Z" },
  ]);
  assertEquals(rows.map((rate) => rate.country), ["CA"]);
  assertEquals(rows[0].unit, "mms_message");
  assert(rows[0].rateId.startsWith(MMS_RATE_ID_PREFIX));
  assertEquals(
    [...mmsCountriesFromRateIds([rows[0].rateId, MMS_RATES[0].rateId, "twilio-us", "termii-ng", 4])].sort(),
    ["CA", "US"],
  );
});

Deno.test("#4656 a Book text with a photo: US gets it inside, GB gets the link, priced and counted honestly", async () => {
  const withPhoto = await quote([PHOTO]);
  const us = withPhoto.candidates.find((c) => c.brandPersonId === US_PERSON.brandPersonId)!;
  const gb = withPhoto.candidates.find((c) => c.brandPersonId === GB_PERSON.brandPersonId)!;
  assertEquals(us.encoding, "mms");
  assertEquals(us.segments, 1, "a picture text is one message");
  assertEquals(us.allocatedCostMinor, 4, "3.2 US cents, rounded up to a whole cent");
  assert(us.rateId?.startsWith(MMS_RATE_ID_PREFIX));
  assertEquals(gb.encoding, "sms_link");
  assertEquals(withPhoto.mmsCount, 1);
  assertEquals(withPhoto.photoLinkCount, 1);
  assertEquals(withPhoto.reachableCount, 2);
  assertEquals(withPhoto.allowanceUnits, 4, "1 picture text (3) + 1 link text (1)");
  assert(withPhoto.rateIds.some((id) => id.startsWith(MMS_RATE_ID_PREFIX)));

  // The link line is measured: the GB text is longer with the photo link.
  const noPhoto = await quote(undefined);
  const gbPlain = noPhoto.candidates.find((c) => c.brandPersonId === GB_PERSON.brandPersonId)!;
  assertEquals(gbPlain.encoding, "sms");
  assertEquals(noPhoto.mmsCount, 0);
  assertEquals(noPhoto.photoLinkCount, 0);
  assertEquals(noPhoto.allowanceUnits, noPhoto.reachableCount);
  assert(gb.segments >= gbPlain.segments);
  assertEquals(
    withPhoto.estimatedCostMinor,
    (us.allocatedCostMinor ?? 0) + (gb.allocatedCostMinor ?? 0),
  );
});

Deno.test("#4656 with no MMS prices every photo goes as a link (never a picture text priced as SMS)", async () => {
  const linksOnly = await quote([PHOTO], []);
  assertEquals(linksOnly.mmsCount, 0);
  assertEquals(linksOnly.photoLinkCount, 2);
  assertEquals(linksOnly.allowanceUnits, 2);
  assert(!linksOnly.rateIds.some((id) => id.startsWith(MMS_RATE_ID_PREFIX)));
});

Deno.test("#4656 the send attaches the photo only to recipients the sealed quote priced as MMS", async () => {
  const source = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  assert(!source.includes("book_blast_mms_not_supported"));
  assert(source.includes("mediaUrls: photoInside ? mediaUrls : [],"));
  assert(source.includes("const sealedMms = mmsCountriesFromRateIds(sealed.ratebookIds);"));
  assert(
    /\[\.\.\.mmsPriced\]\.filter\(\(country\) => !sealedSend \|\| sealedMms\.has\(country\)\)/.test(source),
    "a sealed Blast attaches photos only for countries its quote priced as MMS",
  );
  assert(source.includes("? smsBodyWithPhotoLink(rawBody, mediaUrls)"));
  assert(source.includes("const mediaUrls = sendableMmsMediaUrls("));
});
