// #4599 — node/ts-jest stand-in for react-native-reanimated (whose package
// entry is ESM this runner cannot parse). Same behaviour as the Business web
// stub (src/shims/reactNativeReanimatedWebStub.js): shared values hold their
// value, animations jump to their end, reduced motion reads true. Animated
// hosts resolve LAZILY from whatever `react-native` the suite provides, so a
// suite with a hand-rolled react-native mock (no Animated) still loads.
// Activated ONLY via the explicit moduleNameMapper entry; a suite's own
// jest.mock("react-native-reanimated") still wins.

const React = require("react");

const host = (name) => {
  const C = React.forwardRef((props, ref) => {
    const rn = require("react-native");
    const Target = (rn.Animated && rn.Animated[name]) || rn[name] || name;
    return React.createElement(Target, { ...props, ref });
  });
  C.displayName = `Reanimated.${name}`;
  return C;
};

const identity = (value) => value;
const Easing = {
  linear: identity,
  ease: identity,
  quad: identity,
  cubic: identity,
  sin: identity,
  bezier: () => identity,
  in: () => identity,
  out: () => identity,
  inOut: () => identity,
};

const useSharedValue = (initialValue) => {
  const ref = React.useRef({ value: initialValue });
  return ref.current;
};
const useAnimatedStyle = (factory) => {
  try {
    return factory();
  } catch {
    return {};
  }
};
const finish = (value, callback) => {
  if (typeof callback === "function") callback(true);
  return value;
};

const Animated = {
  View: host("View"),
  Text: host("Text"),
  ScrollView: host("ScrollView"),
  Image: host("Image"),
  createAnimatedComponent: (Component) => Component,
};

module.exports = {
  __esModule: true,
  default: Animated,
  ...Animated,
  Easing,
  cancelAnimation: () => {},
  interpolate: identity,
  interpolateColor: (_value, _input, output) =>
    output ? output[0] : "transparent",
  runOnJS:
    (fn) =>
    (...args) =>
      fn(...args),
  runOnUI:
    (fn) =>
    (...args) =>
      fn(...args),
  useAnimatedProps: useAnimatedStyle,
  useAnimatedStyle,
  useDerivedValue: (factory) => useSharedValue(factory()),
  useReducedMotion: () => true,
  useSharedValue,
  withDelay: (_delayMs, value) => value,
  withRepeat: identity,
  withSequence: (...values) => values[values.length - 1],
  withSpring: (value, _config, callback) => finish(value, callback),
  withTiming: (value, _config, callback) => finish(value, callback),
};
