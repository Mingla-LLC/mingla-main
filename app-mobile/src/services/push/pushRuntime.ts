/** #4931 — the phone registration and held-tap singletons bound to this app. */
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { AppState, Platform } from 'react-native';

import { supabase } from '../supabase';
import {
  getPushPermissionState,
  onPushPermissionChange,
  onPushSubscriptionToken,
} from '../oneSignalService';
import { createHeldTapStore } from './heldTap';
import { createPushRegistration } from './pushRegistration';

export const heldTaps = createHeldTapStore(AsyncStorage);

const REGISTERED_KEY = 'push_registered_phone_v1';

export const pushRegistration = createPushRegistration({
  platform: Platform.OS === 'ios' ? 'ios' : 'android',
  appBuild: () => {
    const version = Constants.expoConfig?.version ?? null;
    const build = Constants.nativeBuildVersion ?? null;
    return version && build ? `${version} (${build})` : version;
  },
  permission: getPushPermissionState,
  sessionUserId: async () => (await supabase.auth.getSession()).data.session?.user.id ?? null,
  rpc: (name, args) => supabase.rpc(name, args),
  // Not `mingla_…`: sign-out clears those keys, and this one must outlive it.
  store: {
    get: () => AsyncStorage.getItem(REGISTERED_KEY),
    set: (value) => AsyncStorage.setItem(REGISTERED_KEY, value),
    remove: () => AsyncStorage.removeItem(REGISTERED_KEY),
  },
});

let started = false;

/** Once per launch: follow the push token, the permission and the foreground. */
export function startPushRegistration(): void {
  if (started || (Platform.OS !== 'ios' && Platform.OS !== 'android')) return;
  started = true;
  onPushSubscriptionToken((token) => { void pushRegistration.setToken(token); });
  onPushPermissionChange(() => { void pushRegistration.refresh(); });
  AppState.addEventListener('change', (state) => {
    if (state === 'active') void pushRegistration.onForeground();
  });
}
