import React, { useState, useCallback, useRef, useEffect } from 'react'
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  Alert,
  Share,
  ActivityIndicator,
  Image,
  Animated,
  Easing,
  StyleSheet,
} from 'react-native'
import * as Haptics from 'expo-haptics'
import { useTranslation } from 'react-i18next'
import { Icon } from '../ui/Icon'
import { getDisplayName } from '../../utils/getDisplayName'

import { PhoneInput } from './PhoneInput'
import { usePhoneLookup, useDebouncedValue } from '../../hooks/usePhoneLookup'
import { supabase } from '../../services/supabase'
import { LinearGradient } from 'expo-linear-gradient'
import { claimPendingFriendInvite } from '../../services/pendingFriendInvite'
import { fetchPersonName } from '../../services/friendShareLinkService'
import { runCombinedAccept } from '../connections/friendsSheetModel'
import { AddedFriend, OnboardingPairAction } from '../../types/onboarding'
import { FriendRequest } from '../../services/friendsService'
import { PairRequest } from '../../services/pairingService'
import { useSendPairRequest, useAcceptPairRequest, useDeclinePairRequest, useIncomingPairRequests, useIncomingHiddenPairRequests } from '../../hooks/usePairings'
import { getDefaultCountryCode, getCountryByCode } from '../../constants/countries'
import {
  colors,
  typography,
  fontWeights,
  spacing,
  radius,
  touchTargets,
  shadows,
} from '../../constants/designSystem'

// Shared static scale value for non-animatable friends (invited, no userId)
const STATIC_SCALE = new Animated.Value(1)

// ─── Pair Pill States ───

type PairPillState = 'unpaired' | 'sending' | 'pending' | 'paired' | 'disabled' | 'queued'

function getPairPillState(
  friend: AddedFriend,
  pairActions: OnboardingPairAction[],
  sendingForUserId: string | null,
  queuedPairPhones: Set<string>,
): PairPillState {
  // Check pair actions for existing users or invited users by phone
  const action = pairActions.find(a =>
    (a.targetUserId != null && a.targetUserId === friend.userId) ||
    (a.targetPhoneE164 != null && a.targetPhoneE164 === friend.phoneE164)
  )

  if (action) {
    if (action.type === 'accepted' || action.pairingId) return 'paired'
    if (action.type === 'sent') return 'pending'
    if (action.type === 'queued') return 'queued'
  }

  // Currently sending (for existing users by userId, for invited by phoneE164)
  if (sendingForUserId === friend.userId) return 'sending'
  if (sendingForUserId === friend.phoneE164) return 'sending'

  // Invited users with queued pair intent
  if (queuedPairPhones.has(friend.phoneE164)) return 'queued'

  // Invited users without userId — tappable for pair queueing
  if (friend.type === 'invited' && !friend.userId) return 'unpaired'

  // No userId at all (shouldn't happen for existing users)
  if (!friend.userId && friend.type !== 'invited') return 'disabled'

  return 'unpaired'
}

// ─── Props ───

interface OnboardingFriendsAndPairingStepProps {
  userId: string
  userPhoneE164: string
  // Friend state (persisted by parent)
  addedFriends: AddedFriend[]
  onAddFriend: (friend: AddedFriend) => void
  onRemoveFriend: (phoneE164: string) => void
  // Pair state (persisted by parent)
  pairActions: OnboardingPairAction[]
  onPairAction: (action: OnboardingPairAction) => void
  // Navigation
  onContinue: () => void
  onSkip: () => void
  // Friend requests
  incomingRequests: FriendRequest[]
  onAcceptRequest: (requestId: string) => Promise<void>
  onDeclineRequest: (requestId: string) => Promise<void>
  /** Issue #4114: reload incoming requests after a friend invite is claimed. */
  onRefreshRequests?: () => Promise<void>
}

export const OnboardingFriendsAndPairingStep: React.FC<OnboardingFriendsAndPairingStepProps> = ({
  userId,
  userPhoneE164,
  addedFriends,
  onAddFriend,
  onRemoveFriend,
  pairActions,
  onPairAction,
  onContinue,
  onSkip,
  incomingRequests,
  onAcceptRequest,
  onDeclineRequest,
  onRefreshRequests,
}) => {
  const { t } = useTranslation(['onboarding', 'common', 'connections'])

  // ─── Phone Input State ───
  const [phoneDigits, setPhoneDigits] = useState('')
  const [phoneCountry, setPhoneCountry] = useState(getDefaultCountryCode())
  const [actionLoading, setActionLoading] = useState(false)

  // ─── Friend Request Processing State ───
  const [processingRequestId, setProcessingRequestId] = useState<string | null>(null)
  const [processedRequests, setProcessedRequests] = useState<Record<string, 'accepted' | 'declined'>>({})

  // ─── Pair Request State ───
  const [sendingPairForUserId, setSendingPairForUserId] = useState<string | null>(null)
  const [queuedPairPhones, setQueuedPairPhones] = useState<Set<string>>(new Set())
  const [processingPairRequestId, setProcessingPairRequestId] = useState<string | null>(null)
  const [processedPairRequests, setProcessedPairRequests] = useState<Record<string, 'accepted' | 'declined'>>({})

  // ─── Pair Pill Animations ───
  const pairAnimScales = useRef<Record<string, Animated.Value>>({}).current
  const getPairAnimScale = (key: string): Animated.Value => {
    if (!pairAnimScales[key]) {
      pairAnimScales[key] = new Animated.Value(1)
    }
    return pairAnimScales[key]
  }

  // ─── Pair Mutations (REAL production hooks) ───
  const sendPairMutation = useSendPairRequest()
  const acceptPairMutation = useAcceptPairRequest()
  const declinePairMutation = useDeclinePairRequest()

  // ─── Incoming Pair Requests (REAL query) ───
  const { data: incomingPairRequests, refetch: refetchPairRequests } = useIncomingPairRequests(userId)

  // ─── Issue #4114: the text invite that brought them here ───
  // claim_friend_invite runs after phone verification; claim again here
  // (idempotent) so the inviter's request is in place, then show the inviter on
  // top as ONE card with ONE Accept that does friend + pair.
  const { data: hiddenPairRequests = [], refetch: refetchHiddenPairRequests } = useIncomingHiddenPairRequests(userId)
  const [inviterId, setInviterId] = useState<string | null>(null)
  const [inviteCardState, setInviteCardState] = useState<'open' | 'accepting' | 'paired' | 'friends' | 'dismissed'>('open')
  const [acceptedInviterName, setAcceptedInviterName] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    void claimPendingFriendInvite()
      .then(async (claim) => {
        if (cancelled || claim.status !== 'claimed') return
        setInviterId(claim.inviterId)
        // Issue #4261: a personal invite link connects straight away (no
        // request to accept), so the card opens already in its friends state.
        if (claim.kind === 'share') {
          const name = await fetchPersonName(claim.inviterId)
          if (cancelled) return
          if (name) {
            setAcceptedInviterName(name)
            setInviteCardState('friends')
          }
        }
        await onRefreshRequests?.()
        refetchHiddenPairRequests()
      })
      .catch((err) => console.warn('[OnboardingFriendsAndPairingStep] friend invite claim failed:', err))
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per step mount
  }, [userId])

  // ─── Real-time pair request listener ───
  useEffect(() => {
    if (!userId) return

    const channel = supabase
      .channel(`feed:onboarding-pair-requests:${userId}`, { config: { private: true } })
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'pair_requests',
          filter: `receiver_id=eq.${userId}`,
        },
        () => {
          refetchPairRequests()
        }
      )
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
    }
  }, [userId])

  // ─── Phone Lookup ───
  const countryData = getCountryByCode(phoneCountry)
  const rawDigits = phoneDigits.replace(/\D/g, '')
  const phoneE164 = countryData ? `${countryData.dialCode}${rawDigits}` : `+${rawDigits}`
  const debouncedPhoneE164 = useDebouncedValue(phoneE164, 500)
  const isPhoneValid = /^\+[1-9]\d{6,14}$/.test(debouncedPhoneE164)

  const {
    data: phoneLookupResult,
    isLoading: phoneLookupLoading,
  } = usePhoneLookup(debouncedPhoneE164, isPhoneValid)

  // ─── Phone Action (Add Friend / Invite) ───
  const handlePhoneAction = useCallback(async () => {
    if (!isPhoneValid || actionLoading) return
    setActionLoading(true)

    try {
      if (debouncedPhoneE164 === userPhoneE164) {
        Alert.alert(t('onboarding:friends.alert_self_title'), t('onboarding:friends.alert_self_message'))
        return
      }

      if (addedFriends.some(f => f.phoneE164 === debouncedPhoneE164)) {
        Alert.alert(t('onboarding:friends.alert_duplicate_title'), t('onboarding:friends.alert_duplicate_message'))
        return
      }

      if (phoneLookupResult?.found && phoneLookupResult.user) {
        const lookupUser = phoneLookupResult.user
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)

        // Issue #4114: the one Add a friend server path (add = pair). Already
        // friends: nothing to send. Otherwise a friend request + a pair request
        // hidden until it is accepted (friend-only at the free pairing limit).
        const alreadyFriends = phoneLookupResult.friendship_status === 'friends'
        let pairAction: OnboardingPairAction | null = null
        if (!alreadyFriends && phoneLookupResult.friendship_status === 'none') {
          const result = await sendPairMutation.mutateAsync({ friendUserId: lookupUser.id })
          if (!result.friendOnly && result.requestId) {
            pairAction = {
              type: 'sent',
              targetUserId: lookupUser.id,
              targetDisplayName: getDisplayName(lookupUser, t('onboarding:friends.fallback_user')),
              tier: result.tier,
              requestId: result.requestId,
            }
          }
        }

        onAddFriend({
          type: 'existing',
          userId: lookupUser.id,
          username: lookupUser.username,
          phoneE164: debouncedPhoneE164,
          displayName: getDisplayName(lookupUser, t('onboarding:friends.fallback_user')),
          avatarUrl: lookupUser.avatar_url,
          friendshipStatus: alreadyFriends ? 'friends' : 'pending_sent',
        })
        if (pairAction) onPairAction(pairAction)

        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
        setPhoneDigits('')
      } else {
        // Issue #4114: ONE invite record — send-pair-request upserts the invite
        // and texts it; the share sheet opens only if the text did not go.
        const invite = await sendPairMutation.mutateAsync({ phoneE164: debouncedPhoneE164 })

        onAddFriend({
          type: 'invited',
          phoneE164: debouncedPhoneE164,
          displayName: debouncedPhoneE164,
          friendshipStatus: 'none',
        })
        setQueuedPairPhones(prev => new Set(prev).add(debouncedPhoneE164))
        onPairAction({
          type: 'queued',
          targetUserId: undefined,
          targetPhoneE164: debouncedPhoneE164,
          targetDisplayName: debouncedPhoneE164,
          tier: 3,
          inviteId: invite.inviteId,
        })

        if (invite.smsStatus !== 'sent') {
          try {
            // SHARE-NON-CONTENT:invite
            await Share.share({
              message: t('connections:af_share_message', { link: invite.inviteLink ?? 'https://go.usemingla.com/w36m' }),
            })
          } catch (shareErr) {
            console.warn('[OnboardingFriendsAndPairingStep] share failed:', shareErr)
          }
        }

        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
        setPhoneDigits('')
      }
    } catch (err) {
      console.error('[OnboardingFriendsAndPairingStep] Phone action error:', err)
      Alert.alert(t('common:error'), err instanceof Error ? err.message : t('common:something_went_wrong'))
    } finally {
      setActionLoading(false)
    }
  }, [isPhoneValid, actionLoading, debouncedPhoneE164, userPhoneE164, phoneLookupResult, addedFriends, onAddFriend, onPairAction, sendPairMutation, t])

  // ─── Friend Request Handlers ───
  const handleAcceptFriendRequest = useCallback(async (requestId: string) => {
    if (processingRequestId) return
    setProcessingRequestId(requestId)
    try {
      await onAcceptRequest(requestId)
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      setProcessedRequests(prev => ({ ...prev, [requestId]: 'accepted' }))

      // Refetch pair requests — accepting a friend request may reveal
      // a hidden pair request via the DB trigger
      refetchPairRequests()

      setTimeout(() => {
        setProcessedRequests(prev => {
          const next = { ...prev }
          delete next[requestId]
          return next
        })
      }, 800)
    } catch {
      Alert.alert(t('common:something_went_wrong'), t('onboarding:friends.alert_generic_error'))
    } finally {
      setProcessingRequestId(null)
    }
  }, [processingRequestId, onAcceptRequest, refetchPairRequests, t])

  const handleDeclineFriendRequest = useCallback(async (requestId: string) => {
    if (processingRequestId) return
    setProcessingRequestId(requestId)
    try {
      await onDeclineRequest(requestId)
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
      setProcessedRequests(prev => ({ ...prev, [requestId]: 'declined' }))
      setTimeout(() => {
        setProcessedRequests(prev => {
          const next = { ...prev }
          delete next[requestId]
          return next
        })
      }, 800)
    } catch {
      Alert.alert(t('common:something_went_wrong'), t('onboarding:friends.alert_generic_error'))
    } finally {
      setProcessingRequestId(null)
    }
  }, [processingRequestId, onDeclineRequest, t])

  // ─── Send Pair Request ───
  const handleSendPairRequest = useCallback(async (friend: AddedFriend) => {
    if (sendingPairForUserId) return

    // Determine whether to send by userId (existing user) or phoneE164 (invited)
    const params = friend.userId
      ? { friendUserId: friend.userId }
      : { phoneE164: friend.phoneE164 }

    const trackingId = friend.userId || friend.phoneE164
    setSendingPairForUserId(trackingId)

    try {
      const result = await sendPairMutation.mutateAsync(params)

      if (result.tier === 3) {
        // Tier 3: invited user — mark as queued
        setQueuedPairPhones(prev => new Set(prev).add(friend.phoneE164))
        const action: OnboardingPairAction = {
          type: 'queued',
          targetUserId: undefined,
          targetPhoneE164: friend.phoneE164,
          targetDisplayName: friend.displayName,
          tier: 3,
          inviteId: result.inviteId,
        }
        onPairAction(action)
      } else {
        // Tier 1 or 2: existing user
        const action: OnboardingPairAction = {
          type: 'sent',
          targetUserId: friend.userId!,
          targetDisplayName: friend.displayName,
          tier: result.tier,
          requestId: result.requestId ?? undefined,
        }
        onPairAction(action)
      }

      // Success animation
      const animKey = friend.userId || friend.phoneE164
      const scale = getPairAnimScale(animKey)
      Animated.sequence([
        Animated.spring(scale, { toValue: 1.08, tension: 200, friction: 12, useNativeDriver: true }),
        Animated.spring(scale, { toValue: 1, tension: 200, friction: 12, useNativeDriver: true }),
      ]).start()

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    } catch (err) {
      console.error('[OnboardingFriendsAndPairingStep] Pair request error:', err)
      Alert.alert(t('common:error'), err instanceof Error ? err.message : t('onboarding:friends.alert_pair_error'))
    } finally {
      setSendingPairForUserId(null)
    }
  }, [sendingPairForUserId, sendPairMutation, onPairAction])

  // ─── Accept Pair Request ───
  const handleAcceptPairRequest = useCallback(async (request: PairRequest) => {
    if (processingPairRequestId) return
    setProcessingPairRequestId(request.id)
    try {
      const result = await acceptPairMutation.mutateAsync(request.id)

      const action: OnboardingPairAction = {
        type: 'accepted',
        targetUserId: request.senderId,
        targetDisplayName: request.senderName,
        tier: 1,
        requestId: request.id,
        pairingId: result.pairingId,
      }
      onPairAction(action)

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      setProcessedPairRequests(prev => ({ ...prev, [request.id]: 'accepted' }))
      setTimeout(() => {
        setProcessedPairRequests(prev => {
          const next = { ...prev }
          delete next[request.id]
          return next
        })
      }, 800)
    } catch {
      Alert.alert(t('common:something_went_wrong'), t('onboarding:friends.alert_accept_error'))
    } finally {
      setProcessingPairRequestId(null)
    }
  }, [processingPairRequestId, acceptPairMutation, onPairAction])

  // ─── Decline Pair Request ───
  const handleDeclinePairRequest = useCallback(async (request: PairRequest) => {
    if (processingPairRequestId) return
    setProcessingPairRequestId(request.id)
    try {
      await declinePairMutation.mutateAsync(request.id)
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
      setProcessedPairRequests(prev => ({ ...prev, [request.id]: 'declined' }))
      setTimeout(() => {
        setProcessedPairRequests(prev => {
          const next = { ...prev }
          delete next[request.id]
          return next
        })
      }, 800)
    } catch {
      Alert.alert(t('common:something_went_wrong'), t('onboarding:friends.alert_decline_error'))
    } finally {
      setProcessingPairRequestId(null)
    }
  }, [processingPairRequestId, declinePairMutation])

  // ─── Issue #4114: the inviter card ───
  const inviteRequest = React.useMemo(() => {
    if (inviteCardState === 'dismissed') return null
    const hiddenByFriendRequest = new Map(
      hiddenPairRequests
        .filter(h => h.gatedByFriendRequestId)
        .map(h => [h.gatedByFriendRequestId as string, h] as const),
    )
    const match = incomingRequests.find(r =>
      r.status === 'pending' &&
      (r.sender_id === inviterId || Boolean(hiddenByFriendRequest.get(r.id)?.pendingPhoneE164)),
    )
    if (!match) return null
    return { request: match, pairRequestId: hiddenByFriendRequest.get(match.id)?.id ?? null }
  }, [inviteCardState, hiddenPairRequests, incomingRequests, inviterId])
  const listedRequests = incomingRequests.filter(r => r.id !== inviteRequest?.request.id)

  const handleAcceptInvite = useCallback(async () => {
    if (!inviteRequest || inviteCardState === 'accepting') return
    const name = getDisplayName(inviteRequest.request.sender)
    setInviteCardState('accepting')
    try {
      if (inviteRequest.pairRequestId) {
        const result = await runCombinedAccept(
          { friendRequestId: inviteRequest.request.id, pairRequestId: inviteRequest.pairRequestId },
          userId,
          {
            acceptFriend: onAcceptRequest,
            acceptPair: (pairRequestId) => acceptPairMutation.mutateAsync(pairRequestId),
          },
        )
        if (result.paired) {
          onPairAction({
            type: 'accepted',
            targetUserId: inviteRequest.request.sender_id,
            targetDisplayName: name,
            tier: 1,
            requestId: inviteRequest.pairRequestId,
          })
        }
        setInviteCardState(result.paired ? 'paired' : 'friends')
      } else {
        await onAcceptRequest(inviteRequest.request.id)
        setInviteCardState('friends')
      }
      setAcceptedInviterName(name)
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      refetchPairRequests()
    } catch {
      setInviteCardState('open')
      Alert.alert(t('common:something_went_wrong'), t('onboarding:friends.alert_generic_error'))
    }
  }, [inviteRequest, inviteCardState, userId, onAcceptRequest, acceptPairMutation, onPairAction, refetchPairRequests, t])

  // ─── Derived State ───
  const isButtonDisabled =
    !isPhoneValid ||
    phoneLookupLoading ||
    actionLoading ||
    debouncedPhoneE164 === userPhoneE164 ||
    addedFriends.some(f => f.phoneE164 === debouncedPhoneE164)

  const visiblePairRequests = (incomingPairRequests ?? []).filter(
    r => r.status === 'pending' && r.visibility === 'visible'
  )

  // ─── Render Helpers ───

  const renderSectionLabel = (label: string, count?: number) => (
    <Text style={styles.sectionLabel}>
      {label.toUpperCase()}{count != null ? ` (${count})` : ''}
    </Text>
  )

  const getInitials = (name: string) =>
    name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2)

  // ─── Render ───

  return (
    <ScrollView
      style={styles.container}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
    >
      {/* Header */}
      <Text style={styles.headline}>{t('onboarding:friends.headline')}</Text>
      <Text style={styles.subtitle}>
        {t('onboarding:friends.body')}
      </Text>

      {/* Issue #4114: the friend who texted the invite, on top, ONE Accept. */}
      {acceptedInviterName && (inviteCardState === 'paired' || inviteCardState === 'friends') ? (
        <View style={[styles.requestCard, styles.requestCardAccepted]}>
          <Icon name="checkmark-circle" size={20} color={colors.success[600]} />
          <Text style={styles.acceptedText}>
            {inviteCardState === 'paired'
              ? t('onboarding:friends.invite_card_done', { name: acceptedInviterName })
              : t('onboarding:friends.invite_card_friends_only', { name: acceptedInviterName })}
          </Text>
        </View>
      ) : inviteRequest ? (
        <LinearGradient
          colors={['rgba(235, 120, 37, 0.22)', 'rgba(235, 120, 37, 0.06)']}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.inviteCard}
        >
          <Text style={styles.inviteTitle}>{t('onboarding:friends.invite_card_title')}</Text>
          <Text style={styles.inviteBody}>
            {t('onboarding:friends.invite_card_body', { name: getDisplayName(inviteRequest.request.sender) })}
          </Text>
          <View style={styles.inviteWho}>
            {inviteRequest.request.sender?.avatar_url ? (
              <Image source={{ uri: inviteRequest.request.sender.avatar_url }} style={styles.inviteAvatar} />
            ) : (
              <View style={[styles.inviteAvatar, styles.inviteAvatarFallback]}>
                <Text style={styles.inviteAvatarText}>{getInitials(getDisplayName(inviteRequest.request.sender))}</Text>
              </View>
            )}
            <View style={styles.requestInfo}>
              <Text style={styles.inviteName} numberOfLines={1}>{getDisplayName(inviteRequest.request.sender)}</Text>
              <Text style={styles.inviteSub} numberOfLines={1}>{t('onboarding:friends.invite_card_sub')}</Text>
            </View>
          </View>
          <View style={styles.inviteButtons}>
            <TouchableOpacity
              style={[styles.inviteButton, styles.inviteButtonGhost]}
              onPress={() => setInviteCardState('dismissed')}
              disabled={inviteCardState === 'accepting'}
              accessibilityRole="button"
              accessibilityLabel={t('onboarding:friends.invite_card_not_now')}
              activeOpacity={0.7}
            >
              <Text style={styles.inviteButtonGhostText}>{t('onboarding:friends.invite_card_not_now')}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.inviteButton, styles.inviteButtonPrimary]}
              onPress={() => void handleAcceptInvite()}
              disabled={inviteCardState === 'accepting'}
              accessibilityRole="button"
              accessibilityLabel={t('onboarding:friends.invite_card_accept')}
              accessibilityState={{ busy: inviteCardState === 'accepting' }}
              activeOpacity={0.7}
            >
              {inviteCardState === 'accepting' ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <Text style={styles.inviteButtonPrimaryText}>{t('onboarding:friends.invite_card_accept')}</Text>
              )}
            </TouchableOpacity>
          </View>
        </LinearGradient>
      ) : null}

      {/* Section 1: Incoming Friend Requests */}
      {listedRequests.length > 0 && (
        <View style={styles.section}>
          {renderSectionLabel(t('onboarding:friends.waiting_header'), listedRequests.length)}
          {listedRequests.map((request) => {
            const status = processedRequests[request.id]
            const isProcessing = processingRequestId === request.id
            const senderName = getDisplayName(request.sender)
            const initials = getInitials(senderName)

            if (status === 'accepted') {
              return (
                <View key={request.id} style={[styles.requestCard, styles.requestCardAccepted]}>
                  <Icon name="checkmark-circle" size={20} color={colors.success[600]} />
                  <Text style={styles.acceptedText}>{t('onboarding:friends.added_feedback')}</Text>
                </View>
              )
            }

            if (status === 'declined') {
              return (
                <View key={request.id} style={[styles.requestCard, styles.requestCardDeclined]}>
                  <Icon name="close-circle" size={20} color={colors.gray[500]} />
                  <Text style={styles.declinedText}>{t('onboarding:friends.declined_feedback')}</Text>
                </View>
              )
            }

            return (
              <View key={request.id} style={styles.requestCard}>
                {request.sender?.avatar_url ? (
                  <Image source={{ uri: request.sender.avatar_url }} style={styles.avatar40} />
                ) : (
                  <View style={styles.avatarPlaceholder40}>
                    <Text style={styles.avatarInitials}>{initials}</Text>
                  </View>
                )}
                <View style={styles.requestInfo}>
                  <Text style={styles.requestName} numberOfLines={1}>{senderName}</Text>
                </View>
                <View style={styles.requestButtons}>
                  <TouchableOpacity
                    style={styles.acceptButton}
                    onPress={() => handleAcceptFriendRequest(request.id)}
                    disabled={!!processingRequestId}
                    activeOpacity={0.7}
                  >
                    {isProcessing ? (
                      <ActivityIndicator size="small" color="#fff" />
                    ) : (
                      <Text style={styles.acceptButtonText}>{t('common:accept')}</Text>
                    )}
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.declineButton}
                    onPress={() => handleDeclineFriendRequest(request.id)}
                    disabled={!!processingRequestId}
                    activeOpacity={0.7}
                  >
                    <Text style={styles.declineButtonText}>{t('common:decline')}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )
          })}
        </View>
      )}

      {/* Section 2: Phone Input (Add/Invite) */}
      <View style={styles.section}>
        {renderSectionLabel(t('onboarding:friends.add_friends_header'))}
        <View style={styles.phoneRow}>
          <View style={styles.phoneInputWrapper}>
            <PhoneInput
              value={phoneDigits}
              countryCode={phoneCountry}
              onChangePhone={setPhoneDigits}
              onChangeCountry={setPhoneCountry}
              error={null}
              disabled={false}
            />
          </View>
        </View>

        {isPhoneValid && (
          <View style={styles.lookupRow}>
            {phoneLookupLoading ? (
              <ActivityIndicator size="small" color={colors.primary[500]} />
            ) : phoneLookupResult?.found && phoneLookupResult.user ? (
              <View style={styles.lookupUserRow}>
                {phoneLookupResult.user.avatar_url ? (
                  <Image source={{ uri: phoneLookupResult.user.avatar_url }} style={styles.avatar32} />
                ) : (
                  <View style={styles.avatarPlaceholder32}>
                    <Icon name="person" size={18} color={colors.gray[400]} />
                  </View>
                )}
                <Text style={styles.lookupName} numberOfLines={1}>
                  {getDisplayName(phoneLookupResult.user)}
                </Text>
              </View>
            ) : null}

            <TouchableOpacity
              style={[styles.actionButton, isButtonDisabled && styles.actionButtonDisabled]}
              onPress={handlePhoneAction}
              disabled={isButtonDisabled}
              activeOpacity={0.7}
            >
              {actionLoading ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <Text style={styles.actionButtonText}>
                  {phoneLookupResult?.found ? t('common:add') : t('common:invite')}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        )}
      </View>

      {/* Section 3: Your Friends List (with Pair Pill) */}
      {addedFriends.length > 0 ? (
        <View style={styles.section}>
          {renderSectionLabel(t('onboarding:friends.your_people_header'), addedFriends.length)}
          {addedFriends.map((friend) => {
            const pillState = getPairPillState(friend, pairActions, sendingPairForUserId, queuedPairPhones)
            const animKey = friend.userId || friend.phoneE164
            const scale = animKey ? getPairAnimScale(animKey) : STATIC_SCALE

            return (
              <React.Fragment key={friend.phoneE164}>
              <View style={styles.friendRow}>
                {/* Avatar */}
                {friend.avatarUrl ? (
                  <Image source={{ uri: friend.avatarUrl }} style={styles.avatar36} />
                ) : (
                  <View style={styles.avatarPlaceholder36}>
                    <Icon name="person" size={14} color={colors.gray[400]} />
                  </View>
                )}

                {/* Info */}
                <View style={styles.friendTextCol}>
                  <Text style={styles.friendName} numberOfLines={1}>
                    {friend.displayName}
                  </Text>
                  <Text style={styles.friendStatus}>
                    {friend.friendshipStatus === 'friends' ? t('onboarding:friends.status_friends')
                      : friend.friendshipStatus === 'pending_sent' ? t('onboarding:friends.status_request_sent')
                      : friend.type === 'invited' ? t('onboarding:friends.status_invited')
                      : ''}
                  </Text>
                </View>

                {/* Pair Pill */}
                <Animated.View style={{ transform: [{ scale }] }}>
                  <TouchableOpacity
                    style={[
                      styles.pairPill,
                      pillState === 'unpaired' && styles.pairPillUnpaired,
                      pillState === 'sending' && styles.pairPillSending,
                      pillState === 'pending' && styles.pairPillPending,
                      pillState === 'paired' && styles.pairPillPaired,
                      pillState === 'disabled' && styles.pairPillDisabled,
                      pillState === 'queued' && styles.pairPillQueued,
                    ]}
                    onPress={() => {
                      if (pillState === 'unpaired') handleSendPairRequest(friend)
                    }}
                    disabled={pillState !== 'unpaired'}
                    activeOpacity={0.7}
                  >
                    {pillState === 'sending' ? (
                      <ActivityIndicator size="small" color={colors.primary[500]} />
                    ) : (
                      <>
                        <Icon
                          name={
                            pillState === 'paired' ? 'checkmark-circle'
                              : pillState === 'pending' ? 'time-outline'
                              : pillState === 'queued' ? 'time-outline'
                              : 'people-outline'
                          }
                          size={16}
                          color={
                            pillState === 'paired' ? colors.success[500]
                              : pillState === 'pending' ? colors.primary[400]
                              : pillState === 'queued' ? colors.gray[400]
                              : pillState === 'disabled' ? colors.gray[300]
                              : colors.gray[400]
                          }
                        />
                        <Text style={[
                          styles.pairPillText,
                          pillState === 'paired' && styles.pairPillTextPaired,
                          pillState === 'pending' && styles.pairPillTextPending,
                          pillState === 'queued' && styles.pairPillTextQueued,
                          pillState === 'disabled' && styles.pairPillTextDisabled,
                        ]}>
                          {pillState === 'paired' ? t('onboarding:friends.pair_paired')
                            : pillState === 'pending' ? t('onboarding:friends.pair_pending')
                            : pillState === 'queued' ? t('onboarding:friends.pair_queued')
                            : t('onboarding:friends.pair_button')}
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>
                </Animated.View>

                {/* Remove button */}
                <TouchableOpacity
                  onPress={() => onRemoveFriend(friend.phoneE164)}
                  hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                  style={styles.removeButton}
                >
                  <Icon name="close-circle" size={22} color={colors.gray[400]} />
                </TouchableOpacity>
              </View>
              {pillState === 'queued' && (
                <Text style={styles.queuedHint}>{t('onboarding:friends.pair_queued_hint')}</Text>
              )}
              </React.Fragment>
            )
          })}
        </View>
      ) : (
        <View style={styles.emptyState}>
          <Text style={styles.emptyStateText}>
            {t('onboarding:friends.empty_state')}
          </Text>
        </View>
      )}

      {/* Section 4: Incoming Pair Requests */}
      {visiblePairRequests.length > 0 && (
        <View style={styles.section}>
          {renderSectionLabel(t('onboarding:friends.pair_requests_header'), visiblePairRequests.length)}
          {visiblePairRequests.map((request) => {
            const status = processedPairRequests[request.id]
            const isProcessing = processingPairRequestId === request.id

            if (status === 'accepted') {
              return (
                <View key={request.id} style={[styles.pairRequestCard, styles.pairRequestCardAccepted]}>
                  <Icon name="checkmark-circle" size={20} color={colors.success[600]} />
                  <Text style={styles.pairedFeedbackText}>{t('onboarding:friends.paired_feedback')}</Text>
                </View>
              )
            }

            if (status === 'declined') {
              return (
                <View key={request.id} style={[styles.requestCard, styles.requestCardDeclined]}>
                  <Icon name="close-circle" size={20} color={colors.gray[500]} />
                  <Text style={styles.declinedText}>{t('onboarding:friends.declined_feedback')}</Text>
                </View>
              )
            }

            return (
              <View key={request.id} style={styles.pairRequestCard}>
                <View style={styles.pairRequestHeader}>
                  {request.senderAvatar ? (
                    <Image source={{ uri: request.senderAvatar }} style={styles.avatar48} />
                  ) : (
                    <View style={styles.avatarPlaceholder48}>
                      <Text style={styles.avatarInitials48}>{getInitials(request.senderName)}</Text>
                    </View>
                  )}
                  <View style={styles.pairRequestInfo}>
                    <Text style={styles.pairRequestName} numberOfLines={1}>
                      {request.senderName}
                    </Text>
                    <Text style={styles.pairRequestSubtitle}>
                      {t('onboarding:friends.pair_wants')}
                    </Text>
                  </View>
                </View>
                <Text style={styles.pairRequestBody}>
                  {t('onboarding:friends.pair_curated')}
                </Text>
                <View style={styles.pairRequestActions}>
                  <TouchableOpacity
                    style={styles.pairAcceptButton}
                    onPress={() => handleAcceptPairRequest(request)}
                    disabled={!!processingPairRequestId}
                    activeOpacity={0.7}
                  >
                    {isProcessing ? (
                      <ActivityIndicator size="small" color="#fff" />
                    ) : (
                      <Text style={styles.pairAcceptButtonText}>{t('common:accept')}</Text>
                    )}
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.pairDeclineButton}
                    onPress={() => handleDeclinePairRequest(request)}
                    disabled={!!processingPairRequestId}
                    activeOpacity={0.7}
                  >
                    <Text style={styles.pairDeclineButtonText}>{t('common:decline')}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )
          })}
        </View>
      )}

    </ScrollView>
  )
}

// ─── Styles ───

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  // Issue #4114 — the inviter card (design v8, onboarding friends step).
  inviteCard: {
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(235, 120, 37, 0.45)',
    padding: 16,
    gap: 12,
    marginBottom: spacing.lg,
  },
  inviteTitle: {
    fontSize: 20,
    lineHeight: 24,
    fontWeight: fontWeights.bold as any,
    color: colors.gray[900],
  },
  inviteBody: {
    fontSize: 15,
    lineHeight: 20,
    color: colors.gray[600],
  },
  inviteWho: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  inviteAvatar: {
    width: 52,
    height: 52,
    borderRadius: 26,
  },
  inviteAvatarFallback: {
    backgroundColor: '#EA580C',
    alignItems: 'center',
    justifyContent: 'center',
  },
  inviteAvatarText: {
    color: '#ffffff',
    fontSize: 18,
    fontWeight: fontWeights.bold as any,
  },
  inviteName: {
    fontSize: 16,
    fontWeight: fontWeights.bold as any,
    color: colors.gray[900],
  },
  inviteSub: {
    fontSize: 13,
    color: '#B45309',
    marginTop: 2,
  },
  inviteButtons: {
    flexDirection: 'row',
    gap: 8,
  },
  inviteButton: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inviteButtonGhost: {
    backgroundColor: 'rgba(17, 24, 39, 0.06)',
  },
  inviteButtonGhostText: {
    fontSize: 14,
    fontWeight: fontWeights.bold as any,
    color: colors.gray[800],
  },
  inviteButtonPrimary: {
    backgroundColor: '#EB7825',
  },
  inviteButtonPrimaryText: {
    fontSize: 14,
    fontWeight: fontWeights.bold as any,
    color: '#ffffff',
  },
  headline: {
    fontSize: typography.xxl.fontSize,
    lineHeight: typography.xxl.lineHeight,
    fontWeight: fontWeights.bold as any,
    color: colors.gray[900],
    marginBottom: spacing.xs,
  },
  subtitle: {
    fontSize: typography.md.fontSize,
    lineHeight: typography.md.lineHeight,
    color: colors.gray[500],
    marginBottom: spacing.lg,
  },

  // ─── Sections ───
  section: {
    marginBottom: spacing.lg,
  },
  sectionLabel: {
    fontSize: typography.sm.fontSize,
    fontWeight: fontWeights.semibold as any,
    color: colors.gray[600],
    letterSpacing: 0.5,
    marginBottom: spacing.sm,
  },

  // ─── Friend Request Cards ───
  requestCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.gray[200],
    backgroundColor: colors.background?.primary ?? '#ffffff',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  requestCardAccepted: {
    backgroundColor: colors.success[50],
    borderColor: colors.success[200],
    justifyContent: 'center',
  },
  requestCardDeclined: {
    backgroundColor: colors.gray[50],
    borderColor: colors.gray[200],
    justifyContent: 'center',
  },
  acceptedText: {
    fontSize: typography.sm.fontSize,
    fontWeight: fontWeights.semibold as any,
    color: colors.success[600],
  },
  declinedText: {
    fontSize: typography.sm.fontSize,
    fontWeight: fontWeights.semibold as any,
    color: colors.gray[500],
  },

  // ─── Avatars ───
  avatar40: { width: 40, height: 40, borderRadius: 20 },
  avatarPlaceholder40: {
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: colors.primary[500],
    alignItems: 'center', justifyContent: 'center',
  },
  avatarInitials: { color: '#ffffff', fontSize: 16, fontWeight: '600' as any },
  avatar36: { width: 36, height: 36, borderRadius: 18 },
  avatarPlaceholder36: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: colors.gray[100],
    alignItems: 'center', justifyContent: 'center',
  },
  avatar32: { width: 32, height: 32, borderRadius: 16 },
  avatarPlaceholder32: {
    width: 32, height: 32, borderRadius: 16,
    backgroundColor: colors.gray[100],
    alignItems: 'center', justifyContent: 'center',
  },

  // ─── Request Info ───
  requestInfo: { flex: 1 },
  requestName: {
    fontSize: typography.sm.fontSize,
    fontWeight: fontWeights.semibold as any,
    color: colors.text?.primary ?? colors.gray[900],
  },
  requestButtons: { flexDirection: 'row', gap: spacing.xs },
  acceptButton: {
    backgroundColor: colors.primary[500],
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.sm,
    minHeight: touchTargets.minimum,
    alignItems: 'center',
    justifyContent: 'center',
  },
  acceptButtonText: {
    color: '#ffffff',
    fontSize: typography.xs.fontSize,
    fontWeight: fontWeights.semibold as any,
  },
  declineButton: {
    backgroundColor: colors.gray[100],
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.sm,
    minHeight: touchTargets.minimum,
    alignItems: 'center',
    justifyContent: 'center',
  },
  declineButtonText: {
    color: colors.gray[600],
    fontSize: typography.xs.fontSize,
    fontWeight: fontWeights.semibold as any,
  },

  // ─── Phone Input ───
  phoneRow: { marginBottom: spacing.md },
  phoneInputWrapper: { width: '100%' },
  lookupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.md,
    gap: spacing.sm,
  },
  lookupUserRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    gap: spacing.sm,
  },
  lookupName: {
    fontSize: typography.md.fontSize,
    fontWeight: fontWeights.medium as any,
    color: colors.gray[800],
    flex: 1,
  },
  actionButton: {
    backgroundColor: colors.primary[500],
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.lg,
    minWidth: 80,
    alignItems: 'center',
  },
  actionButtonDisabled: { opacity: 0.5 },
  actionButtonText: {
    color: '#fff',
    fontSize: typography.sm.fontSize,
    fontWeight: fontWeights.semibold as any,
  },

  // ─── Friend Row ───
  friendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.gray[100],
    gap: spacing.sm,
  },
  friendTextCol: { flex: 1 },
  friendName: {
    fontSize: typography.md.fontSize,
    fontWeight: fontWeights.medium as any,
    color: colors.gray[800],
  },
  friendStatus: {
    fontSize: typography.xs.fontSize,
    color: colors.gray[400],
    marginTop: 2,
  },
  removeButton: {
    marginLeft: spacing.xs,
  },

  // ─── Pair Pill ───
  pairPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.full,
    minHeight: touchTargets.minimum,
    gap: spacing.xs,
  },
  pairPillUnpaired: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: colors.gray[300],
  },
  pairPillSending: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: colors.gray[300],
  },
  pairPillPending: {
    backgroundColor: colors.primary[50],
    borderWidth: 1,
    borderColor: colors.primary[200],
  },
  pairPillPaired: {
    backgroundColor: colors.success[50],
    borderWidth: 1,
    borderColor: colors.success[200],
  },
  pairPillDisabled: {
    backgroundColor: colors.gray[50],
    opacity: 0.5,
  },
  pairPillQueued: {
    backgroundColor: colors.gray[50],
    borderWidth: 1,
    borderColor: colors.gray[200],
  },
  pairPillText: {
    fontSize: typography.sm.fontSize,
    fontWeight: fontWeights.medium as any,
    color: colors.gray[600],
  },
  pairPillTextPaired: {
    color: colors.success[600],
  },
  pairPillTextPending: {
    color: colors.primary[600] ?? colors.primary[500],
  },
  pairPillTextDisabled: {
    color: colors.gray[400],
  },
  pairPillTextQueued: {
    color: colors.gray[500],
  },
  queuedHint: {
    ...typography.xs,
    color: colors.text?.tertiary ?? colors.gray[400],
    marginTop: spacing.xxs ?? 2,
    textAlign: 'right' as const,
  },

  // ─── Pair Request Cards (premium warm treatment) ───
  pairRequestCard: {
    padding: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.primary[200],
    backgroundColor: colors.primary[50],
    marginBottom: spacing.sm,
    ...shadows.md,
  },
  pairRequestCardAccepted: {
    backgroundColor: colors.success[50],
    borderColor: colors.success[200],
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  pairRequestHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  avatar48: { width: 48, height: 48, borderRadius: 24 },
  avatarPlaceholder48: {
    width: 48, height: 48, borderRadius: 24,
    backgroundColor: colors.primary[500],
    alignItems: 'center', justifyContent: 'center',
  },
  avatarInitials48: { color: '#ffffff', fontSize: 18, fontWeight: '700' as any },
  pairRequestInfo: { flex: 1 },
  pairRequestName: {
    fontSize: typography.md.fontSize,
    fontWeight: fontWeights.semibold as any,
    color: colors.text?.primary ?? colors.gray[900],
  },
  pairRequestSubtitle: {
    fontSize: typography.sm.fontSize,
    color: colors.primary[600] ?? colors.primary[500],
    marginTop: 2,
  },
  pairRequestBody: {
    fontSize: typography.sm.fontSize,
    lineHeight: typography.sm.lineHeight,
    color: colors.text?.secondary ?? colors.gray[600],
    marginBottom: spacing.md,
  },
  pairRequestActions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  pairAcceptButton: {
    flex: 1,
    backgroundColor: colors.primary[500],
    paddingVertical: spacing.sm + 2,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pairAcceptButtonText: {
    color: '#ffffff',
    fontSize: typography.sm.fontSize,
    fontWeight: fontWeights.semibold as any,
  },
  pairDeclineButton: {
    flex: 1,
    backgroundColor: colors.background?.primary ?? '#ffffff',
    paddingVertical: spacing.sm + 2,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.gray[200],
    alignItems: 'center',
    justifyContent: 'center',
  },
  pairDeclineButtonText: {
    color: colors.gray[600],
    fontSize: typography.sm.fontSize,
    fontWeight: fontWeights.medium as any,
  },
  pairedFeedbackText: {
    fontSize: typography.sm.fontSize,
    fontWeight: fontWeights.semibold as any,
    color: colors.success[600],
  },

  // ─── Empty State ───
  emptyState: {
    paddingVertical: spacing.xl,
    alignItems: 'center',
  },
  emptyStateText: {
    fontSize: typography.sm.fontSize,
    color: colors.gray[400],
    textAlign: 'center',
  },

})
