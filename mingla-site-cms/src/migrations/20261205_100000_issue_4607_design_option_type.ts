import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

/*
 * #4607 (Maison compact type) — SiteSettings' `design_options` group gains
 * `type` ('compact'; null = Standard, the design's own sizes), on the live
 * table and the version table (`_site_settings_v`). Additive only: one enum
 * per table, two nullable columns, no defaults (an artifact without the
 * option is unchanged). Payload's own naming for a group's select, exactly
 * as #4575's `cover` and `photos` (20261123_100000_issue_4575_design_options).
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  CREATE TYPE "sites_cms"."enum_site_settings_design_options_type" AS ENUM('compact');
  CREATE TYPE "sites_cms"."enum__site_settings_v_version_design_options_type" AS ENUM('compact');
  ALTER TABLE "sites_cms"."site_settings" ADD COLUMN "design_options_type" "sites_cms"."enum_site_settings_design_options_type";
  ALTER TABLE "sites_cms"."_site_settings_v" ADD COLUMN "version_design_options_type" "sites_cms"."enum__site_settings_v_version_design_options_type";`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE "sites_cms"."site_settings" DROP COLUMN "design_options_type";
  ALTER TABLE "sites_cms"."_site_settings_v" DROP COLUMN "version_design_options_type";
  DROP TYPE "sites_cms"."enum_site_settings_design_options_type";
  DROP TYPE "sites_cms"."enum__site_settings_v_version_design_options_type";`)
}
