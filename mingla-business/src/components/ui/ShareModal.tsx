import React, { Suspense } from 'react';
import { ActivityIndicator, Platform, StyleSheet, View, useColorScheme } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, materials } from '../../constants/designSystem';
import { Sheet } from './Sheet';
import type { ShareModalProps } from './ShareModalContent';
import { shareBodyInHand } from './shareBodyInHand';
import { SHARE_HOME_AREA_REF, SHARE_SHEET_HEIGHT, shareSheetSnap } from './shareSheetLayout';

export type { ShareModalProps } from './ShareModalContent';

/**
 * #2589 — is this offering publicly resolvable, i.e. can a share be created for
 * it at all?
 *
 * WHY THIS EXISTS. The organiser screens offered Share unconditionally. Creating
 * a share for an offering the public cannot resolve returns 404, which reached
 * the sheet as *"Couldn't prepare this share"* beside a Retry that could never
 * succeed — the organiser had no way to learn that the actual answer was
 * "publish it first". Refusing the tap up front, with the reason, is the
 * honest treatment (Constitution #1: no dead taps).
 *
 * THE RULE IS THE SERVER'S, restated at the smallest possible surface. The share
 * edge admits `public`, `discover` and `hidden` — `hidden` being the stored form
 * of Unlisted, which IS shareable by exact link and is deliberately included.
 * `private` is not resolvable by anyone without an invitation, and a draft has no
 * public route at all. Keep this in sync with the visibility gate in
 * `supabase/functions/_shared/contentShare.ts`; it is asserted against that file
 * by `scripts/issue-2589/share-mount-and-copy.test.mjs`.
 *
 * Lives in this eager wrapper, not in the lazily split `ShareModalContent`, so a
 * screen can ask the question WITHOUT pulling the share chunk into its bundle.
 */
export type OfferingShareability =
  | { shareable: true }
  | { shareable: false; reason: string; code: 'not_published' | 'guest_list_only' };

export function offeringShareability(offering: {
  visibility?: string | null;
  publishedAt?: string | null;
  status?: string | null;
}): OfferingShareability {
  if (offering.status === 'draft') {
    return { shareable: false, reason: 'Publish this first, then you can share it.', code: 'not_published' };
  }
  if (typeof offering.publishedAt !== 'string' || offering.publishedAt.length === 0) {
    return { shareable: false, reason: 'Publish this first, then you can share it.', code: 'not_published' };
  }
  if (offering.visibility === 'private') {
    return {
      shareable: false,
      reason: 'Only guests you add can get in, so there\'s no link to share.',
      code: 'guest_list_only',
    };
  }
  return { shareable: true };
}

/**
 * #4764 F1 — the share refusal offers "Who can see it" ONLY when tapping it can
 * open the visibility sheet: the refusal is the guest-list-only one, the row is
 * mounted for this kind of offering, the offering is not past, and this person
 * can edit it. A draft ("Publish this first"), a past offering or a view-only
 * person gets the refusal words with no button, never a dead tap. Mirrors
 * `visibilityRowMode` (tappable = published + not past + canEdit).
 */
export function shareRefusalOffersVisibility(
  shareability: OfferingShareability,
  context: { canEdit: boolean; past: boolean; rowShown: boolean },
): boolean {
  if (shareability.shareable) return false;
  if (shareability.code !== 'guest_list_only') return false;
  return context.rowShown && context.canEdit && !context.past;
}

// Keep the share implementation out of the eager Business web bundle. The one
// Sheet (the one native window) lives in this tiny eager shell from the first
// frame; the body suspends INSIDE it, so loading the chunk never swaps one
// window for another (#4969, I-4969-SHEET-HANDOFF). Facts, poster, QR and
// transports load behind that already-visible boundary. Phones have no chunk to
// wait for: `shareBodyInHand` is the body itself there (#4764).
type ShareModalContentModule = typeof import('./ShareModalContent');

let shareModalContentPromise: Promise<ShareModalContentModule> | null = null;

function importShareModalContent(): Promise<ShareModalContentModule> {
  return import('./ShareModalContent');
}

function loadShareModalContent(): Promise<ShareModalContentModule> {
  shareModalContentPromise ??= importShareModalContent();
  return shareModalContentPromise;
}

const LazyShareBody = React.lazy(async () => {
  const module = await loadShareModalContent();
  return { default: module.ShareBody };
});

export const ShareModal: React.FC<ShareModalProps> = (props) => {
  const Body = shareBodyInHand ?? LazyShareBody;
  const dark = useColorScheme() === 'dark';
  const insets = useSafeAreaInsets();
  // Web has no system bar (inset 0) and keeps today's card height; native adds the real bottom safe area.
  const bottomInset = Platform.OS === 'web' ? SHARE_HOME_AREA_REF : insets.bottom;
  const [busy, setBusy] = React.useState(false);
  const [qrOpen, setQrOpen] = React.useState(false);
  React.useEffect(() => {
    if (!props.preloadContent) return;
    // Keep the implementation in its split chunk, but fetch it while the
    // management surface is idle so the first Share tap can present promptly.
    void loadShareModalContent();
  }, [props.preloadContent]);

  // The Sheet stays mounted when closed (it returns nothing until opened) so it
  // gets its own dismiss animation and `onDismissed`; the body mounts with it.
  return (
    <Sheet
      visible={props.visible}
      onClose={busy ? () => undefined : props.onClose}
      snapPoint={shareSheetSnap(qrOpen, bottomInset)}
      panelBackground={dark ? materials.sheet.solidFill : color.paper}
    >
      <Suspense fallback={<View accessibilityLabel={`Share ${props.title}`} style={styles.loading}><ActivityIndicator accessibilityLabel="Preparing share" /></View>}>
        <Body
          visible={props.visible}
          onClose={props.onClose}
          url={props.url}
          title={props.title}
          description={props.description}
          contentKind={props.contentKind}
          onBusyChange={setBusy}
          onQrOpenChange={setQrOpen}
        />
      </Suspense>
    </Sheet>
  );
};

const styles = StyleSheet.create({
  // Same fixed footprint as the real body (content only; the sheet's padding adds the real inset).
  loading: { height: SHARE_SHEET_HEIGHT - 60, alignItems: 'center', justifyContent: 'center' },
});
