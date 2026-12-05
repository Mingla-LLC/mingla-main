import { SPEAKEASY } from "../../contracts/generated/designs.ts";
import { GalleryPage, galleryBlockMap, type GalleryPageProps } from "../shared/GalleryPage";
import { SPEAKEASY_SIGNATURE_BLOCKS } from "./blocks/SpeakeasyBlocks";

/*
 * #4607 C.2.2 — the "speakeasy" design: the shared gallery page (its header,
 * solid on scroll, and its full-screen phone menu) drawn with Speakeasy's
 * layouts (site-contracts SPEAKEASY.variants) plus its six signature layouts
 * (blocks/SpeakeasyBlocks). The stylesheet, public/designs/speakeasy/1.css,
 * is scoped to html[data-design="speakeasy"] and maps the shared role
 * variables onto Speakeasy's tokens.
 */
export const SPEAKEASY_BLOCK_VARIANTS = galleryBlockMap(SPEAKEASY, SPEAKEASY_SIGNATURE_BLOCKS);

export function SpeakeasyPage(props: GalleryPageProps) {
  return <GalleryPage {...props} design={SPEAKEASY} blocks={SPEAKEASY_BLOCK_VARIANTS} />;
}
