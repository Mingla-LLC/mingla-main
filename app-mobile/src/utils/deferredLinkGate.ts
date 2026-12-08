/**
 * #4814 (RC-4c): a saved (deferred) deep link replays only once the person is
 * truly in the app proper: signed in, auth settled, the profile loaded,
 * onboarding finished and the onboarding flow closed. The old gate waited only
 * for `showOnboardingFlow`, which can still be false before the profile loads
 * and onboarding opens, so the saved link fired early and was deleted.
 */
export type DeferredLinkGateInput = {
  isAuthenticated: boolean;
  isLoadingAuth: boolean;
  showOnboardingFlow: boolean;
  profile: { has_completed_onboarding?: boolean | null } | null | undefined;
};

export function canReplayDeferredLink(input: DeferredLinkGateInput): boolean {
  return input.isAuthenticated
    && !input.isLoadingAuth
    && input.profile !== null
    && input.profile !== undefined
    && input.profile.has_completed_onboarding === true
    && !input.showOnboardingFlow;
}
