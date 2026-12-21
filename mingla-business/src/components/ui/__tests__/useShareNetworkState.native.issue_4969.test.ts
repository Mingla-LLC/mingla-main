// MINGLA-INVARIANT: I-4969-NETINFO-UNKNOWN | issue #4969 | NetInfo's unknown first state (isConnected null) is online, only an explicit false is offline
import { expect, jest, test } from '@jest/globals';

let mockState: { isConnected: boolean | null; isInternetReachable: boolean | null } | null = null;
jest.mock('../../../lib/netinfoSafe', () => ({ useNetInfoSafe: () => mockState }));

const { useShareNetworkState } = require('../useShareNetworkState.native') as typeof import('../useShareNetworkState.native');

test('unknown first state (null/null) is online, never the offline copy', () => {
  mockState = { isConnected: null, isInternetReachable: null };
  expect(useShareNetworkState()).toBe(true);
});
test('connected, and connected with unknown reachability, are online', () => {
  mockState = { isConnected: true, isInternetReachable: null };
  expect(useShareNetworkState()).toBe(true);
  mockState = { isConnected: true, isInternetReachable: true };
  expect(useShareNetworkState()).toBe(true);
});
test('only an explicit false is offline', () => {
  mockState = { isConnected: false, isInternetReachable: null };
  expect(useShareNetworkState()).toBe(false);
  mockState = { isConnected: true, isInternetReachable: false };
  expect(useShareNetworkState()).toBe(false);
});
test('no netinfo module stays online', () => {
  mockState = null;
  expect(useShareNetworkState()).toBe(true);
});
