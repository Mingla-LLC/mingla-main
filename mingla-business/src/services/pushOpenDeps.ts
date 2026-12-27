/** #4931 — the real reads and writes behind `openPushData`. */

import { getBrandFromCache } from "../hooks/brandCache";
import { useCurrentBrandStore } from "../store/currentBrandStore";
import { showAlert } from "../components/ui/showAlert";
import { closeAllOverlays } from "../utils/closeOverlaysBus";
import { getBrands } from "./brandsService";
import type { PushOpenDeps, PushRecipient } from "./pushOpen";
import { supabase } from "./supabase";

const READ_TIMEOUT_MS = 4_000;

/** A tap never hangs on a slow read: past the limit the answer is `fallback`. */
function within<T>(work: PromiseLike<T>, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), READ_TIMEOUT_MS);
    Promise.resolve(work).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

export function brandStoreReady(): Promise<void> {
  const persist = useCurrentBrandStore.persist;
  if (!persist || persist.hasHydrated()) return Promise.resolve();
  return within<void>(
    new Promise<void>((resolve) => {
      persist.onFinishHydration(() => resolve());
    }),
    undefined,
  );
}

async function userId(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.user?.id ?? null;
}

export async function pushRecipient(notificationId: string): Promise<PushRecipient> {
  const read = async (): Promise<PushRecipient> => {
    const me = await userId();
    if (me === null) return "unknown";
    // orch-strict-grep-allow notifications-cross-app-read — one row by its id, only to learn whose it is
    const { data, error } = await supabase
      .from("notifications")
      .select("user_id")
      .eq("id", notificationId)
      .maybeSingle();
    if (error) return "unknown";
    return (data as { user_id?: unknown } | null)?.user_id === me ? "mine" : "other";
  };
  return within(read(), "unknown" as PushRecipient);
}

export function pushOpenDeps(
  router: { push: (target: never) => void; canDismiss?: () => boolean; dismissAll?: () => void },
): PushOpenDeps {
  return {
    brandStoreReady,
    currentBrandId: () => useCurrentBrandStore.getState().currentBrandId,
    currentUserId: () => within(userId(), null),
    recipient: pushRecipient,
    readItem: (check) =>
      within(
        (async () => {
          const columns = check.table === "events" ? "brand_id, deleted_at" : "brand_id";
          const { data, error } = await supabase.from(check.table).select(columns).eq("id", check.id).maybeSingle();
          if (error) return null;
          const row = data as { brand_id?: string | null; deleted_at?: string | null } | null;
          return { found: row !== null && !row.deleted_at, brandId: row?.brand_id ?? null };
        })(),
        null,
      ),
    isOnBrand: (brandId) =>
      within(
        (async () => {
          const me = await userId();
          if (me === null) return null;
          const brands = await getBrands(me);
          return brands.some((brand) => brand.id === brandId);
        })(),
        getBrandFromCache(brandId) !== null ? true : null,
      ),
    switchBrand: (brandId) => useCurrentBrandStore.getState().setCurrentBrandId(brandId),
    closeOnTop: () => {
      closeAllOverlays();
      if (router.canDismiss?.() === true) router.dismissAll?.();
    },
    push: (target) => router.push(target as never),
    notice: (title, message) => showAlert(title, message),
  };
}
