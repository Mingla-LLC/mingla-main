/*
 * #4607 — the demo bar (Lantern Room, a Mingla demo brand) on Speakeasy: the
 * approved Home as composer v2 and the builder publish it, on the gallery
 * fixture's media. Invented content only. Used by the Speakeasy suite and by
 * the local preview (see the #4607 implementation notes).
 */
import type { ArtifactV2 } from "../../contracts/generated/artifactV2.ts";
import type { BlockType } from "../../contracts/generated/blocks.ts";
import { SPEAKEASY, compositionVariant } from "../../contracts/generated/designs.ts";
import { FX, fixtureMedia } from "../../contracts/gogiV1.fixture";
import { homePage } from "../../lib/pageRouting";
import { galleryArtifact } from "../shared/galleryDesigns.fixture";

export const SPACE = (n: number) => `22222222-2222-4222-8222-00000000000${n}`;
const ITEM = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`;
export const HIRE = (n: number) => `https://host.usemingla.com/b/lantern-room-bar/v/lantern-room?tab=hire&space=${SPACE(n)}&src=site`;

/** The demo bar's menu: 7 sections, 37 items (6, 6, 5, 5, 5, 5, 5), real-looking prices in USD. */
function demoMenu() {
  const names = ["Signatures", "Classics", "Spirit-free", "Wine", "Beer", "Small plates", "Sweets"];
  const sizes = [6, 6, 5, 5, 5, 5, 5];
  let n = 0;
  return names.map((name, sectionIndex) => ({
    name,
    ...(sectionIndex === 0 ? { description: "Our own, made to order." } : {}),
    items: Array.from({ length: sizes[sectionIndex]! }, (_, i) => {
      n += 1;
      return { id: ITEM(n), name: `${name} ${i + 1}`, ...(i === 0 ? { description: "House recipe" } : {}), price_minor: 1200 + n * 50, currency: "USD" };
    }),
  }));
}

/** The approved Speakeasy Home on the demo bar (Lantern Room), as composer v2 + the builder publish it. */
export function lanternRoom(): ArtifactV2 {
  const artifact = galleryArtifact("speakeasy");
  const pictures = artifact.media.filter((item) => !/\.(mp4|webm|mov)$/i.test(item.url) && item.id !== FX(7)).slice(0, 5);
  const pick = (type: BlockType) => compositionVariant(SPEAKEASY, type);
  const home = homePage(artifact)!;
  home.blocks = [
    { type: "hero", variant: pick("hero"), eyebrow: "Downstairs on Lantern Lane", heading: "Cocktails & candlelight", subheading: "A cocktail bar after dark", media_url: fixtureMedia(FX(1)).url, slides: structuredClone(pictures.slice(1, 4)),
      ctas: [{ label: "Reserve a table", href: "/trips" }, { label: "See the menu", href: "/places" }, { label: "Book a room", href: "/faq" }] },
    { type: "marquee", variant: pick("marquee"), phrases: [{ text: "Cocktails" }, { text: "Candlelight" }, { text: "Late" }] },
    { type: "media_feature", variant: pick("media_feature"), media_url: fixtureMedia(FX(2)).url, alt: "Lantern Room", heading: "A candlelit bar below the street", caption: "Slow drinks, good company", alignment: "left" },
    { type: "venue_spaces", variant: pick("venue_spaces"), heading: "Our rooms", venue_id: SPACE(9), spaces: [
      // #4607 rework 2 — rooms with no picture of their own show the venue's photos (as the builder publishes them).
      { id: SPACE(1), name: "Main Room", photo_url: pictures[2]!.url, photo_alt: "Main Room", capacity_standing: 120, hire_url: HIRE(1) },
      { id: SPACE(2), name: "The Vault", photo_url: "https://proj.supabase.co/storage/v1/object/public/brand_covers/demo/vault.jpg", photo_alt: "A brick vault lit by candles", capacity_standing: 40, capacity_seated: 20, features: [{ text: "Private bar" }, { text: "Sound system" }], hire_url: HIRE(2) },
      { id: SPACE(3), name: "The Snug", photo_url: pictures[3]!.url, photo_alt: "The Snug", capacity_seated: 10, hire_url: HIRE(3) },
    ] },
    { type: "menu_board", variant: pick("menu_board"), heading: "Menu", ordering: "off", table_ordering: true, venue_id: null, sections: demoMenu(), section_images: structuredClone(pictures.slice(0, 2)) },
    { type: "gallery", variant: pick("gallery"), heading: "The room", images: structuredClone(pictures) },
    { type: "hours_location", variant: pick("hours_location"), heading: "Find us", address: "1 Lantern Lane", hours: [{ day: "Every day", value: "5pm to 2am" }] },
    { type: "cta", variant: pick("cta"), heading: "See you downstairs", body: "Tables from 5pm.", label: "Reserve", href: "/trips" },
    { type: "newsletter_signup", variant: pick("newsletter_signup"), heading: "Hear about new nights first", button_label: "Sign up" },
  ] as unknown as typeof home.blocks;
  return artifact;
}

