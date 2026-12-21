/**
 * #4969 — the one GIF picker (design C), shared by Explorer and Host.
 *
 * A panel body, never a Sheet: each app shows it as step 2 inside its own
 * attach sheet, so there is one window and nothing can race on iPhone
 * (I-4969-SHEET-HANDOFF). Opens on Trending; search after two letters
 * (300 ms debounce); 3 columns; more on scroll; "Powered by GIPHY" fixed at the
 * bottom (GIPHY attribution). Tiles play the small WebP through expo-image
 * (stills when Reduce Motion is on). Every state says what happened: loading
 * (9 shimmer tiles), empty, offline, busy (429), missing key.
 *
 * Props only (I-MOR-0827-PACKAGE-ISOLATION): the app passes its key, colours
 * and what to do with the picked GIF.
 */
// React comes from the package bridge (see offeringRenderingReact.ts), never a bare "react" import.
import { OfferingRenderingReact as React } from "../offeringRenderingReact";
import {
  AccessibilityInfo,
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ListRenderItemInfo,
} from "react-native";
import { Image } from "expo-image";

import type { ChatMediaPalette } from "./chatMediaPalette.ts";
import type { GifRef } from "./gifRef.ts";
import { GiphyError, giphyErrorCopy, searchGifs, trendingGifs, type GiphyErrorCode, type GiphyPage } from "./giphyClient.ts";

export const GIF_SEARCH_DEBOUNCE_MS = 300;
export const GIF_SEARCH_MIN_LETTERS = 2;
const COLUMNS = 3;
const GAP = 6;

export interface GifPickerPanelProps {
  apiKey: string | null | undefined;
  palette: ChatMediaPalette;
  onPick: (gif: GifRef) => void;
  /** Back to the attach sheet's first step. */
  onBack: () => void;
  onClose?: () => void;
  /** Injected in tests. */
  loadTrending?: (offset: number) => Promise<GiphyPage>;
  loadSearch?: (q: string, offset: number) => Promise<GiphyPage>;
  testID?: string;
}

type Status =
  | { kind: "loading" }
  | { kind: "ready" }
  | { kind: "empty" }
  | { kind: "error"; code: GiphyErrorCode };

function useReduceMotion(): boolean {
  const [reduce, setReduce] = React.useState(false);
  React.useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => {
        if (live) setReduce(value);
      })
      .catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return reduce;
}

export function GifPickerPanel({
  apiKey,
  palette,
  onPick,
  onBack,
  onClose,
  loadTrending,
  loadSearch,
  testID = "gif-picker",
}: GifPickerPanelProps) {
  const reduceMotion = useReduceMotion();
  const [query, setQuery] = React.useState("");
  const [term, setTerm] = React.useState("");
  const [gifs, setGifs] = React.useState<GifRef[]>([]);
  const [nextOffset, setNextOffset] = React.useState<number | null>(null);
  const [status, setStatus] = React.useState<Status>({ kind: "loading" });
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  const request = React.useRef(0);

  const load = React.useCallback(
    (searchTerm: string, offset: number): Promise<GiphyPage> => {
      if (searchTerm.length >= GIF_SEARCH_MIN_LETTERS) {
        return loadSearch ? loadSearch(searchTerm, offset) : searchGifs({ apiKey, q: searchTerm, offset });
      }
      return loadTrending ? loadTrending(offset) : trendingGifs({ apiKey, offset });
    },
    [apiKey, loadSearch, loadTrending],
  );

  // Debounce typing into the term that is searched.
  React.useEffect(() => {
    const trimmed = query.trim();
    const next = trimmed.length >= GIF_SEARCH_MIN_LETTERS ? trimmed : "";
    const timer = setTimeout(() => setTerm(next), GIF_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  React.useEffect(() => {
    const mine = ++request.current;
    setStatus({ kind: "loading" });
    setGifs([]);
    setNextOffset(null);
    load(term, 0)
      .then((page) => {
        if (mine !== request.current) return;
        setGifs(page.gifs);
        setNextOffset(page.nextOffset);
        setStatus(page.gifs.length === 0 ? { kind: "empty" } : { kind: "ready" });
      })
      .catch((error: unknown) => {
        if (mine !== request.current) return;
        const code: GiphyErrorCode = error instanceof GiphyError ? error.code : "bad_response";
        if (!(error instanceof GiphyError)) console.warn("[GifPickerPanel] GIF load failed", error);
        setStatus({ kind: "error", code });
      });
  }, [load, term, attempt]);

  const loadMore = (): void => {
    if (loadingMore || nextOffset === null || status.kind !== "ready") return;
    const mine = request.current;
    setLoadingMore(true);
    load(term, nextOffset)
      .then((page) => {
        if (mine !== request.current) return;
        setGifs((prev) => {
          const seen = new Set(prev.map((gif) => gif.id));
          return [...prev, ...page.gifs.filter((gif) => !seen.has(gif.id))];
        });
        setNextOffset(page.nextOffset);
      })
      .catch((error: unknown) => {
        // The first page is still on screen; stop paging and say why once.
        console.warn("[GifPickerPanel] more GIFs failed", error);
        if (mine === request.current) setNextOffset(null);
      })
      .finally(() => setLoadingMore(false));
  };

  const renderItem = ({ item }: ListRenderItemInfo<GifRef>) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={item.title ? `${item.title}, GIF` : "GIF"}
      onPress={() => onPick(item)}
      style={[styles.tile, { backgroundColor: palette.control }]}
      testID={`${testID}-tile-${item.id}`}
    >
      <Image
        source={{ uri: reduceMotion ? item.still : item.webp }}
        placeholder={{ uri: item.still }}
        autoplay={!reduceMotion}
        contentFit="cover"
        recyclingKey={item.id}
        style={styles.tileImage}
        accessibilityIgnoresInvertColors
      />
    </Pressable>
  );

  const message = ((): { text: string; action: { label: string; onPress: () => void } | null } | null => {
    if (status.kind === "empty") {
      return { text: `No GIFs for "${term}"`, action: { label: "Clear search", onPress: () => setQuery("") } };
    }
    if (status.kind === "error") {
      const retry = status.code === "missing_key" ? null : { label: "Try again", onPress: () => setAttempt((n) => n + 1) };
      return { text: giphyErrorCopy(status.code), action: retry };
    }
    return null;
  })();

  return (
    <View style={styles.root} testID={testID}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} style={styles.headerButton} testID={`${testID}-back`}>
          <Text style={[styles.headerButtonText, { color: palette.text }]}>‹</Text>
        </Pressable>
        <Text style={[styles.title, { color: palette.text }]} accessibilityRole="header">GIFs</Text>
        {onClose ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={styles.headerButton} testID={`${testID}-close`}>
            <Text style={[styles.headerButtonText, { color: palette.text }]}>×</Text>
          </Pressable>
        ) : (
          <View style={styles.headerButton} />
        )}
      </View>
      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder="Search GIPHY"
        placeholderTextColor={palette.textSoft}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        accessibilityLabel="Search GIFs"
        style={[styles.search, { backgroundColor: palette.control, color: palette.text, borderColor: palette.line }]}
        testID={`${testID}-search`}
      />
      {status.kind === "loading" ? (
        <View style={styles.shimmerGrid} accessibilityRole="progressbar" accessibilityLabel="Loading GIFs" testID={`${testID}-loading`}>
          {Array.from({ length: 9 }, (_, i) => (
            <View key={i} style={[styles.tile, styles.shimmerTile, { backgroundColor: palette.control }]} />
          ))}
        </View>
      ) : message ? (
        <View style={styles.message} accessibilityRole="alert" testID={`${testID}-message`}>
          <Text style={[styles.messageText, { color: palette.textSoft }]}>{message.text}</Text>
          {message.action ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={message.action.label}
              onPress={message.action.onPress}
              style={[styles.messageButton, { backgroundColor: palette.control }]}
              testID={`${testID}-message-action`}
            >
              <Text style={[styles.messageButtonText, { color: palette.text }]}>{message.action.label}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
        <FlatList
          data={gifs}
          keyExtractor={(gif) => gif.id}
          numColumns={COLUMNS}
          renderItem={renderItem}
          columnWrapperStyle={styles.row}
          contentContainerStyle={styles.grid}
          onEndReachedThreshold={0.6}
          onEndReached={loadMore}
          keyboardShouldPersistTaps="handled"
          ListFooterComponent={loadingMore ? <ActivityIndicator color={palette.textSoft} style={styles.more} /> : null}
          testID={`${testID}-grid`}
        />
      )}
      <Text style={[styles.attribution, { color: palette.textSoft }]} testID={`${testID}-attribution`}>Powered by GIPHY</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", height: 44 },
  headerButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  headerButtonText: { fontSize: 26, lineHeight: 30, fontWeight: "500" },
  title: { fontSize: 17, fontWeight: "700" },
  search: { height: 44, borderRadius: 12, paddingHorizontal: 12, fontSize: 16, borderWidth: StyleSheet.hairlineWidth, marginBottom: 8 },
  grid: { paddingBottom: 8 },
  row: { gap: GAP, marginBottom: GAP },
  tile: { flex: 1 / COLUMNS, aspectRatio: 1, borderRadius: 10, overflow: "hidden" },
  tileImage: { width: "100%", height: "100%" },
  shimmerGrid: { flexDirection: "row", flexWrap: "wrap", gap: GAP },
  shimmerTile: { flexBasis: "31%", flexGrow: 1, opacity: 0.6 },
  message: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, paddingVertical: 24 },
  messageText: { fontSize: 15, textAlign: "center" },
  messageButton: { minHeight: 44, paddingHorizontal: 16, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  messageButtonText: { fontSize: 15, fontWeight: "600" },
  more: { marginVertical: 8 },
  attribution: { fontSize: 11, fontWeight: "600", textAlign: "center", paddingVertical: 6 },
});
