/**
 * #4736 — GetPaidSheet's words, in every Host language. English lives in
 * src/i18n/locales/en/brandSetup.getPaid.json (+ the setup words it reuses
 * keys it shares with setup are duplicated here, so this chunk never loads the
 * setup words); other languages in locales/<lang>/hostSetup.json
 * under brandSetup.getPaid. Only the sheet's own chunk loads this module.
 * Host payout copy never names a payment partner.
 */
import english from "../../i18n/locales/en/brandSetup.getPaid.json";
import { businessT, registerBusinessEnglish } from "../../i18n";

registerBusinessEnglish(english);

const g = (key: string, vars?: Record<string, string>): string => businessT(`brandSetup.getPaid.${key}`, vars);

export const GET_PAID_COPY = {
  get loading(): string { return g("loading"); },
  get loadError(): string { return g("loadError"); },
  get retry(): string { return g("retry"); },
  title: (brand: string): string => (brand.length > 0 ? g("titleBrand", { brand }) : g("titlePlain")),
  get intro(): string { return g("intro"); },
  get needId(): string { return g("needId"); },
  needIdBody: (ng: boolean): string => g(ng ? "needIdBodyNg" : "needIdBody"),
  get needBank(): string { return g("needBank"); },
  // orch-strict-grep-allow stripe-country-out-of-scope — Nigeria is the Paystack rail, deliberately outside the Stripe allowlist.
  needBankBody: (country: string | null): string =>
    g(country === "NG" ? "needBankNg" : country === "GB" ? "needBankGb" : country === "US" ? "needBankUs" : "needBankOther"),
  get needTime(): string { return g("needTime"); },
  get needTimeBody(): string { return g("needTimeBody"); },
  get countryLabel(): string { return g("countryLabel"); },
  paidIn: (currency: string): string => g("paidIn", { currency }),
  get noCountry(): string { return g("noCountry"); },
  get change(): string { return g("change"); },
  get choose(): string { return g("choose"); },
  get lockOpen(): string { return g("lockOpen"); },
  get lockLocked(): string { return g("lockLocked"); },
  get contactSupport(): string { return g("contactSupport"); },
  get countryTitle(): string { return g("countryTitle"); },
  get countryBody(): string { return g("countryBody"); },
  useCountry: (country: string): string => g("useCountry", { country }),
  get pickCountry(): string { return g("pickCountry"); },
  get continue(): string { return g("continue"); },
  get notNow(): string { return g("notNow"); },
  get back(): string { return g("back"); },
  get termsTitle(): string { return g("termsTitle"); },
  get termsBody(): string { return g("termsBody"); },
  get termsRow(): string { return g("termsRow"); },
  get termsAccepted(): string { return g("termsAccepted"); },
  get readTerms(): string { return g("readTerms"); },
  get termsHint(): string { return g("termsHint"); },
  get agreeContinue(): string { return g("agreeContinue"); },
  get termsError(): string { return g("saveError"); },
  get bankTitleNg(): string { return g("bankTitleNg"); },
  get bankTitleChange(): string { return g("bankTitleChange"); },
  get bankBodyNg(): string { return g("bankBodyNg"); },
  get secureTitle(): string { return g("titlePlain"); },
  get secureBody(): string { return g("secureBody"); },
  get secureCta(): string { return g("secureCta"); },
  get successTitle(): string { return g("successTitle"); },
  get successBody(): string { return g("successBody"); },
  get reviewTitle(): string { return g("reviewTitle"); },
  get reviewBody(): string { return g("reviewBody"); },
  get done(): string { return g("done"); },
  get ownerTitle(): string { return g("ownerTitle"); },
  ownerBody: (owner: string): string => g("ownerBody", { owner }),
  get ownerFallback(): string { return g("ownerFallback"); },
  get close(): string { return g("close"); },
};
