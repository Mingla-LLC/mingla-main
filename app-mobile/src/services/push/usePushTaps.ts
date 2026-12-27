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
import { pairLimitOf } from '../../utils/pairLimit';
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
  /** Accept hit this person's free pair limit: the plan page the Friends screen opens. */
  openPairingPlan: () => void;
}

/** The words the Friends screen says when the other person's plan is full. */
function pairWaits(name: unknown): string {
  return i18n.t('connections:fs_friends_pair_waiting', {
    name: typeof name === 'string' && name.trim() ? name.trim() : i18n.t('connections:af_this_friend'),
  });
}

function markOpened(data: Record<string, unknown>): void {
  const notificationId = typeof data.notificationId === 'string' ? data.notificationId : undefined;
  if (notificationId) {
    supabase
      .rpc('inbox_read_v1', { p_app: 'explorer', p_ids: [notificationId] })
      .then(({ error }) => {
        if (error) console.warn('[push] could not mark the notification read:', error.message);
      });
    // push_health_v1 alerts the team when nobody taps.
    supabase
      .rpc('inbox_push_tapped_v1', { p_id: notificationId })
      .then(({ error }) => {
        if (error) console.warn('[push] could not record the tap:', error.message);
      });
  }
  mixpanelService.track('Push Notification Clicked', {
    notification_type: typeof data.type === 'string' ? data.type : 'unknown',
    notification_id: notificationId ?? 'unknown',
  });
}

export function usePushTaps(options: PushTapOptions): { openNotification: (data: Record<string, unknown>) => void } {
  const latest = useRef(options);
  latest.current = options;

  // Whatever is on top closes first, so the target is never hidden under it.
  const clearTheWay = useCallback((then: () => void): void => {
    closeOnTop();
    try {
      if (router.canGoBack()) router.dismissAll();
    } catch (error) {
      console.warn('[push] could not close the open screens:', error);
    }
    latest.current.closeShell();
    runAfterClosingWindowsGone(then);
  }, []);

  const openNotification = useCallback((data: Record<string, unknown>): void => {
    const dest = resolvePushDestination(data, { parseDeepLink, typeFallbackDestination });
    if (!dest) return;
    clearTheWay(() => {
      const { handlers } = latest.current;
      executeDeepLink(dest, {
        ...handlers,
        // A screen that finds its item gone says so for a notification tap.
        setDeepLinkParams: (params) => handlers.setDeepLinkParams?.({ ...params, fromPush: '1' }),
      });
    });
  }, [clearTheWay]);

  const act = useCallback(async (data: Record<string, unknown>, actionId: PushActionId | null): Promise<void> => {
    markOpened(data);
    if (actionId) {
      const result = await runPushAction(actionId, data, latest.current.actions);
      if (result.status === 'done') {
        // The database settles the row with the answer; the list shows the result.
        toastManager.success(i18n.t(`notifications:push.${result.kind}_${result.action}ed`));
        return;
      }
      if (result.status === 'failed') {
        // A full plan: trying again can't work. The request stays waiting.
        const limit = pairLimitOf(result.error, latest.current.userId);
        if (limit === 'mine') {
          clearTheWay(() => latest.current.openPairingPlan());
          return;
        }
        if (limit === 'theirs') toastManager.info(pairWaits(data.senderName));
        else toastManager.error(i18n.t('notifications:push.action_failed'));
      }
    }
    openNotification(data);
  }, [clearTheWay, openNotification]);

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
