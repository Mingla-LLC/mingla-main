/**
 * #4736 (OD-1 b) — web / tsc stub of the native payouts screen. Metro picks
 * `ConnectPayoutsNative.native.tsx` on iOS and Android; Host web keeps its
 * hosted account management page and never renders this.
 */
import type React from "react";

export interface ConnectPayoutsNativeProps {
  title: string;
  clientSecret: string;
  fetchFreshClientSecret: () => Promise<string>;
  onClose: () => void;
  onLoadError: (event: unknown) => void;
}

export const nativePayoutsInjectionHazards = (): string[] => [];

export const ConnectPayoutsNative: React.FC<ConnectPayoutsNativeProps> = () => null;

export default ConnectPayoutsNative;
