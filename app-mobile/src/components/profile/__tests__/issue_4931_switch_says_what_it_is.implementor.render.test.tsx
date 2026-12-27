/**
 * #4931 S-7 — a settings switch tells a screen reader its name, that it is a
 * switch, and whether it is on.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs. Every caller must pass a
 * label: the prop is required, so a switch without a name does not compile.
 */
import React from 'react';

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require('react-test-renderer') as typeof import('react-test-renderer');
const { act } = TestRenderer;
Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
jest.mock('expo-haptics', () => ({ impactAsync: jest.fn(), ImpactFeedbackStyle: { Light: 'light' } }));

import { TouchableOpacity } from 'react-native';
import { Toggle } from '../Toggle';

it.each([[true, false], [false, false], [true, true]])('on: %s, locked: %s', (value, disabled) => {
  const flip = jest.fn();
  let tree!: import('react-test-renderer').ReactTestRenderer;
  act(() => { tree = TestRenderer.create(<Toggle label="Messages" value={value} disabled={disabled} onToggle={flip} />); });
  const { props } = tree.root.findByType(TouchableOpacity);
  expect(props.accessibilityLabel).toBe('Messages');
  expect(props.accessibilityRole).toBe('switch');
  expect(props.accessibilityState).toEqual({ checked: value, disabled });
  act(() => { props.onPress(); });
  expect(flip).toHaveBeenCalledTimes(disabled ? 0 : 1);
  act(() => tree.unmount());
});
