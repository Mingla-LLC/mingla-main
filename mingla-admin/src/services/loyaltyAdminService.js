// #5022 — Loyalty for one brand. One audited call does it all: looking, and every change.
import { callAdminWriteRpc } from "./adminWriteService";

const NOT_HERE = new Set(["PGRST202", "42883"]);

/** @returns the brand's loyalty as it is after the call. Throws the server's own words. */
export async function loyaltyAdmin({ action, brandId, reason, args }) {
  const { data, error } = await callAdminWriteRpc("loyalty_admin", {
    p_action: action,
    p_reason: reason,
    p_brand_id: brandId,
    p_args: args ?? {},
  });
  if (error) {
    throw new Error(
      NOT_HERE.has(error.code) ? "Loyalty isn't here yet." : "That didn't go through. Check your connection and try again.",
    );
  }
  if (data?.ok !== true) throw new Error(data?.message || "That didn't go through. Try again.");
  return data;
}

/** Guests on this brand's card whose name has these letters in it, 20 at most, latest visit first. */
export async function findLoyaltyGuests({ brandId, reason, search }) {
  const { people } = await loyaltyAdmin({ action: "look_up", brandId, reason, args: { search } });
  if (!Array.isArray(people)) throw new Error("That didn't go through. Try again.");
  return people;
}
