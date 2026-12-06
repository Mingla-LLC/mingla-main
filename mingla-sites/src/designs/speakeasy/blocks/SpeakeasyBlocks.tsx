/* eslint-disable @next/next/no-img-element -- site media is first-party and immutable (/media); a room picture is Mingla's own public storage. */
import type { CSSProperties, ReactNode } from "react";
import { isSafeHref } from "../../../contracts/generated/safety.ts";
import { menuPrice } from "../../../components/v2/neutral/RestaurantNeutral";
import { menuSectionSlug } from "../../../lib/menuSections";
import { homePage } from "../../../lib/pageRouting";
import { galleryImages } from "../../shared/data";
import { ActionButton, Blk, Label, MinglaNote, Photo, SecHead, rows, sectionId, text, type SharedBlockProps, type SharedContext } from "../../shared/parts";
import { HeroBookingBar, HeroFacts, HeroRating } from "../../shared/blocks/Booking";
import { heroParts } from "../../shared/blocks/Hero";

/*
 * #4607 C.2.2 — Speakeasy's six signature layouts (site-contracts
 * SPEAKEASY_SIGNATURE_LAYOUTS), drawn from the shared role variables and
 * public/designs/speakeasy/1.css only. Each draws every field its block
 * defines and keeps every booking a Mingla action. Class names are prefixed
 * `se-` so they never collide with another design.
 *
 * Motion is CSS only (the slideshow's cross-fade, the Ken Burns drift and the
 * gold dust run under `prefers-reduced-motion: no-preference` and the page's
 * `data-motion="on"`, which Save-Data and `motion: none` turn off): no script,
 * so no CSP change. At rest the slideshow shows its first picture.
 */

/** The fixed line a menu shows when ordering is off (C.1.6): ordering starts from the table QR. */
export const ORDER_FROM_TABLE = "Order from your table: scan the QR code.";

/** A wordmark split on "&" so the ampersand can be set in the gold italic (a pure text split: no HTML from data). */
export function wordmarkParts(value: string): ReactNode[] {
  const parts = value.split("&");
  const out: ReactNode[] = [];
  parts.forEach((part, partIndex) => {
    if (partIndex > 0) out.push(<span key={`amp-${partIndex}`} className="se-amp">&amp;</span>);
    if (part) out.push(part);
  });
  return out;
}

/** The slideshow's pictures: the hero picture first, then up to five more (the artifact's own media). */
function slidesOf(block: SharedBlockProps["block"], picture: string | null): Array<{ url: string; alt: string }> {
  const more = rows(block.slides)
    .map((row) => ({ url: text(row.url), alt: text(row.alt) }))
    .filter((row) => isSafeHref(row.url) && row.url !== picture);
  return [...(picture ? [{ url: picture, alt: "" }] : []), ...more].slice(0, 6);
}

/** Up to three buttons (Reserve, the menu, private hire): the slideshow is the one hero layout that draws a third. */
function threeButtons(block: SharedBlockProps["block"]): Array<{ label: string; href: unknown }> {
  return rows(block.ctas)
    .map((cta) => ({ label: text(cta.label), href: cta.href }))
    .filter((cta) => cta.label && isSafeHref(cta.href))
    .slice(0, 3);
}

/**
 * hero:slideshow — the venue's own photographs full screen, cross-fading
 * (7 s each, 1.6 s fade) with a slow Ken Burns drift, gold dust over them, the
 * wordmark in the display face with a gold italic ampersand, an uppercase
 * line under it and up to three buttons.
 */
export function HeroSlideshow({ block, index, ctx }: SharedBlockProps) {
  const p = heroParts(block, index, ctx);
  const id = sectionId(block, index);
  // Save-Data: the first picture only (no further downloads).
  const slides = ctx.saveData ? slidesOf(block, p.picture).slice(0, 1) : slidesOf(block, p.picture);
  const ctas = threeButtons(block);
  const Tag = p.as;
  return (
    <section className="mg-hero se-hero mg-on-photo" aria-labelledby={id} data-mg-hero="">
      <div className="se-slides" data-n={slides.length} style={{ ["--se-n" as string]: String(slides.length) } as CSSProperties}>
        {slides.map((slide, slideIndex) => (
          <div key={slideIndex} className="se-slide" style={{ ["--se-i" as string]: String(slideIndex) } as CSSProperties}>
            <Photo artifact={ctx.artifact} url={slide.url} alt={slideIndex === 0 ? undefined : slide.alt} hero={slideIndex === 0} sizes="100vw" />
          </div>
        ))}
      </div>
      <div className="se-dust" aria-hidden="true" />
      <div className="mg-wrap se-hero__inner">
        {p.eyebrow ? <p className="mg-label se-hero__k" data-mg-in="">{p.eyebrow}</p> : null}
        <Tag id={id} className="mg-h1 se-mark">
          {p.lines.length > 1 || p.lines[0] !== p.heading ? <span className="mg-sr">{p.heading}</span> : null}
          {p.lines.map((line, lineIndex) => (
            <span key={lineIndex} className="se-mark__ln" aria-hidden={p.lines.length > 1 || p.lines[0] !== p.heading ? "true" : undefined}>{wordmarkParts(line)}</span>
          ))}
        </Tag>
        {p.subheading ? <p className="se-sub" data-mg-in="">{p.subheading}</p> : null}
        {ctas.length ? (
          <div className="mg-hero__acts se-acts" data-mg-in="">
            {ctas.map((cta, ctaIndex) => <ActionButton key={ctaIndex} label={cta.label} href={cta.href} className={ctaIndex === 0 ? "mg-btn mg-btn--accent" : "mg-btn mg-btn--ghost"} />)}
          </div>
        ) : null}
        <HeroRating block={block} ctx={ctx} />
        <HeroFacts block={block} />
        {p.target ? <HeroBookingBar target={p.target} id={id} language={ctx.artifact.language} /> : null}
      </div>
    </section>
  );
}

/**
 * menu_board:bar-card — the Mingla menu as a bar card: sticky section chips
 * (anchor links, a scrolling row on a phone), two columns from 900 px,
 * dotted leaders to the price, and a picture beside each section when the
 * owner chose one. No cart when ordering is off (the table QR takes orders).
 */
export function MenuBarCard({ block, index, ctx }: SharedBlockProps) {
  const id = sectionId(block, index);
  const sections = rows(block.sections);
  if (!sections.length) return null;
  const images = rows(block.section_images).map((row) => ({ url: text(row.url), alt: text(row.alt) })).filter((row) => isSafeHref(row.url));
  const used = new Set<string>();
  const slugs = sections.map((section, sectionIndex) => {
    let slug = menuSectionSlug(text(section.name)) || `section-${sectionIndex + 1}`;
    if (used.has(slug)) slug = `${slug}-${sectionIndex + 1}`;
    used.add(slug);
    return slug;
  });
  return (
    <Blk className="se-menu" labelledBy={text(block.heading) ? id : undefined}>
      <SecHead id={id} eyebrow={text(block.eyebrow)} heading={text(block.heading)} intro={text(block.note)} />
      <nav className="se-chips" aria-label="Menu sections">
        {sections.map((section, sectionIndex) => <a key={sectionIndex} href={`#menu-${slugs[sectionIndex]}`}>{text(section.name)}</a>)}
      </nav>
      <div className="se-card">
        {sections.map((section, sectionIndex) => {
          const image = images[sectionIndex];
          return (
            <section key={sectionIndex} id={`menu-${slugs[sectionIndex]}`} className={`se-msec${image ? " se-msec--img" : ""}`} aria-labelledby={`${id}-s${sectionIndex}`} data-mg-rise="">
              {image ? <div className="mg-ph se-msec__img"><Photo artifact={ctx.artifact} url={image.url} alt={image.alt} sizes="(min-width: 900px) 30vw, 100vw" /></div> : null}
              <div className="se-msec__body">
                <h3 id={`${id}-s${sectionIndex}`}>{text(section.name)}</h3>
                {text(section.description) ? <p className="se-msec__note">{text(section.description)}</p> : null}
                <ul className="se-items">
                  {rows(section.items).map((item, itemIndex) => {
                    const price = menuPrice(item.price_minor, item.currency);
                    return (
                      <li key={text(item.id) || itemIndex} className="se-item">
                        <div className="se-item__row">
                          <span className="se-item__name">{text(item.name)}</span>
                          <span className="se-lead" aria-hidden="true" />
                          {price ? <span className="se-item__price">{price}</span> : null}
                        </div>
                        {text(item.description) ? <p className="se-item__desc">{text(item.description)}</p> : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </section>
          );
        })}
      </div>
      {block.ordering === "off" && block.table_ordering === true ? <p className="se-menu__qr">{ORDER_FROM_TABLE}</p> : null}
    </Blk>
  );
}

/** gallery:edge-mosaic — edge to edge, 6 / 4 / 2 columns, every picture cropped to fill, lazy (up to 12). */
export function GalleryEdgeMosaic({ block, index, ctx }: SharedBlockProps) {
  const images = galleryImages(block);
  if (!images.length) return null;
  const id = sectionId(block, index);
  return (
    <section className="mg-blk se-mosaic" aria-labelledby={text(block.heading) ? id : undefined}>
      <div className="mg-wrap"><SecHead id={id} eyebrow={text(block.eyebrow)} heading={text(block.heading)} /></div>
      <ul className={`se-mosaic__grid se-mosaic__grid--n${Math.min(images.length, 12)}`}>
        {images.map((image, imageIndex) => (
          <li key={imageIndex} className="se-tile" data-mg-rise="">
            <figure>
              <div className="mg-ph"><Photo artifact={ctx.artifact} url={image.url} alt={image.alt} sizes="(min-width: 1100px) 17vw, (min-width: 700px) 25vw, 50vw" /></div>
              {image.caption ? <figcaption className="mg-gal-cap">{image.caption}{image.sub ? <span className="mg-gal-cap__sub">{image.sub}</span> : null}</figcaption> : null}
            </figure>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The capacity line of a room, from Mingla's numbers only ("Standing 120 · Seated 40"). */
export function capacityLine(space: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof space.capacity_standing === "number") parts.push(`Standing ${space.capacity_standing}`);
  if (typeof space.capacity_seated === "number") parts.push(`Seated ${space.capacity_seated}`);
  return parts.join(" · ");
}

/**
 * venue_spaces:panels — the venue's rooms, each a tall panel (most of the
 * screen on a desktop, stacked on a phone): its picture, name, standing and
 * seated capacity, features, and "Reserve this room" to that space's own
 * private-hire flow on Mingla.
 */
export function VenueSpacePanels({ block, index, ctx }: SharedBlockProps) {
  const id = sectionId(block, index);
  const spaces = rows(block.spaces).filter((space) => text(space.name) && isSafeHref(space.hire_url));
  if (!spaces.length) return null;
  return (
    <section className="mg-blk se-rooms" aria-labelledby={text(block.heading) ? id : undefined} data-offering-source="mingla">
      <div className="mg-wrap"><SecHead id={id} eyebrow={text(block.eyebrow)} heading={text(block.heading)} intro={text(block.intro)} /></div>
      <ul className={`se-panels se-panels--n${Math.min(spaces.length, 3)}`}>
        {spaces.map((space, spaceIndex) => {
          // The room's own picture (Mingla storage, https) or one of the venue's photos from this site's media (/media/…, #4607 rework 2).
          const url = typeof space.photo_url === "string" ? space.photo_url : "";
          const own = url.startsWith("/media/") ? url : null;
          const photo = own ?? (url.startsWith("https://") ? url : null);
          const capacity = capacityLine(space);
          const features = rows(space.features).map((row) => text(row.text)).filter(Boolean);
          return (
            <li key={text(space.id) || spaceIndex} className={`se-panel${photo ? "" : " se-panel--plain"}`}>
              {own ? <Photo artifact={ctx.artifact} url={own} alt={text(space.photo_alt) || text(space.name)} className="se-panel__img" sizes="(min-width: 900px) 33vw, 100vw" /> : photo ? <img className="se-panel__img" src={photo} alt={text(space.photo_alt)} loading="lazy" decoding="async" /> : null}
              <div className="se-panel__body">
                <h3>{text(space.name)}</h3>
                {capacity ? <p className="se-panel__cap">{capacity}</p> : null}
                {features.length ? <ul className="se-panel__feats">{features.map((feature, featureIndex) => <li key={featureIndex}>{feature}</li>)}</ul> : null}
                <ActionButton label="Reserve this room" href={space.hire_url} className="mg-btn mg-btn--accent" />
                <MinglaNote />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The closing band's picture: the site's Home hero picture (the venue's own photograph), when there is one. */
function bandPicture(ctx: SharedContext): string | null {
  const home = homePage(ctx.artifact);
  const hero = (home?.blocks ?? []).find((candidate) => candidate.type === "hero") as Record<string, unknown> | undefined;
  return hero && isSafeHref(hero.media_url) ? String(hero.media_url) : null;
}

/** cta:band — a full-bleed photograph under a deep scrim, the heading in the display face and the button. */
export function CtaBand({ block, index, ctx }: SharedBlockProps) {
  const id = sectionId(block, index);
  const picture = bandPicture(ctx);
  return (
    <section className={`mg-blk se-band${picture ? " mg-on-photo" : ""}`} aria-labelledby={text(block.heading) ? id : undefined}>
      {picture ? <div className="se-band__bg" aria-hidden="true"><Photo artifact={ctx.artifact} url={picture} alt="" sizes="100vw" /></div> : null}
      <div className="mg-wrap se-band__inner" data-mg-rise="">
        <Label>{text(block.eyebrow)}</Label>
        {text(block.heading) ? <h2 id={id} className="se-band__h">{wordmarkParts(text(block.heading))}</h2> : null}
        {text(block.body) ? <p className="se-band__p">{text(block.body)}</p> : null}
        <ActionButton label={text(block.label)} href={block.href === "/" ? null : block.href} className="mg-btn mg-btn--accent" />
      </div>
    </section>
  );
}

/** media_feature:split-large — a large photograph (two thirds) beside the words, sides by `alignment`. */
export function MediaSplitLarge({ block, index, ctx }: SharedBlockProps) {
  const id = sectionId(block, index);
  if (!isSafeHref(block.media_url)) return null;
  const figure = text(block.badge_figure);
  const badgeLabel = text(block.badge_label);
  const quote = text(block.quote);
  return (
    <section className={`mg-blk se-split se-split--${text(block.alignment) === "right" ? "right" : "left"}`} aria-labelledby={text(block.heading) ? id : undefined}>
      <div className="se-split__grid">
        <figure className="se-split__fig" data-mg-rise="">
          <div className="mg-ph"><Photo artifact={ctx.artifact} url={block.media_url} alt={text(block.alt)} sizes="(min-width: 900px) 62vw, 100vw" /></div>
          {figure || badgeLabel ? <figcaption className="se-split__badge"><b>{figure}</b><span>{badgeLabel}</span></figcaption> : null}
        </figure>
        <div className="se-split__txt" data-mg-rise="">
          <Label>{text(block.eyebrow)}</Label>
          {text(block.heading) ? <h2 id={id}>{text(block.heading)}</h2> : null}
          {text(block.caption) ? <p className="se-split__cap">{text(block.caption)}</p> : null}
          {quote ? (
            <blockquote className="se-split__q">
              <p>{quote}</p>
              {text(block.quote_attribution) ? <cite className="mg-cite">{text(block.quote_attribution)}</cite> : null}
            </blockquote>
          ) : null}
          <ActionButton label={text(block.cta_label)} href={block.cta_href} className="mg-btn mg-btn--ghost" />
        </div>
      </div>
    </section>
  );
}

export const SPEAKEASY_SIGNATURE_BLOCKS = {
  hero: { slideshow: HeroSlideshow },
  menu_board: { "bar-card": MenuBarCard },
  gallery: { "edge-mosaic": GalleryEdgeMosaic },
  cta: { band: CtaBand },
  media_feature: { "split-large": MediaSplitLarge },
  venue_spaces: { panels: VenueSpacePanels },
} as const;
