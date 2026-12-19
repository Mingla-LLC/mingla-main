/**
 * #4931 D7 / G4 — pick a GIF for the brand Guest chat from GIPHY, through the
 * Host's existing event-cover search (giphyEventCoverService, the same
 * EXPO_PUBLIC_GIPHY_API_KEY). No new dependency or key.
 */
import React, { useState } from "react";
import { ActivityIndicator, FlatList, Image, Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { color, radius, space } from "../../constants/designSystem";
import { searchGiphyEventCovers, type GiphyCoverSearchResult } from "../../services/giphyEventCoverService";
import { Sheet } from "../ui/Sheet";

export function GuestChatGifSheet({
  visible,
  onClose,
  onDismissed,
  onPick,
}: {
  visible: boolean;
  onClose: () => void;
  /** #4969: fires once the sheet has really gone (see useSheetHandoff). */
  onDismissed?: () => void;
  onPick: (gif: GiphyCoverSearchResult) => void;
}): React.ReactElement {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GiphyCoverSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const search = async (): Promise<void> => {
    if (query.trim().length < 2 || loading) return;
    setLoading(true);
    setError(null);
    try {
      setResults(await searchGiphyEventCovers(query, { limit: 24 }));
    } catch (cause) {
      setResults([]);
      setError(cause instanceof Error && cause.message ? cause.message : "GIF search didn't load. Try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Sheet visible={visible} onClose={onClose} onDismissed={onDismissed} snapPoint="full" testID="brand-guests-gif-sheet">
      <View style={styles.body}>
        <Text style={styles.title}>GIFs</Text>
        <View style={styles.searchRow}>
          <TextInput
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={() => void search()}
            placeholder="Search GIPHY"
            placeholderTextColor={color.text3}
            returnKeyType="search"
            style={styles.input}
            accessibilityLabel="Search GIFs"
            testID="brand-guests-gif-search"
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Search"
            onPress={() => void search()}
            style={styles.go}
            testID="brand-guests-gif-go"
          >
            <Text style={styles.goText}>Search</Text>
          </Pressable>
        </View>
        {loading ? <ActivityIndicator color={color.text2} style={styles.state} /> : null}
        {error !== null ? <Text style={styles.error}>{error}</Text> : null}
        {!loading && error === null && results.length === 0 ? (
          <Text style={styles.hint}>Type at least two letters, then search.</Text>
        ) : null}
        <FlatList
          data={results}
          numColumns={3}
          keyExtractor={(gif) => gif.id}
          columnWrapperStyle={styles.gridRow}
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={item.alt ? `Send GIF: ${item.alt}` : "Send this GIF"}
              onPress={() => onPick(item)}
              style={styles.tile}
              testID={`brand-guests-gif-${item.id}`}
            >
              <Image source={{ uri: item.previewUrl }} style={styles.tileImage} resizeMode="cover" />
            </Pressable>
          )}
        />
        <Text style={styles.credit}>Powered by GIPHY</Text>
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  body: { flex: 1, gap: space[3], paddingHorizontal: space[4], paddingBottom: space[4] },
  title: { color: color.text1, fontSize: 17, fontWeight: "600" },
  searchRow: { flexDirection: "row", alignItems: "center", gap: space[2] },
  input: { flex: 1, minWidth: 0, height: 40, paddingHorizontal: space[3], borderRadius: 20, borderWidth: 1, borderColor: color.lineStrong, color: color.text1, fontSize: 16 },
  go: { minHeight: 40, paddingHorizontal: space[3], borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: color.textStrong },
  goText: { color: color.canvas, fontSize: 14, fontWeight: "600" },
  state: { marginTop: space[4] },
  error: { color: color.errorText, fontSize: 14 },
  hint: { color: color.text3, fontSize: 13 },
  gridRow: { gap: space[2], marginBottom: space[2] },
  tile: { flex: 1, aspectRatio: 1, borderRadius: radius.md, overflow: "hidden", backgroundColor: color.fill.inset },
  tileImage: { width: "100%", height: "100%" },
  credit: { color: color.text3, fontSize: 11, textAlign: "center" },
});
