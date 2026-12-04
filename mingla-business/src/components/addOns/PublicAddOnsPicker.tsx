/**
 * issue #3281 — add-ons picked on the public page (buyer web), loaded on use
 * by `publicAddOnsPickSlot` (components/addOns/publicAddOnsSlot) so the
 * Host web boot payload carries none of the cart helpers. Thumbnails are the
 * stored objects in the public `event_covers` bucket, never an image
 * transformation URL (the spend cap is armed).
 */

import React from "react";
import {
  OfferingAddOnsPicker,
  type OfferingAddOnsPickerProps,
} from "@mingla/offering-rendering/OfferingAddOnsPicker";

import { supabase } from "../../services/supabase";

const photoUrl = (path: string): string =>
  supabase.storage.from("event_covers").getPublicUrl(path).data.publicUrl;

export type PublicAddOnsPickerProps = Omit<OfferingAddOnsPickerProps, "photoUrl">;

export default function PublicAddOnsPicker(props: PublicAddOnsPickerProps): React.ReactElement {
  return <OfferingAddOnsPicker {...props} photoUrl={photoUrl} />;
}
