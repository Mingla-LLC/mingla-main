/**
 * The six reactions the Host chats offer (the database refuses any other).
 * #4931: its own tiny module so the Guest chat chunk can read the list without
 * sharing the whole Brand-group thread model with the Messages chunk (a module
 * two lazy chunks share is hoisted into the eager web `__common` chunk).
 * brandGroupThreadModel re-exports all three names.
 */
export const BRAND_GROUP_REACTION_EMOJI = ["❤️", "👍", "😂", "😮", "😢", "🔥"] as const;
export type BrandGroupReactionEmoji = (typeof BRAND_GROUP_REACTION_EMOJI)[number];
export const BRAND_GROUP_HEART: BrandGroupReactionEmoji = "❤️";
