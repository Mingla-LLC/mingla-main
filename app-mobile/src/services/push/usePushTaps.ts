/**
 * #4931 — the one place a notification tap is received, kept, and opened. Push
 * taps and the in-app notification list both open through here, so both land in
 * the same place. The decisions live in the pure modules beside this file.
 */
import { useCallback, useEffect, useRef } from 'react';
import { router } from 'expo-router';

import i18n from '../../i18n';
import { toastManager } from '../../components/ui/Toast';
import { runAfterClosingWindowsGone } from '../../store/nativeSurfaceStore';
import { mixpanelService } from '../mixpanelService';
import { supabase } from '../supabase';
import { onForegroundNotification, onNotificationClicked } from '../oneSignalService';
import {
  executeDeepLink,
  parseDeepLink,
  typeFallbackDestination,
  type NavigationHandlers,
} from '../deepLinkService';
import { currentOpenChat, shouldSuppressBanner } from './chatAttention';
import { closeOnTop } from './closeOnTop';
import { resolvePushDestination } from './pushTarget';
import { isPushActionId, runPushAction, type PushActionId, type PushActionServices } from './pushActions';
import { recipientOf } from './heldTap';
import { heldTaps, pushRegistration, startPushRegistration } from './pushRuntime';

export interface PushTapOptions {
  userId: string | null;
  /** Signed in, profile loaded and sign-up finished: a tap can open now. */
  ready: boolean;
  handlers: NavigationHandlers;
  /** Close the shell's own overlays (profile, trip, paywall, settings). */
  closeShell: () => void;
  actions: PushActionServices;
}

function markOpened(data: Record<string, unknown>): void {
  const notificationId = typeof data.notificationId === 'string' ? data.notificationId : undefined;
  if (notificationId) {
    const stamp = new Date().toISOString();
    supabase
      .from('notifications')
      .update({ is_read: true, read_at: stamp, push_clicked: true, push_clicked_at: stamp })
      .eq('id', notificationId)
      .then(() => {});
  }
  mixpanelService.track('Push Notification Clicked', {
    notification_type: typeof data.type === 'string' ? data.type : 'unknown',
    notification_id: notificationId ?? 'unknown',
  });
}

export function usePushTaps(options: PushTapOptions): { openNotification: (data: Record<string, unknown>) => void } {
  const latest = useRef(options);
  latest.current = options;

  const openNotification = useCallback((data: Record<string, unknown>): void => {
    const dest = resolvePushDestination(data, { parseDeepLink, typeFallbackDestination });
    if (!dest) return;
    // Whatever is on top closes first, so the target is never hidden under it.
    closeOnTop();
    try {
      if (router.canGoBack()) router.dismissAll();
    } catch (error) {
      console.warn('[push] could not close the open screens:', error);
    }
    latest.current.closeShell();
    runAfterClosingWindowsGone(() => {
      const { handlers } = latest.current;
      executeDeepLink(dest, {
        ...handlers,
        // A screen that finds its item gone says so for a notification tap.
        setDeepLinkParams: (params) => handlers.setDeepLinkParams?.({ ...params, fromPush: '1' }),
      });
    });
  }, []);

  const act = useCallback(async (data: Record<string, unknown>, actionId: PushActionId | null): Promise<void> => {
    markOpened(data);
    if (actionId) {
      const result = await runPushAction(actionId, data, latest.current.actions);
      if (result.status === 'done') {
        toastManager.success(i18n.t(`notifications:push.${result.kind}_${result.action}ed`));
        if (typeof data.notificationId === 'string') {
          supabase.from('notifications').delete().eq('id', data.notificationId).then(() => {});
        }
        return;
      }
      if (result.status === 'failed') toastManager.error(i18n.t('notifications:push.action_failed'));
    }
    openNotification(data);
  }, [openNotification]);

  useEffect(() => {
    startPushRegistration();
    const removeClicked = onNotificationClicked((data, actionId) => {
      const action = isPushActionId(actionId) ? actionId : null;
      const { ready, userId } = latest.current;
      const recipient = recipientOf(data);
      // An old notification for someone else who used this phone: never open it for this person.
      if (userId && recipient && recipient !== userId) return;
      if (ready && userId) void act(data, action);
      else void heldTaps.hold({ data, signedInUserId: userId, actionId: action });
    });
    // The banner shows for everything except the chat being read.
    const removeForeground = onForegroundNotification((data, prevent, display) => {
      let covered = false;
      try { covered = router.canGoBack(); } catch { /* no router yet: nothing is on top */ }
      if (shouldSuppressBanner(data, currentOpenChat(), covered)) prevent();
      else display();
    });
    return () => {
      removeClicked();
      removeForeground();
    };
  }, [act]);

  const { userId, ready } = options;

  useEffect(() => {
    void pushRegistration.setUser(userId);
    if (userId) void heldTaps.rememberPerson(userId);
  }, [userId]);

  useEffect(() => {
    if (!ready || !userId) return;
    void heldTaps.take(userId).then((held) => {
      if (held) void act(held.data, isPushActionId(held.actionId) ? held.actionId : null);
    });
  }, [ready, userId, act]);

  return { openNotification };
}
