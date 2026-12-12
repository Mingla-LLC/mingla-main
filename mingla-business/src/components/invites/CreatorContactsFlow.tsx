/**
 * #4764 — the creator's phone-contacts flow with the current brand's name.
 * Its own lazy module so the invite step never imports the auth graph.
 */
import React from "react";

import { LazyPhoneContactsFlow, type PhoneContactsFlowProps } from "../../features/phone-contacts/LazyPhoneContactsFlow";
import { useCurrentBrand } from "../../hooks/useCurrentBrand";

export default function CreatorContactsFlow(
  props: Omit<PhoneContactsFlowProps, "brandName"> & { brandName?: string },
): React.ReactElement | null {
  const currentBrand = useCurrentBrand();
  return <LazyPhoneContactsFlow {...props} brandName={props.brandName ?? currentBrand?.displayName ?? "your brand"} />;
}
