/**
 * #4599 — the Ari answer action row's own icons (Copy, Share, Good, Not good).
 *
 * Native resolves the real `lucide-react-native`. Business web resolves the
 * `.web.ts` sibling, which deep-requires the four icon modules itself so they
 * ship in the lazy Ari route chunk instead of the eager web icon shim
 * (`src/shims/lucideReactNativeWebStub.js` sits in `__common`; adding them
 * there grew the boot chunk past the bundle-movement threshold). These names
 * never pass through that shim on web, so they are not in its used-set.
 */
export { Copy, Info, Share2, ThumbsDown, ThumbsUp } from "lucide-react-native";
