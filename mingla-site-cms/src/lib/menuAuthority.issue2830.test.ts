/*
 * #3149 wave 5 — TWO PINNED EXPRESSIONS WERE RE-PINNED. [TEST-MOD-APPROVED #3149]
 *
 * Not wrong when written. `include` had to become a repeatable parameter so one
 * projection can carry the menu AND the venue slugs a booking button needs —
 * `set` would have made asking for one silently drop the other — so the gateway
 * appends and the callback reads the list. The assertion itself is unchanged:
 * the menu is read only when a page actually shows one. A further assertion was
 * ADDED so the venue read is gated on its own flag rather than the menu's.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * #2830 -- Mingla stays the authority for the menu.
 *
 * The Sites renderer only ever had `menu_link`: a button pointing at a PDF, so
 * a restaurant's actual menu could not appear on its own website. gogi's is 48
 * items and Mingla already owns them.
 *
 * The failure this guards against is a website that keeps its OWN copy of what
 * a restaurant sells. If a brand could type items into Payload, the site and
 * the app would drift, and a customer would read one price on the website and
 * pay another in the app.
 */
const read = (relative: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relative), "utf8");

const blocks = read("src/blocks/siteBlocks.ts");
const builder = read("src/lib/artifactBuilder.ts");
const gateway = read("src/lib/gateway.ts");
const migrationSource = read(
  "../supabase/migrations/20270617002830_issue_2830_brand_site_menu_projection.sql",
);
/*
 * SQL with its comments stripped. FIVE separate assertions in this issue have
 * now flagged a word inside a comment and reported a defect that was not there
 * -- including, twice, a comment written specifically to explain the bug the
 * assertion guards. Every check below reads the executable statements only.
 */
const migration = migrationSource
  .replace(/--[^\n]*/g, "")
  .replace(/\/\*[\s\S]*?\*\//g, "");
const callback = read("../supabase/functions/brand-site-cms-callback/index.ts");

describe("#2830 the menu belongs to Mingla", () => {
  it("the Payload block carries presentation ONLY -- no items, no prices", () => {
    // Slice to the NEXT block, whatever it is. Naming a specific neighbour
    // broke the moment new blocks were inserted between them, and the failure
    // looked like the menu block had grown fields it had not.
    const block = blocks.slice(blocks.indexOf('slug: "menu_board"'));
    const next = block.indexOf('slug: "', 'slug: "menu_board"'.length);
    const menuBlock = next === -1 ? block : block.slice(0, next);
    expect(menuBlock).toContain('short("heading"');
    expect(menuBlock).toContain('name: "note"');
    /*
     * Match FIELD DEFINITIONS, not the word. The block's own help text says
     * "Items and prices come from your Mingla menu", and a substring check on
     * "price" flagged that sentence -- the same match-the-comment trap the
     * #2830 leak guard has. What must not exist is a field a brand can type
     * into, so assert on the field-name form.
     */
    const fieldNames = [...menuBlock.matchAll(/name:\s*"([a-z_]+)"/g)].map(
      (match) => match[1],
    );
    const arrayFields = [...menuBlock.matchAll(/type:\s*"(array|group)"/g)];
    // #4607 — `ordering` (off: order from the table QR) and `section_images`
    // (pictures beside the sections: a media relation and its description) are
    // presentation too; the one array holds pictures, never a dish or a price.
    expect(fieldNames.sort()).toEqual(["note", "ordering", "section_images"]);
    expect(arrayFields).toHaveLength(1);
    expect(menuBlock).toContain("fields: [readyMedia(), accessibleAlt()]");
    for (const forbidden of ["price", "items", "currency"]) {
      expect(fieldNames).not.toContain(forbidden);
    }
  });

  it("items are projected from Mingla at publish time", () => {
    expect(builder).toContain('block.blockType === "menu_board"');
    expect(builder).toContain("menuSections");
    expect(builder).toContain("readCoreProjection");
  });

  it("the menu is read ONLY when a page actually shows one", () => {
    /*
     * #3149 wave 5 — the two expressions below were re-pinned, NOT relaxed.
     *
     * `include` became a repeatable parameter so the same projection can also
     * carry the venue slugs a booking button needs. The gateway therefore
     * APPENDS rather than sets — setting would have made asking for one
     * silently drop the other — and the callback reads the list rather than
     * comparing the single value with `===`. What is being asserted is
     * unchanged: the menu is fetched only when a page actually shows one.
     */
    expect(builder).toContain("wantsMenu");
    expect(gateway).toContain('if (includeMenu) query.append("include", "menu")');
    expect(callback).toContain('searchParams.getAll("include")');
    expect(callback).toContain('includes.has("menu")');
    // And the venue read is gated on its own flag, not carried by the menu's.
    expect(gateway).toContain('if (includeVenue) query.append("include", "venue")');
  });

  it("a price is never defaulted, in SQL or in the builder", () => {
    expect(builder).toContain(
      'price_minor: typeof row.price_cents === "number" ? row.price_cents : null',
    );
    expect(builder).toContain(
      'currency: typeof row.currency === "string" ? row.currency : null',
    );
    /*
     * Scoped to the PROJECTION, which is what feeds the website. The
     * fingerprint function further down deliberately coalesces a NULL price to
     * the literal 'null' so the digest is stable -- that is a hash input, not a
     * price anyone reads, and a file-wide ban flagged it. The rule is "the menu
     * the website renders never carries a defaulted price", so assert it where
     * that menu is built.
     */
    const projection = migration.slice(
      migration.indexOf("FUNCTION public.brand_site_menu_projection"),
      migration.indexOf("FUNCTION public.brand_site_orderable_venue"),
    );
    expect(projection.length).toBeGreaterThan(200);
    expect(projection).not.toMatch(/COALESCE\s*\(\s*mi\.price_cents/i);
    expect(projection).not.toMatch(/COALESCE\s*\(\s*mi\.currency/i);
    expect(projection).toContain("mi.price_cents,");
  });

  it("Mingla's own ordering survives to the website", () => {
    expect(migration).toContain(
      "ORDER BY m.sort_order, m.name, mi.sort_order, mi.name",
    );
  });

  it("only active menus and available items reach a published site", () => {
    expect(migration).toContain("m.is_active = true");
    expect(migration).toContain("mi.is_available = true");
  });

  it("the projection is service-role only, never anon", () => {
    expect(migration).toContain(
      "REVOKE ALL ON FUNCTION public.brand_site_menu_projection(uuid)",
    );
    expect(migration).toContain("FROM PUBLIC, anon, authenticated");
    expect(migration).toContain("TO service_role");
    expect(migration).toContain("SECURITY DEFINER");
    expect(migration).toContain("SET search_path TO 'public', 'pg_temp'");
  });

  it("an unknown site raises rather than publishing an empty menu", () => {
    expect(migration).toContain("INTO STRICT v_brand_id");
  });

  it("an empty menu drops the block instead of publishing a bare heading", () => {
    expect(builder).toContain("if (!menuSections.length) return null;");
  });

  it("no Mingla menu means no Menu TAB, not an empty page", () => {
    // The block drops when there are no items, and a non-home page whose
    // blocks all dropped disables itself -- so the tab leaves the navigation
    // and the sitemap with it.
    expect(builder).toContain("if (!menuSections.length) return null;");
    // #2829 W2 — the home page is the page with no slug (roles are gone).
    expect(builder).toContain(
      // #4453 m7c — "Keep exploring" (page_links) alone is not content, so the test is stricter than length > 0.
      'enabled: isHome ? page.enabled === true : page.enabled === true && rendered.some((block) => block?.type !== "page_links")',
    );
  });

  it("the home page is never auto-removed", () => {
    expect(builder).toContain("const isHome = isHomePage(page);");
  });

  it("never aggregates a uuid -- Postgres has no min(uuid)", () => {
    // The function was created successfully and threw on EVERY call. The
    // migration applied, the typecheck passed, the tests passed; only calling
    // it against real data found it. This pins the shape that cannot be
    // written wrong the same way twice.
    expect(migration).not.toMatch(/\bmin\s*\(\s*vl\.id\s*\)/i);
    expect(migration).not.toMatch(/\b(min|max)\s*\([a-z_]*\.?id\s*\)/i);
    expect(migration).toContain("SELECT count(*) INTO v_count");
    expect(migration).toContain("LIMIT 1");
  });

  it("ordering resolves ONE verified venue, and never guesses", () => {
    expect(migration).toContain("brand_site_orderable_venue");
    expect(migration).toContain("claim_status = 'verified'");
    expect(migration).toContain("IF v_count <> 1 THEN");
    expect(migration).toContain("RETURN NULL;");
  });

  it("the venue reaches the artifact so the cart knows where to send an order", () => {
    // #4607 C.1.6 — unless the menu's ordering is "off" (the table QR takes orders).
    expect(builder).toContain('venue_id: raw.ordering === "off" ? null : menuVenueId');
    expect(callback).toContain("brand_site_orderable_venue");
  });

  it("each item carries its Mingla id, which is what the cart orders by", () => {
    expect(builder).toContain("id: String(row.item_id)");
  });
});
