/**
 * A date on the ordinary calendar, in ordinary digits, whatever the language's
 * own custom is: Arabic would give the Islamic calendar, Thai the Buddhist one
 * and Persian its own. The phone's engine ignores the `calendar` and
 * `numberingSystem` options and the digits part of a locale tag; it does obey
 * the calendar part. So the calendar goes in the tag and the digits are swapped here.
 */
/** Where each script's zero sits; its other nine digits follow. */
const ZEROS = [0x660, 0x6f0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66, 0xe50, 0x1040];

export function ordinaryDigits(text: string): string {
  return text.replace(/[\u0600-\u1fff]/g, (digit) => {
    const code = digit.charCodeAt(0);
    const zero = ZEROS.find((start) => code >= start && code < start + 10);
    return zero === undefined ? digit : String(code - zero);
  });
}

export function ordinaryDate(date: Date, locale: string, shape: Intl.DateTimeFormatOptions): string {
  return ordinaryDigits(date.toLocaleString(`${locale}-u-ca-gregory`, shape));
}
