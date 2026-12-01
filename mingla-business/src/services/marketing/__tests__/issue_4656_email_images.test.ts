/**
 * #4656 — photos in an email Blast (composer side).
 *
 * "Image" in the email editor's ⋮ menu used to say "coming in a future
 * update". A photo is now stored like an event card: `{{image:<public URL>}}`
 * on its own line. These pin the token rules, the editor round trip (native
 * pell HTML and the web EmailImage node share one HTML shape), the preview
 * block, the SMS / push prefill, and the composer wiring.
 */
import * as fs from "fs";
import * as path from "path";

import {
  emailImageToken,
  isMarketingEmailImageUrl,
  stripEmailImageTokens,
} from "../emailImageToken";
import {
  bodyHtmlToTenTapDoc,
  docToHtml,
  emailImageHtml,
  htmlToTokenString,
  toBodyHtml,
} from "../tenTapTokenBridge";
import { previewBlocks } from "../marketingRenderingService";
import { emailBodyToPlainText } from "../../../features/marketing/blastSendModel";
import {
  MARKETING_IMAGE_LONG_EDGE,
  keepsOriginalMarketingImage,
} from "../../../components/marketing/marketingImagePrepareRules";

const BRAND = "1b2c3d4e-0000-4000-8000-000000004656";
const GOOD = `https://abcdefghijklmnopqrst.supabase.co/storage/v1/object/public/brand_covers/${BRAND}/marketing-email/mabc123xyz.jpg`;
const VARS = {
  first_name: "Maya",
  event_name: null,
  event_date: null,
  event_time: null,
  brand_name: "Lantern Room",
  event_url: null,
} as never;

describe("#4656 photo token rules", () => {
  it("allows only a composer upload in a brand's marketing-email folder", () => {
    expect(isMarketingEmailImageUrl(GOOD)).toBe(true);
    expect(isMarketingEmailImageUrl(GOOD.replace("marketing-email", "marketing-mms"))).toBe(false);
    expect(isMarketingEmailImageUrl(GOOD.replace("brand_covers", "event_covers"))).toBe(false);
    expect(isMarketingEmailImageUrl(GOOD.replace("https://", "http://"))).toBe(false);
    expect(isMarketingEmailImageUrl(`${GOOD}?x=1`)).toBe(false);
    expect(isMarketingEmailImageUrl(`${GOOD}" onerror="x`)).toBe(false);
    expect(isMarketingEmailImageUrl(GOOD.replace(".jpg", ".svg"))).toBe(false);
    expect(emailImageToken(GOOD)).toBe(`{{image:${GOOD}}}`);
    expect(emailImageToken("https://evil.example/a.jpg")).toBeNull();
  });

  it("drops photos from plain-text uses (SMS and push prefill)", () => {
    expect(stripEmailImageTokens(`Hi {{image:${GOOD}}} there`).replace(/\s+/g, " ")).toBe("Hi there");
    expect(emailBodyToPlainText(`Doors at nine.\n{{image:${GOOD}}}\nSee you.`)).toBe("Doors at nine. See you.");
  });
});

describe("#4656 the editor round trip keeps a photo", () => {
  it("editor HTML → token string puts the photo on its own line", () => {
    const html = `Doors at nine.<br>${emailImageHtml(GOOD) ?? ""}<br>See you there.`;
    expect(htmlToTokenString(html)).toBe(`Doors at nine.\n\n{{image:${GOOD}}}\n\nSee you there.`);
  });

  it("token string → doc → editor HTML → token string is stable", () => {
    const body = `Doors at nine.\n\n{{image:${GOOD}}}\n\nSee you there.`;
    const doc = bodyHtmlToTenTapDoc(body);
    expect(toBodyHtml(doc)).toBe(body);
    const html = docToHtml(doc);
    expect(html).toContain(`data-image-src="${GOOD}"`);
    expect(html).toContain('class="mingla-email-image"');
    expect(htmlToTokenString(html)).toBe(body);
  });

  it("a photo the composer did not upload never survives", () => {
    expect(htmlToTokenString(`Hi<img src="https://evil.example/a.jpg">there`)).toBe("Hithere");
    expect(toBodyHtml(bodyHtmlToTenTapDoc("Hi {{image:https://evil.example/a.jpg}} there"))).toBe("Hi  there");
    expect(emailImageHtml("https://evil.example/a.jpg")).toBeNull();
  });
});

describe("#4656 the preview shows a photo as its own block", () => {
  it("splits text, photo, text and drops a foreign photo", () => {
    const blocks = previewBlocks(
      `Doors at nine.\n\n{{image:${GOOD}}}\n\nSee you there.\n{{image:https://evil.example/a.jpg}}`,
      VARS,
    );
    expect(blocks).toEqual([
      { kind: "paragraph", content: "Doors at nine." },
      { kind: "image", content: GOOD },
      { kind: "paragraph", content: "See you there." },
    ]);
  });
});

describe("#4656 the ⋮ Image item is wired, not 'coming soon'", () => {
  const root = path.join(__dirname, "../../../..");
  const editor = fs.readFileSync(path.join(root, "src/components/marketing/ComposerV2/ComposerV2Editor.tsx"), "utf8");
  const compose = fs.readFileSync(path.join(root, "app/(tabs)/marketing/campaigns/compose.tsx"), "utf8");
  const web = fs.readFileSync(path.join(root, "src/components/marketing/ComposerV2/richEditor.tsx"), "utf8");

  it("no longer says image insertion is coming", () => {
    expect(editor).not.toContain("Image insertion coming in a future update.");
    expect(editor).toContain("void handleInsertImageLocal();");
    expect(editor).toContain("richEditorRef.current?.insertHTML(html);");
  });

  it("the composer picks one photo, uploads it to marketing-email and hands back its URL", () => {
    expect(compose).toContain("onPickImage={brandId === null ? undefined : handlePickEmailImage}");
    expect(compose).toMatch(/const url = await uploadMarketingEmailImage\(brandId, \{/);
    const emailPick = compose.slice(compose.indexOf("const handlePickEmailImage = useCallback"));
    expect(emailPick.slice(0, emailPick.indexOf("uploadMarketingEmailImage("))).not.toMatch(/allowsMultipleSelection/);
  });

  it("the web editor has a photo node, so Tiptap keeps the <img>", () => {
    expect(web).toMatch(/EventChipWithResize,\s*\/\/[^\n]*\n\s*EmailImage,/);
    expect(web).toContain('insertContent({ type: "emailImage", attrs: { src } })');
  });
});

describe("#4656 an iPhone photo (HEIC) is re-saved as a JPEG before upload (email and SMS)", () => {
  const root = path.join(__dirname, "../../../..");
  const compose = fs.readFileSync(path.join(root, "app/(tabs)/marketing/campaigns/compose.tsx"), "utf8");
  const native = fs.readFileSync(path.join(root, "src/components/marketing/marketingImagePrepare.native.ts"), "utf8");

  it("only GIF and PNG keep their original file; HEIC and camera JPEGs are re-saved", () => {
    expect(keepsOriginalMarketingImage({ uri: "file:///a.heic", mimeType: "image/heic", fileName: "IMG_0111.heic" })).toBe(false);
    expect(keepsOriginalMarketingImage({ uri: "file:///a.jpg", mimeType: "image/jpeg" })).toBe(false);
    expect(keepsOriginalMarketingImage({ uri: "file:///a.HEIC", mimeType: null, fileName: null })).toBe(false);
    expect(keepsOriginalMarketingImage({ uri: "file:///a.gif", mimeType: "image/gif" })).toBe(true);
    expect(keepsOriginalMarketingImage({ uri: "file:///a.png", mimeType: "IMAGE/PNG" })).toBe(true);
    expect(keepsOriginalMarketingImage({ uri: "file:///x", mimeType: null, fileName: "logo.png" })).toBe(true);
    expect(MARKETING_IMAGE_LONG_EDGE).toBe(1600);
  });

  it("the native composer prepares the picked photo before uploading it", () => {
    expect(compose).toContain("const prepared = await prepareMarketingImageAsset({");
    expect(compose.indexOf("prepareMarketingImageAsset({")).toBeLessThan(compose.indexOf("uploadMarketingEmailImage(brandId, {"));
    expect(native).toContain("format: Manipulator.SaveFormat.JPEG");
    expect(native).toContain('mimeType: "image/jpeg"');
  });

  it("SMS picture messages run every picked photo through the same JPEG step before upload", () => {
    const mms = compose.slice(compose.indexOf("const handlePickMms = useCallback"), compose.indexOf("const handlePickEmailImage = useCallback"));
    expect(mms).toContain("result.assets.map(async (picked) => ({");
    expect(mms).toContain("...(await prepareMarketingImageAsset({");
    expect(mms.indexOf("prepareMarketingImageAsset({")).toBeLessThan(mms.indexOf("uploadMarketingMmsImage(brandId, {"));
  });

  it("a successful photo clears an earlier photo error", () => {
    expect(compose).toMatch(/const url = await uploadMarketingEmailImage[\s\S]{0,400}setErrorBanner\(null\);/);
  });
});

