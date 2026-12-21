// #4969 — node/ts-jest stand-in for expo-image (see jest.config.cjs
// moduleNameMapper). Chat pictures, GIFs and file previews draw through
// expo-image (it animates GIFs on Android, React Native's Image does not), and
// the shared pieces in packages/offering-rendering import it from a folder with
// no node_modules. Its ESM build cannot run under node, so this renders a plain
// `Image` host element carrying its props; a suite's own jest.mock("expo-image")
// still wins.
const React = require("react");

const Image = (props) => React.createElement("Image", props);
Image.clearMemoryCache = async () => true;
Image.clearDiskCache = async () => true;
Image.prefetch = async () => true;

module.exports = { __esModule: true, Image, default: Image };
