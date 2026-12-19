/**
 * BrandEmailHealthBanner — mounts the warning / pause banner for the brand the
 * host is standing in. "Contact support" opens Messages on the Mingla Support
 * thread (U2); nothing else is shown and no address is ever printed.
 */
import React, { useCallback } from "react";
import { useRouter } from "expo-router";

import { HELP_SUPPORT_PERSON_ROUTE } from "../../../constants/supportHostFacing";
import { useBrandEmailHealth } from "../../../hooks/marketing/useEmailDeliverability";
import type { HostScheme } from "../../../hooks/useHostTheme";
import { EmailHealthBanner } from "./EmailHealthBanner";

export interface BrandEmailHealthBannerProps {
  brandId: string | null | undefined;
  brandName: string | null;
  compact?: boolean;
  scheme?: HostScheme;
}

export const BrandEmailHealthBanner: React.FC<BrandEmailHealthBannerProps> = ({
  brandId,
  brandName,
  compact,
  scheme,
}) => {
  const router = useRouter();
  const health = useBrandEmailHealth(brandId);
  const onContactSupport = useCallback(() => {
    router.push(HELP_SUPPORT_PERSON_ROUTE as never);
  }, [router]);
  return (
    <EmailHealthBanner
      health={health.data}
      brandName={brandName}
      onContactSupport={onContactSupport}
      compact={compact}
      scheme={scheme}
    />
  );
};
