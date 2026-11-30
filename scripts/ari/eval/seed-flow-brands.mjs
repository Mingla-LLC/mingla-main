#!/usr/bin/env node
/**
 * #3355 P10 — synthetic brands for Ari's live flow evals (SPEC §7.2).
 *
 * LOCAL ONLY. Refuses any non-loopback URL before the first request (the
 * check is in `localConfig`). Idempotent: re-running finds the same test
 * accounts and brands by email and slug and only fills what is missing.
 *
 * Test accounts use the reserved `.test` domain. Their password lives in this
 * file only; nothing here prints it or any key.
 *
 * Brands (only the ones an eval uses):
 * - B-New  "Lantern Supper Club" — just created, GB, owner + admin, no
 *          contact, media or payments.
 * - B-Sell "Afterglow Sessions" — Stripe charges on, payouts off; the owner
 *          accepted the Organiser Terms; an event manager who has not.
 * - B-NG   "Harmattan Kitchen" — NG, NGN, Paystack hold rail (sell before
 *          bank), with one approved Stay venue in Lagos.
 * - B-Recon is not seeded: resolving a currency change is handed to the
 *   model lane (moneyGate `resolve_currency` delegates), which the local
 *   model cannot drive, so no eval uses it.
 *
 * Usage: node scripts/ari/eval/seed-flow-brands.mjs --env-file=<local env>
 */

import { localConfig, serviceRest, signIn } from "./flows/lib.mjs";

// Local test-account password (synthetic; local stack only).
export const FLOW_EVAL_PASSWORD = "flow-eval-3355-local-only";
export const FLOW_LAB_ADMIN_EMAIL = "flow-lab-admin@example.test";

export const FLOW_ACCOUNTS = Object.freeze({
  new_owner: "flow-new-owner@example.test",
  new_admin: "flow-new-admin@example.test",
  sell_owner: "flow-sell-owner@example.test",
  sell_event_manager: "flow-sell-events@example.test",
  ng_owner: "flow-ng-owner@example.test",
  kunle_owner: "flow-kunle-owner@example.test",
  kunle_scanner: "flow-kunle-scanner@example.test",
  kunle_pending: "flow-kunle-pending@example.test",
});

export const FLOW_BRANDS = Object.freeze({
  new: {
    name: "Lantern Supper Club",
    slug: "flow-eval-lantern-supper-club",
    owner: "new_owner",
    team: [{ account: "new_admin", role: "brand_admin", terms: false }],
    columns: {
      country_code: "GB",
      default_currency: "GBP",
      kind: "popup",
    },
  },
  sell: {
    name: "Afterglow Sessions",
    slug: "flow-eval-afterglow-sessions",
    owner: "sell_owner",
    owner_terms: true,
    team: [
      {
        account: "sell_event_manager",
        role: "event_manager",
        terms: false,
      },
    ],
    columns: {
      country_code: "GB",
      default_currency: "GBP",
      kind: "popup",
      stripe_connect_id: "acct_floweval3355sell",
      stripe_charges_enabled: true,
      stripe_payouts_enabled: false,
    },
    stripe: {
      stripe_account_id: "acct_floweval3355sell",
      charges_enabled: true,
      payouts_enabled: false,
      country: "GB",
      default_currency: "GBP",
    },
  },
  ng: {
    name: "Harmattan Kitchen",
    slug: "flow-eval-harmattan-kitchen",
    owner: "ng_owner",
    owner_terms: true,
    team: [],
    columns: {
      country_code: "NG",
      default_currency: "NGN",
      pricing_region: "NG",
      pricing_currency: "NGN",
      payment_provider: "paystack",
      payment_country: "NG",
      payout_hold_cutover_at: "2026-10-01T00:00:00Z",
      kind: "popup",
    },
    stay_venue: {
      name: "Harmattan Lagoon House",
      slug: "flowevalharmattanlagoon",
      lat: 6.4281,
      lng: 3.4219,
      city: "Lagos",
      country_code: "NG",
      address: "12 Adeola Odeku Street, Victoria Island, Lagos",
      venue_category: "stay",
      claim_status: "verified",
      coordinate_precision: "exact",
    },
  },
  kunle: {
    name: "Kunle Test Co",
    slug: "flow-eval-kunle-test-co",
    owner: "kunle_owner",
    owner_terms: true,
    team: [{ account: "kunle_scanner", role: "scanner", terms: false }],
    pending_team: [{ account: "kunle_pending", role: "scanner" }],
    columns: {
      country_code: "NG",
      default_currency: "NGN",
      default_timezone: "Africa/Lagos",
      pricing_region: "NG",
      pricing_currency: "NGN",
      payment_provider: "paystack",
      payment_country: "NG",
      kind: "popup",
    },
    official_group: true,
  },
  kunle_other: {
    name: "Kunle Other Brand",
    slug: "flow-eval-kunle-other-brand",
    owner: "kunle_owner",
    owner_terms: true,
    team: [],
    columns: {
      country_code: "NG",
      default_currency: "NGN",
      default_timezone: "Africa/Lagos",
      kind: "popup",
    },
  },
});

const TERMS_VERSION = "1.0";

const EVAL_FEATURE_FLAGS = Object.freeze([
  "contact_import_v1",
  "discounts_enabled",
]);

async function ensureEvalFeatureFlags(rest) {
  for (const flagKey of EVAL_FEATURE_FLAGS) {
    const rows = await rest.select(
      "feature_flags",
      `select=flag_key,is_enabled&flag_key=eq.${flagKey}`,
    );
    if (rows.length === 0) {
      await rest.insert("feature_flags", {
        flag_key: flagKey,
        is_enabled: true,
        description: "Local Ari live-eval fixture",
      });
    } else if (rows[0].is_enabled !== true) {
      await rest.update("feature_flags", `flag_key=eq.${flagKey}`, {
        is_enabled: true,
      });
    }
  }
}

async function ensureUser(rest, email) {
  // The admin list is small locally; find by email, else create confirmed.
  for (let page = 1; page <= 20; page += 1) {
    const data = await rest.auth(
      "GET",
      `/admin/users?page=${page}&per_page=200`,
    );
    const users = data?.users ?? [];
    const found = users.find((user) => user.email === email);
    if (found) return found.id;
    if (users.length < 200) break;
  }
  const created = await rest.auth("POST", "/admin/users", {
    email,
    password: FLOW_EVAL_PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: email.split("@")[0] },
  });
  return created.id;
}

/** Dedicated local-only Admin identity for governed Improvement Lab RPCs. */
export async function localLabAdminAuth(config = localConfig()) {
  const rest = serviceRest(config);
  await ensureUser(rest, FLOW_LAB_ADMIN_EMAIL);
  const existing = await rest.select(
    "admin_users",
    `select=id,status&email=eq.${encodeURIComponent(FLOW_LAB_ADMIN_EMAIL)}&limit=1`,
  );
  if (existing.length === 0) {
    await rest.insert("admin_users", {
      email: FLOW_LAB_ADMIN_EMAIL,
      role: "admin",
      status: "active",
      accepted_at: new Date().toISOString(),
    });
  } else if (existing[0].status !== "active") {
    await rest.update("admin_users", `id=eq.${existing[0].id}`, {
      role: "admin",
      status: "active",
      accepted_at: new Date().toISOString(),
    });
  }
  return await signIn(config, FLOW_LAB_ADMIN_EMAIL, FLOW_EVAL_PASSWORD);
}

async function ensureCreatorAccount(rest, userId) {
  // The Host creates this row at first sign-in; brands.account_id needs it.
  const rows = await rest.select(
    "creator_accounts",
    `select=id&id=eq.${userId}`,
  );
  if (rows.length === 0) await rest.insert("creator_accounts", { id: userId });
}

async function ensureBrand(rest, spec, ownerId) {
  await ensureCreatorAccount(rest, ownerId);
  const existing = await rest.select(
    "brands",
    `select=id&slug=eq.${spec.slug}&deleted_at=is.null`,
  );
  if (existing.length > 0) return existing[0].id;
  const [row] = await rest.insert("brands", {
    account_id: ownerId,
    name: spec.name,
    slug: spec.slug,
    ...spec.columns,
  });
  return row.id;
}

async function ensureMember(rest, brandId, userId, role, terms) {
  const rows = await rest.select(
    "brand_team_members",
    `select=id,role,mingla_tos_version_accepted&brand_id=eq.${brandId}&user_id=eq.${userId}&removed_at=is.null`,
  );
  const now = new Date().toISOString();
  const termsPatch = terms
    ? {
        mingla_tos_accepted_at: now,
        mingla_tos_version_accepted: TERMS_VERSION,
      }
    : { mingla_tos_accepted_at: null, mingla_tos_version_accepted: null };
  if (rows.length === 0) {
    await rest.insert("brand_team_members", {
      brand_id: brandId,
      user_id: userId,
      role,
      accepted_at: now,
      ...termsPatch,
    });
    return;
  }
  const accepted = rows[0].mingla_tos_version_accepted === TERMS_VERSION;
  if (rows[0].role !== role || accepted !== terms) {
    await rest.update("brand_team_members", `id=eq.${rows[0].id}`, {
      role,
      ...(accepted !== terms ? termsPatch : {}),
    });
  }
}

async function ensurePendingMember(
  rest,
  brandId,
  ownerId,
  userId,
  email,
  role,
) {
  const rows = await rest.select(
    "brand_team_members",
    `select=id&brand_id=eq.${brandId}&user_id=eq.${userId}&removed_at=is.null`,
  );
  if (role === "scanner") {
    // A pending scanner belongs to scanner_invitations, not the active team
    // table. Remove an older malformed local fixture before seeding the real
    // pending invite so list_brand_team reports the same states as Host.
    for (const row of rows) {
      await rest.remove("brand_team_members", `id=eq.${row.id}`);
    }
    const pending = await rest.select(
      "scanner_invitations",
      `select=id&brand_id=eq.${brandId}&email=eq.${encodeURIComponent(
        email,
      )}&status=eq.pending`,
    );
    if (pending.length === 0) {
      await rest.insert("scanner_invitations", {
        brand_id: brandId,
        event_id: null,
        scope: "brand",
        email,
        invitee_name: "Pending Scanner",
        permissions: { canScan: true, canAcceptPayments: false },
        invited_by: ownerId,
        token_hash: `flow-eval-${brandId}-${userId}`,
        expires_at: "2030-01-01T00:00:00Z",
        status: "pending",
      });
    }
    return;
  }
  if (rows.length === 0) {
    await rest.insert("brand_team_members", {
      brand_id: brandId,
      user_id: userId,
      role,
      accepted_at: null,
    });
  }
}

/**
 * Local only: moves the synthetic accounts' counted Ari turns out of the
 * 24-hour window. One full eval run uses ~80 owner turns (every card tap is
 * an owner turn) and the cap is 200 a day, so without this a second run the
 * same day is refused with RATE_LIMITED. Rows are kept, only aged.
 */
export async function resetTurnWindow(rest, userIds) {
  const aged = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
  for (const userId of userIds) {
    await rest.update(
      "agent_turn_attempts",
      `user_id=eq.${userId}&counted_at=gt.${aged}`,
      { counted_at: aged },
    );
  }
}

export async function seedFlowBrands(config = localConfig()) {
  const rest = serviceRest(config);
  await ensureEvalFeatureFlags(rest);
  const users = {};
  for (const [key, email] of Object.entries(FLOW_ACCOUNTS)) {
    users[key] = await ensureUser(rest, email);
  }
  const brands = {};
  for (const [key, spec] of Object.entries(FLOW_BRANDS)) {
    const ownerId = users[spec.owner];
    const brandId = await ensureBrand(rest, spec, ownerId);
    await ensureMember(
      rest,
      brandId,
      ownerId,
      "brand_owner",
      !!spec.owner_terms,
    );
    for (const member of spec.team) {
      await ensureMember(
        rest,
        brandId,
        users[member.account],
        member.role,
        member.terms,
      );
    }
    for (const member of spec.pending_team ?? []) {
      await ensurePendingMember(
        rest,
        brandId,
        ownerId,
        users[member.account],
        FLOW_ACCOUNTS[member.account],
        member.role,
      );
    }
    if (spec.stripe) {
      const rows = await rest.select(
        "stripe_connect_accounts",
        `select=id&brand_id=eq.${brandId}`,
      );
      if (rows.length === 0) {
        await rest.insert("stripe_connect_accounts", {
          brand_id: brandId,
          ...spec.stripe,
        });
      }
    }
    if (spec.stay_venue) {
      const rows = await rest.select(
        "venue_listings",
        `select=id&brand_id=eq.${brandId}&slug=eq.${spec.stay_venue.slug}`,
      );
      if (rows.length === 0) {
        await rest.insert("venue_listings", {
          brand_id: brandId,
          ...spec.stay_venue,
        });
      }
    }
    if (spec.official_group) {
      await rest.rpc("issue_3720_ensure_official_brand_group", {
        p_brand_id: brandId,
      });
    }
    brands[key] = brandId;
  }
  return { users, brands };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { brands } = await seedFlowBrands();
  // Ids only: no emails' passwords, no keys.
  console.log(JSON.stringify({ seeded: brands }, null, 2));
}
