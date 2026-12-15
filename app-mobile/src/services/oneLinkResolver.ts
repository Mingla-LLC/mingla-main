/**
 * OneLink Resolver — ORCH-1318 [appsflyer-onelink-deferred-deeplinking].
 *
 * The ONE pure function that converts a resolved AppsFlyer OneLink payload
 * (`UnifiedDeepLinkData.data`) into a typed navigation destination. This is the
 * single dispatch point (invariant I-ONELINK-SINGLE-RESOLVER): exactly ONE
 * definition lives here and exactly ONE call site consumes it (the `onDeepLink`
 * handler in `appsFlyerService.ts`, forwarded to the UI dispatcher in
 * `app/index.tsx`). There is NO second inline payload→nav mapping anywhere.
 *
 * Payload contract (SPEC §B.1):
 *   deep_link_value ∈ {brand, event, trip, experience, referral, internal, follow_invite,
 *                      friend_invite, friend_share, group_invite}
 *   deep_link_sub1  = primary slug (brandSlug for entities; referral_code for
 *                     `referral`; a `mingla://` path for `internal`)
 *   deep_link_sub2  = secondary slug (eventSlug/tripSlug/experienceSlug)
 *   af_sub1         = optional referral_code carried alongside ANY entity link
 *   deep_link_sub3  = optional landing discriminator ('guest-list') — ORCH-1342
 *
 * PURE by contract: no imports, no RN deps, never throws, never navigates,
 * returns `null` on unknown / half-formed input — mirroring
 * `deepLinkService.parseDeepLink`'s null-on-unknown contract so the two nav
 * systems can never disagree (SPEC §B.2 / §1).
 */

export type OneLinkDestination =
  | { kind: 'content_share'; code: string }
  | { kind: 'share'; shareType: 'place' | 'curated'; shareId: string; referralCode?: string }
  | { kind: 'entity'; entity: 'brand'; brandSlug: string; referralCode?: string }
  | {
      kind: 'entity';
      entity: 'event' | 'trip' | 'experience' | 'venue';
      brandSlug: string;
      entitySlug: string;
      referralCode?: string;
      /**
       * ORCH-1342 [web-see-whos-going-funnel] — optional landing discriminator
       * (`deep_link_sub3`). Present ONLY on the exact lowercase token
       * 'guest-list'; any other value is OMITTED so the entity link still
       * resolves and navigates normally (graceful degrade — a bad landing must
       * never kill the link). The `brand` variant does NOT carry it (a guest
       * list is event-scoped). Parsed HERE and ONLY here
       * (I-PROPOSED-1342-LANDING-SINGLE-PARSE; I-ONELINK-SINGLE-RESOLVER —
       * extended IN PLACE, no second parser anywhere).
       */
      landing?: 'guest-list';
      /** #4764 — a Guest list only invite token carried from the RSVP page (deep_link_sub4). */
      inviteToken?: string;
    }
  | { kind: 'internal'; url: string } // a mingla:// path → deepLinkService
  | { kind: 'referral'; referralCode: string }
  /** #3682 Wave 2.5 — web follow-by-email invite (token in deep_link_sub1). */
  | { kind: 'follow_invite'; token: string }
  | { kind: 'claim'; code: string }
  /**
   * Issue #4114 — a friend's text invite (send-pair-request Tier 3). The invite
   * token rides in deep_link_sub1; the inviter's referral code in af_sub1.
   */
  | { kind: 'friend_invite'; token: string; referralCode?: string }
  /**
   * Issue #4261 — a person's reusable invite link (friend_share_links.token in
   * deep_link_sub1, their referral code in af_sub1).
   */
  | { kind: 'friend_share'; token: string; referralCode?: string }
  /**
   * Issue #4261 — a group chat's link (group_invite_links.token in
   * deep_link_sub1) and, optionally, the sharer's friend_share token in
   * deep_link_sub2 so the joiner is connected to whoever shared it.
   */
  | { kind: 'group_invite'; groupToken: string; shareToken?: string; referralCode?: string }
  /**
   * Issue #4508 — an RSVP guest's link ("{Inviter} saved you a spot"): the
   * guest's claim code in deep_link_sub1 (claim-link alphabet, 10 chars).
   */
  | { kind: 'rsvp_guest'; code: string }
  /**
   * Issue #4912 — a city ad's link: the live city's slug in deep_link_sub1
   * (`lagos`, `new-york-city`). Onboarding presets that city.
   */
  | { kind: 'city'; citySlug: string }
  | null;

const OPAQUE_SHARE_ID_RE = /^[a-f0-9]{36}$/;
const CONTENT_SHARE_CODE_RE = /^[0-9A-Za-z]{16}$/;
const REFERRAL_CODE_RE = /^[0-9A-Za-z][0-9A-Za-z-]{0,63}$/;
const CLAIM_CODE_RE = /^[0-9A-Za-z]{10}$/;
// Issue #4508 — claim codes are minted from 0-9 plus Crockford letters.
const RSVP_GUEST_CODE_RE = /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{10}$/;
const FRIEND_INVITE_TOKEN_RE = /^[0-9a-f]{32,64}$/;
// Issue #4261 — friend_share_links / group_invite_links tokens (16 random bytes, hex).
const LINK_TOKEN_RE = /^[0-9a-f]{32}$/;
export const isOpaqueShareId = (value: unknown): value is string =>
  typeof value === 'string' && OPAQUE_SHARE_ID_RE.test(value);
export const isContentShareCode = (value: unknown): value is string =>
  typeof value === 'string' && CONTENT_SHARE_CODE_RE.test(value);
export const sanitizeReferralCode = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return REFERRAL_CODE_RE.test(normalized) ? normalized : null;
};

// Issue #4912 — a city ad link's slug: lower-case letters and digits in
// hyphen-separated words, at most 64 characters. Upper case is folded; anything
// else (spaces, accents, slashes, `%`, a leading or doubled hyphen) is refused.
const CITY_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const sanitizeCitySlug = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const slug = value.trim().toLowerCase();
  if (slug.length === 0 || slug.length > 64) return null;
  return CITY_SLUG_RE.test(slug) ? slug : null;
};

export function resolveOneLinkDestination(data: Record<string, any>): OneLinkDestination {
  try {
    if (!data || typeof data !== 'object') return null;

    const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

    const rawType = str(data.deep_link_value).toLowerCase();
    const sub1 = str(data.deep_link_sub1);
    const sub2 = str(data.deep_link_sub2);
    // Any entity link may carry a referral code alongside it (referral + content
    // in one link — SPEC §B.1 af_sub1).
    const referralCode = sanitizeReferralCode(data.af_sub1) || undefined;

    // Missing type OR explicit `internal` may only route an actual `mingla://`
    // path through the existing deepLinkService state machine. Never reinterpret
    // an opaque share id or malformed payload as an internal destination.
    if (rawType === '' || rawType === 'internal') {
      return sub1.startsWith('mingla://') ? { kind: 'internal', url: sub1 } : null;
    }

    switch (rawType) {
      case 'content_share':
        if (!isContentShareCode(sub1)) return null;
        // Content-share install attribution is resolved privately by the web /
        // server handoff. Native receives only the opaque route code and must
        // never persist or apply raw af_sub1 referral data from this payload.
        return { kind: 'content_share', code: sub1 };
      case 'place':
      case 'curated':
        if (!isOpaqueShareId(sub1)) return null;
        return referralCode
          ? { kind: 'share', shareType: rawType, shareId: sub1, referralCode }
          : { kind: 'share', shareType: rawType, shareId: sub1 };
      case 'brand':
        if (!sub1) return null;
        return referralCode
          ? { kind: 'entity', entity: 'brand', brandSlug: sub1, referralCode }
          : { kind: 'entity', entity: 'brand', brandSlug: sub1 };

      case 'event':
      case 'trip':
      case 'experience':
      case 'venue': {
        // Never a half-formed route: both slugs are required, else `null`
        // (SPEC §B.5.1 — never push `/e/brand/undefined`).
        if (!sub1 || !sub2) return null;
        const entity = rawType as 'event' | 'trip' | 'experience' | 'venue';
        const dest: Exclude<
          Extract<OneLinkDestination, { kind: 'entity' }>,
          { entity: 'brand' }
        > = referralCode
          ? { kind: 'entity', entity, brandSlug: sub1, entitySlug: sub2, referralCode }
          : { kind: 'entity', entity, brandSlug: sub1, entitySlug: sub2 };
        // ORCH-1342 — landing discriminator (SPEC §4.5). Conditional inclusion
        // mirrors referralCode above: the key is added ONLY on the exact
        // lowercase token, so every pre-1342 payload produces a byte-identical
        // destination (the ORCH-1318 suite stays green unmodified). Absent /
        // garbage / future tokens → field omitted, destination unchanged.
        const landing = str(data.deep_link_sub3);
        if (landing === 'guest-list') dest.landing = 'guest-list';
        // #4764 — the invite rides along only on an event, only when well formed.
        const invite = str(data.deep_link_sub4);
        if (entity === 'event' && invite && /^[A-Za-z0-9_-]{32,128}$/.test(invite)) dest.inviteToken = invite;
        return dest;
      }

      case 'referral':
        // Attribution-only capture target (SPEC §E.1(b)); credit-apply is out of
        // scope for this build.
        const directReferralCode = sanitizeReferralCode(sub1);
        if (!directReferralCode) return null;
        return { kind: 'referral', referralCode: directReferralCode };

      case 'follow_invite':
        // #3682 Wave 2.5 — invite token only; email/brand resolve via edge.
        if (!sub1) return null;
        return { kind: 'follow_invite', token: sub1 };

      case 'friend_invite': {
        // Issue #4114 — never a half-formed invite: the token must be the
        // server's random hex token (pending_pair_invites.token).
        const token = sub1.toLowerCase();
        if (!FRIEND_INVITE_TOKEN_RE.test(token)) return null;
        return referralCode
          ? { kind: 'friend_invite', token, referralCode }
          : { kind: 'friend_invite', token };
      }

      case 'friend_share': {
        // Issue #4261 — never a half-formed share: exactly the server token.
        const token = sub1.toLowerCase();
        if (!LINK_TOKEN_RE.test(token)) return null;
        return referralCode
          ? { kind: 'friend_share', token, referralCode }
          : { kind: 'friend_share', token };
      }

      case 'group_invite': {
        // Issue #4261 — the group token is required; a present but malformed
        // share token kills the link (never a half-formed payload).
        const groupToken = sub1.toLowerCase();
        if (!LINK_TOKEN_RE.test(groupToken)) return null;
        const shareToken = sub2.toLowerCase();
        if (shareToken && !LINK_TOKEN_RE.test(shareToken)) return null;
        const dest: Extract<OneLinkDestination, { kind: 'group_invite' }> = { kind: 'group_invite', groupToken };
        if (shareToken) dest.shareToken = shareToken;
        if (referralCode) dest.referralCode = referralCode;
        return dest;
      }

      case 'claim':
        if (!CLAIM_CODE_RE.test(sub1)) return null;
        return { kind: 'claim', code: sub1.toUpperCase() };

      case 'city': {
        const citySlug = sanitizeCitySlug(sub1);
        return citySlug ? { kind: 'city', citySlug } : null;
      }
      case 'rsvp_guest': {
        // Issue #4508 — never a half-formed code.
        const code = sub1.toUpperCase();
        if (!RSVP_GUEST_CODE_RE.test(code)) return null;
        return { kind: 'rsvp_guest', code };
      }

      default:
        // Unknown discriminator — log, never guess (SPEC §B.2).
        console.warn('[oneLinkResolver] Unknown deep_link_value:', rawType);
        return null;
    }
  } catch (err) {
    // Pure + never throws: a malformed payload degrades to "no destination".
    console.warn('[oneLinkResolver] Failed to resolve OneLink payload:', err);
    return null;
  }
}
