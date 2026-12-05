import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

/*
 * #4607 (Speakeasy and venue sites) — Studio's half:
 * - `speakeasy` joins SiteSettings' design enum, live and versioned (Core's
 *   brand_site_design_keys() returns the same twelve, I-SITES-DESIGN-KEYS-ONE-LIST);
 * - Speakeasy's own layouts join their blocks' layout enums, live and
 *   versioned: hero `slideshow`, menu `bar-card`, gallery `edge-mosaic`,
 *   cta `band`, picture-with-words `split-large`;
 * - the hero's `slides` array (picture + description), live and versioned;
 * - the menu's `ordering` select and `section_images` array, live and versioned;
 * - the new `venue_spaces` (Rooms) block: eyebrow, heading, intro, its layout
 *   enum (`panels`) and the Draft `review`, live and versioned. The spaces
 *   themselves are never stored (filled at publish from Mingla).
 * Additive only: no existing table, column or enum value changes.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  ALTER TYPE "sites_cms"."enum_site_settings_design" ADD VALUE IF NOT EXISTS 'speakeasy';
  ALTER TYPE "sites_cms"."enum__site_settings_v_version_design" ADD VALUE IF NOT EXISTS 'speakeasy';
  ALTER TYPE "sites_cms"."enum_pages_blocks_hero_variant" ADD VALUE IF NOT EXISTS 'slideshow';
  ALTER TYPE "sites_cms"."enum__pages_v_blocks_hero_variant" ADD VALUE IF NOT EXISTS 'slideshow';
  ALTER TYPE "sites_cms"."enum_pages_blocks_menu_board_variant" ADD VALUE IF NOT EXISTS 'bar-card';
  ALTER TYPE "sites_cms"."enum__pages_v_blocks_menu_board_variant" ADD VALUE IF NOT EXISTS 'bar-card';
  ALTER TYPE "sites_cms"."enum_pages_blocks_gallery_variant" ADD VALUE IF NOT EXISTS 'edge-mosaic';
  ALTER TYPE "sites_cms"."enum__pages_v_blocks_gallery_variant" ADD VALUE IF NOT EXISTS 'edge-mosaic';
  ALTER TYPE "sites_cms"."enum_pages_blocks_cta_variant" ADD VALUE IF NOT EXISTS 'band';
  ALTER TYPE "sites_cms"."enum__pages_v_blocks_cta_variant" ADD VALUE IF NOT EXISTS 'band';
  ALTER TYPE "sites_cms"."enum_pages_blocks_media_feature_variant" ADD VALUE IF NOT EXISTS 'split-large';
  ALTER TYPE "sites_cms"."enum__pages_v_blocks_media_feature_variant" ADD VALUE IF NOT EXISTS 'split-large';
  CREATE TYPE "sites_cms"."enum_pages_blocks_menu_board_ordering" AS ENUM('off', 'cart');
  CREATE TYPE "sites_cms"."enum__pages_v_blocks_menu_board_ordering" AS ENUM('off', 'cart');
  CREATE TYPE "sites_cms"."enum_pages_blocks_venue_spaces_variant" AS ENUM('panels');
  CREATE TYPE "sites_cms"."enum__pages_v_blocks_venue_spaces_variant" AS ENUM('panels');
  ALTER TABLE "sites_cms"."pages_blocks_menu_board" ADD COLUMN IF NOT EXISTS "ordering" "sites_cms"."enum_pages_blocks_menu_board_ordering";
  ALTER TABLE "sites_cms"."_pages_v_blocks_menu_board" ADD COLUMN IF NOT EXISTS "ordering" "sites_cms"."enum__pages_v_blocks_menu_board_ordering";
  CREATE TABLE "sites_cms"."pages_blocks_hero_slides" (
	"_order" integer NOT NULL,
	"_parent_id" varchar NOT NULL,
	"id" varchar PRIMARY KEY NOT NULL,
	"media_id" uuid,
	"alt" varchar
  );
  CREATE TABLE "sites_cms"."_pages_v_blocks_hero_slides" (
	"_order" integer NOT NULL,
	"_parent_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"media_id" uuid,
	"alt" varchar,
	"_uuid" varchar
  );
  CREATE TABLE "sites_cms"."pages_blocks_menu_board_section_images" (
	"_order" integer NOT NULL,
	"_parent_id" varchar NOT NULL,
	"id" varchar PRIMARY KEY NOT NULL,
	"media_id" uuid,
	"alt" varchar
  );
  CREATE TABLE "sites_cms"."_pages_v_blocks_menu_board_section_images" (
	"_order" integer NOT NULL,
	"_parent_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"media_id" uuid,
	"alt" varchar,
	"_uuid" varchar
  );
  CREATE TABLE "sites_cms"."pages_blocks_venue_spaces" (
	"_order" integer NOT NULL,
	"_parent_id" uuid NOT NULL,
	"_path" text NOT NULL,
	"id" varchar PRIMARY KEY NOT NULL,
	"eyebrow" varchar,
	"heading" varchar,
	"intro" varchar,
	"variant" "sites_cms"."enum_pages_blocks_venue_spaces_variant",
	"review" jsonb,
	"block_name" varchar
  );
  CREATE TABLE "sites_cms"."_pages_v_blocks_venue_spaces" (
	"_order" integer NOT NULL,
	"_parent_id" uuid NOT NULL,
	"_path" text NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"eyebrow" varchar,
	"heading" varchar,
	"intro" varchar,
	"variant" "sites_cms"."enum__pages_v_blocks_venue_spaces_variant",
	"review" jsonb,
	"_uuid" varchar,
	"block_name" varchar
  );
  ALTER TABLE "sites_cms"."pages_blocks_hero_slides" ADD CONSTRAINT "pages_blocks_hero_slides_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "sites_cms"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "sites_cms"."pages_blocks_hero_slides" ADD CONSTRAINT "pages_blocks_hero_slides_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "sites_cms"."pages_blocks_hero"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "sites_cms"."_pages_v_blocks_hero_slides" ADD CONSTRAINT "_pages_v_blocks_hero_slides_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "sites_cms"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "sites_cms"."_pages_v_blocks_hero_slides" ADD CONSTRAINT "_pages_v_blocks_hero_slides_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "sites_cms"."_pages_v_blocks_hero"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "sites_cms"."pages_blocks_menu_board_section_images" ADD CONSTRAINT "pages_blocks_menu_board_section_images_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "sites_cms"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "sites_cms"."pages_blocks_menu_board_section_images" ADD CONSTRAINT "pages_blocks_menu_board_section_images_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "sites_cms"."pages_blocks_menu_board"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "sites_cms"."_pages_v_blocks_menu_board_section_images" ADD CONSTRAINT "_pages_v_blocks_menu_board_section_images_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "sites_cms"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "sites_cms"."_pages_v_blocks_menu_board_section_images" ADD CONSTRAINT "_pages_v_blocks_menu_board_section_images_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "sites_cms"."_pages_v_blocks_menu_board"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "sites_cms"."pages_blocks_venue_spaces" ADD CONSTRAINT "pages_blocks_venue_spaces_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "sites_cms"."pages"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "sites_cms"."_pages_v_blocks_venue_spaces" ADD CONSTRAINT "_pages_v_blocks_venue_spaces_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "sites_cms"."_pages_v"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "pages_blocks_hero_slides_order_idx" ON "sites_cms"."pages_blocks_hero_slides" USING btree ("_order");
  CREATE INDEX "pages_blocks_hero_slides_parent_id_idx" ON "sites_cms"."pages_blocks_hero_slides" USING btree ("_parent_id");
  CREATE INDEX "pages_blocks_hero_slides_media_idx" ON "sites_cms"."pages_blocks_hero_slides" USING btree ("media_id");
  CREATE INDEX "_pages_v_blocks_hero_slides_order_idx" ON "sites_cms"."_pages_v_blocks_hero_slides" USING btree ("_order");
  CREATE INDEX "_pages_v_blocks_hero_slides_parent_id_idx" ON "sites_cms"."_pages_v_blocks_hero_slides" USING btree ("_parent_id");
  CREATE INDEX "_pages_v_blocks_hero_slides_media_idx" ON "sites_cms"."_pages_v_blocks_hero_slides" USING btree ("media_id");
  CREATE INDEX "pages_blocks_menu_board_section_images_order_idx" ON "sites_cms"."pages_blocks_menu_board_section_images" USING btree ("_order");
  CREATE INDEX "pages_blocks_menu_board_section_images_parent_id_idx" ON "sites_cms"."pages_blocks_menu_board_section_images" USING btree ("_parent_id");
  CREATE INDEX "pages_blocks_menu_board_section_images_media_idx" ON "sites_cms"."pages_blocks_menu_board_section_images" USING btree ("media_id");
  CREATE INDEX "_pages_v_blocks_menu_board_section_images_order_idx" ON "sites_cms"."_pages_v_blocks_menu_board_section_images" USING btree ("_order");
  CREATE INDEX "_pages_v_blocks_menu_board_section_images_parent_id_idx" ON "sites_cms"."_pages_v_blocks_menu_board_section_images" USING btree ("_parent_id");
  CREATE INDEX "_pages_v_blocks_menu_board_section_images_media_idx" ON "sites_cms"."_pages_v_blocks_menu_board_section_images" USING btree ("media_id");
  CREATE INDEX "pages_blocks_venue_spaces_order_idx" ON "sites_cms"."pages_blocks_venue_spaces" USING btree ("_order");
  CREATE INDEX "pages_blocks_venue_spaces_parent_id_idx" ON "sites_cms"."pages_blocks_venue_spaces" USING btree ("_parent_id");
  CREATE INDEX "pages_blocks_venue_spaces_path_idx" ON "sites_cms"."pages_blocks_venue_spaces" USING btree ("_path");
  CREATE INDEX "_pages_v_blocks_venue_spaces_order_idx" ON "sites_cms"."_pages_v_blocks_venue_spaces" USING btree ("_order");
  CREATE INDEX "_pages_v_blocks_venue_spaces_parent_id_idx" ON "sites_cms"."_pages_v_blocks_venue_spaces" USING btree ("_parent_id");
  CREATE INDEX "_pages_v_blocks_venue_spaces_path_idx" ON "sites_cms"."_pages_v_blocks_venue_spaces" USING btree ("_path");
  `)
}

/* Postgres cannot drop an enum value; the added design key and layouts stay (no stored site or block may use them after a down). */
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  DROP TABLE IF EXISTS "sites_cms"."pages_blocks_hero_slides" CASCADE;
  DROP TABLE IF EXISTS "sites_cms"."_pages_v_blocks_hero_slides" CASCADE;
  DROP TABLE IF EXISTS "sites_cms"."pages_blocks_menu_board_section_images" CASCADE;
  DROP TABLE IF EXISTS "sites_cms"."_pages_v_blocks_menu_board_section_images" CASCADE;
  DROP TABLE IF EXISTS "sites_cms"."pages_blocks_venue_spaces" CASCADE;
  DROP TABLE IF EXISTS "sites_cms"."_pages_v_blocks_venue_spaces" CASCADE;
  ALTER TABLE "sites_cms"."pages_blocks_menu_board" DROP COLUMN IF EXISTS "ordering";
  ALTER TABLE "sites_cms"."_pages_v_blocks_menu_board" DROP COLUMN IF EXISTS "ordering";
  DROP TYPE IF EXISTS "sites_cms"."enum_pages_blocks_menu_board_ordering";
  DROP TYPE IF EXISTS "sites_cms"."enum__pages_v_blocks_menu_board_ordering";
  DROP TYPE IF EXISTS "sites_cms"."enum_pages_blocks_venue_spaces_variant";
  DROP TYPE IF EXISTS "sites_cms"."enum__pages_v_blocks_venue_spaces_variant";
  `)
}
