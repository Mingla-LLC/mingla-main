// #4931 — Accept / Decline do the action; the banner is quiet only for the open chat.
import test from 'node:test';
import assert from 'node:assert/strict';

import { runPushAction, isPushActionId } from '../pushActions.ts';
import {
  CHAT_FOCUS_TTL_MS, currentOpenChat, reportOpenChat, requestChatFocus, shouldSuppressBanner, takeChatFocus,
} from '../chatAttention.ts';
import { closeOnTop, subscribeCloseOnTop } from '../closeOnTop.ts';

function services(fail = false) {
  const calls = [];
  const make = (name) => async (id) => { calls.push([name, id]); if (fail) throw new Error('no'); };
  return {
    calls,
    acceptFriend: make('acceptFriend'), declineFriend: make('declineFriend'),
    acceptPair: make('acceptPair'), declinePair: make('declinePair'),
    acceptPlanInvite: make('acceptPlanInvite'), declinePlanInvite: make('declinePlanInvite'),
  };
}

test('each button calls its own service', async () => {
  for (const [type, idKey, suffix] of [
    ['friend_request_received', 'requestId', 'Friend'],
    ['pair_request_received', 'requestId', 'Pair'],
    ['collaboration_invite_received', 'inviteId', 'PlanInvite'],
  ]) {
    for (const action of ['accept', 'decline']) {
      const s = services();
      const result = await runPushAction(action, { type, [idKey]: 'x' }, s);
      assert.equal(result.status, 'done');
      assert.deepEqual(s.calls, [[`${action}${suffix}`, 'x']]);
    }
  }
});

test('a failure or a missing id is reported so the request opens', async () => {
  assert.equal((await runPushAction('accept', { type: 'friend_request_received', requestId: 'x' }, services(true))).status, 'failed');
  assert.equal((await runPushAction('accept', { type: 'pair_request_received' }, services())).status, 'failed');
  assert.equal((await runPushAction('accept', { type: 'weekly_digest' }, services())).status, 'unsupported');
  assert.equal(isPushActionId('open'), false);
});

test('the banner is suppressed only for a message in the chat being read', () => {
  const data = { type: 'direct_message_received', deepLink: 'mingla://chat/c1?type=direct' };
  const release = reportOpenChat('c1');
  assert.equal(currentOpenChat(), 'c1');
  assert.equal(shouldSuppressBanner(data, currentOpenChat()), true);
  assert.equal(shouldSuppressBanner({ type: 'board_message_mention', conversationId: 'c1' }, 'c1'), true);
  assert.equal(shouldSuppressBanner(data, 'c2'), false);
  assert.equal(shouldSuppressBanner(data, 'c1', true), false);
  assert.equal(shouldSuppressBanner({ type: 'friend_request_received', conversationId: 'c1' }, 'c1'), false);
  release();
  assert.equal(shouldSuppressBanner(data, currentOpenChat()), false);
});

test('a chat focus is taken once, by its own chat, while fresh', () => {
  requestChatFocus({ conversationId: 'c1', messageId: 'm' }, 0);
  assert.equal(takeChatFocus('c2', 1), null);
  assert.equal(takeChatFocus('c1', 1).messageId, 'm');
  assert.equal(takeChatFocus('c1', 2), null);
  requestChatFocus({ conversationId: 'c1', messageId: 'm' }, 0);
  assert.equal(takeChatFocus('c1', CHAT_FOCUS_TTL_MS + 1), null);
});

test('closing what is on top survives one sheet failing', () => {
  let closed = 0;
  const off = subscribeCloseOnTop(() => { throw new Error('x'); });
  const off2 = subscribeCloseOnTop(() => { closed += 1; });
  closeOnTop();
  off(); off2(); closeOnTop();
  assert.equal(closed, 1);
});
